"""Only scratch rule/history/request evidence; never execute an approval action."""
import home_guard
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
POLICY = ROOT / 'mods/chat/approval-policy.py'
TASKS = ROOT / 'mods/tasks/bin'
sys.path.insert(0, str(TASKS))
from herdr_task import approvals as A


class ApprovalObservation(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = Path(self.temp.name) / 'app'
        self.store = self.app / 'data/approvals'
        self.env = dict(os.environ, HERDR_APP_HOME=str(self.app), SHEPHERDR_NO_MIGRATE='1',
                        HERDR_TASK_SETTINGS=str(Path(self.temp.name) / 'settings.json'))
        self.store.mkdir(parents=True)
        self.route = 'observe-' if "'observe-rules'" in POLICY.read_text() else ''
        self.ctx = {'account': '/fixture/account', 'cwd': '/fixture/project', 'terminal': 'fixture',
                    'space': 'A', 'task': 'task-1', 'session': 'session-1'}

    def run_cli(self, command, *args):
        return subprocess.run([sys.executable, str(POLICY), command, *args], env=self.env,
                              capture_output=True, text=True, timeout=10)

    def observe(self, kind, *args):
        command = self.route + kind if self.route else ('list' if kind == 'rules' else 'history')
        return self.run_cli(command, *args)

    def rule(self, ident='one', **changes):
        return {'id': ident, 'created': 1, 'expires': 0, 'scope': 'space', 'match': 'exact',
                'pattern': ['git', 'status'], 'tool': 'Bash', 'decision': 'allow', 'action_key': None,
                **{k: self.ctx[k] for k in ('space', 'task', 'session', 'account', 'cwd')}, **changes}

    def history(self, ident='one', **changes):
        return {'id': ident, 'at': 1, 'key': 'original', 'space': 'A', 'account': self.ctx['account'],
                'command': 'git status', 'source': 'user', 'decision': 'allow', **changes}

    def write(self, name, rows):
        path = self.store / name
        path.write_text(json.dumps(rows, indent=2) + '\n')
        return path

    def evidence(self):
        return {p.name: p.read_bytes() for p in self.store.iterdir() if p.is_file()}

    # Re-run these two exact assertions against the original manager's routes
    # in a clean archive. They reproduce mutation and false empty respectively.
    def test_expired_list_refresh_preserves_all_policy_bytes(self):
        self.write('rules.json', [self.rule(), self.rule('expired', expires=1)])
        self.write('history.json', [self.history()])
        self.write('overrides.json', {'fixture': {'mode': 'rules', 'expires': 1}})
        before = self.evidence()
        result = self.observe('rules', '--space', 'A')
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual([r['id'] for r in json.loads(result.stdout)['rows']], ['one'])
        self.assertEqual(self.evidence(), before, 'Refresh changed stored approval evidence')

    def test_malformed_history_refresh_is_a_failure_not_empty(self):
        path = self.store / 'history.json'
        path.write_text('{broken')
        before = self.evidence()
        result = self.observe('history')
        self.assertNotEqual(result.returncode, 0, 'Unreadable history appeared as a fresh empty list')
        self.assertEqual(self.evidence(), before)

    def test_scope_empty_expiry_inheritance_and_legacy_history(self):
        self.write('rules.json', [self.rule(), self.rule('other', space='B'), self.rule('global', scope='global', account='', cwd='', space=''), self.rule('old', expires=1)])
        legacy = self.history('old', space=''); del legacy['id']
        self.write('history.json', [legacy, self.history('other', space='B')])
        before = self.evidence()
        rules = json.loads(self.observe('rules', '--space', 'A').stdout)
        self.assertEqual(rules['space'], 'A'); self.assertTrue(rules['complete'])
        self.assertEqual(rules['expired'], 1)
        self.assertEqual([(r['id'], r['inherited']) for r in rules['rows']], [('one', False), ('global', True)])
        history = json.loads(self.observe('history', '--space', 'A').stdout)
        expected = hashlib.sha256(json.dumps([legacy['key'], legacy['at'], legacy['source']]).encode()).hexdigest()[:16]
        self.assertEqual([r['id'] for r in history['rows']], [expected])
        missing_seed = json.loads(self.observe('history', '--space', 'A', '--id', expected).stdout)
        self.assertTrue(missing_seed['complete']); self.assertIn('info_error', missing_seed)
        self.assertEqual(self.evidence(), before)
        self.write('history.json', [])
        empty = json.loads(self.observe('history').stdout)
        self.assertEqual(empty['rows'], []); self.assertTrue(empty['complete'])
        self.assertNotEqual(empty['revision'], history['revision'])
        for p in self.store.iterdir(): p.unlink()
        self.store.rmdir()
        absent = json.loads(self.observe('rules').stdout)
        self.assertEqual(absent['rows'], []); self.assertIsNone(absent['store']); self.assertFalse(self.store.exists())

    def test_busy_lock_invalid_records_partial_and_oversized_are_nonzero(self):
        self.write('rules.json', [self.rule()]); lock = self.store / '.lock'
        lock.write_text('fixture writer'); os.utime(lock, (1, 1))
        before = self.evidence()
        self.assertNotEqual(self.observe('rules').returncode, 0)
        self.assertEqual(self.evidence(), before)  # never steal even an old lock
        lock.unlink()
        for raw in ('null', '[{}]', '[{"id":"x","id":"y"}]', json.dumps([self.rule(),self.rule()]),
                    json.dumps([self.rule(expires=float('nan'))]), ' '*(4*1024*1024+1)):
            path = self.store / 'rules.json'; path.write_text(raw)
            self.assertNotEqual(self.observe('rules').returncode, 0)
            self.assertEqual(path.read_text(), raw); self.assertFalse(lock.exists())
        self.write('history.json', [self.history(), self.history()])
        self.assertNotEqual(self.observe('history').returncode, 0)

    def test_full_history_revision_detects_an_out_of_scope_change(self):
        first = self.history(); other = self.history('other', space='B')
        self.write('history.json', [first, other]); first_snapshot = json.loads(self.observe('history', '--space', 'A').stdout)
        self.write('history.json', [first, {**other, 'command': 'git diff'}]); second = json.loads(self.observe('history', '--space', 'A').stdout)
        self.assertEqual(first_snapshot['rows'], second['rows']); self.assertNotEqual(first_snapshot['revision'], second['revision'])

    def test_request_observation_never_reconstructs_context_or_answers(self):
        req = {'tool_name': 'Bash', 'tool_input': {'command': 'git status'}, 'cwd': self.ctx['cwd']}
        folder = self.app / 'data/chat-asks'; path = folder / 'req/fixture.json'; path.parent.mkdir(parents=True)
        path.write_text(json.dumps(req)); side = path.with_suffix('.context')
        args = ('--request', str(path), '--terminal', 'fixture', '--hash', A.status_key(req))
        run = lambda: self.run_cli('observe-request', *args)
        self.assertNotEqual(run().returncode, 0); self.assertFalse(side.exists())
        ctx = {**self.ctx, 'request_key': A.request_key(req)}; side.write_text(json.dumps(ctx))
        before = (path.read_bytes(), side.read_bytes())
        out = json.loads(run().stdout); self.assertTrue(out['complete']); self.assertEqual(out['context'], ctx)
        self.assertEqual((path.read_bytes(), side.read_bytes()), before)
        self.assertFalse((folder/'ans').exists()); self.assertFalse((folder/'end').exists())
        answer = folder/'ans'/path.name; answer.parent.mkdir(); answer.write_text('fixture receipt')
        self.assertNotEqual(run().returncode, 0); self.assertEqual(answer.read_text(), 'fixture receipt'); answer.unlink()
        path.write_text(json.dumps({**req, 'cwd': '/different'})); self.assertNotEqual(run().returncode, 0)
        path.write_text(json.dumps(req)); side.write_text(json.dumps({**ctx, 'terminal': 'replacement'})); self.assertNotEqual(run().returncode, 0)
