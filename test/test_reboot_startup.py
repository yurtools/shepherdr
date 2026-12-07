"""Startup recovery: real owner journal + controller CAS, guarded synthetic core facts."""
import home_guard  # noqa: F401
import copy
import json
import os
import struct
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

import test_reboot_admission as fixtures
OWNER = fixtures.OWNER
from herdr_task import admission as A, base, tick, reboot_ui as UI, reboot as B, features as F

# The exact same scheduler reproduction is copied to the accepted base.
try:
    from herdr_task import reboot_startup as S
except ImportError:
    S = None

START = 1796200000000
NOW = START + 120000
OLD = START - 30000
GEN = dict(pid=432, boot='aaaa1111-aaaa-aaaa-aaaa-aaaaaaaaaaaa', ticks=1000)
OLD_GEN = dict(pid=231, boot='bbbb2222-bbbb-bbbb-bbbb-bbbbbbbbbbbb', ticks=300)
FACT = dict(owner=OWNER, generation=GEN, before=START, observedAt=NOW, bootAt=START-10000, ticksPerSecond=100)
OP = 'prepare-before-restart'


class Startup(unittest.TestCase):
    setUp, op, spawn = fixtures.Journal.setUp, fixtures.Journal.op, fixtures.Journal.spawn

    def seed(self, *, released=False, at=OLD, generation=..., claim=None, lanes=None):
        # Legacy schema as in the installed base, including released with
        # automaticPending but no hold or claim.
        with A.transaction(OWNER) as (root, d):
            d.update(epoch=1, hold=None if released else dict(operation=OP, at=at, cancelled=False),
                     last=dict(operation=OP, releasedAt=at) if released else None, claim=claim,
                     lanes=lanes or dict.fromkeys(A.LANES))
            if generation is not ...:
                record = d['last'] if released else d['hold']
                record['generation'] = generation
                if isinstance(generation,dict):
                    record['bootAt'] = FACT['bootAt'] if generation.get('boot')==GEN['boot'] else OLD-10000
            A.write(root, d)
        return A.status(OWNER)

    def facts(self, fact=FACT):
        p = mock.patch.object(base, 'now', return_value=NOW)
        p.start()
        self.addCleanup(p.stop)
        if S:
            p = mock.patch.object(S, 'observe', return_value=fact)
            p.start()
            self.addCleanup(p.stop)

    def test_released_disarmed_scheduler_reproduction(self):
        before = self.seed(released=True)
        self.facts()
        self.assertIsNone(before['hold'])
        self.assertTrue(before['admissionDrained'])
        self.assertEqual(set(before['automaticPending']), set(A.LANES))
        entered = []
        def work(_):
            for lane in A.LANES:
                with A.admitted('fixture-'+lane, lane):
                    entered.append(lane)
        with mock.patch.object(tick, 'managed_tick', side_effect=work), \
                mock.patch.object(tick, 'revive_pass'), mock.patch.object(tick, 'say') as say:
            tick.cmd_tick(SimpleNamespace())
        self.assertEqual(entered, list(A.LANES), 'normal tick deferred instead of entering automatic lanes')
        self.assertFalse(say.called)
        state = A.status(OWNER)
        self.assertEqual(state['automaticPending'], [])
        print('Released / admission drained / seven disarmed lanes -> normal tick entered all seven, no dispatch.')

    def test_hold_recovery_idempotent_and_late_actions_fenced(self):
        old = self.seed(generation=OLD_GEN)
        self.facts()
        out = S.reconcile(OWNER)
        self.assertIsNone(out['hold'])
        self.assertEqual(out['lanes'], dict.fromkeys(A.LANES, NOW))
        self.assertEqual(out['epoch'], old['epoch']+1)
        self.assertEqual(out['startupRecovery']['previousHold'], old['hold'])
        self.assertEqual(S.reconcile(OWNER), out)
        self.assertEqual(json.loads((A.directory()/'journal.json').read_text())['version'], A.SCOPED_JOURNAL_VERSION)
        with self.assertRaises(A.Refused):
            self.op('hold', operation=OP, revision=out['revision'])
        for lane in A.LANES:
            with self.assertRaises(A.Refused):
                self.op('claim', kind='old-intent', lane=lane, born=OLD)
            with self.assertRaises(A.Refused):
                self.op('claim', kind='old-epoch', lane=lane, epoch=old['epoch'])
            token = self.op('claim', kind='new-intent', lane=lane, born=NOW, epoch=out['epoch'])['token']
            self.op('finish', token=token, outcome='settled')

    def test_same_core_cancel_restores_scheduling_without_rearm(self):
        self.facts()
        self.op('hold', operation=OP, revision=0)
        with A.transaction(OWNER) as (root,d):
            # Even a misleading older wall timestamp cannot defeat the
            # generation stamped on this preparation.
            d['hold']['at'] = OLD
            A.write(root,d)
        before = A.status(OWNER)
        self.assertEqual(S.reconcile(OWNER), before)
        self.op('cancel', operation=OP)
        released = self.op('release', operation=OP)
        self.assertIsNone(released['hold'])
        self.assertEqual(released['automaticPending'], [])
        self.assertEqual(released['lanes'], dict.fromkeys(A.LANES, NOW))
        self.assertEqual(S.reconcile(OWNER), released)
        state = self.op('rearm', operation=OP, lane='scheduler')
        self.assertEqual(state, released)
        self.assertEqual(S.reconcile(OWNER), state)

    def test_unknown_newer_corrupt_and_different_owner_fail_closed(self):
        self.facts()
        for at, generation, fact in [
            (START, ..., FACT), (START+1, ..., FACT), (OLD//1000, ..., FACT),
            (OLD*1000, ..., FACT), (OLD, GEN, FACT), (OLD, None, FACT),
            (OLD, dict(pid=123,boot=GEN['boot'],ticks=GEN['ticks']+1), FACT),
            (OLD, ..., None), (OLD, ..., {**FACT,'owner':'different-owner'}),
            (OLD, ..., {**FACT,'before':START//1000}),
            (OLD, ..., {**FACT,'observedAt':NOW-10000}),
            (OLD, ..., {**FACT,'bootAt':NOW}),
            (OLD, ..., {**FACT,'ticksPerSecond':None}),
        ]:
            with self.subTest(at=at,generation=generation,fact=fact):
                before = self.seed(at=at, generation=generation)
                with mock.patch.object(S,'observe',return_value=fact):
                    self.assertEqual(S.reconcile(OWNER), before)
                self.assertEqual(A.status(OWNER),before)

    def test_same_boot_generation_and_clock_anchor(self):
        self.facts()
        earlier = dict(pid=123,boot=GEN['boot'],ticks=100)
        self.seed(at=START-5000,generation=earlier)
        with A.transaction(OWNER) as (root,d):
            d['hold']['bootAt'] = FACT['bootAt']-10000
            A.write(root,d)
        old=A.status(OWNER)
        self.assertEqual(S.reconcile(OWNER),old)
        with A.transaction(OWNER) as (root,d):
            d['hold']['bootAt'] = FACT['bootAt']
            A.write(root,d)
        self.assertEqual(S.reconcile(OWNER)['automaticPending'],[])

    def test_released_after_restart_uses_known_preparation_time(self):
        self.seed(released=True, at=NOW-100, generation=OLD_GEN)
        self.facts()
        with A.transaction(OWNER) as (root,d):
            d['last'].update(preparedAt=OLD,releaseGeneration=GEN,releaseBootAt=FACT['bootAt'])
            d['lanes']['native'] = NOW-50
            A.write(root,d)
        result=S.reconcile(OWNER)
        self.assertEqual(result['automaticPending'],[])
        self.assertEqual(result['lanes']['native'],NOW-50)

    def test_live_lock_and_uncertain_claim_are_independent(self):
        claim=dict(token='one',kind='role-first',lane='first-send',phase='dispatching',at=OLD-100,epoch=0,
                   receipt={'address':'t9'})
        before=self.seed(claim=claim)
        self.facts()
        with A.executing():
            self.assertEqual(S.reconcile(OWNER),before)
        state=S.reconcile(OWNER)
        self.assertIsNone(state['hold'])
        self.assertTrue(state['admissionDrained'])
        self.assertEqual(state['automaticPending'],[])
        self.assertEqual(state['claim'],{**claim,'startupInvalidated':OP})
        for action,fields in [('finish',{'token':'one','outcome':'settled'}),
                              ('first-effect',{'token':'one','phase':'receipted'}),
                              ('resolve',{'token':'one','revision':state['revision'],'inspected':True})]:
            with self.assertRaises(A.Refused):
                self.op(action,**fields)
        self.assertEqual(A.status(OWNER),state)
        token=self.op('claim',kind='unrelated',lane='scheduler',scope='task:other')['token']
        self.op('finish',token=token,outcome='settled')
        self.assertEqual(A.status(OWNER)['claim'],state['claim'])

    def test_old_admitted_claim_refuses_late_native_dispatch_and_finish(self):
        self.seed(claim=dict(token='role-token',kind='role-start',lane='native',phase='admitted',at=OLD-50,epoch=0))
        self.facts()
        state = S.reconcile(OWNER)
        argv=['run','--bg','--json','--no-parent','--label','herdr.role=coordinator','assistant']
        with mock.patch.object(base,'run',side_effect=AssertionError('no stale dispatch')):
            with self.assertRaises(A.Refused):
                self.op('dispatch',token='role-token',argv=argv)
        with self.assertRaises(A.Refused):
            self.op('finish',token='role-token',outcome='settled')
        self.assertEqual(A.status(OWNER),state)
        final=self.op('resolve',token='role-token',revision=state['revision'],inspected=True)
        self.assertIsNone(final['claim'])
        self.assertEqual(final['recent'][-1]['startupInvalidated'],OP)
        self.assertEqual(final['recent'][-1]['outcome'],'inspected')

    def test_current_claim_not_cleared_or_fenced(self):
        self.facts()
        before=self.seed(released=True,claim=dict(token='live',kind='new',lane=None,phase='admitted',at=NOW-50,epoch=1))
        state=S.reconcile(OWNER)
        self.assertEqual(state['claim'],before['claim'])
        self.assertNotIn('startupInvalidated',state['claim'])
        self.assertEqual(state['automaticPending'],[])
        self.op('finish',token='live',outcome='settled')
        self.assertEqual(S.reconcile(OWNER)['automaticPending'],[])

    def test_legacy_released_disarms_upgrade_without_losing_uncertain_delivery(self):
        claim=dict(token='legacy-delivery',kind='role-first',lane='first-send',phase='dispatching',at=OLD-100,epoch=0,
                   receipt={'address':'t9'})
        self.seed(released=True,claim=claim)
        path=A.directory()/'journal.json'
        legacy=json.loads(path.read_text())
        legacy['version']=1
        del legacy['attempts']
        path.write_text(json.dumps(legacy))
        self.facts()
        state=S.reconcile(OWNER)
        self.assertIsNone(state['hold'])
        self.assertEqual(state['automaticPending'],[])
        self.assertEqual(state['claim'],{**claim,'legacyUnscoped':True,'startupInvalidated':OP})
        self.assertEqual(json.loads(path.read_text())['version'],A.SCOPED_JOURNAL_VERSION)
        token=self.op('claim',kind='unrelated-start',scope='task:other')['token']
        self.op('finish',token=token,outcome='settled')
        with self.assertRaises(A.Refused):
            self.op('first-effect',token='legacy-delivery',phase='receipted')

    def test_old_scoped_attempt_fenced_without_invalidating_newer_attempt(self):
        self.seed(generation=OLD_GEN)
        old=dict(token='old-target',kind='role-start',lane='native',phase='admitted',at=OLD-100,epoch=0,
                 scope='terminal:old',launch=True,launchReady=True)
        current={**old,'token':'current-target','at':NOW-50,'epoch':1,'scope':'terminal:current'}
        with A.transaction(OWNER) as (root,d):
            d['attempts']={old['token']:copy.deepcopy(old),current['token']:copy.deepcopy(current)}
            A.write(root,d)
        self.facts()
        state=S.reconcile(OWNER)
        self.assertIsNone(state['hold'])
        self.assertEqual(state['attempts']['old-target'],{**old,'startupInvalidated':OP,'launchReady':False})
        self.assertEqual(state['attempts']['current-target'],current)
        self.assertEqual(state['startupRecovery']['outstandingAttempts'],[dict(token='old-target',phase='admitted')])
        argv=['run','--bg','--json','--no-parent','--label','herdr.role=coordinator','assistant']
        with mock.patch.object(base,'run',side_effect=AssertionError('no stale dispatch')):
            with self.assertRaises(A.Refused):
                self.op('dispatch',token='old-target',argv=argv)
        with self.assertRaises(A.Refused):
            self.op('finish',token='old-target',outcome='settled')
        self.op('finish',token='current-target',outcome='settled')
        token=self.op('claim',kind='unrelated-start',scope='terminal:unrelated')['token']
        self.op('finish',token=token,outcome='settled')
        self.assertIn('old-target',A.status(OWNER)['attempts'])

    def test_released_active_scoped_lanes_retire_old_metadata_without_new_cutoff(self):
        before=self.seed(released=True,generation=OLD_GEN,lanes=dict.fromkeys(A.LANES,0))
        self.facts()
        state=S.reconcile(OWNER)
        self.assertEqual(state['automaticPending'],[])
        self.assertEqual(state['lanes'],before['lanes'])
        self.assertEqual(state['epoch'],before['epoch'])
        self.assertTrue(state['last']['startupRecovered'])
        self.assertEqual(S.reconcile(OWNER),state)

    def test_concurrent_and_late_revision(self):
        self.seed()
        self.facts()
        entered, unblock = threading.Event(), threading.Event()
        main=threading.current_thread()
        def observe(_):
            if threading.current_thread() is not main:
                entered.set()
                self.assertTrue(unblock.wait(3))
            return FACT
        with mock.patch.object(S,'observe',side_effect=observe):
            results=[]
            t=threading.Thread(target=lambda:results.append(S.reconcile(OWNER)))
            t.start()
            self.assertTrue(entered.wait(3))
            with A.executing():
                competing=S.reconcile(OWNER)
                self.assertIsNotNone(competing['hold']) # execution lock was busy
            self.op('cancel',operation=OP) # revision changed while observation in flight
            unblock.set();t.join(3)
            self.assertFalse(t.is_alive())
            self.assertIsNone(results[0]['hold'])
            self.assertTrue(results[0]['last']['cancelled'])
        expected=S.reconcile(OWNER)
        results=[]
        threads=[threading.Thread(target=lambda:results.append(S.reconcile(OWNER))) for _ in range(4)]
        for t in threads:t.start()
        for t in threads:t.join(3)
        self.assertEqual(results,[expected]*4)

    def test_local_controller_cas_preserves_all_remote_state_and_receipts(self):
        self.seed()
        self.facts()
        root=A.directory()
        get={'version':1,'owner':OWNER,'op':'get'}
        def fixture(owners):
            return dict(operation=OP, owners=owners, missing=[],
                        details={o['owner']:dict(admission={'hold':{'operation':OP}},fresh=True) for o in owners},
                        phase='prepared',pending={'op':'stop','owner':OWNER,'target':'target'},
                        plan={'invalidated':False},confirmation={'exact':'old'},plans={})
        for mixed in (False,True):
            with self.subTest(mixed=mixed):
                if mixed:
                    # A fresh scratch controller record, same owner journal
                    # and distinct linked owner's cached receipt.
                    (root/'controller.json').unlink()
                value=fixture([dict(owner=OWNER,machine=None)]+([dict(owner='remote',machine='peer')] if mixed else []))
                remote=copy.deepcopy(value['details'].get('remote'))
                put={**get,'op':'put','revision':0,'value':value}
                UI.store(root,OWNER,put)
                S.reconcile(OWNER)
                r=UI.store(root,OWNER,get,reconcile=True)
                self.assertEqual(r['revision'],2)
                updated=r['value']
                self.assertTrue(updated['plan']['invalidated'])
                self.assertIsNone(updated['confirmation'])
                self.assertFalse(updated['details'][OWNER]['fresh'])
                self.assertIsNone(updated['details'][OWNER]['admission']['hold'])
                self.assertEqual(updated['details'].get('remote'),remote)
                if mixed:
                    self.assertEqual(updated['pending'],value['pending'])
                else:
                    self.assertEqual(updated['phase'],'released')
                    self.assertEqual(updated['previousPending'],value['pending'])
                    self.assertIsNone(updated['pending'])
                with self.assertRaises(A.Refused):
                    UI.store(root,OWNER,{**put,'revision':1},reconcile=True)
                self.assertEqual(UI.store(root,OWNER,get,reconcile=True)['revision'],2)

    def test_controller_reopen_updates_only_the_outstanding_startup_claim(self):
        self.seed(claim=dict(token='one',kind='role-start',lane='native',phase='admitted',at=OLD-50,epoch=0))
        self.facts()
        root=A.directory(); get={'version':1,'owner':OWNER,'op':'get'}
        value=dict(operation=OP,owners=[dict(owner=OWNER,machine=None)],missing=[],
                   details={OWNER:dict(admission=A.status(OWNER),fresh=True)},phase='holding',pending=None,plan=None,plans={})
        UI.store(root,OWNER,{**get,'op':'put','revision':0,'value':value})
        state=S.reconcile(OWNER)
        r=UI.store(root,OWNER,get,reconcile=True)
        self.assertEqual(r['value']['details'][OWNER]['admission']['claim']['token'],'one')
        self.op('resolve',token='one',revision=state['revision'],inspected=True)
        r=UI.store(root,OWNER,get,reconcile=True)
        self.assertIsNone(r['value']['details'][OWNER]['admission']['claim'])
        token=self.op('claim',kind='task-tick',lane='scheduler')['token']
        self.assertEqual(UI.store(root,OWNER,get,reconcile=True)['revision'],r['revision'])
        self.op('finish',token=token,outcome='settled')

    def test_separate_owner_never_adopted(self):
        self.facts()
        before=self.seed()
        with mock.patch.object(F,'owner_id',return_value='other-owner'):
            with self.assertRaises(A.Refused):
                S.reconcile('other-owner')
        self.assertEqual(A.status(OWNER),before)


class Clock(unittest.TestCase):
    def test_verified_socket_pid_uptime_units_and_clock_agreement(self):
        # Fake read-only socket peer, schema, Linux start ticks and clock
        # readings. No subprocess or real RPC. Distinct rejection cases.
        class Core:
            socket=SimpleNamespace(getsockopt=lambda *_:struct.pack('3i',GEN['pid'],os.getuid(),0))
            def call(self,method,params=None):
                methods=sorted(B.READ_METHODS)
                if method=='hello':
                    return dict(version='0.1.23',generation=1,core={'id':OWNER},methods=methods,features=[])
                if method=='rpc.discover':
                    return dict(info={'version':'0.1.23'},methods=[{'name':m} for m in methods])
                if method=='server.status':
                    return dict(core={'id':OWNER},version='0.1.23',pid=GEN['pid'],uptime_ms=uptime)
                raise AssertionError(method)
        # Boot time plus 1000 ticks at 100 Hz = START.
        boot_at=START-10000
        clock=(NOW,NOW-boot_at,boot_at)
        uptime=NOW-START
        with mock.patch.object(F,'owner_id',return_value=OWNER), mock.patch.object(B,'process_start',return_value={'boot':GEN['boot'],'ticks':GEN['ticks']}), mock.patch.object(os,'sysconf',return_value=100):
            with mock.patch.object(S,'clock_sample',return_value=clock):
                observed=S.observe_core(Core(),OWNER)
                self.assertEqual(observed['generation'],GEN)
                self.assertLess(observed['before'],START)
                for uptime in (120,120000000, -1, None):
                    with self.assertRaises(B.Unknown):
                        S.observe_core(Core(),OWNER)
            uptime=NOW-START
            with mock.patch.object(S,'clock_sample',side_effect=[clock,(NOW+500,NOW-boot_at,boot_at)]):
                with self.assertRaises(B.Unknown):
                    S.observe_core(Core(),OWNER)
            with mock.patch.object(S,'clock_sample',return_value=clock), mock.patch.object(Core,'socket',SimpleNamespace(getsockopt=lambda *_:struct.pack('3i',123,os.getuid(),0))):
                with self.assertRaises(B.Unknown):
                    S.observe_core(Core(),OWNER)


class QueueAndSettings(unittest.TestCase):
    # Same real scratch Git and task-list setup as the accepted scheduling
    # tests. begin is the only worker-start edge and remains a local fake.
    run_cmd, add, tick_at, task = fixtures.HeldTasks.run_cmd, fixtures.HeldTasks.add, fixtures.HeldTasks.tick_at, fixtures.HeldTasks.task

    def setUp(self):
        fixtures.HeldTasks.setUp(self)
        p = mock.patch.object(F, 'owner_id', return_value=OWNER)
        p.start(); self.addCleanup(p.stop)

    def test_eligible_queue_and_explicit_limits_and_automation_pause(self):
        from pathlib import Path
        from herdr_task import automations
        self.add("Dependency")
        self.add("Eligible task")
        self.add("Second queued task")
        settings = Path(self.tmp, "settings.json")
        settings.write_text('{"everywhere":{"tasks":{"max_running":1},"automations":{"enabled":false}}}')
        before = settings.read_bytes()
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            s.find(1)['state'] = 'done'
            for n in (2,3):
                t=s.find(n)
                t.update(state='queued',queued_at=OLD+n,queue={'space':'sp1','argv':['claude']},after=[1])
            s.data['automations'] = [
                dict(id=1,title='Paused',space='sp1',every=automations.parse_every('every day at 09:00'),
                     next_run=OLD,paused=True,runs=[]),
                dict(id=2,title='Disabled by setting',space='sp1',every=automations.parse_every('every day at 09:00'),
                     next_run=OLD,paused=False,runs=[])]
            s.dirty=True
        with A.transaction(OWNER) as (root,d):
            d.update(epoch=1,last=dict(operation=OP,releasedAt=OLD),lanes=dict.fromkeys(A.LANES))
            A.write(root,d)
        with mock.patch.object(S,'observe',return_value=FACT), mock.patch.object(base,'now',return_value=NOW):
            with mock.patch.object(tick,'machine_hold',return_value='user pause'):
                self.assertEqual(self.tick_at(NOW),[])
                self.assertEqual(self.task(2)['state'],'queued')
            # Resource-paused observation does not reserve admission merely to
            # poll. The first eligible managed start reconciles the new core.
            self.assertEqual(set(A.status(OWNER)['automaticPending']),set(A.LANES))
            self.assertEqual(len(self.tick_at(NOW)),1)
            self.assertEqual(A.status(OWNER)['automaticPending'],[])
            self.assertEqual(self.task(3)['state'],'queued')
            # New cutoff is an event baseline, not an opportunity to replay
            # a missed time-based automation. Paused/disabled stay unchanged.
            with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
                report={'fired':[]}
                automations.automations_pass(s,{},report)
                self.assertFalse(report['fired'])
                self.assertTrue(s.data['automations'][0]['paused'])
                self.assertEqual(s.data['automations'][0]['next_run'],OLD)
                self.assertFalse(s.data['automations'][1]['paused'])
                self.assertEqual(s.data['automations'][1]['reboot_missed'][-1]['count'],1)
            self.assertEqual(settings.read_bytes(),before)
            self.assertEqual(len(self.started),1)


import test_reboot_control as control_fixtures


class ExactTargets(unittest.TestCase):
    # Reuse the guarded accepted fixture setup; don't rerun its inherited
    # tests or launch/stop real agents. StopFake records only fake effects.
    C = control_fixtures.Control
    patch, agent, feature, worker = C.patch, C.agent, C.feature, C.worker

    def setUp(self):
        self.C.setUp(self)
        self.patch(B, 'process_start', lambda p: self.starts.get(p, {'boot': OLD_GEN['boot'], 'ticks': p + 20}) if B.positive(p) else None)
    hold, call, freeze, confirm, stop, rows = C.hold, C.call, C.freeze, C.confirm, C.stop, C.rows

    def old_preparation(self):
        with A.transaction(control_fixtures.CORE) as (root,d):
            d['hold'].update(at=OLD-1000,generation=OLD_GEN,bootAt=OLD-10000)
            A.write(root,d)

    def recover(self):
        with mock.patch.object(S,'observe',return_value={**FACT,'owner':control_fixtures.CORE}), mock.patch.object(base,'now',return_value=NOW):
            return S.reconcile(control_fixtures.CORE)

    def test_prepared_worker_and_exact_saved_session_remain_pinned(self):
        c=control_fixtures
        self.old_preparation()
        _,task=self.worker()
        task.update(state='ready',worktree=self.cwd,auto_merge=True,progress={'done':72})
        d=json.loads(self.task_path.read_text());d['tasks']=[task];self.task_path.write_text(json.dumps(d))
        self.feature()
        with mock.patch.object(base,'now',return_value=OLD):
            p=self.freeze();self.confirm()
            for t in p['targets']:
                self.stop(t['identity'])
        before={f:f.read_bytes() for f in (self.task_path,self.feature_path,self.log)}
        history=self.call('status')['plan']
        report=self.recover()
        self.assertIsNone(report['hold'])
        self.assertEqual(report['automaticPending'],[])
        after=self.call('status')['plan']
        self.assertEqual(after['targets'],history['targets'])
        self.assertEqual(after['confirmation'],history['confirmation'])
        self.assertTrue(after['drift'])
        self.assertTrue(A.pinned_task('project#1',task))
        self.assertTrue(A.prepared_worker('project#1',task['agents'][-1]))
        for target in after['targets']:
            self.assertTrue(A.prepared_terminal({'address':target['info']['address'],'created_ms':target['info']['observation']['createdMs']}))
        self.assertEqual({f:f.read_bytes() for f in before},before)
        self.assertFalse(self.core.launches)
        self.assertEqual(len(self.core.stops),len(p['targets']))

    def test_legacy_release_after_new_core_uses_frozen_old_generation(self):
        self.old_preparation()
        with mock.patch.object(base,'now',return_value=OLD):
            p=self.freeze(mode=control_fixtures.C.YELLOW)
        old_generation={**p['owner']['process']['start'],'pid':p['owner']['process']['pid']}
        # A same-generation app restart must not erase the hold even when
        # the wall timestamp is misleadingly older.
        with mock.patch.object(S,'observe',return_value={**FACT,'owner':control_fixtures.CORE,'generation':old_generation}), mock.patch.object(base,'now',return_value=NOW):
            self.assertIsNotNone(S.reconcile(control_fixtures.CORE)['hold'])
        with A.transaction(control_fixtures.CORE) as (root,d):
            # Old helper discarded the hold's original timestamp on
            # release; the verified frozen plan still bounds that hold.
            d['hold']=None
            d['last']=dict(operation=self.op,releasedAt=NOW-500)
            A.write(root,d)
        self.assertEqual(self.recover()['automaticPending'],[])
        self.assertTrue(self.call('status')['plan']['drift'])

    def test_unresolved_stop_keeps_exact_claim_and_receipt_after_release(self):
        self.old_preparation()
        def lost(_):
            raise OSError('fake lost stop response')
        self.core.effect=lost
        with mock.patch.object(base,'now',return_value=OLD):
            self.freeze();self.confirm();self.stop()
        old=A.status(control_fixtures.CORE)['claim']
        state=self.recover()
        self.assertIsNone(state['hold'])
        self.assertTrue(state['admissionDrained'])
        self.assertFalse(state['ready'])
        self.assertEqual(state['claim']['token'],old['token'])
        self.assertEqual(state['claim']['kind'],'reboot-stop')
        self.assertEqual(state['claim']['startupInvalidated'],self.op)
        self.assertEqual(state['startupRecovery']['outstandingClaim']['token'],old['token'])
        self.assertEqual(self.rows(self.call('status'))['t1']['state'],'unknown')
        with self.assertRaises(A.Refused):
            self.stop()
        self.assertEqual(self.core.stops,['t1'])
        final=self.call('abandon',target=self.target,inspected=True)
        self.assertIsNone(final['claim'])
        self.assertEqual(self.rows(final)['t1']['state'],'unknown')
        self.assertFalse(self.core.launches)
