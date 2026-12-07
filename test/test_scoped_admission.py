"""Reboot pause is explicit; unresolved outcomes belong to their targets."""
import home_guard  # noqa: F401
import contextlib
import json
import unittest
from unittest import mock

import test_reboot_admission as fixtures
OWNER, A = fixtures.OWNER, fixtures.A


class ScopedAdmission(unittest.TestCase):
    setUp = fixtures.Journal.setUp
    op = fixtures.Journal.op
    hold = fixtures.Journal.hold
    spawn = fixtures.Journal.spawn

    def test_unrelated_target_proceeds_while_uncertain_target_stays_fenced(self):
        token, *_ = A.acquire('worker-launch', owner=OWNER, scope='task:repo/foo#1', launch=True)
        A.transition(token, 'dispatching', OWNER)
        A.transition(token, 'uncertain', OWNER)
        with self.assertRaisesRegex(A.Refused, 'this target'):
            A.acquire('worker-launch', owner=OWNER, scope='task:repo/foo#1', launch=True)
        with A.admitted('worker-launch', owner=OWNER, scope='task:repo/foo#2', launch=True):
            A.dispatching(scope='task:repo/foo#2')
            A.received('tother')
        report = self.op('status')
        self.assertEqual(report['attempts'][token]['phase'], 'uncertain')
        self.assertIsNone(report['claim'])
        self.assertEqual(report['admissionMode'], 'scoped')

    def test_held_pause_allows_messages_and_bookkeeping_but_refuses_launch(self):
        self.hold()
        with A.admitted('task-accept', owner=OWNER):
            with A.admitted('task-news', 'news'):
                A.dispatching(launch=False, scope='message:told:1')
                A.received('told')
        with self.assertRaisesRegex(A.Refused, 'preparing'):
            with A.admitted('task-start', owner=OWNER):
                A.dispatching(scope='task:foo#1')
        with self.assertRaisesRegex(A.Refused, 'preparing'):
            A.acquire('worker-launch', owner=OWNER, scope='task:foo#2', launch=True)

    def test_cancel_restores_scheduling_without_clearing_uncertain_evidence(self):
        token, *_ = A.acquire('worker-launch', owner=OWNER, scope='task:foo#1', launch=True)
        A.transition(token, 'dispatching', OWNER)
        A.transition(token, 'uncertain', OWNER)
        self.assertFalse(self.hold()['admissionDrained'])
        cancelled = self.op('cancel', operation='prepare-1')
        self.assertIsNone(cancelled['hold'])
        self.assertFalse(cancelled['automaticPending'])
        self.assertEqual(cancelled['attempts'][token]['phase'], 'uncertain')
        with A.admitted('worker-launch', lane='scheduler', owner=OWNER, scope='task:foo#2', launch=True):
            pass
        self.assertEqual(self.op('release', operation='prepare-1')['state'], 'released')

    def test_bookkeeping_context_never_reads_or_writes_admission_journal(self):
        with mock.patch.object(A, 'transaction', side_effect=A.Refused('journal unavailable')):
            with A.admitted('task-accept', owner=OWNER):
                with A.admitted('automatic-news', 'news'):
                    self.assertTrue(A.active())
            with self.assertRaisesRegex(A.Refused, 'journal unavailable'):
                with A.admitted('worker-launch', owner=OWNER, scope='task:foo#1', launch=True):
                    pass

    def test_captured_lazy_intent_not_refreshed_after_preparation(self):
        with A.admitted('feature-create', owner=OWNER):
            self.assertEqual(A.epoch(), 0)
            self.hold()
            self.op('cancel', operation='prepare-1')
            with self.assertRaisesRegex(A.Refused, 'predates preparation'):
                A.dispatching(scope='feature:space:id')

    def test_unreadable_restart_history_does_not_restore_global_admission_gate(self):
        with mock.patch.object(A, 'pending_restarts', side_effect=A.Refused('recovery unavailable')):
            status = self.op('status')
            self.assertEqual(status['restartRecoveryError'], 'recovery unavailable')
            self.assertTrue(status['admissionDrained'])
            claim = self.op('claim', kind='web-role-start', scope='role:space:feature')
            self.op('finish', token=claim['token'], outcome='settled')

    def test_cancel_discards_preparation_era_autopilot_wake_without_delivery(self):
        from herdr_task import autopilot
        state = {'spaces': {'sp1': {'pending': {'at': A.base.now()-1000, 'reasons': ['schedule']}}}}
        self.hold()
        released = self.op('cancel', operation='prepare-1')
        self.assertTrue(all(v > 0 for v in released['lanes'].values()))
        with mock.patch.object(autopilot, 'addon_off', return_value=False), \
             mock.patch.object(autopilot, 'read_settings', return_value={}), \
             mock.patch.object(autopilot, 'state', return_value=contextlib.nullcontext(state)), \
             mock.patch.object(autopilot, 'any_on', return_value=False), \
             mock.patch.object(autopilot, 'sync'), \
             mock.patch.object(autopilot, 'settle'), \
             mock.patch.object(autopilot, 'resolve', return_value={'on': True, 'every': None, 'events': []}), \
             mock.patch.object(autopilot, 'log_wake') as logged, \
             mock.patch.object(autopilot, 'deliver') as delivered:
            autopilot.autopilot_pass({})
        self.assertNotIn('pending', state['spaces']['sp1'])
        delivered.assert_not_called()
        self.assertIn('Missed during reboot preparation', logged.call_args.args)

    def test_short_admission_check_not_global_execution_lock(self):
        with mock.patch.object(A, 'executing', side_effect=AssertionError('global execution lock')):
            with A.admitted('task-bookkeeping', owner=OWNER):
                with A.admitted('worker-launch', scope='task:foo#1', launch=True):
                    A.dispatching(scope='task:foo#1')
                    A.received('tfirst')
                # A parallel, unrelated controller has its own token.
                token, *_ = A.acquire('worker-launch', owner=OWNER, scope='task:foo#2', launch=True)
                A.transition(token, 'settled', OWNER)

    def test_prior_admitted_launch_can_finish_after_pause_but_not_add_target(self):
        with A.admitted('task-pass', owner=OWNER):
            with A.admitted('worker-launch', scope='task:foo#1', launch=True):
                self.hold()
                A.dispatching(scope='task:foo#1')
                A.received('tfirst')
            with self.assertRaisesRegex(A.Refused, 'preparing'):
                with A.admitted('worker-launch', scope='task:foo#2', launch=True):
                    pass
        self.assertTrue(self.op('status')['admissionDrained'])

    def test_second_dispatch_to_same_target_is_paused_after_first_receipt(self):
        with A.admitted('task-pass', owner=OWNER):
            A.dispatching(scope='task:foo#1')
            A.received('tfirst')
            self.hold()
            with self.assertRaisesRegex(A.Refused, 'preparing'):
                A.dispatching(scope='task:foo#1')

    def test_parent_save_failure_retains_all_affected_targets(self):
        with self.assertRaisesRegex(RuntimeError, 'save failed'):
            with A.admitted('task-pass', owner=OWNER):
                for scope in ('task:foo#1', 'task:foo#2'):
                    with A.admitted('worker-launch', scope=scope, launch=True):
                        A.dispatching(scope=scope)
                        A.received('tresult')
                raise RuntimeError('save failed')
        attempts = self.op('status')['attempts']
        self.assertEqual(len(attempts), 1)
        c = next(iter(attempts.values()))
        self.assertEqual(c['phase'], 'uncertain')
        self.assertEqual(set(c['scopes']), {'task:foo#1', 'task:foo#2'})
        for scope in c['scopes']:
            with self.assertRaisesRegex(A.Refused, 'this target'):
                A.acquire('worker-launch', owner=OWNER, scope=scope, launch=True)
        A.acquire('worker-launch', owner=OWNER, scope='task:foo#3', launch=True)

    def test_legacy_unknown_claim_preserved_without_global_block_and_no_replay(self):
        old = A.initial()
        old.update(version=1, owner=OWNER, claim=dict(token='legacy-token', kind='role-start', lane='native',
                    at=1, epoch=0, phase='admitted'))
        del old['attempts']
        root = A.journal_directory()
        (root/'journal.json').write_text(json.dumps(old))
        with A.admitted('worker-launch', owner=OWNER, scope='task:foo#1', launch=True):
            pass
        report = self.op('status')
        self.assertEqual(report['claim']['token'], 'legacy-token')
        self.assertTrue(report['claim']['legacyUnscoped'])
        self.assertEqual(json.loads((root/'journal.json').read_text())['version'], 4)
        with self.assertRaises(A.Refused):
            A.transition('legacy-token', 'dispatching', OWNER)
        self.assertFalse(report['admissionDrained'])  # Visible uncertainty during preparation only.

    def test_stale_pending_intent_refused_after_cancel(self):
        epoch = self.op('status')['epoch']
        self.hold()
        self.op('cancel', operation='prepare-1')
        with A.expect(OWNER, epoch):
            with self.assertRaisesRegex(A.Refused, 'predates preparation'):
                with A.admitted('worker-launch', owner=OWNER, scope='task:foo#1', launch=True):
                    pass
        fresh = self.op('claim', kind='web-role-start', scope='role:space:feature', admissionMode='scoped')
        self.assertEqual(fresh['admissionMode'], 'scoped')
        self.op('finish', token=fresh['token'], outcome='settled')

    def test_parallel_processes_do_not_share_exclusive_slot(self):
        child = self.spawn("""
with A.admitted('worker-launch',owner='fixture-owner',scope='task:repo#1',launch=True):
 A.dispatching(scope='task:repo#1')
 print('dispatched',flush=True)
 sys.stdin.readline()
 A.received('tchild')
""")
        try:
            self.assertEqual(child.stdout.readline().strip(), 'dispatched')
            with A.admitted('worker-launch', owner=OWNER, scope='task:repo#2', launch=True):
                A.dispatching(scope='task:repo#2')
                A.received('tparent')
            held = self.hold()
            self.assertFalse(held['admissionDrained'])
            with self.assertRaisesRegex(A.Refused, 'preparing'):
                A.acquire('worker-launch', owner=OWNER, scope='task:repo#3', launch=True)
            out, err = child.communicate('\n', timeout=10)
            self.assertEqual(child.returncode, 0, err)
            self.assertTrue(self.op('status')['admissionDrained'])
        finally:
            if child.poll() is None:
                child.communicate('\n', timeout=10)

    def test_scoped_resolution_needs_exact_inspection_and_preserves_other_attempt(self):
        first, *_ = A.acquire('worker-launch', owner=OWNER, scope='task:foo#1', launch=True)
        second, *_ = A.acquire('worker-launch', owner=OWNER, scope='task:foo#2', launch=True)
        for token in (first, second):
            A.transition(token, 'dispatching', OWNER)
            A.transition(token, 'uncertain', OWNER)
        status = self.op('status')
        with self.assertRaises(A.Refused):
            self.op('resolve', token=first, revision=status['revision'], inspected=False)
        resolved = self.op('resolve', token=first, revision=status['revision'], inspected=True)
        self.assertNotIn(first, resolved['attempts'])
        self.assertEqual(resolved['attempts'][second]['phase'], 'uncertain')

    def test_scoped_resolution_cannot_settle_running_process(self):
        child = self.spawn("""
with A.admitted('worker-launch',owner='fixture-owner',scope='task:repo#1',launch=True):
 A.dispatching(scope='task:repo#1')
 print('dispatched',flush=True)
 sys.stdin.readline()
 A.received('tchild')
""")
        try:
            self.assertEqual(child.stdout.readline().strip(), 'dispatched')
            status = self.op('status')
            token = next(iter(status['attempts']))
            with self.assertRaises(A.Refused):
                self.op('resolve', token=token, revision=status['revision'], inspected=True)
            out, err = child.communicate('\n', timeout=10)
            self.assertEqual(child.returncode, 0, err)
        finally:
            if child.poll() is None:
                child.communicate('\n', timeout=10)

    def test_settled_effect_removes_its_idle_lock_but_uncertain_effect_retains_it(self):
        with A.admitted('worker-launch', owner=OWNER, scope='task:foo#1', launch=True) as claim:
            first = claim['token']
            A.dispatching(scope='task:foo#1')
            A.received('tfirst')
            self.assertTrue((A.directory()/('attempt-'+first+'.lock')).exists())
        self.assertFalse((A.directory()/('attempt-'+first+'.lock')).exists())
        with A.admitted('worker-launch', owner=OWNER, scope='task:foo#2', launch=True) as claim:
            second = claim['token']
            A.dispatching(scope='task:foo#2')
            A.uncertain()
        path = A.directory()/('attempt-'+second+'.lock')
        self.assertTrue(path.exists())
        status = self.op('status')
        self.op('resolve', token=second, revision=status['revision'], inspected=True)
        self.assertFalse(path.exists())

    def test_scope_validation_and_callable_guard(self):
        for invalid in ('', 'bad\nscope', 'a'*513):
            with self.assertRaisesRegex(A.Refused, 'scope'):
                A.acquire('worker-launch', owner=OWNER, scope=invalid, launch=True)
        @A.guard('worker-launch', scope=lambda key: 'task:'+key, launch=True)
        def work(key):
            A.dispatching(scope='task:'+key)
            A.received('tresult')
        work('repo/path#1')
        self.assertFalse(self.op('status')['attempts'])


if __name__ == '__main__':
    unittest.main()
