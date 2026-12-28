"""Worker tracker observations against a guarded, disposable task store."""
import home_guard  # noqa: F401
import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), 'mods', 'tasks', 'bin'))
from herdr_task import automations, launch, store


class WorkerTracking(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = os.path.join(self.tmp.name, 'project')
        os.mkdir(self.folder)
        self.store_dir = os.path.join(self.tmp.name, 'tasks')
        for module in (store, automations):
            patch = mock.patch.object(module, 'STORE', self.store_dir)
            patch.start()
            self.addCleanup(patch.stop)
        self.loc = store.locate(self.folder)
        with store.Store(self.loc) as s:
            s.data['tasks'].append({'id': 1, 'title': 'fixture', 'state': 'running',
                                    'agents': [{'address': 't1', 'at': 123}]})
            s.dirty = True
        self.args = SimpleNamespace(folder=self.folder, id='1', address='t1', attempt_at=123)

    def agent(self):
        with store.Store(self.loc, write=False) as s:
            return dict(s.find('1')['agents'][0])

    def events(self):
        with open(os.path.join(self.store_dir, '.worker-tracking.log')) as f:
            return json.load(f)

    def test_failed_lookup_recovers_captures_session_and_finished(self):
        live = {'state': 'live', 'foreground': {'pid': 42}}
        outputs = [SimpleNamespace(returncode=1, stderr='private error', stdout=''),
                   SimpleNamespace(returncode=0, stdout='not json', stderr=''),
                   SimpleNamespace(returncode=0, stdout=json.dumps(live), stderr=''),
                   SimpleNamespace(returncode=0, stdout='{"state":"finished"}', stderr='')]
        def sleep(_):
            if len(outputs) == 2:
                self.assertNotIn('ended', self.agent())
        with mock.patch.object(automations, 'run', side_effect=outputs), \
             mock.patch.object(automations.time, 'sleep', side_effect=sleep), \
             mock.patch.object(automations, 'agent_running', return_value=True), \
             mock.patch.object(automations, 'session_of', return_value=('session', 'log')):
            automations.cmd_track(self.args)
        agent = self.agent()
        self.assertEqual((agent['session'], agent['log']), ('session', 'log'))
        self.assertIn('ended', agent)
        events = self.events()
        self.assertEqual([e['outcome'] for e in events], ['lookup-failed', 'lookup-recovered', 'ended-finished'])
        self.assertNotIn('private error', json.dumps(events))
        self.assertTrue(all(e['task'].endswith('#1') and e['attempt_at'] == 123 for e in events))

    def test_not_found_and_inconclusive_shapes(self):
        def result(code, stdout='', stderr=''):
            return SimpleNamespace(returncode=code, stdout=stdout, stderr=stderr)
        for response, expected in [(result(3, stderr='{"error":{"kind":"not_found"}}'), 'absent'),
                                   (result(3, stderr='broken'), 'failed'),
                                   (result(0, stdout='{}'), 'invalid'),
                                   (result(0, stdout='bad'), 'failed')]:
            with self.subTest(expected=expected), mock.patch.object(automations, 'run', return_value=response):
                self.assertEqual(automations.tracker_lookup('t1')[0], expected)
        with mock.patch.object(automations, 'run', return_value=result(3, stderr='{"error":{"kind":"not_found"}}')):
            automations.cmd_track(self.args)
        self.assertIn('ended', self.agent())
        self.assertEqual(self.events()[-1]['outcome'], 'ended-absent')

    def test_shell_grace_and_replaced_attempt(self):
        live = ('live', {'state': 'live'})
        with mock.patch.object(automations, 'tracker_lookup', return_value=live), \
             mock.patch.object(automations, 'agent_running', return_value=False), \
             mock.patch.object(automations.time, 'time', side_effect=[100, 100, 161, 161]), \
             mock.patch.object(automations.time, 'sleep'):
            automations.cmd_track(self.args)
        self.assertEqual(self.agent()['ended'], 100000)
        self.assertEqual(self.events()[-1]['outcome'], 'ended-shell-grace')
        with store.Store(self.loc) as s:
            s.find('1')['agents'] = [{'address': 't1', 'at': 124}]
            s.dirty = True
        before = self.events()
        with mock.patch.object(automations, 'tracker_lookup', return_value=('finished', {})):
            automations.cmd_track(self.args)
        self.assertNotIn('ended', self.agent())
        self.assertEqual(self.events(), before)

    def test_unchanged_healthy_polls_do_not_open_store(self):
        live = ('live', {'state': 'live', 'foreground': {'pid': 42}})
        with mock.patch.object(automations, 'tracker_lookup', return_value=live), \
             mock.patch.object(automations, 'agent_running', return_value=True), \
             mock.patch.object(automations, 'session_of', return_value=('session', 'log')), \
             mock.patch.object(automations, 'Store', wraps=store.Store) as opened, \
             mock.patch.object(automations.time, 'sleep', side_effect=[None, None, RuntimeError('stop')]):
            with self.assertRaisesRegex(RuntimeError, 'stop'):
                automations.cmd_track(self.args)
        self.assertEqual(opened.call_count, 1)  # initial session only; two unchanged polls
        self.assertEqual(self.agent()['session'], 'session')

    def test_launch_passes_exact_attempt_to_tracker(self):
        with mock.patch.object(launch.subprocess, 'Popen') as popen:
            launch.track(SimpleNamespace(loc={'folder': self.folder}), {'id': 1}, 't1', 123)
        command = popen.call_args.args[0]
        self.assertEqual(command[command.index('--attempt-at') + 1], '123')
        self.assertEqual(command[command.index('_track') + 1:command.index('_track') + 3], ['1', 't1'])

    def test_journal_retention_bound(self):
        for _ in range(140):
            automations.tracker_event('fixture#1', 't1', 123, automations.time.monotonic(), 'lookup-failed')
        self.assertEqual(len(self.events()), 128)
        path = os.path.join(self.store_dir, ".worker-tracking.log")
        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        self.assertFalse(os.path.exists(os.path.join(self.store_dir, ".worker-tracking.json")))


if __name__ == '__main__':
    unittest.main()
