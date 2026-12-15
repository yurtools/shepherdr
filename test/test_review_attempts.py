import home_guard  # noqa: F401
import argparse
import copy
import io
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from contextlib import redirect_stdout
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'mods/tasks/bin'))
from herdr_task import base, commands, features, settings, store, launch, templates, admission as A
try:
    from herdr_task import review_attempts as R
except ImportError:
    R = None  # same retention repro can run against the pre-fix tree


class ReviewAttempts(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.repo, self.wt, self.tasks = self.root / 'repo', self.root / 'work', self.root / 'tasks'
        self.git(self.root, 'init', '-q', '-b', 'main', str(self.repo))
        self.git(self.repo, 'commit', '--allow-empty', '-qm', 'base')
        self.git(self.repo, 'worktree', 'add', '-qb', 'task/1', str(self.wt))
        self.git(self.wt, 'commit', '--allow-empty', '-qm', 'change')
        self.head = self.git(self.wt, 'rev-parse', 'HEAD')
        self.when = base.now()
        self.owner = 'fixture-core'
        self.core_pid = 100
        self.worker = dict(address='t1', name='worker', parent='t0', state='live', pid=11,
                           created_ms=self.when - 1000, cwd=str(self.wt),
                           foreground={'name': 'claude', 'pid': 111},
                           labels={'herdr.task.space': 'sp1', 'herdr.role': 'worker',
                                   'herdr.agent': 'claude', 'herdr.owner': 't0'})
        self.rows = {'t1': self.worker}
        self.calls = []
        self.launch_status = 'ok'
        self.allocate = True
        self.stop_status = 'ok'
        self.stop_finishes = True
        self.read_status = 'ok'
        self.on_run = None
        self.on_read = None
        self.on_wait = None
        self.on_kill = None
        self.outputs = []
        self.max_rounds = 3
        # Only a synthetic profile path, never a credential. The frozen
        # command is exactly the command rendered in the worker's brief.
        self.rv = settings.reviewer_command('codex', 'gpt-test', 'high', str(self.wt), home=str(self.root / 'profile'))
        self.patches = [
            patch.object(A, 'directory', lambda: self.root / 'admission'),
            patch.object(store, 'STORE', str(self.tasks)),
            patch.object(base, 'STORE', str(self.tasks)),
            patch.object(settings, 'review_limits', lambda *_: (True, self.max_rounds)),
            patch.object(commands, 'review_limits', lambda *_: (True, self.max_rounds)),
            patch.object(commands, 'view', lambda s, t, *_: dict(t)),
            patch.object(features, 'owner_id', lambda: self.owner),
            patch.object(settings, 'validate_account', lambda *_: None),
            patch.dict(os.environ, {'HC_TERMINAL_ID': 't1'}),
        ]
        if R:
            self.patches += [patch.object(R, 'hc', self.hc),
                             patch.object(R, 'say', lambda args, data, text: self.outputs.append(copy.deepcopy(data)))]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)
        with store.Store(store.locate(str(self.repo))) as s:
            t = s.new('Fixture review', mode='worktree')
            t.update(state='running', space='sp1', started=self.when - 500,
                     worktree=str(self.wt), branch='task/1', base='main', review_gate=True,
                     agents=[{'address': 't1', 'parent': 't0', 'at': self.when,
                              'agent': 'claude', 'argv': ['claude'],
                              'brief_reviewer': {'agent': 'codex', 'command': self.rv}}])
            self.key, self.ref = s.key(t), s.ref(t)
            self.path = s.path
            s.dirty = True
        self.worker['labels']['herdr.task'] = self.key
        os.environ['HERDR_BROWSER_TASK'] = self.key

    def git(self, cwd, *args):
        return subprocess.run(['git', '-C', str(cwd), *args], check=True, capture_output=True, text=True).stdout.strip()

    def task(self):
        return json.loads(Path(self.path).read_text())['tasks'][0]

    def args(self, **kwargs):
        return argparse.Namespace(**dict({'id': self.ref, 'folder': str(self.repo), 'json': True,
                                           'round': 1, 'prompt': 'Synthetic findings only', 'retry': None,
                                           'attempt': None, 'wait': 0, 'report': 'No blockers', 'commit': None}, **kwargs))

    def actions(self, name):
        return [argv for argv, _ in self.calls if argv[0] == name]

    def helper(self, attempt=None):
        return next(k for k in self.rows.values() if k.get('labels', {}).get('herdr.review.attempt') ==
                    (attempt or self.task()['review_attempts'][-1]['attempt']))

    def done(self, k):
        k.update(status={'state': 'idle'}, turn=1, status_ms=k['created_ms'] + 5)

    def stopped(self, k, reason='killed'):
        k.update(state='finished', foreground=None, reason=reason, exit_code=0, pid=None)

    def hc(self, *argv, **kwargs):
        self.calls.append((argv, kwargs))
        kind = argv[0]
        if argv[:2] == ('server', 'status'):
            return 'ok', {'core': {'id': self.owner}, 'pid': self.core_pid}
        if kind == 'get':
            return 'ok', copy.deepcopy(self.rows.get(argv[1], {}))
        if kind == 'ls':
            rows = self.rows.values()
            if '--all' not in argv:
                rows = [x for x in rows if x['state'] == 'live']
            if '--label' in argv:
                label, val = argv[argv.index('--label') + 1].split('=', 1)
                rows = [x for x in rows if x['labels'].get(label) == val]
            return 'ok', {'terminals': copy.deepcopy(list(rows))}
        if kind == 'run':
            if self.on_run:
                self.on_run()
            if not self.allocate:
                return self.launch_status, None
            addr = f't{len(self.rows) + 1}'
            lb = dict(argv[i+1].split('=', 1) for i, arg in enumerate(argv) if arg == '--label')
            self.rows[addr] = dict(address=addr, name=argv[argv.index('--name')+1],
                                   parent=argv[argv.index('--parent')+1], cwd=argv[argv.index('--cwd')+1],
                                   created_ms=base.now(), state='live', pid=200+len(self.rows), die_with_parent=True,
                                   foreground={'name': lb['herdr.agent'], 'pid': 300+len(self.rows)},
                                   status={'state': 'working'}, turn=0, status_ms=base.now(), labels=lb)
            return self.launch_status, {'address': addr} if self.launch_status == 'ok' else None
        if kind == 'wait':
            if self.on_wait:
                self.on_wait()
            return 'unknown', None
        if kind == 'read':
            if self.on_read:
                self.on_read()
            return self.read_status, 'Synthetic review: no blockers.' if self.read_status == 'ok' else None
        if kind == 'kill':
            k = next(k for k in self.rows.values() if k['name'] == argv[1])
            # The real locked task list must already contain the round and
            # one-shot stop claim before any external stop.
            t = self.task()
            a = t['review_attempts'][-1]
            self.assertEqual(a['stop'], 'dispatching')
            self.assertTrue(a['recorded'])
            self.assertEqual(t['reviews'][-1]['attempt'], a['attempt'])
            self.assertEqual(t['reviews'][-1]['head'], a['head'])
            if self.on_kill:
                self.on_kill()
            if self.stop_finishes:
                self.stopped(k)
            return self.stop_status, {}
        self.fail(f'Unexpected mock hc operation: {argv}')

    def start(self, **kwargs):
        R.cmd_start(self.args(**kwargs))
        return self.outputs[-1]['attempt']

    def check(self, attempt=None, **kwargs):
        R.cmd_check(self.args(attempt=attempt, **kwargs))
        return self.outputs[-1]

    def finish(self, attempt, **kwargs):
        R.cmd_finish(self.args(attempt=attempt, **kwargs))
        return self.outputs[-1]

    def ready_reason(self):
        with store.Store(store.locate(str(self.repo))) as s:
            t = s.find(self.ref)
            t['head'] = self.head
            return commands.review_refusal(s, t, str(self.wt))

    def unrelated(self, name='other-helper', role='helper', address='t9', parent='t1'):
        k = dict(address=address, name=name, parent=parent, state='live', pid=71, created_ms=self.when,
                 labels={'herdr.task': self.key, 'herdr.role': role},
                 cwd=str(self.wt), foreground={'name': 'claude', 'pid': 72})
        self.rows[address] = k
        return k

    def test_reboot_pause_blocks_new_review_without_mutation_and_cancel_allows_start(self):
        from herdr_task import admission as A
        with patch.object(A, 'directory', lambda: self.root / 'admission'):
            A.control('hold', 'review-prepare', revision=A.status()['revision'])
            before = self.task()
            with self.assertRaisesRegex(A.Refused, 'preparing for reboot'):
                self.start()
            self.assertEqual(self.actions('run'), [])
            self.assertEqual(self.task(), before)
            A.control('cancel', 'review-prepare')
            self.start()
            self.assertEqual(len(self.actions('run')), 1)

    def test_pause_and_cancel_during_preflight_does_not_replay_old_review_intent(self):
        original = R.listing
        paused = False
        def listing(*args):
            nonlocal paused
            if not paused:
                paused = True
                A.control('hold', 'review-prepare', revision=A.status()['revision'])
                A.control('cancel', 'review-prepare')
            return original(*args)
        with patch.object(R, 'listing', side_effect=listing):
            attempt = self.start()
        self.assertEqual(self.actions('run'), [])
        self.assertEqual(self.outputs[-1]['state'], 'not-invoked')
        self.assertTrue(self.task()['review_attempts'][-1]['closed'])
        self.assertIn('predates preparation', self.outputs[-1]['message'])
        self.assertFalse(A.status()['attempts'])
        # A new deliberate retry has the new preparation epoch.
        self.start(retry=attempt)
        self.assertEqual(len(self.actions('run')), 1)

    def test_failed_post_allocation_save_keeps_scoped_receipt_until_exact_check(self):
        original = R.save
        saves = 0
        def failing_save(s):
            nonlocal saves
            saves += 1
            if saves == 2:
                raise OSError('failed durable save')
            return original(s)
        with patch.object(R, 'save', side_effect=failing_save):
            with self.assertRaisesRegex(OSError, 'failed durable save'):
                self.start()
        attempt = self.task()['review_attempts'][-1]['attempt']
        relevant = [c for c in A.status()['attempts'].values() if c['kind'] == 'review-launch:' + attempt]
        self.assertEqual(len(relevant), 1)
        self.assertEqual(relevant[0]['phase'], 'uncertain')
        unrelated, *_ = A.acquire('worker-launch', scope='task:unrelated#1', launch=True)
        A.transition(unrelated, 'dispatching')
        A.transition(unrelated, 'uncertain')
        self.check(attempt)
        remaining = A.status()['attempts']
        self.assertFalse(any(c['kind'] == 'review-launch:' + attempt for c in remaining.values()))
        self.assertEqual(remaining[unrelated]['phase'], 'uncertain')
        self.assertEqual(len(self.actions('run')), 1)

    def test_reboot_pause_allows_existing_review_finish(self):
        from herdr_task import admission as A
        with patch.object(A, 'directory', lambda: self.root / 'admission'):
            attempt = self.start()
            self.done(self.helper(attempt))
            self.check(attempt)
            A.control('hold', 'review-prepare', revision=A.status()['revision'])
            self.finish(attempt)
            self.assertTrue(self.task()['review_attempts'][-1]['recorded'])
            self.assertEqual(len(self.actions('run')), 1)

    def test_recorded_round_retires_worker_owned_helper(self):
        """Regression: worker stays live; recording a genuine completed child
        must retire that child, not rely on a later reminder in its brief."""
        other = self.unrelated()
        if R is None:
            child = self.unrelated('fixture-review', 'reviewer', 't2')
            self.done(child)
            with redirect_stdout(io.StringIO()):
                commands.cmd_reviewed(self.args())
        else:
            attempt = self.start()
            child = self.helper(attempt)
            self.done(child)
            self.assertEqual(self.check(attempt)['state'], 'collected')
            self.assertEqual(child['state'], 'live', 'not stopped before recording')
            self.assertEqual(self.finish(attempt)['state'], 'closed')
            self.assertEqual(self.finish(attempt)['state'], 'closed', 'repeat is observation only')
            self.assertEqual(len(self.actions('kill')), 1)
            self.assertIn('Synthetic review', self.task()['review_attempts'][0]['collection']['report'])
            self.assertIsNone(self.ready_reason())
        self.assertEqual(len(self.task()['reviews']), 1)
        self.assertEqual(self.worker['state'], 'live')
        self.assertEqual(other['state'], 'live')
        self.assertEqual(child['state'], 'finished', 'recorded ordinary reviewer remained live')

    def test_concurrent_same_round_claim_and_distinct_next_round(self):
        entered, release = threading.Event(), threading.Event()
        errors = []
        def launch_block():
            entered.set()
            self.assertTrue(release.wait(5))
        self.on_run = launch_block
        def start_thread():
            try:
                self.start()
            except Exception as e:
                errors.append(e)
        thread = threading.Thread(target=start_thread)
        thread.start()
        try:
            self.assertTrue(entered.wait(5))
            a = self.start()
            self.assertEqual(self.outputs[-1]['state'], 'pending')
            self.assertEqual(len(self.actions('run')), 1)
        finally:
            release.set()
            thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(errors, [])
        self.on_run = None
        self.done(self.helper(a))
        self.check(a)
        self.finish(a)
        with self.assertRaises(base.Fail):
            self.start()
        self.git(self.wt, 'commit', '--allow-empty', '-qm', 'fix')
        b = self.start(round=2)
        self.assertNotEqual(a, b)
        self.assertNotEqual(self.helper(a)['name'], self.helper(b)['name'])
        self.assertEqual(len(self.actions('run')), 2)
        self.assertEqual(len(self.task()['reviews']), 1)

    def test_exact_settings_and_worker_parent(self):
        a = self.start()
        argv = self.actions('run')[0]
        self.assertEqual(list(argv[argv.index('--')+1:-1]), shlex.split(self.rv))
        self.assertIn('--sandbox read-only --ask-for-approval never', self.rv)
        self.assertIn('model_reasoning_effort=', self.rv)
        self.assertIn(self.head, argv[-1])
        self.assertEqual(argv[argv.index('--parent')+1], 't1')
        self.assertNotIn('--keep', argv)
        self.assertNotIn('--outlive-parent', argv)
        self.assertEqual(self.task()['review_attempts'][0]['binding']['worker']['address'], 't1')
        self.assertEqual(self.task()['review_attempts'][0]['attempt'], a)

    def test_claude_plan_mode_uses_frozen_line(self):
        command = settings.reviewer_command('claude', 'opus', 'high', str(self.wt))
        with store.Store(store.locate(str(self.repo))) as s:
            s.find(self.ref)['agents'][-1]['brief_reviewer'] = {'agent': 'claude', 'command': command}
            s.dirty = True
        self.start()
        argv = self.actions('run')[0]
        self.assertEqual(list(argv[argv.index('--')+1:-1]), shlex.split(command))
        self.assertIn('--permission-mode plan', command)

    def test_brief_freezes_resolved_reviewer_not_later_settings_reads(self):
        first = {'agent': 'codex', 'command': self.rv, 'model': 'gpt-test', 'effort': 'high'}
        row = {'label': 'Reviewer', 'text': 'start it as `' + self.rv + '`', 'value': first, 'by': None}
        t = {}
        with patch.object(settings, 'task_settings', return_value=[row]), patch.object(settings, 'sandbox_word', return_value=None):
            words = settings.settings_block(None, t, argv=['claude'], live=True, keep_reviewer=True)
        self.assertIn(self.rv, words)
        self.assertEqual(t['brief_reviewer'], first)
        newer = dict(row, value={'agent': 'claude', 'command': 'claude --permission-mode plan'})
        with patch.object(settings, 'task_settings', return_value=[newer]), patch.object(settings, 'sandbox_word', return_value=None):
            settings.settings_block(None, t, argv=['claude'])
        self.assertEqual(t['brief_reviewer'], first)

    def test_finish_records_claimed_commit_not_later_head(self):
        a = self.start()
        self.done(self.helper(a))
        self.check(a)
        self.git(self.wt, 'commit', '--allow-empty', '-qm', 'later fix')
        self.finish(a)
        self.assertEqual(self.task()['reviews'][0]['head'], self.head)
        self.head = self.git(self.wt, 'rev-parse', 'HEAD')
        self.assertIn("isn't reviewed", self.ready_reason())

    def test_lost_receipt_reconciles_existing_allocation_once(self):
        self.launch_status = 'unknown'
        a = self.start()
        self.assertEqual(self.outputs[-1]['state'], 'unknown')
        self.assertEqual(self.start(), a)
        self.done(self.helper(a))
        self.assertEqual(self.check()['state'], 'collected')
        self.assertEqual(self.finish(a)['state'], 'closed')
        from herdr_task import admission as A
        self.assertFalse(any(c['kind'] == 'review-launch:' + a for c in A.status()['attempts'].values()))
        self.assertEqual(len(self.actions('run')), 1)
        self.assertEqual(len(self.actions('kill')), 1)

    def test_denied_failed_timeout_with_no_receipt_do_not_release(self):
        # The core CLI has no authoritative no-dispatch error contract. A
        # nonzero, denied, busy or timed-out response is equally uncertain.
        self.allocate = False
        self.launch_status = 'unknown'
        a = self.start()
        self.assertEqual(self.check(a)['state'], 'unknown')
        self.assertFalse(self.check(a)['closed'])
        self.assertEqual(self.start(retry=a), a)
        self.assertEqual(len(self.actions('run')), 1)
        self.assertEqual(len(self.actions('kill')), 0)
        self.assertFalse(self.task().get('reviews'))
        self.assertIn('unresolved', self.ready_reason())

    def test_not_invoked_and_definitely_stopped_retry_same_round(self):
        self.allocate = False
        self.launch_status = 'not-invoked'
        a = self.start()
        self.assertTrue(self.outputs[-1]['closed'])
        with self.assertRaises(base.Fail):
            self.start()
        self.allocate = True
        self.launch_status = 'ok'
        b = self.start(retry=a)
        self.assertNotEqual(a, b)
        self.stopped(self.helper(b), 'exited')
        self.assertTrue(self.check(b)['closed'])
        c = self.start(retry=b)
        self.assertNotIn(c, (a, b))
        self.assertFalse(self.task().get('reviews'))
        self.assertEqual(len(self.actions('kill')), 0)

    def test_unmanaged_reviewer_is_not_adopted_or_stopped(self):
        other = self.unrelated('old-review', 'reviewer')
        self.done(other)
        a = self.start()
        self.assertEqual(self.outputs[-1]['state'], 'not-invoked')
        self.assertTrue(self.check(a)['closed'])
        self.assertFalse(self.actions('run'))
        self.assertFalse(self.actions('kill'))
        self.assertEqual(other['state'], 'live')

    def test_busy_startup_and_stale_status_do_not_collect_or_stop(self):
        a = self.start()
        k = self.helper(a)
        self.assertEqual(self.check(a, wait=15)['state'], 'busy')
        self.assertEqual(self.actions('wait')[0][-1], '15')
        k['status'] = {'state': 'blocked'}
        self.assertEqual(self.check(a)['state'], 'busy')
        k['status'] = {'state': 'idle'}
        self.assertEqual(self.check(a)['state'], 'unknown')  # turn zero
        self.done(k)
        k['status_ms'] = k['created_ms'] - 1
        self.assertEqual(self.check(a)['state'], 'unknown')
        self.done(k)
        k['foreground'] = {'name': 'bash', 'pid': 29, 'argv': ['bash', '-i']}
        self.assertEqual(self.check(a)['state'], 'unknown')  # retained status, not completed CLI
        self.assertFalse(self.actions('read'))
        with self.assertRaises(base.Fail):
            self.finish(a)
        self.assertFalse(self.actions('kill'))

    def test_read_timeout_and_replacement_never_adopt(self):
        a = self.start()
        k = self.helper(a)
        self.done(k)
        self.read_status = 'unknown'
        self.assertEqual(self.check(a)['state'], 'unknown')
        original = self.task()['review_attempts'][0]['helper']
        self.read_status = 'ok'
        k.update(created_ms=k['created_ms'] + 10, pid=k['pid'] + 1)
        self.done(k)
        self.assertEqual(self.check(a)['state'], 'unknown')
        self.assertEqual(self.task()['review_attempts'][0]['helper'], original)
        self.assertFalse(self.task()['review_attempts'][0].get('closed'))
        with self.assertRaises(base.Fail):
            self.finish(a)
        self.assertFalse(self.actions('kill'))

    def test_wrong_owner_machine_worker_and_feature_do_not_mutate(self):
        a = self.start()
        before = self.task()
        self.core_pid += 1
        with self.assertRaises(base.Fail):
            self.check(a)
        self.core_pid -= 1
        self.owner = 'different-core'
        with self.assertRaises(base.Fail):
            self.check(a)
        self.owner = 'fixture-core'
        with patch.dict(os.environ, {'HC_TERMINAL_ID': 'peer/t1'}):
            with self.assertRaises(base.Fail):
                self.check(a)
        with patch.dict(os.environ, {'HERDR_BROWSER_TASK': 'another#1'}):
            with self.assertRaises(base.Fail):
                self.check(a)
        self.worker['pid'] += 1
        with self.assertRaises(base.Fail):
            self.check(a)
        self.worker['pid'] -= 1
        self.worker['labels']['herdr.feature'] = 'wrong-feature'
        with self.assertRaises(base.Fail):
            self.check(a)
        self.assertEqual(self.task(), before)
        self.assertFalse(self.actions('kill'))

    def test_feature_binding_preserved_without_assistant_wait(self):
        scope = dict(owner=self.owner, space='sp1', feature='f1', creation='c1', request='r1', session='s1')
        with store.Store(store.locate(str(self.repo))) as s:
            s.find(self.ref).update(feature='f1', featureOwner=scope)
            s.dirty = True
        self.worker['labels'].update({'herdr.feature': 'f1', 'herdr.feature.binding': json.dumps(scope)})
        a = self.start()
        self.assertEqual(self.task()['review_attempts'][0]['binding']['feature_owner'], scope)
        self.done(self.helper(a))
        self.check(a)
        self.finish(a)
        self.assertFalse(any(c[:2] == ('get', 't0') for c, _ in self.calls))

    def test_wrong_helper_parent_machine_or_labels_never_close_or_kill(self):
        a = self.start()
        k = self.helper(a)
        self.done(k)
        self.check(a)
        for field, value in [('parent', 't99'), ('name', 'replacement'), ('cwd', '/wrong')]:
            old = k[field]
            k[field] = value
            self.assertEqual(self.check(a)['state'], 'unknown')
            with self.assertRaises(base.Fail):
                self.finish(a)
            k[field] = old
        original = k['labels']['herdr.role']
        k['labels']['herdr.role'] = 'helper'
        self.assertEqual(self.check(a)['state'], 'unknown')
        k['labels']['herdr.role'] = original
        replacement = copy.deepcopy(k)
        replacement['address'] = 'peer/t2'
        self.rows[replacement['address']] = replacement
        self.assertEqual(self.check(a)['state'], 'unknown')
        self.assertFalse(self.actions('kill'))
        self.assertFalse(self.task().get('reviews'))

    def test_stop_timeout_never_replays_and_reconciles_exact_exit(self):
        a = self.start()
        k = self.helper(a)
        self.done(k)
        self.check(a)
        self.stop_status = 'unknown'
        self.stop_finishes = False
        self.assertEqual(self.finish(a)['state'], 'pending')
        self.assertEqual(len(self.task()['reviews']), 1)
        self.assertIn('unresolved', self.ready_reason())
        self.assertEqual(self.finish(a)['state'], 'pending')
        self.assertEqual(self.check(a)['state'], 'pending')
        self.assertEqual(len(self.actions('kill')), 1)
        self.stopped(k)
        self.assertTrue(self.check(a)['closed'])
        self.assertIsNone(self.ready_reason())

    def test_stop_lost_reply_but_confirmed_finished(self):
        a = self.start()
        self.done(self.helper(a))
        self.check(a)
        self.stop_status = 'unknown'
        self.assertTrue(self.finish(a)['closed'])
        self.assertEqual(len(self.actions('kill')), 1)

    def test_concurrent_finish_has_one_round_and_one_stop(self):
        a = self.start()
        self.done(self.helper(a))
        self.check(a)
        entered, release = threading.Event(), threading.Event()
        errors = []
        def delay():
            entered.set()
            self.assertTrue(release.wait(5))
        self.on_kill = delay
        def finish_thread():
            try:
                self.finish(a)
            except Exception as e:
                errors.append(e)
        thread = threading.Thread(target=finish_thread)
        thread.start()
        try:
            self.assertTrue(entered.wait(5))
            self.assertEqual(self.finish(a)['state'], 'pending')
            self.assertEqual(len(self.task()['reviews']), 1)
            self.assertEqual(len(self.actions('kill')), 1)
        finally:
            release.set()
            thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(errors, [])
        self.assertTrue(self.check(a)['closed'])

    def test_missing_history_is_not_finished(self):
        a = self.start()
        k = self.helper(a)
        self.done(k)
        self.check(a)
        del self.rows[k['address']]
        self.assertEqual(self.check(a)['state'], 'unknown')
        with self.assertRaises(base.Fail):
            self.finish(a)
        self.assertEqual(self.start(), a)
        self.assertFalse(self.actions('kill'))

    def test_foreground_replacement_is_not_collected(self):
        a = self.start()
        k = self.helper(a)
        k['foreground']['pid'] += 1
        self.done(k)
        self.assertEqual(self.check(a)['state'], 'unknown')
        self.assertFalse(self.actions('read'))
        self.assertFalse(self.actions('kill'))

    def test_ready_worker_claim_reopens_for_review(self):
        with store.Store(store.locate(str(self.repo))) as s:
            s.find(self.ref).update(state='ready', back={'auto': True})
            s.dirty = True
        self.start()
        t = self.task()
        self.assertEqual(t['state'], 'running')
        self.assertFalse(t['back'].get('auto'))
        self.assertIn('unresolved', self.ready_reason())

    def test_busy_after_collection_refuses_record_and_stop(self):
        a = self.start()
        k = self.helper(a)
        self.done(k)
        self.check(a)
        k['status'] = {'state': 'working'}
        with self.assertRaises(base.Fail):
            self.finish(a)
        self.assertFalse(self.task().get('reviews'))
        self.assertFalse(self.actions('kill'))

    def test_dependent_helper_prevents_stop(self):
        a = self.start()
        k = self.helper(a)
        self.done(k)
        self.check(a)
        self.unrelated(parent=k['address'])
        self.assertEqual(self.finish(a)['state'], 'pending')
        self.assertFalse(self.actions('kill'))
        self.assertEqual(len(self.task()['reviews']), 1)

    def test_stale_attempt_cannot_record_after_replacement(self):
        a = self.start()
        k = self.helper(a)
        self.done(k)
        self.check(a)
        self.stopped(k)
        self.check(a)
        b = self.start(retry=a)
        with self.assertRaises(base.Fail):
            self.finish(a)
        self.assertNotEqual(a, b)
        self.assertFalse(self.task().get('reviews'))
        self.assertFalse(self.actions('kill'))

    def test_existing_legacy_record_and_gate_compatible(self):
        # A prior worker has no frozen Reviewer line in its record.
        with store.Store(store.locate(str(self.repo))) as s:
            rv = s.find(self.ref)['agents'][-1].pop('brief_reviewer')
            s.dirty = True
        with redirect_stdout(io.StringIO()):
            commands.cmd_reviewed(self.args())
        self.assertEqual(len(self.task()['reviews']), 1)
        self.assertIsNone(self.ready_reason())
        with store.Store(store.locate(str(self.repo))) as s:
            s.find(self.ref)['agents'][-1]['brief_reviewer'] = rv
            s.dirty = True
        with self.assertRaises(base.Fail):
            commands.cmd_reviewed(self.args())
        a = self.start(round=2)
        with self.assertRaises(base.Fail):
            commands.cmd_reviewed(self.args())
        self.stopped(self.helper(a))
        self.check(a)
        self.assertEqual(len(self.task()['reviews']), 1)

    def test_wait_does_not_hold_store_and_lock_timeout_is_bounded(self):
        a = self.start()
        def wait():
            with store.Store(store.locate(str(self.repo)), lock_timeout=.1):
                pass
        self.on_wait = wait
        self.check(a, wait=15)
        with store.Store(store.locate(str(self.repo))):
            start = time.monotonic()
            with patch.object(R, 'LOCK_TIMEOUT', .05):
                with self.assertRaises(base.Fail):
                    self.check(a)
            self.assertLess(time.monotonic() - start, 1)

    def test_hc_command_json_flag_and_timeout(self):
        # Exercise the actual bounded adapter, not the fake core.
        proc = MagicMock(returncode=0)
        proc.communicate.return_value = ('{"address":"t2"}', '')
        with patch.object(R, 'hc', R_HC), patch.object(base, 'guard'), patch.object(
                subprocess, 'Popen', return_value=proc) as run:
            self.assertEqual(R.hc('run', '--bg', '--', 'codex', 'prompt'), ('ok', {'address': 't2'}))
            self.assertEqual(run.call_args.args[0], ['hc', 'run', '--bg', '--json', '--', 'codex', 'prompt'])
            proc.communicate.assert_called_with(timeout=R.TIMEOUT)
            proc.communicate.side_effect = subprocess.TimeoutExpired('hc', R.TIMEOUT)
            self.assertEqual(R.hc('kill', 'rev-example'), ('unknown', None))
            proc.kill.assert_called_once()
            proc.wait.assert_called_with(timeout=2)
            proc.communicate.side_effect = OSError()
            self.assertEqual(R.hc('run', '--', 'codex'), ('unknown', None))
            proc.communicate.side_effect = None
            proc.returncode = 1
            self.assertEqual(R.hc('run', '--', 'codex'), ('unknown', None))
            run.side_effect = FileNotFoundError()
            self.assertEqual(R.hc('run', '--', 'codex'), ('not-invoked', None))

    def test_template_migration_and_no_new_claude_allow_rule(self):
        words = templates.WORKER_MD
        self.assertIn('review-finish', words)
        self.assertIn(templates.WORKER_MD_BEFORE_RECEIPTS, templates.OLD_WORKERS)
        for verb in ('review-start', 'review-check', 'review-finish'):
            command = f'/x/herdr-task {verb} A-1'
            self.assertTrue(launch.own_command('/x/herdr-task', command, True))
            self.assertFalse(launch.own_command('/x/herdr-task', command, False))
            self.assertNotIn(f'Bash(/x/herdr-task {verb}:*)', launch.own_rules('/x/herdr-task'))


R_HC = R.hc if R else None
