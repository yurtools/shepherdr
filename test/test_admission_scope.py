"""Bookkeeping stays usable while unrelated managed dispatch is unresolved."""
import home_guard  # noqa: F401
from pathlib import Path
from unittest import mock
import unittest
import sys

import test_herdr_task as TH
sys.path.insert(0, TH.BIN)
from herdr_task import admission as A, commands as C, features as F, github, tick

REAL_BEGIN = C.begin


class AdmissionScope(unittest.TestCase):
    run_cmd, add, task = TH.Scheduled.run_cmd, TH.Scheduled.add, TH.Scheduled.task

    def setUp(self):
        TH.Scheduled.setUp(self)
        for module, name, value in ((github, 'live_agents', lambda *_: []),
                                    (github, 'live_helpers', lambda *_: []),
                                    (tick, 'live_agents', lambda *_: [])):
            patch = mock.patch.object(module, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def ready(self, worktree=False):
        self.add('Review this', here=True)
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            t = s.find(1)
            t.update(state='ready', ready_at=1, ready_turns={}, set={'proof': 'off'})
            if worktree:
                t.update(mode='worktree', worktree=str(Path(self.tmp)/'task-tree'), branch='task/1', base='main')
            s.dirty = True

    def uncertain(self):
        with A.admitted('role-restart'):
            A.dispatching()
            A.uncertain()
        return next(iter(A.status()['attempts'].values()))

    def test_add_show_and_plain_accept_do_not_claim_machine_admission(self):
        self.ready()
        claim = self.uncertain()
        self.assertEqual(self.add('Independent task', here=True)['state'], 'todo')
        self.assertEqual(self.run_cmd(C.cmd_show, id='1')['state'], 'ready')
        accepted = self.run_cmd(C.cmd_accept, id='1')
        self.assertEqual((accepted['state'], accepted['accepted']), ('done', 'done'))
        self.assertEqual(A.status()['attempts'].get(claim['token']), claim)
        with self.assertRaisesRegex(C.Fail, "isn't ready"):
            self.run_cmd(C.cmd_accept, id='1')
        self.assertEqual(A.status()['attempts'].get(claim['token']), claim)

    def test_pr_acceptance_does_not_reserve_process_admission(self):
        self.ready(worktree=True)
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            s.find(1)['pr'] = dict(number=2, repo='fiction/project')
            s.dirty = True
        claim = self.uncertain()
        def merge(s, t):
            self.assertFalse(A.active())
            t['state'] = 'done'
            s.dirty = True
        with mock.patch.object(C, 'merge_now', side_effect=merge) as merged:
            self.assertEqual(self.run_cmd(C.cmd_accept, id='1')['accepted'], 'github')
        merged.assert_called_once()
        self.assertEqual(A.status()['attempts'].get(claim['token']), claim)

    def test_accept_that_needs_worker_ignores_unrelated_uncertain_restart(self):
        self.ready(worktree=True)
        claim = self.uncertain()
        def start(s, t, *args, **kwargs):
            A.dispatching(scope='task:' + s.key(t))
            a = dict(address='fiction-worker', agent='claude', at=1)
            t['agents'].append(a)
            s.dirty = True
            A.received(a['address'])
            s.save(durable=True)
            return a, False
        with mock.patch.object(C, 'own_open_pr', return_value=None), \
             mock.patch.object(C, 'merged_here', return_value=False), \
             mock.patch.object(C, 'in_base', return_value=False), \
             mock.patch.object(C, 'ff_merge', return_value=False), \
             mock.patch.object(C, 'local_merge_msg', return_value='Merge reviewed task'), \
             mock.patch.object(C, 'start_again', side_effect=start) as launched:
            self.assertEqual(self.run_cmd(C.cmd_accept, id='1')['accepted'], 'agent')
        launched.assert_called_once()
        self.assertEqual(A.status()['attempts'].get(claim['token']), claim)

    def test_acceptance_dispatch_and_its_task_lock_prevent_duplicate_merge_worker(self):
        self.ready(worktree=True)
        def start(s, t, *args, **kwargs):
            self.assertTrue(A.active())
            A.dispatching()
            a = dict(address='fiction-worker', agent='claude', at=1)
            t['agents'].append(a)
            s.dirty = True
            A.received(a['address'])
            s.save(durable=True)
            return a, False
        with mock.patch.object(C, 'own_open_pr', return_value=None), \
             mock.patch.object(C, 'merged_here', return_value=False), \
             mock.patch.object(C, 'in_base', return_value=False), \
             mock.patch.object(C, 'ff_merge', return_value=False), \
             mock.patch.object(C, 'local_merge_msg', return_value='Merge reviewed task'), \
             mock.patch.object(C, 'start_again', side_effect=start) as launched:
            self.assertEqual(self.run_cmd(C.cmd_accept, id='1')['accepted'], 'agent')
            with self.assertRaisesRegex(C.Fail, 'already in progress'):
                self.run_cmd(C.cmd_accept, id='1')
        launched.assert_called_once()
        self.assertEqual(len(self.task(1)['agents']), 1)
        self.assertIsNone(A.status()['claim'])

    def fake_launch(self, s, t, *args, **kwargs):
        A.dispatching()
        a = dict(address='fiction-worker', agent='claude', at=1)
        t['agents'].append(a)
        s.dirty = True
        A.received(a['address'])
        return a

    def test_first_worker_record_is_saved_before_dispatch_claim_settles(self):
        self.add('First worker', here=True)
        with mock.patch.object(C, 'launch', side_effect=self.fake_launch), \
             mock.patch.object(C, 'brief', return_value='Fictional brief'), \
             mock.patch.object(C, 'parent_for', return_value=None):
            with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
                REAL_BEGIN(s, s.find(1), ['claude'], 'sp1')
                self.assertIsNone(A.status()['claim'])
                # Read the actual file before Store.__exit__ gets a chance to save.
                import json
                disk = json.loads(Path(s.path).read_text())['tasks'][0]
                self.assertEqual(disk['state'], 'running')
                self.assertEqual(disk['agents'][0]['address'], 'fiction-worker')

    def test_failed_task_record_save_preserves_uncertain_launch(self):
        self.add('First worker', here=True)
        with mock.patch.object(C, 'launch', side_effect=self.fake_launch), \
             mock.patch.object(C, 'brief', return_value='Fictional brief'), \
             mock.patch.object(C, 'parent_for', return_value=None):
            with self.assertRaisesRegex(OSError, 'lost write'):
                with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
                    with mock.patch.object(s, 'save', side_effect=OSError('lost write')):
                        REAL_BEGIN(s, s.find(1), ['claude'], 'sp1')
        self.assertEqual(self.task(1)['state'], 'todo')
        self.assertEqual(next(iter(A.status()['attempts'].values()))['phase'], 'uncertain')

    def test_scheduled_bookkeeping_continues_and_release_restores_scheduling(self):
        self.add('Due task', at='tomorrow 09:00', here=True)
        A.control('hold', 'scope-test', revision=A.status()['revision'])
        self.clock = 9999999999999
        def run_tick():
            report = dict(started=[], done=[], attention=[])
            with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
                tick.tick_store(s, report)
            return report
        self.assertEqual(run_tick()['started'], [])
        self.assertEqual(self.task(1)['state'], 'queued')
        self.assertNotIn('attention', self.task(1))
        self.assertEqual(self.started, [])
        A.control('release', 'scope-test')
        self.assertEqual(len(run_tick()['started']), 1)
        self.assertEqual(run_tick()['started'], [])
        self.assertEqual(len(self.started), 1)

    def test_ready_observation_runs_without_reserving_or_replaying_uncertain_claim(self):
        self.ready()
        claim = self.uncertain()
        with mock.patch.object(tick, 'back_pass') as observed:
            with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
                tick.tick_store(s, dict(started=[], done=[], attention=[]))
        observed.assert_called_once()
        self.assertEqual(A.status()['attempts'].get(claim['token']), claim)

    def test_feature_creation_uses_catalog_lock_without_machine_claim(self):
        claim = self.uncertain()
        root = Path(self.tmp)/'catalog'
        with mock.patch.object(F, 'check_space'), mock.patch.object(F, 'owner_id', return_value='core'):
            row = F.operate(root, 'feature-create', dict(id='feature-one', space='space', name='Independent'), strict=True)
        self.assertEqual(row['name'], 'Independent')
        self.assertEqual(A.status()['attempts'].get(claim['token']), claim)


if __name__ == '__main__':
    unittest.main()
