import home_guard  # noqa: F401; real scratch records, fake core and provider observations
import copy
import fcntl
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mods/tasks/bin'))
from herdr_task import base, features as F, feature_launch as L, revive as R
import test_remote_session_recovery as recovery
SID, CORE = recovery.SID, recovery.CORE


class NativeFeatureRecovery(unittest.TestCase):
    # Reuse the already guarded recovery fixture, not its tests. The general
    # helper, capture_remote, saved_account and actual catalog IO all run.
    request = recovery.RemoteRecovery.request
    reopen = recovery.RemoteRecovery.reopen
    crash = recovery.RemoteRecovery.crash

    def setUp(self):
        recovery.RemoteRecovery.setUp(self)
        self.row = {'id':'f1','space':'s1','creation':'once','started':True,'name':'Named Feature','status':'active',
                    'folder':self.cwd,'terminal':'t1','settings':{'profile':'fixture','agent':'codex'},
                    'launch':{'version':1,'request':'original','state':'running','initialSent':True,'kind':'codex','home':str(self.home),'folder':self.cwd}}
        self.k['labels'] = L.labels_for(CORE,self.row,'original')
        self.row['launch']['receipt'] = L.process_identity(self.k)
        self.original = copy.deepcopy(self.row['launch']['receipt'])
        self.path = self.app / 'data/workspace-features.json'
        self.path.write_text(json.dumps({'f1':self.row}))
        # Linked same-ID twins and worker history are deliberately present.
        self.terms['foreign/t1'] = dict(copy.deepcopy(self.k),address='foreign/t1')
        self.terms['t-worker'] = {'address':'t-worker','state':'live','labels':{'herdr.feature':'f1','herdr.task':'task#1'}}
        hc = R.hc_json
        def owner_hc(*args):
            if args[:2]==('ls','--all'):
                key,val=args[3].split('=',1)
                return {'terminals':[copy.deepcopy(k) for k in self.terms.values() if k['labels'].get(key)==val]}
            return hc(*args)
        for module,name,value in ((F,'app_home',lambda:self.app),(F,'owner_id',lambda:CORE),(base,'hc_json',owner_hc)):
            patch=mock.patch.object(module,name,value);patch.start();self.addCleanup(patch.stop)
        self.doc = self.app / 'docs.json'
        self.layout([])
        patch=mock.patch.object(L,'owner_space',side_effect=lambda s:json.loads(self.doc.read_text()));patch.start();self.addCleanup(patch.stop)

    def call(self,op,**fields):
        if op.startswith('view-') and op!='view-find':fields.setdefault('generation',self.saved().get('sessionOwner'))
        return F.catalog({'version':1,'owner':CORE,'space':'s1','id':'f1','op':op,'request':'original',**fields})['feature']
    def saved(self):return json.loads(self.path.read_text())['f1']
    def layout(self,tabs):self.doc.write_text(json.dumps({'id':'s1','tabs':tabs}))
    def capture(self):
        row=self.call('session-sync',stamp=R.stamp(self.k,'t1'))
        self.assertEqual(row['session'],SID);self.assertEqual(row['home'],str(self.home));self.assertEqual(row['sessionOwner'],self.original)
        self.assertEqual(self.sent,[])
        return row

    def test_native_feature_stale_claim_cannot_use_generic_recovery(self):
        # Reproduce the pre-stage-3 bug using the accepted recovery label:
        # it contains the stable role/space/slot but not the launch request.
        rec=R.capture_remote(self.k,CORE)
        self.assertTrue(R.write_record(self.k,rec))
        self.crash();self.k['labels'][L.START]='different-request'
        with self.assertRaises(base.Fail):self.reopen()
        self.assertEqual(self.sent,[])
        self.assertEqual(self.saved(),self.row)
        print('Stale native launch claim: no accepted recovery, no shell input, unchanged Feature row.')

    def test_capture_resume_and_rebind_same_session_new_generation(self):
        captured=self.capture()
        self.crash()
        with self.assertRaises(F.CatalogError):self.call('session-sync')
        R.revive_pass({});self.assertEqual(self.sent,[])  # scheduler observes only
        result=self.reopen()
        row=self.saved()
        self.assertEqual(result['session'],SID)
        self.assertEqual(row['session'],captured['session']);self.assertEqual(row['home'],captured['home'])
        self.assertEqual(row['launch']['receipt'],self.original)
        self.assertEqual(row['sessionOwner']['pid'],200);self.assertEqual(row['sessionOwner']['foreground'],201)
        self.assertEqual(row['id'],'f1');self.assertEqual(row['terminal'],'t1');self.assertEqual(row['name'],'Named Feature')
        self.assertEqual(len(self.sent),1);self.assertIn(f'resume --no-daemon {SID}',self.sent[0]);self.assertNotIn('first words',self.sent[0]);self.assertNotIn('Carry on',self.sent[0])
        self.assertEqual(self.call('observe-start')['launch']['state'],'running')
        self.assertEqual(self.call('view-find')['sessionOwner'],row['sessionOwner'])
        with self.assertRaises(F.CatalogError):self.call('view-reserve',generation=self.original,token='stale-view',revision=0,claim=1)
        self.reopen();self.assertEqual(len(self.sent),1)
        print('Exact owner catalog rebind: same session/account/durable ID and terminal, new root/foreground PID; one accepted resume only.')

    def test_tick_captures_terminal_first_and_late_claim_without_replay(self):
        R.revive_pass({});row=self.saved();self.assertEqual(row['session'],SID);self.assertEqual(self.sent,[])
        self.crash();self.start_ok=False
        with self.assertRaises(base.Fail):self.reopen()
        self.assertEqual(len(self.sent),1)
        with self.assertRaises(base.Fail):self.reopen()
        self.assertEqual(len(self.sent),1)
        # A late result may finish the already-claimed resume; do not send again.
        self.k.update(argv=['env',f'CODEX_HOME={self.home}','codex','--no-daemon'],foreground={'name':'codex','pid':201,'cwd':self.cwd},status={'app':'codex','state':'idle'})
        self.sessions[201]=(SID,str(self.log))
        R.revive_pass({})
        self.assertEqual(self.saved()['sessionOwner']['foreground'],201);self.assertEqual(len(self.sent),1)

    def test_deliberate_stop_missing_log_ambiguous_account_and_owner_refusals(self):
        row=self.capture();self.crash(pid=100)
        with self.assertRaises(base.Fail):self.reopen()
        self.crash();original=copy.deepcopy(self.k)
        bad=[('herdr.feature','other'),('herdr.role','coordinator'),('herdr.coordinator.space','s2'),('herdr.chat.slot','feature-other'),('herdr.resume.remote','another-core'),(L.START,'stale'),('herdr.task','task#2')]
        for key,val in bad:
            self.k['labels'][key]=val
            with self.subTest(key=key),self.assertRaises(base.Fail):self.reopen()
            self.k['labels']=copy.deepcopy(original['labels'])
        self.k['foreground']['cwd']='/wrong'
        with self.assertRaises(base.Fail):self.reopen()
        self.k['foreground']['cwd']=self.cwd
        req=self.request();req['core']='other'
        with self.assertRaises(base.Fail):R.remote_session(req)
        req=self.request();req['stamp']['pid']=999
        with self.assertRaises(base.Fail):R.remote_session(req)
        other=copy.deepcopy(self.k);other['address']='t2';self.terms['t2']=other
        with self.assertRaises(base.Fail):self.reopen()
        del self.terms['t2']
        for profiles in [[],[{'id':x,'agent':'codex','home':str(self.home)} for x in ['one','two']]]:
            self.profile.write_text(json.dumps({'profiles':profiles}))
            with self.assertRaises(base.Fail):self.reopen()
        self.profile.write_text(json.dumps({'profiles':[{'id':'fixture','agent':'codex','home':str(self.home)}]}))
        self.log.unlink()
        with self.assertRaises(base.Fail):self.reopen()
        self.assertEqual(self.sent,[]);self.assertEqual(self.saved(),row)
        print('Retained shell, intentional stop, wrong owner/request/PID/cwd/slot/space, ambiguous history, missing log/profile all refused without send.')

    def test_late_capture_and_same_pid_different_session_do_not_replace_proof(self):
        row=self.capture();original=copy.deepcopy(self.k)
        sid='abcdef01-2345-6789-abcd-ef0123456789'
        alternate=self.log.with_name(f'rollout-2026-12-01T01-00-00-{sid}.jsonl')
        alternate.write_text(json.dumps({'type':'session_meta','payload':{'id':sid,'cwd':self.cwd}})+'\n')
        self.sessions[101]=(sid,str(alternate))
        with self.assertRaises(F.CatalogError):self.call('session-sync')
        self.sessions[101]=(SID,str(self.log))
        old=R.session_of;calls=0
        def race(*args,**kw):
            nonlocal calls
            calls+=1
            if calls==2:self.k['pid']=999
            return old(*args,**kw)
        with mock.patch.object(R,'session_of',side_effect=race),self.assertRaises(F.CatalogError):self.call('session-sync')
        self.assertEqual(self.saved(),row)
        self.k.update(original)
        self.assertEqual(self.call('session-sync')['session'],SID)

    def test_claude_default_account_is_explicit_in_exact_resume(self):
        from herdr_task import sessions
        import subprocess
        home = self.root / '.claude'
        with mock.patch.object(R,'HOME',str(self.root)), mock.patch.object(sessions,'HOME',str(self.root)), mock.patch.object(L.Path,'home',return_value=self.root):
            log = Path(sessions.project_dir(self.cwd)) / (SID + '.jsonl')
            log.parent.mkdir(parents=True);log.write_text(json.dumps({'sessionId':SID,'cwd':self.cwd})+'\n')
            self.k.update(argv=['env',f'CLAUDE_CONFIG_DIR={home}','claude','--model','owner-model','first words'],
                          foreground={'name':'claude','pid':101,'cwd':self.cwd,'argv':['claude','--model','owner-model']}, status={'app':'claude','state':'idle'})
            self.sessions={101:(SID,str(log))}
            self.row['launch'].update(kind='claude',home=str(home),receipt=L.process_identity(self.k))
            self.path.write_text(json.dumps({'f1':self.row}))
            captured=self.call('session-sync',stamp=R.stamp(self.k,'t1'))
            self.assertEqual(captured['kind'],'claude');self.assertEqual(captured['home'],str(home))
            self.crash()
            old_run=R.run
            def run(args,env=None):
                if args[:2] == ['hc','send']:
                    self.sent.append(args[3]);self.k.update(argv=['/bin/bash'],foreground={'name':'claude','pid':201,'cwd':self.cwd,'argv':['claude','--model','owner-model']},status={'app':'claude','state':'idle'})
                    self.sessions[201]=(SID,str(log))
                    return subprocess.CompletedProcess(args,0,'','')
                return old_run(args,env=env)
            with mock.patch.object(R,'run',side_effect=run):self.reopen()
            self.assertEqual(len(self.sent),1);self.assertIn(f'CLAUDE_CONFIG_DIR={home}',self.sent[0]);self.assertIn(f'--resume {SID}',self.sent[0]);self.assertNotIn('first words',self.sent[0]);self.assertEqual(self.saved()['sessionOwner']['foreground'],201)
            print('Claude exact resume explicitly binds the verified default owner account; no initial words.')

    def test_read_only_refresh_requires_persisted_generation_and_writes_nothing(self):
        with self.assertRaises(F.CatalogError):self.call('session-check')
        self.capture();row=self.saved();label=self.k['labels'][R.LABEL]
        with mock.patch.object(R,'write_record', wraps=R.write_record) as written, mock.patch.object(F,'atomic',wraps=F.atomic) as atomic:
            self.assertEqual(self.call('session-check',stamp=R.stamp(self.k,'t1')),row)
            self.assertIsNone(self.call('view-find',generation=row['sessionOwner'],checkOnly=True)['observedView'])
            self.crash()
            with self.assertRaises(F.CatalogError):self.call('session-check')
            written.assert_not_called();atomic.assert_not_called()
        self.assertEqual(self.saved(),row);self.assertEqual(self.k['labels'][R.LABEL],label);self.assertEqual(self.sent,[])
        print('Manual Refresh checks an existing exact provider generation and layout without a label, catalog, launch or send mutation.')

    def test_reservation_cancel_only_before_dispatch_and_no_clock_expiry(self):
        self.capture()
        def claim(token,rev):return self.call('view-reserve',token=token,revision=rev,claim=1)
        self.assertTrue(claim('abandoned',0)['viewGranted'])
        canceled=self.call('view-cancel',token='abandoned',revision=0)
        self.assertNotIn('viewPending',canceled);self.assertEqual(canceled['viewRevision'],1)
        with self.assertRaises(F.CatalogError):self.call('view-dispatch',token='abandoned',revision=0)
        self.assertTrue(claim('may-have-opened',1)['viewGranted'])
        self.call('view-dispatch',token='may-have-opened',revision=1)
        with self.assertRaises(F.CatalogError):self.call('view-cancel',token='may-have-opened',revision=1)
        self.assertFalse(claim('duplicate',1)['viewGranted'])
        self.assertEqual(self.call('view-find')['viewPending'],'may-have-opened')
        print('Unused reservation revoked via CAS; dispatched result remains uncertain and prevents duplicate creation.')

    def test_read_only_checks_allow_other_feature_writes_during_slow_provider_io(self):
        self.capture()
        original = R.session_of
        for op, extra in [('session-check', {}), ('view-find', {'checkOnly': True})]:
            wrote = False
            def while_reading(*args, **kw):
                nonlocal wrote
                if not wrote:
                    wrote = True
                    # Fail immediately rather than deadlock if a reader still
                    # owns the global writer lock.
                    with (self.app / 'data/workspace-state.lock').open('a') as lock:
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        fcntl.flock(lock, fcntl.LOCK_UN)
                    with F.writer(self.app, CORE) as rows:
                        rows['other'] = {'id':'other','space':'s1','name':op}
                        F.atomic(self.path, rows)
                return original(*args, **kw)
            with mock.patch.object(R, 'session_of', side_effect=while_reading):
                self.call(op, **extra)
            self.assertTrue(wrote)
            self.assertEqual(F.rows(self.app)['other']['name'], op)
        self.assertEqual(self.sent, [])

    def test_read_only_check_rejects_changed_target_without_overwriting_writer(self):
        self.capture()
        original = R.session_of
        for op, extra in [('session-check', {}), ('view-find', {'checkOnly': True})]:
            wrote = False
            def while_reading(*args, **kw):
                nonlocal wrote
                if not wrote:
                    wrote = True
                    with F.writer(self.app, CORE) as rows:
                        rows['f1']['name'] += ' changed'
                        F.atomic(self.path, rows)
                return original(*args, **kw)
            before = self.saved()['name']
            with mock.patch.object(R, 'session_of', side_effect=while_reading), self.assertRaises(F.CatalogError) as error:
                self.call(op, **extra)
            self.assertEqual(error.exception.code, 'view-changed')
            self.assertEqual(self.saved()['name'], before + ' changed')
        self.assertEqual(self.sent, [])
