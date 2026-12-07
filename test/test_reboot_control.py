"""Isolated owner journal and fake core; never dispatch to a real terminal."""
import home_guard  # noqa: F401
import copy
import json
import unittest
from types import SimpleNamespace
from unittest import mock

import test_reboot_inventory as fixtures
from test_reboot_inventory import FakeCore, CORE
from herdr_task import admission as A, reboot as B, reboot_control as C, revive as R, reboot_resume as RR, features as F, feature_session as S, feature_launch as L, launch as W, store, base, commands, tick, takeover

WRITER, ATOMIC = F.writer, F.atomic


class StopFake(FakeCore):
    def __init__(self, test):
        super().__init__(test)
        self.hello['methods']=[*self.hello['methods'],'terminal.run','terminal.label']
        self.schema['methods'] += [{'name':'terminal.run'},{'name':'terminal.label'}]
        next(m for m in self.schema['methods'] if m['name'] == 'terminal.kill')['params'] = [{'name':'terminal'}, {'name':'caller'}]
        self.stops = []
        self.effect = self.finish
        self.launches = []
        self.resume_effect = lambda addr: {'address':addr}

    def finish(self, address):
        k = self.test.terms[address]
        for pid in (k['pid'], k['foreground']['pid']):
            self.test.exited.add(pid)
        k.update(state='finished', foreground=None, pid=None, reason='killed', signal=1, exit_code=None)
        return {'killed': True}

    def stop(self, address):
        # Assert the durable claim BEFORE the supported fake call.
        self.test.assertEqual(A.status(CORE)['claim']['kind'], 'reboot-stop')
        self.test.assertEqual(A.status(CORE)['claim']['phase'], 'dispatching')
        self.stops.append(address)
        return self.effect(address)

    def launch(self,args):
        self.test.assertEqual(A.status(CORE)['claim']['kind'], 'reboot-resume')
        self.test.assertEqual(args[:4],['hc','run','--bg','--json'])
        self.launches.append(args)
        end = args.index('--')
        labels = dict(args[i+1].split('=',1) for i,a in enumerate(args[:end]) if a=='--label')
        with A.transaction(CORE) as (_,d):
            claim = d['claim']
            target = d['rebootPlans'][claim['plan']]['targets'][claim['token']]
        self.test.assertEqual(labels[RR.MARK],target['identity'])
        saved=target['proof']['record']; argv=args[end+1:]
        self.test.assertIn(saved['session'],argv)
        self.test.assertIn('resume',argv)
        self.test.assertIn('CODEX_HOME='+str(self.test.home),argv)
        self.test.assertNotIn('first words',argv)
        self.test.assertNotIn('Carry on',argv)
        addr='t'+str(10+len(self.launches));pid=1000+len(self.launches)*10
        self.test.sessions[pid+1]=saved['session'],saved['log']
        self.test.terms[addr]=dict(address=addr,state='live',created_ms=pid-5,pid=pid,cwd=saved['cwd'],argv=argv,keep=True,
                                    foreground=dict(pid=pid+1,name='codex',cwd=saved['cwd'],argv=['codex','--no-daemon']),
                                    status=dict(app='codex',state='idle'),labels=labels,
                                    parent=args[args.index('--parent')+1] if '--parent' in args[:end] else None,die_with_parent=False)
        return self.resume_effect(addr)


