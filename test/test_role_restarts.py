"""Guarded owner receipts and fictional core effects; never touches live agents."""
import home_guard  # noqa: F401
import copy
import json
import os
import subprocess
import sys
import unittest
from unittest import mock

import test_reboot_inventory as fixtures
from test_reboot_inventory import CORE, FakeCore
from herdr_task import admission as A, features as F, reboot as B, reboot_control as C
from herdr_task import revive as R, role_restarts as RR
from herdr_task import settings as S

ATOMIC, WRITER, WRITE_RECORD = F.atomic, F.writer, R.write_record


def restart_claim():
    return next((c for c in A.status(CORE)['attempts'].values() if c['kind'] == 'role-restart'), None)


class RestartCore(FakeCore):
    def __init__(self, test):
        super().__init__(test)
        self.hello['methods'] += ['terminal.run', 'terminal.label']
        self.schema['methods'] += [{'name':'terminal.run'}, {'name':'terminal.label'}]
        next(m for m in self.schema['methods'] if m['name'] == 'terminal.kill')['params'] = [{'name':'terminal'}, {'name':'caller'}]
        self.stops, self.launches = [], []
        self.stop_effect, self.launch_effect = self.finish, lambda addr: {'address':addr}

    def finish(self, address):
        k = self.test.terms[address]
        self.test.exited.update((k['pid'], k['foreground']['pid']))
        k.update(state='finished', foreground=None, pid=None, reason='killed', signal=1, exit_code=None)
        return {'killed':True}

    def stop(self, address):
        claim = restart_claim()
        self.test.assertEqual(claim['kind'], 'role-restart')
        receipt = RR.read(RR.private_root(), claim['operation'])
        self.test.assertEqual(receipt['phase'], 'stopping')
        self.test.assertEqual(claim['old'], address)
        self.stops.append(address)
        return self.stop_effect(address)

    def launch(self, args):
        claim = restart_claim()
        self.test.assertEqual(claim['kind'], 'role-restart')
        receipt = RR.read(RR.private_root(), claim['operation'])
        self.test.assertEqual(receipt['phase'], 'launching')
        self.test.assertTrue(receipt['target']['stopped'])
        self.test.assertEqual(self.test.terms[receipt['target']['info']['address']]['state'], 'finished')
        self.launches.append(args)
        end = args.index('--')
        labels = dict(args[i+1].split('=',1) for i,a in enumerate(args[:end]) if a == '--label')
        saved = receipt['target']['proof']['record']
        addr, pid = 't9', 900
        self.test.sessions[pid+1] = saved['session'], saved['log']
        self.test.terms[addr] = dict(address=addr, state='live', created_ms=pid-5, pid=pid,
                                   cwd=saved['cwd'], argv=args[end+1:], keep=True,
                                   foreground=dict(pid=pid+1, name='codex', cwd=saved['cwd'], argv=['codex','--no-daemon']),
                                   labels=labels, status=dict(app='codex',state='idle'), parent=None, die_with_parent=False)
        return self.launch_effect(addr)