class Control(unittest.TestCase):
    patch, agent, feature, worker = fixtures.Inventory.patch, fixtures.Inventory.agent, fixtures.Inventory.feature, fixtures.Inventory.worker

    def setUp(self):
        fixtures.Inventory.setUp(self)
        self.core = StopFake(self)
        self.exited = set()
        self.patch(C, 'absent_process', lambda pid, start: pid in self.exited)
        self.op = 'prepare-one'
        self.plan = 'plan-one'
        self.hold()

    def hold(self):
        A.control('hold', self.op, CORE, revision=A.status(CORE)['revision'])

    def call(self, op, **fields):
        return C.owner_call(self.core, CORE, self.app, dict(version=1, owner=CORE, op=op,
                                                            operation=self.op, plan=self.plan, **fields))

    def freeze(self, mode=C.RED):
        p = self.call('freeze', mode=mode)['plan']
        self.target = next(x['identity'] for x in p['targets'] if x['info']['address'] == 't1')
        self.confirmation = dict(operation=self.op, count=len(p['targets']), risk=C.RISK,
                                 scope=[dict(owner=CORE, plan=self.plan, targets=[x['identity'] for x in p['targets']])])
        return p

    def confirm(self):
        return self.call('confirm', confirmation=self.confirmation)

    def stop(self, target=None):
        return self.call('stop', target=target or self.target, confirmation=self.confirmation)

    def rows(self, r):
        return {x['info']['address']: x for x in r['plan']['targets']}

    def test_private_restart_blocks_freeze_and_readiness_but_not_hold_release(self):
        pending = [dict(operation='a'*12, old='t1', phase='launching')]
        with mock.patch.object(A, 'pending_restarts', return_value=pending):
            state = A.status(CORE)
            self.assertTrue(state['admissionDrained'])
            self.assertEqual(state['pendingRestarts'], pending)
            with self.assertRaisesRegex(A.Refused, 'Restart recovery'):
                self.freeze()
            # Recovery requires the hold released; private provider uncertainty
            # is a reboot blocker, not authority to keep that hold forever.
            self.assertIsNone(state['cleanup']['blocked'])
            A.control('release', self.op, CORE)
        self.op = "prepare-after-release"
        self.hold()
        self.freeze(); self.confirm()
        with mock.patch.object(A, 'pending_restarts', return_value=pending):
            with self.assertRaisesRegex(A.Refused, 'Restart recovery'):
                self.stop()
            self.assertEqual(self.core.stops, [])
            out = self.call('status')
            self.assertEqual(out['pendingRestarts'], pending)
            self.assertFalse(out['ready'])

    def test_unavailable_restart_receipt_never_means_reboot_drained(self):
        with mock.patch('herdr_task.role_restarts.pending', side_effect=ValueError('malformed')):
            state = A.status(CORE)
            self.assertIn('receipts are unavailable', state['restartRecoveryError'])
            self.assertFalse(state['ready'])
            self.assertTrue(state['admissionDrained'])

    def test_cancel_restores_scheduling_without_erasing_unknown_stop(self):
        self.freeze(); self.confirm()
        def lost(_address):
            raise B.Unknown('Lost receipt')
        self.core.effect = lost
        self.stop()
        status = A.status(CORE)
        claim = status['claim']
        self.assertIsNone(status['cleanup']['blocked'])
        released = A.control('cancel', self.op, CORE)
        self.assertIsNone(released['hold'])
        self.assertEqual(released['automaticPending'], [])
        self.assertEqual(released['claim'], claim)
        self.assertFalse(self.call('status')['ready'])
        self.call('abandon', target=self.target, inspected=True)
        self.assertIsNone(A.status(CORE)['claim'])
        self.assertEqual(self.rows(self.call('status'))['t1']['state'], 'unknown')
        self.assertEqual(self.core.stops, ['t1'])
        self.assertEqual(self.core.launches, [])

    def test_full_identity_confirmation_exact_capability_unchanged(self):
        self.feature()
        self.worker()
        p = self.freeze()
        self.assertTrue(p['capability']['available'])
        self.assertFalse(p['capability']['atomic'])
        self.assertEqual(next(t for t in p['targets'] if t['info']['role']=='worker')['agentStatus'],'blocked')
        wrong = copy.deepcopy(self.confirmation)
        wrong['scope'][0]['targets'][0] = '0'*64
        with self.assertRaises(A.Refused):
            self.call('confirm', confirmation=wrong)
        with self.assertRaises(A.Refused):
            self.stop()
        self.confirmation['scope'].append(dict(owner='offline-owner', plan=None, targets=None))
        self.confirm()
        before = {p:p.read_bytes() for p in (self.feature_path,self.task_path,self.log)}
        for t in p['targets']:
            r = self.stop(t['identity'])
            self.assertEqual(self.rows(r)[t['info']['address']]['state'], 'verified-stopped')
            self.assertFalse(r['ready'])  # no fresh inventory yet
        r = self.call('reconcile')
        self.assertTrue(r['ready'])  # owner-local ONLY; offline peer still unknown
        self.assertFalse(r['exactCapability']['available'])
        self.assertFalse(r['checkpointCapability'])
        self.stop()  # idempotent
        self.assertEqual(set(self.core.stops), {'t1','t2','t3'})
        self.assertEqual(len(self.core.stops), 3)
        self.assertEqual(before, {p:p.read_bytes() for p in before})
        self.assertNotIn(str(self.home), json.dumps(r))
        self.assertNotIn(str(self.log), json.dumps(A.status(CORE)))
        self.assertEqual(A.status(CORE)['version'],1)
        disk=json.loads((A.directory()/'journal.json').read_text())
        self.assertEqual(disk['version'],A.SCOPED_JOURNAL_VERSION)
        with self.assertRaisesRegex(A.Refused, 'preparing'):
            A.acquire('worker', owner=CORE, launch=True)
        print('Fake stop: three confirmed identities only, blocked Worker included by explicit red, durable files unchanged; owner ready only after finished/process evidence.')

    def test_changed_instance_or_owner_before_dispatch_refuses_and_requires_new_plan(self):
        self.freeze(); self.confirm()
        self.k['created_ms'] += 1
        r = self.stop()
        self.assertEqual(self.rows(r)['t1']['dispatch'], 'not-dispatched')
        self.assertTrue(r['plan']['drift'])
        self.assertFalse(self.core.stops)
        with self.assertRaises(A.Refused):
            self.stop()
        self.k['created_ms'] -= 1
        self.plan = 'plan-two'
        self.freeze(); self.confirm()
        self.starts[99] = {'boot':'new-boot','ticks':42}
        r = self.stop()
        self.assertTrue(r['plan']['drift'])
        self.assertFalse(self.core.stops)

    def test_final_check_child_arrival_and_retained_shell(self):
        self.freeze(); self.confirm()
        original = C.final_check
        def late(core,p,t,root):
            child,_ = self.agent('t9','helper',900)
            child.update(parent='t1',die_with_parent=True)
            return original(core,p,t,root)
        with mock.patch.object(C,'final_check',side_effect=late):
            self.assertEqual(self.rows(self.stop())['t1']['state'],'failed')
        self.assertFalse(self.core.stops)
        del self.terms['t9']
        self.plan = 'plan-shell'; self.freeze(); self.confirm()
        def shell(core,p,t,root):
            self.k['foreground']['name'] = 'bash'
            return original(core,p,t,root)
        with mock.patch.object(C,'final_check',side_effect=shell):
            self.assertEqual(self.rows(self.stop())['t1']['state'],'failed')
        self.assertFalse(self.core.stops)
        print('Late dependent child/retained shell interleavings refused before fake stop.')

    def test_final_population_late_child_and_replacement(self):
        self.freeze();self.confirm();original=C.final_check
        def during(core,p,t,root):
            def changed(method,params):
                if method=='doc.get' and 't9' not in self.terms:
                    child,_=self.agent('t9','helper',900);child.update(parent='t1',die_with_parent=True)
            core.hook=changed
            return original(core,p,t,root)
        with mock.patch.object(C,'final_check',side_effect=during):
            r=self.stop()
        self.assertEqual(self.rows(r)['t1']['dispatch'],'not-dispatched')
        self.assertFalse(self.core.stops)
        self.core.hook=lambda *_:None;del self.terms['t9']
        self.plan='plan-pid';self.freeze();self.confirm()
        def late(core,p,t,root):
            self.starts[101]={'boot':'boot-fixture','ticks':999}
            return original(core,p,t,root)
        with mock.patch.object(C,'final_check',side_effect=late):
            self.assertEqual(self.rows(self.stop())['t1']['state'],'failed')
        self.assertFalse(self.core.stops)

    def test_partial_stop_retains_verified_result_and_blocks_remaining(self):
        self.feature();self.worker();p=self.freeze();self.confirm()
        self.stop(self.target)
        worker=self.terms['t3'];worker['foreground']['name']='bash'
        t2=next(t for t in p['targets'] if t['info']['address']=='t2')
        r=self.stop(t2['identity'])
        self.assertEqual(self.rows(r)['t1']['state'],'verified-stopped')
        self.assertEqual(self.rows(r)['t2']['dispatch'],'not-dispatched')
        self.assertTrue(r['plan']['drift'])
        self.assertEqual(self.core.stops,['t1'])
        with self.assertRaisesRegex(A.Refused,'reconfirm'):
            self.stop(next(t['identity'] for t in p['targets'] if t['info']['address']=='t3'))
        self.assertFalse(r['ready'])

    def test_crash_leaves_durable_dispatch_before_receipt_and_no_replay(self):
        self.freeze();self.confirm()
        def crash(addr):
            self.core.finish(addr)
            raise SystemExit(42)
        self.core.effect=crash
        with self.assertRaises(SystemExit):self.stop()
        self.assertEqual(A.status(CORE)['claim']['phase'],'dispatching')
        self.assertEqual(self.rows(self.call('status'))['t1']['state'],'exiting')
        self.stop();self.assertEqual(self.core.stops,['t1'])
        r=self.call('reconcile')
        self.assertEqual(self.rows(r)['t1']['state'],'verified-stopped')
        self.assertIsNone(r['claim'])

    def test_finished_receipt_without_process_exit_is_not_verified(self):
        self.freeze();self.confirm()
        def false_exit(addr):
            out=self.core.finish(addr);self.exited.clear();return out
        self.core.effect=false_exit
        r=self.stop()
        self.assertEqual(self.rows(r)['t1']['state'],'unknown')
        self.assertFalse(self.call('reconcile')['ready'])
        self.assertEqual(self.core.stops,['t1'])

    def test_only_supported_bare_terminal_stop_adapter(self):
        core=C.StopCore.__new__(C.StopCore)
        core._request=mock.Mock(return_value={'killed':True})
        core.stop('t123')
        core._request.assert_called_once_with('terminal.kill',{'terminal':'t123'})
        for address in ('peer/t123','the-agent','',None):
            with self.assertRaises(A.Refused):core.stop(address)
        self.assertEqual(core._request.call_count,1)
        with self.assertRaises(ValueError):core.call('terminal.kill',{'terminal':'t123'})

    def test_receipt_not_exit_and_lost_receipt_reconcile_without_replay(self):
        self.freeze(); self.confirm()
        self.core.effect = lambda addr: {'killed': True}
        r = self.stop()
        self.assertEqual(self.rows(r)['t1']['state'], 'unknown')
        self.assertEqual(self.core.stops, ['t1'])
        self.stop()
        self.assertEqual(self.core.stops, ['t1'])
        released = A.control('release',self.op,CORE)
        self.assertIsNone(released['hold'])
        self.assertIsNotNone(released['claim'])
        self.assertEqual(released['automaticPending'], [])
        with self.assertRaises(A.Refused):
            A.owner_call(dict(version=1,owner=CORE,op='resolve',token=self.target,revision=A.status(CORE)['revision'],inspected=True),CORE)
        self.core.finish('t1')
        r = self.call('reconcile')
        self.assertEqual(self.rows(r)['t1']['state'],'verified-stopped')
        self.assertIsNone(r['claim'])
        self.assertEqual(self.core.stops, ['t1'])
        A.control('cancel',self.op,CORE)
        A.control('release',self.op,CORE)
        self.assertEqual(A.status(CORE)['automaticPending'],[])
        self.assertFalse(self.call('status')['ready'])

    def test_lost_receipt_with_finished_record_before_disconnect(self):
        self.freeze(); self.confirm()
        def lost(addr):
            self.core.finish(addr)
            raise OSError('lost receipt')
        self.core.effect = lost
        self.assertEqual(self.rows(self.stop())['t1']['state'],'unknown')
        self.assertEqual(self.rows(self.call('reconcile'))['t1']['state'],'verified-stopped')
        self.assertEqual(self.core.stops,['t1'])

    def test_restart_missing_finished_and_unknown_release_no_replay(self):
        self.freeze(); self.confirm()
        self.core.effect = lambda _: (_ for _ in ()).throw(OSError('lost'))
        self.stop()
        self.starts[99] = {'boot':'changed','ticks':100}
        self.core.finish('t1')
        r = self.call('reconcile')
        self.assertEqual(self.rows(r)['t1']['state'],'unknown')
        self.assertFalse(r['ready'])
        A.control('cancel',self.op,CORE)
        self.call('abandon',target=self.target,inspected=True)
        A.control('release',self.op,CORE)
        self.assertEqual(self.core.stops,['t1'])
        self.assertFalse(self.call('status')['ready'])

    def test_manual_checkpoint_ack_is_not_ready_or_stop(self):
        self.freeze(C.YELLOW)
        for stage in ('checkpointing','acknowledged','exiting'):
            r = self.call('checkpoint',target=self.target,stage=stage)
            self.assertEqual(self.rows(r)['t1']['state'],stage)
            self.assertFalse(r['ready'])
        self.assertFalse(self.core.stops)
        self.assertFalse(self.sent)
        self.core.finish('t1')
        r = self.call('reconcile')
        self.assertEqual(self.rows(r)['t1']['state'],'verified-stopped')
        self.assertTrue(r['ready'])
        self.assertEqual(self.rows(r)['t1']['checkpoint']['source'],'manual-report')

    def test_incompatible_schema_and_uncertain_target(self):
        self.core.schema['methods'] = [m for m in self.core.schema['methods'] if m['name'] != 'terminal.kill']
        with self.assertRaises(A.Refused):
            self.freeze()
        child,_ = self.agent('t9','helper',900)
        child.update(parent='t1',die_with_parent=True)
        r = self.call('freeze',mode=C.YELLOW)
        self.assertEqual(r['plan']['targets'],[])
        self.assertEqual(r['plan']['counts']['uncertain'],1)
        self.assertFalse(r['ready'])

    def enable_saved_resume(self):
        self.patch(F,'writer',WRITER)
        self.patch(F,'atomic',ATOMIC)
        def save(k,rec):
            self.terms[k['address']]['labels'][R.LABEL]=json.dumps(rec)
            return True
        self.patch(R,'write_record',save)
        self.patch(W,'low_priority',lambda argv,name:argv)

    def test_deliberate_exact_successors_after_synthetic_reboot(self):
        self.enable_saved_resume()
        _,feature=self.feature()
        _,task=self.worker(feature)
        task['progress']={'text':'keep this','done':42}
        d=json.loads(self.task_path.read_text());d['tasks']=[task];self.task_path.write_text(json.dumps(d))
        p=self.freeze();self.confirm()
        targets={t['info']['role']:t for t in p['targets']}
        for t in p['targets']:
            self.stop(t['identity'])
        r=self.call('reconcile');self.assertTrue(r['ready'])
        with self.assertRaises(A.Refused):
            self.call('resume',target=targets['assistant']['identity'])
        A.control('release',self.op,CORE)
        self.starts[99]={'boot':'next-boot','ticks':999}
        self.assertFalse(self.core.launches)
        with self.assertRaisesRegex(A.Refused,'owning Assistant'):
            self.call('resume',target=targets['worker']['identity'])
        for role in ('assistant','feature','worker'):
            t=targets[role]
            r=self.call('resume',target=t['identity'])
            actual=self.rows(r)[t['info']['address']]['resume']
            self.assertEqual(actual['state'],'verified',r)
            self.call('resume',target=t['identity'])  # no duplicate launch
        self.assertEqual(len(self.core.launches),3)
        current=json.loads(self.feature_path.read_text())['f1']
        self.assertEqual(current['launch']['receipt'],feature['launch']['receipt'])
        self.assertEqual(current['session'],feature['session'])
        self.assertEqual(len(current['rebootSuccessors']),1)
        with mock.patch.object(L,'owner_space',return_value={'tabs':[{'id':'old','root':{'id':'old-pane','content':{'terminal':'t2'}}},{'id':'new','root':{'id':'new-pane','content':{'terminal':current['terminal']}}}]}):
            self.assertEqual(L.view_candidates(current,CORE),[{'tab':'new','pane':'new-pane','view':'terminal'}])
        old=copy.deepcopy(self.terms['t2']);old['state']='live'
        with self.assertRaises(F.CatalogError):S.validate_owned(CORE,current,current['launch']['request'],[old,self.terms[current['terminal']]])
        workers=json.loads(self.task_path.read_text())['tasks'][0]
        self.assertEqual(workers['agents'][0],task['agents'][0])
        self.assertEqual(workers['agents'][1]['session'],task['agents'][0]['session'])
        self.assertEqual(workers['agents'][1]['parent'],current['terminal'])
        self.assertEqual({k:v for k,v in workers.items() if k!='agents'},{k:v for k,v in task.items() if k!='agents'})
        self.assertEqual(A.status(CORE)['automaticPending'],[])
        self.assertEqual(len(self.core.stops),3)
        self.assertEqual(self.sent,[])
        print('Synthetic reboot: explicit Assistant, Feature and Worker same-session successors; original Feature receipt and task/progress retained; no replay.')

    def test_resume_lost_receipt_and_wrong_session_never_replay(self):
        self.enable_saved_resume()
        self.freeze();self.confirm();self.stop();A.control('release',self.op,CORE)
        def lost(addr):
            self.sessions[self.terms[addr]['foreground']['pid']]=('wrong-session',str(self.log))
            raise OSError('lost launch response')
        self.core.resume_effect=lost
        r=self.call('resume',target=self.target)
        self.assertEqual(self.rows(r)['t1']['resume']['state'],'unknown')
        self.assertEqual(len(self.core.launches),1)
        self.call('resume',target=self.target)
        self.assertEqual(len(self.core.launches),1)
        addr=next(a for a in self.terms if a!='t1')
        self.sessions[self.terms[addr]['foreground']['pid']]=(self.k['labels'] and json.loads(self.k['labels'][R.LABEL])['session'],str(self.log))
        r=self.call('resume-reconcile',target=self.target)
        self.assertEqual(self.rows(r)['t1']['resume']['state'],'verified')
        self.assertEqual(len(self.core.launches),1)

    def test_resume_missing_saved_session_and_duplicate_unmanaged_session_refuse(self):
        self.enable_saved_resume()
        self.freeze();self.confirm();self.stop();A.control('release',self.op,CORE)
        original=self.log.read_bytes();self.log.unlink()
        with self.assertRaises(base.Fail):self.call('resume',target=self.target)
        self.log.write_bytes(original)
        k=copy.deepcopy(self.k);k.update(address='t7',state='live',created_ms=700,pid=701,labels={},
                          foreground={'name':'codex','pid':702,'cwd':self.cwd},status={'app':'codex','state':'idle'})
        self.terms['t7']=k
        self.sessions[702]=(json.loads(self.k['labels'][R.LABEL])['session'],str(self.log))
        with self.assertRaisesRegex(A.Refused,'another copy'):
            self.call('resume',target=self.target)
        self.assertFalse(self.core.launches)

    def test_standard_fresh_start_and_backup_cannot_replay_prepared_work(self):
        k,task=self.worker()
        self.freeze();self.confirm()
        p=self.call('status')['plan']
        worker=next(t for t in p['targets'] if t['info']['role']=='worker')
        self.stop(worker['identity']);self.stop(self.target)
        A.control('release',self.op,CORE);A.control('rearm',self.op,CORE,lane='recovery')
        s=SimpleNamespace(key=lambda _: 'project#1')
        before=self.task_path.read_bytes()
        with mock.patch.object(commands,'parent_for',side_effect=AssertionError('no launch planning')),mock.patch.object(W,'hc_json',side_effect=AssertionError('no hc')):
            with self.assertRaisesRegex(base.Fail,'no fresh fallback'):
                commands.begin(s,task,['codex'],'s1')
            with self.assertRaisesRegex(base.Fail,'no fresh fallback'):
                W.launch(s,task,['codex'],'s1')
            with mock.patch.object(tick,'provider_cut',side_effect=AssertionError('no provider replay')):
                self.assertTrue(tick.retry_one({'over':True},k,self.log,{})['deferred'])
            self.assertTrue(takeover.takeover(s,task,k,{'over':True},self.log,{})['deferred'])
        self.assertEqual(self.task_path.read_bytes(),before)
        token=A.owner_call(dict(version=1,owner=CORE,op='claim',kind='role-start'),CORE)['token']
        argv=['run','--bg','--json','--no-parent','--label','herdr.role=coordinator','--label','herdr.coordinator.space=s1','assistant']
        with mock.patch.object(base,'run',side_effect=AssertionError('no fresh Assistant')):
            with self.assertRaisesRegex(A.Refused,'no fresh fallback'):
                A.owner_call(dict(version=1,owner=CORE,op='dispatch',token=token,argv=argv),CORE)
        self.assertIsNone(A.status(CORE)['claim'])  # known not dispatched
        token=A.owner_call(dict(version=1,owner=CORE,op='claim',kind='role-start'),CORE)['token']
        other=[a.replace('space=s1','space=s2') for a in argv]
        with mock.patch.object(base,'run',return_value=SimpleNamespace(returncode=0,stdout='{"address":"t88"}',stderr='')) as launch:
            A.owner_call(dict(version=1,owner=CORE,op='dispatch',token=token,argv=other),CORE)
            launch.assert_called_once_with(['hc',*other])
        A.owner_call(dict(version=1,owner=CORE,op='finish',token=token,outcome='settled'),CORE)
        self.assertFalse(self.core.launches)

    def test_prepared_task_keeps_progress_and_worktree_from_automatic_finish(self):
        _,task=self.worker();task.update(state='ready',worktree=self.cwd,auto_merge=True,progress={'done':72})
        d=json.loads(self.task_path.read_text());d['tasks']=[task];self.task_path.write_text(json.dumps(d))
        p=self.freeze();self.confirm()
        worker=next(t for t in p['targets'] if t['info']['role']=='worker')
        self.stop(worker['identity']);A.control('release',self.op,CORE);A.control('rearm',self.op,CORE,lane='scheduler')
        s=SimpleNamespace(key=lambda _:'project#1',data={'tasks':[task]},dirty=False)
        before=copy.deepcopy(task)
        with mock.patch.object(tick,'back_pass',side_effect=AssertionError('no ready mutation')),mock.patch.object(tick,'facts',side_effect=AssertionError('no automatic finish')),mock.patch.object(tick,'merge_now',side_effect=AssertionError('no automatic merge')):
            tick.tick_store(s,{'started':[],'done':[],'attention':[]})
        self.assertEqual(task,before);self.assertFalse(s.dirty)
        self.assertTrue(A.pinned_task('project#1',task))
        task['accepted_at']=base.now()+1000  # a separate, later deliberate decision
        self.assertFalse(A.pinned_task('project#1',task))

    def test_uncertain_retained_shell_is_never_recovered_after_rearm(self):
        self.freeze();self.confirm()
        def retained(addr):
            self.k.update(foreground={'name':'bash','pid':500,'cwd':self.cwd},pid=500,argv=['/bin/bash'])
            return {'killed':True}
        self.core.effect=retained
        self.assertEqual(self.rows(self.stop())['t1']['state'],'unknown')
        A.control('cancel',self.op,CORE);self.call('abandon',target=self.target,inspected=True);A.control('release',self.op,CORE)
        A.control('rearm',self.op,CORE,lane='recovery')
        R.restore_back([(self.k,R.read_record(self.k))],set(),{})
        self.assertFalse(self.sent)
        with self.assertRaisesRegex(A.Refused,'no fresh fallback'):
            A.owner_call(dict(version=1,owner=CORE,op='claim',kind='lost-session',lane='recovery',terminal='t1',created=self.k['created_ms']),CORE)
        self.assertFalse(self.core.launches)


if __name__ == '__main__':
    unittest.main()