class Restarts(unittest.TestCase):
    patch, feature, worker, agent = fixtures.Inventory.patch, fixtures.Inventory.feature, fixtures.Inventory.worker, fixtures.Inventory.agent

    def setUp(self):
        fixtures.Inventory.setUp(self)
        self.patch(F, 'atomic', ATOMIC)
        self.patch(F, 'writer', WRITER)
        self.patch(R, 'write_record', WRITE_RECORD)
        self.core = RestartCore(self)
        self.exited = set()
        self.patch(C, 'absent_process', lambda pid, start: pid in self.exited)
        self.transport = mock.Mock(return_value=subprocess.CompletedProcess([], 0, '{}', ''))
        self.patch(RR.link, 'start', self.transport)
        self.patch(RR.time, 'sleep', lambda _: None)

    def request(self, old='t1', **extra):
        rec = R.capture_remote(self.terms[old], CORE)
        return dict(version=1, op='start', owner=CORE, old=old, resume=True,
                    argv=R.resume_argv('codex', R.saved_account(rec), rec['session']), **extra)

    def call(self, op, **fields):
        return RR.owner_call(self.core, CORE, self.app, dict(version=1, owner=CORE, op=op, **fields))

    def start(self, **fields):
        result = RR.owner_call(self.core, CORE, self.app, self.request(**fields))
        self.op = result['operation']
        return result

    def execute(self):
        return self.call('execute', operation=self.op)

    def test_exact_resume_stops_and_observes_before_opening_conversation(self):
        self.k['labels']['herdr.chat'] = 'chat'
        self.start()
        self.assertFalse(self.core.stops)
        result = self.execute()
        self.assertEqual(result['phase'], 'completed', result)
        self.assertEqual(result['address'], 't9')
        self.assertTrue(result['ownership']['verified'])
        self.assertEqual(self.core.stops, ['t1'])
        self.assertEqual(len(self.core.launches), 1)
        args = self.core.launches[0]
        self.assertIn('herdr.chat=chat', args)
        self.assertIn('resume', args)
        self.assertIn(self.sessions[101][0], args)
        self.assertNotIn('first words', args)
        self.assertIsNone(restart_claim())

    def test_old_stop_ack_without_exact_exit_never_launches(self):
        self.start()
        self.core.stop_effect = lambda _: {'killed':True}
        self.assertEqual(self.execute()['phase'], 'stopping')
        for _ in range(3):
            self.call('status', operation=self.op)
            self.execute()
        self.assertEqual(self.core.stops, ['t1'])
        self.assertFalse(self.core.launches)
        self.assertEqual(restart_claim()['phase'], 'uncertain')

    def test_profile_change_does_not_redirect_exact_session_recovery(self):
        settings_file = self.root / 'settings.json'
        new_pick = {'agent': 'codex', 'profile': 'new-account', 'model': 'new-model'}
        profile = {'name': 'Next rollout', 'roles': {role: new_pick if role == 'coordinator' else None
                   for role in S.PROFILE_ROLES}, 'approvals': {'mode': 'manual'}}
        settings_file.write_text(json.dumps({'everywhere': {'roleProfile': 'new'}, 'roleProfiles': {'new': profile}}))
        self.patch(S, 'SETTINGS', str(settings_file))
        self.assertEqual(S.settings_for(mock.Mock(loc={'folder': self.cwd}), 's1')['coordinator'], new_pick)

        previous_session = self.sessions[101][0]
        self.start()
        result = self.execute()
        self.assertEqual(result['phase'], 'completed', result)
        self.assertEqual(len(self.core.launches), 1)
        argv = self.core.launches[0]
        self.assertIn(f'CODEX_HOME={self.home}', argv)
        self.assertIn(previous_session, argv)
        self.assertNotIn('new-account', argv)
        self.assertNotIn('new-model', argv)

    def test_lost_launch_ack_recovers_exact_one_invocation(self):
        self.start()
        def lost(_):
            raise OSError('lost ack with private arguments')
        self.core.launch_effect = lost
        result = self.execute()
        self.assertEqual(result['phase'], 'binding')
        result = self.execute()
        self.assertEqual(result['phase'], 'completed', result)
        self.assertEqual(len(self.core.launches), 1)
        self.assertIsNone(restart_claim())

    def test_lost_launch_and_unknown_provider_never_repeats_or_kills_replacement(self):
        self.start()
        def uncertain(addr):
            self.sessions.pop(901)
            raise OSError('timeout')
        self.core.launch_effect = uncertain
        self.assertEqual(self.execute()['phase'], 'launching')
        for _ in range(3):
            self.execute()
            self.call('startup')
        self.assertEqual(len(self.core.launches), 1)
        self.assertEqual(self.core.stops, ['t1'])
        self.assertEqual(self.terms['t9']['state'], 'live')
        # Unique attempt marker proves launch materialized even though the
        # provider remains unknown. The private role blocker replaces the
        # completed short global launch claim.
        self.assertIsNone(restart_claim())
        self.assertEqual(RR.pending(CORE)[0]['phase'], 'launching')

    def test_timeout_without_exact_terminal_retains_global_uncertainty(self):
        self.start()
        def unknown(addr):
            self.terms.pop(addr)
            raise OSError('timeout')
        self.core.launch_effect = unknown
        self.assertEqual(self.execute()['phase'], 'launching')
        self.assertEqual(restart_claim()['phase'], 'uncertain')
        self.assertFalse(self.call('status', operation=self.op)['canRecover'])
        self.execute()
        self.assertEqual(len(self.core.launches), 1)

    def test_wrong_replacement_session_is_private_blocker_without_recover_or_replay(self):
        self.start()
        other, rec = self.agent('t8', '', 800)
        self.terms.pop('t8')
        def wrong(addr):
            self.sessions[901] = rec['session'], rec['log']
            return {'address':addr}
        self.core.launch_effect = wrong
        result = self.execute()
        self.assertEqual(result['phase'], 'launching')
        self.assertFalse(result['canRecover'])
        self.assertNotIn('address', result)
        self.assertTrue(RR.pending(CORE))
        self.assertIsNone(restart_claim())
        self.execute()
        self.assertEqual(len(self.core.launches), 1)
        self.assertEqual(self.core.stops, ['t1'])

    def test_pending_is_lightweight_read_only_and_requires_fresh_recovery_proof(self):
        root = RR.directory()
        self.assertFalse(root.exists())
        self.assertEqual(RR.pending(CORE), [])
        self.assertFalse(root.exists())
        self.start()
        before = {p:p.read_bytes() for p in root.glob('*.json')}
        with mock.patch.object(RR, 'private_root', side_effect=AssertionError('no mkdir')):
            result = RR.pending(CORE)
        self.assertEqual(len(result), 1)
        self.assertFalse(result[0]['canRecover'])
        self.assertEqual(before, {p:p.read_bytes() for p in root.glob('*.json')})

    def test_app_death_duplicate_start_uses_same_private_receipt(self):
        self.transport.side_effect = OSError('frontend detached ack lost')
        first = self.start()
        again = RR.owner_call(self.core, CORE, self.app, self.request())
        self.assertEqual(first['operation'], again['operation'])
        self.assertEqual(self.transport.call_count, 1)
        self.assertFalse(self.core.stops)
        # A detached executor arriving much later still consumes that one intent.
        self.assertEqual(self.execute()['phase'], 'completed')
        self.assertEqual(self.execute()['phase'], 'completed')
        self.assertEqual(len(self.core.launches), 1)
        root = RR.private_root()
        self.assertEqual(root.stat().st_mode & 0o077, 0)
        self.assertEqual((root/(self.op+'.json')).stat().st_mode & 0o077, 0)

    def test_real_executor_lock_survives_client_and_releases_after_executor_death(self):
        self.start()
        path = RR.private_root() / (self.op + '.lock')
        fixture = ('import fcntl,sys,time; f=open(sys.argv[1],"a"); '
                   'fcntl.flock(f,fcntl.LOCK_EX); print("locked",flush=True); time.sleep(30)')
        child = subprocess.Popen([sys.executable, '-c', fixture, str(path)],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), 'locked')
            with self.assertRaises(A.Refused):
                self.execute()
            self.assertFalse(self.call('status', operation=self.op)['canRecover'])
            self.assertFalse(self.core.stops)
        finally:
            child.terminate()
            child.communicate(timeout=10)
        self.assertTrue(self.call('status', operation=self.op)['canRecover'])
        self.assertEqual(self.execute()['phase'], 'completed')
        self.assertEqual(len(self.core.launches), 1)

    def test_frozen_client_instance_and_binding_account_session_drift_refuse(self):
        req = self.request(expected={'created':11, 'pid':999})
        with self.assertRaises(A.Refused):
            RR.owner_call(self.core, CORE, self.app, req)
        self.start()
        self.k['labels']['herdr.chat.slot'] = 'another'
        result = self.execute()
        self.assertEqual(result['phase'], 'failed')
        self.assertFalse(self.core.stops)
        self.assertFalse(self.core.launches)

    def test_same_session_permission_changes_or_wrong_account_refuse_before_stop(self):
        req = self.request()
        req['argv'] += ['--dangerously-bypass-approvals-and-sandbox']
        with self.assertRaises(A.Refused):
            RR.owner_call(self.core, CORE, self.app, req)
        req = self.request()
        req['argv'][-1] = 'wrong-session'
        with self.assertRaises(A.Refused):
            RR.owner_call(self.core, CORE, self.app, req)
        self.assertFalse(self.core.stops)

    def test_explicit_chat_settings_resume_the_saved_session_with_the_requested_choices(self):
        from herdr_task import approvals
        self.patch(approvals, 'launch_argv', lambda argv, *args: argv)
        self.k['labels']['herdr.chat'] = 'chat'
        req = self.request(chat='chat', expected={'created':self.k['created_ms'], 'pid':self.k['pid']},
                           stamp=R.stamp(self.k, 't1'), settings={'model':'fixture-model', 'effort':'high', 'perm':'read-only'})
        del req['argv']
        self.op = RR.owner_call(self.core, CORE, self.app, req)['operation']
        self.assertFalse(self.core.stops)
        self.assertEqual(self.execute()['phase'], 'completed')
        args = self.core.launches[0]
        self.assertEqual(args[args.index('-m') + 1], 'fixture-model')
        self.assertEqual(args[args.index('-s') + 1], 'read-only')
        self.assertIn('model_reasoning_effort="high"', args)
        self.assertIn(self.sessions[101][0], args)

    def test_model_and_effort_keep_explicit_launch_policy_and_other_flags(self):
        original = ['env', 'CODEX_HOME=/fixture', 'codex', '--add-dir', '/fixture/additional',
                    '-s', 'read-only', '-a', 'on-request', '-c', 'service_tier="default"',
                    '-c', 'model="old"', '-c', 'model_reasoning_effort="low"']
        updated = RR.settings_args(original, {'model':'new', 'effort':'high'}, {})
        self.assertEqual(updated, original[:-4] + ['-m', 'new', '-c', 'model_reasoning_effort="high"'])

    def test_chat_settings_cannot_override_policy_or_change_the_saved_account(self):
        from herdr_task import approvals
        self.patch(approvals, 'launch_argv', lambda argv, *args: argv[:-1])
        self.k['labels']['herdr.chat'] = 'chat'
        req = self.request(chat='chat', expected={'created':self.k['created_ms'], 'pid':self.k['pid']},
                           stamp=R.stamp(self.k, 't1'), settings={'perm':'full'})
        with self.assertRaises(A.Refused):
            RR.owner_call(self.core, CORE, self.app, req)
        del req['argv']
        with self.assertRaisesRegex(A.Refused, 'approval policy'):
            RR.owner_call(self.core, CORE, self.app, req)
        with self.assertRaises(A.Refused):
            RR.owner_call(self.core, CORE, self.app, {**req, 'settings':{'account':'different'}})
        self.assertFalse(self.core.stops)

    def test_duplicate_chat_or_session_owner_is_not_adopted(self):
        other = copy.deepcopy(self.k)
        other.update(address='t2', pid=200, created_ms=22,
                     foreground=dict(name='codex', pid=201, cwd=self.cwd, argv=['codex','--no-daemon']))
        self.terms['t2'] = other
        self.sessions[201] = self.sessions[101]
        with self.assertRaises(A.Refused):
            self.start()
        self.assertFalse(self.core.stops)

    def test_independent_workers_survive_without_invented_reparent(self):
        worker, _ = self.worker()
        before = copy.deepcopy(worker)
        self.start()
        self.assertEqual(self.execute()['phase'], 'completed')
        self.assertEqual(self.terms['t3'], before)
        self.assertEqual(self.core.stops, ['t1'])
        self.assertEqual(worker['parent'], 't1')
        self.assertIs(worker['die_with_parent'], False)

    def test_native_and_legacy_feature_successor_is_durable(self):
        for native in (False, True):
            with self.subTest(native=native):
                self.terms.pop('t9', None)
                k, row = self.feature(native)
                self.start(old='t2')
                result = self.execute()
                self.assertEqual(result['phase'], 'completed', result)
                saved = F.rows(self.app)['f1']
                self.assertEqual(saved['terminal'], 't9')
                self.assertEqual(saved['session'], row['session'])
                self.assertEqual(saved['home'], row['home'])
                self.assertEqual(saved['creation'] if native else saved['id'], row['creation'] if native else row['id'])
                if native:
                    self.assertEqual(len(saved['rebootSuccessors']), 1)
                self.terms.pop('t2', None)

    def test_reboot_hold_between_stopped_and_launch_preserves_saved_attempt(self):
        self.start()
        original = self.core.stop_effect
        def finish_and_hold(addr):
            result = original(addr)
            A.control('hold', 'fixture-hold', CORE, revision=A.status(CORE)['revision'])
            return result
        self.core.stop_effect = finish_and_hold
        result = self.execute()
        self.assertEqual(result['phase'], 'stopped')
        self.assertFalse(result['canRecover'])
        self.assertFalse(self.core.launches)
        self.call('startup')
        self.assertFalse(self.core.launches)
        A.control('cancel', 'fixture-hold', CORE)
        A.control('release', 'fixture-hold', CORE)
        self.assertTrue(self.call('status', operation=self.op)['canRecover'])
        self.call('recover', operation=self.op)
        self.assertEqual(self.execute()['phase'], 'completed')

    def test_private_fences_cover_exact_old_and_replacement_without_blocking_other_roles(self):
        self.start()
        receipt = RR.read(RR.private_root(),self.op)
        self.assertTrue(RR.blocked_terminal(self.k))
        reused = copy.deepcopy(self.k)
        reused['created_ms'] += 1
        self.assertFalse(RR.blocked_terminal(reused))
        self.assertTrue(RR.blocked_role('s1','coordinator',slot='another-slot'))
        self.assertFalse(RR.blocked_role('s2','coordinator'))
        self.assertFalse(RR.blocked_role('s1','feature',feature='f1'))
        self.assertTrue(RR.blocked_role_argv(['run','--label','herdr.role=coordinator',
                                               '--label','herdr.coordinator.space=s1','--','codex']))
        replacement = dict(address='t9',created_ms=900,labels={RR.MARK:self.op})
        self.assertTrue(RR.blocked_terminal(replacement))
        receipt['launchReceipt'] = dict(address='t9',created=900)
        RR.save(RR.private_root(),receipt,'launching')
        replacement['labels'] = {}
        self.assertTrue(RR.blocked_terminal(replacement))
        replacement['created_ms'] = 901
        self.assertFalse(RR.blocked_terminal(replacement))
        for closed in ('completed','failed'):
            RR.save(RR.private_root(),receipt,closed)
            self.assertFalse(RR.blocked_terminal(self.k))
            self.assertFalse(RR.blocked_terminal(replacement))
            self.assertFalse(RR.blocked_role('s1','coordinator'))

    def test_private_feature_and_worker_fences_are_targeted(self):
        k, row = self.feature()
        self.start(old='t2')
        self.assertTrue(RR.blocked_role('s1','feature',feature='f1'))
        self.assertFalse(RR.blocked_role('s1','feature',feature='f2'))
        self.assertFalse(RR.blocked_role('s1','coordinator'))
        attempt = RR.read(RR.private_root(),self.op)
        RR.save(RR.private_root(),attempt,'failed')
        worker, task = self.worker(row)
        self.start(old='t3')
        self.assertTrue(RR.blocked_worker('project#1',task['agents'][-1]))
        self.assertFalse(RR.blocked_worker('project#2',task['agents'][-1]))
        unrelated = dict(task['agents'][-1],address='t99')
        self.assertFalse(RR.blocked_worker('project#1',unrelated))

    def test_queued_preparation_epoch_never_executes_without_explicit_recovery(self):
        self.start()
        before = RR.read(RR.private_root(),self.op)['epoch']
        A.control('hold','queued-hold',CORE,revision=A.status(CORE)['revision'])
        A.control('cancel','queued-hold',CORE)
        A.control('release','queued-hold',CORE)
        self.assertGreater(A.status(CORE)['epoch'],before)
        result = self.execute()
        self.assertEqual(result['phase'],'queued')
        self.assertFalse(self.core.stops)
        self.call('startup')
        self.assertFalse(self.core.stops)
        self.call('recover',operation=self.op)
        self.assertEqual(self.execute()['phase'],'completed')

    def test_start_while_held_refuses_before_private_intent(self):
        A.control('hold','initial-hold',CORE,revision=A.status(CORE)['revision'])
        with self.assertRaises(A.Refused):
            self.start()
        self.assertEqual(RR.pending(CORE),[])
        self.assertFalse(self.transport.called)
        self.assertFalse(self.core.stops)

    def test_tampered_target_proof_refuses_before_any_stop_and_blocks_all_fallbacks(self):
        self.start()
        path = RR.private_root()/(self.op+'.json')
        receipt = json.loads(path.read_text())
        receipt['target']['info']['address'] = 't2'
        path.write_text(json.dumps(receipt))
        for read in (lambda:self.execute(),lambda:RR.pending(CORE),lambda:RR.blocked_terminal(self.k),
                     lambda:RR.blocked_role('s2','coordinator')):
            with self.assertRaises(A.Refused):
                read()
        self.assertFalse(self.core.stops)

    def test_unreadable_receipt_inventory_is_not_an_empty_private_fence(self):
        self.start()
        with mock.patch.object(RR.os,'scandir',side_effect=PermissionError('fixture ACL refusal')):
            for read in (lambda:RR.pending(CORE),lambda:RR.blocked_terminal(self.k),
                         lambda:RR.blocked_role('s2','coordinator')):
                with self.assertRaises(A.Refused):
                    read()

    def test_provider_clear_same_process_during_final_checks_cannot_bind_old_session(self):
        self.start()
        original = RR.stopped
        switched = False
        def clear_after_capture(core,attempt):
            nonlocal switched
            result = original(core,attempt)
            if 't9' in self.terms and not switched:
                switched = True
                self.sessions[901] = ('00000000-0000-0000-0000-000000000000',str(self.log))
            return result
        self.patch(RR,'stopped',clear_after_capture)
        result = self.execute()
        self.assertEqual(result['phase'],'launching')
        self.assertFalse(result['canRecover'])
        self.assertNotIn('address',result)
        self.assertIsNone(R.read_record(self.terms['t9']))

    def test_public_output_redacts_paths_arguments_and_rechecks_current_ownership(self):
        self.start()
        self.execute()
        result = self.call('list')
        serialized = json.dumps(result)
        for private in (self.cwd, str(self.home), str(self.log), 'CODEX_HOME=', '--no-daemon'):
            self.assertNotIn(private, serialized)
        self.terms['t9']['labels']['herdr.chat.slot'] = 'changed'
        result = self.call('status', operation=self.op)
        self.assertFalse(result['ownership']['verified'])
        self.assertNotIn('address', result)

    def test_non_linux_process_proof_unavailable_refuses_before_stop(self):
        self.patch(B, 'process_start', lambda pid: None)
        with self.assertRaises(A.Refused):
            self.start()
        self.assertFalse(self.core.stops)
        self.assertFalse(self.core.launches)


if __name__ == '__main__':
    unittest.main()
