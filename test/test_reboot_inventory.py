"""Read-only managed inventory: guarded real catalog/task/log files, fake core.

The fake records only read RPCs. Its PIDs/start observations are illustrative,
not proof of core atomicity or of a real agent running.
"""
import home_guard  # noqa: F401
import copy
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

import test_remote_session_recovery as recovery
from herdr_task import features as F, feature_launch as L, feature_session as S, feature_tasks as FT, revive as R, reboot as B, store

CORE = recovery.CORE
METHODS = sorted(B.READ_METHODS | {'terminal.kill', 'terminal.send', 'terminal.wait'})


class FakeCore:
    def __init__(self, test):
        self.test = test
        self.calls = []
        self.hello = dict(core={'id': CORE}, version='0.1.21', generation=1, features=['status'], methods=METHODS, framed=False)
        self.schema = dict(info={'version': '0.1.21'}, methods=[{'name': m} for m in METHODS])
        self.status = dict(core={'id': CORE}, version='0.1.21', pid=99, uptime_ms=200)
        self.docs = {'herdr-app': {'version': 1, 'value': {'spaces': [{'id': 's1', 'folder': test.cwd, 'tabs': []}]}},
                     'shepherdr': {'version': 0, 'value': None}}
        self.hook = lambda *_: None

    def call(self, method, params=None):
        params = params or {}
        self.test.assertIn(method, B.READ_METHODS)
        self.test.assertNotIn('on', params)
        self.test.assertNotIn('caller', params)
        self.calls.append((method, params))
        self.hook(method, params)
        if method == 'hello':
            value = self.hello
        elif method == 'rpc.discover':
            value = self.schema
        elif method == 'server.status':
            value = {**self.status, 'live': sum(k['state'] == 'live' and '/' not in k['address'] for k in self.test.terms.values())}
        elif method == 'doc.get':
            value = self.docs[params['name']]
        elif method == 'terminal.get':
            self.test.assertNotIn('/', params['terminal'])
            value = self.test.terms[params['terminal']]
        elif method == 'terminal.list':
            rows = [k for k in self.test.terms.values() if (params.get('all') or k['state'] == 'live') and
                    all(k['labels'].get(key) == val for key, val in params.get('labels', {}).items())]
            value = {'terminals': [{key: val for key, val in k.items() if key != 'foreground'} for k in rows], 'hidden_finished': 0}
            if getattr(self, 'duplicate', False) and rows:
                value['terminals'].append(value['terminals'][0])
        return copy.deepcopy(value)


class Inventory(unittest.TestCase):
    def patch(self, obj, name, value):
        patch = mock.patch.object(obj, name, value)
        patch.start()
        self.addCleanup(patch.stop)

    def setUp(self):
        recovery.RemoteRecovery.setUp(self)
        self.patch(F, 'owner_id', lambda: CORE)
        self.core = FakeCore(self)
        self.app.joinpath('shared.json').write_text(json.dumps({'coordinator.slots': {'slot': {'space': 's1', 'folder': self.cwd}}}))
        self.k['labels']['herdr.chat.origin'] = 'slot:slot'
        self.k['die_with_parent'] = False
        self.k['labels'][R.LABEL] = json.dumps(R.record_of(self.k))  # existing scheduler's local saved record
        self.tasks = self.root / 'tasks'
        self.tasks.mkdir()
        self.patch(store, 'STORE', str(self.tasks))
        self.feature_path = self.app / 'data/workspace-features.json'
        self.starts = {}
        self.patch(B, 'process_start', lambda p: self.starts.get(p, {'boot': 'boot-fixture', 'ticks': p + 20}) if B.positive(p) else None)
        self.patch(R, 'write_record', mock.Mock(side_effect=AssertionError('inventory must not label')))
        self.patch(F, 'atomic', mock.Mock(side_effect=AssertionError('inventory must not write catalog')))
        self.patch(F, 'writer', mock.Mock(side_effect=AssertionError('inventory must not take writer lock')))

    def agent(self, addr, role, pid, **extra_labels):
        k = copy.deepcopy(self.k)
        k.update(address=addr, pid=pid, created_ms=pid - 5, foreground=dict(name='codex', pid=pid+1, cwd=self.cwd, argv=['codex', '--no-daemon']))
        k['labels'] = {'herdr.role': role, **extra_labels}
        sid = f'{pid:08d}-89ab-cdef-0123-456789abcdef'
        log = self.log.parent / f'rollout-2026-12-01T00-00-00-{sid}.jsonl'
        log.write_text(json.dumps({'type': 'session_meta', 'payload': {'id': sid, 'cwd': self.cwd}}) + '\n')
        self.sessions[pid+1] = sid, str(log)
        self.terms[addr] = k
        return k, R.capture_remote(k, CORE)

    def feature(self, native=True):
        k, rec = self.agent('t2', 'feature', 200, **{'herdr.coordinator.space': 's1', 'herdr.feature': 'f1'})
        row = dict(id='f1', space='s1', folder=self.cwd, terminal='t2', session=rec['session'], home=str(self.home), kind='codex', log=rec['log'], argv=rec['argv'])
        if native:
            row.update(creation='creation', launch=dict(version=1, request='original', state='running', initialSent=True, kind='codex', home=str(self.home), folder=self.cwd))
            k['labels'] = L.labels_for(CORE, row, 'original')
            rec = R.capture_remote(k, CORE)
            k['labels'][R.LABEL] = json.dumps(rec)
            row['sessionOwner'] = row['launch']['receipt'] = L.process_identity(k)
        self.feature_path.write_text(json.dumps({'f1': row}))
        return k, row

    def worker(self, feature=None):
        extra = {'herdr.task.space': 's1', 'herdr.task': 'project#1', 'herdr.agent': 'codex', 'herdr.owner': 't2' if feature else 't1'}
        if feature:
            extra.update({'herdr.feature': 'f1', FT.LABEL: json.dumps(FT.binding(feature, CORE))})
        k, rec = self.agent('t3', 'worker', 300, **extra)
        k.update(parent=extra['herdr.owner'], die_with_parent=False, status={'app': 'codex', 'state': 'blocked', 'kind': 'permission'})
        a = dict(address='t3', at=k['created_ms'] + 50, agent='codex', argv=rec['argv'], session=rec['session'], log=rec['log'], parent=k['parent'])
        task = dict(id=1, space='s1', mode='here', agents=[a], reviewers=[], state='running')
        if feature:
            task.update(feature='f1', featureOwner=FT.binding(feature, CORE))
        self.task_path = self.tasks / 'project.json'
        self.task_path.write_text(json.dumps(dict(folder=self.cwd, slug='project', tasks=[task])))
        return k, task

    def report(self):
        return B.inspect(self.core, CORE, self.app)

    def rows(self, report):
        return {row['address']: row for row in report['rows']}

    def assert_reason(self, report, addr, reason):
        row = self.rows(report)[addr]
        self.assertEqual(row['state'], 'uncertain', row)
        self.assertIn(reason, [r['code'] for r in row['reasons']], row)
        self.assertFalse(report['complete'])

    def test_exact_roles_read_only_and_no_controls_even_with_fake_advertisement(self):
        k, feature = self.feature()
        worker, _ = self.worker(feature)
        self.core.hello['features'].append('exact-instance-stop')  # a name is not a verified contract
        self.terms['remote/t1'] = dict(copy.deepcopy(self.k), address='remote/t1')
        self.terms['alias/t1'] = dict(copy.deepcopy(self.k), address='alias/t1')
        generic, _ = self.agent('t4', '', 400)
        generic['labels'] = {}
        for addr, role in [('t5', 'reviewer'), ('t6', 'helper'), ('t7', 'worker')]:
            self.terms[addr] = dict(copy.deepcopy(generic), address=addr, labels={'herdr.role': role, **({'herdr.advice': 'attempt'} if addr == 't7' else {})})
        before = {p: p.read_bytes() for p in [self.feature_path, self.task_path, self.app / 'shared.json', self.log]}
        report = self.report()
        self.assertTrue(report['complete'], report)
        self.assertEqual(report['counts'], {'assistant': 1, 'feature': 1, 'worker': 1, 'uncertain': 0, 'excluded': 4})
        self.assertEqual(report['linkedRowsOmitted'], 2)
        self.assertEqual(report['capability']['code'], 'no-verified-exact-instance-contract')
        self.assertFalse(report['capability']['available'])
        self.assertEqual(self.rows(report)['t3']['status'], 'blocked')
        self.assertEqual(self.rows(report)['t3']['task'], 'project#1')
        self.assertEqual(self.rows(report)['t2']['feature'], 'f1')
        self.assertNotIn(str(self.home), json.dumps(report))
        self.assertNotIn('first words', json.dumps(report))
        self.assertNotIn(str(self.log), json.dumps(report))
        self.assertEqual(before, {p: p.read_bytes() for p in before})
        self.assertEqual(self.sent, [])
        print('Fake owner inventory:', report['counts'], 'linked aliases omitted:', report['linkedRowsOmitted'], 'blocked worker preserved; control unavailable; files unchanged')

    def test_worker_does_not_need_running_feature_parent(self):
        k, feature = self.feature()
        self.worker(feature)
        k.update(state='finished', foreground=None)
        r = self.report()
        self.assertEqual(self.rows(r)['t3']['state'], 'managed', r)
        self.assertNotIn('t2', self.rows(r))

    def test_service_assistant_and_legacy_feature(self):
        self.core.docs['herdr-app']['value']['spaces'] = []
        self.core.docs['shepherdr']['value'] = {'spaces': [{'id': 's1', 'folder': self.cwd, 'machine': None}]}
        self.k['labels'].pop('herdr.chat.slot')
        self.k['labels'].pop('herdr.chat.origin')
        self.feature(native=False)
        r = self.report()
        self.assertTrue(r['complete'], r)
        self.assertEqual(r['counts']['assistant'], 1)
        self.assertEqual(r['counts']['feature'], 1)

    def test_retained_shell_and_unverified_role_never_count_as_managed(self):
        self.k['foreground'] = {'pid': 101, 'name': 'bash', 'cwd': self.cwd}
        self.k['status'] = {'app': 'codex', 'state': 'blocked'}  # stale OSC report
        worker, _ = self.agent('t3', 'worker', 300, **{'herdr.task': 'missing#1', 'herdr.task.space': 's1'})
        r = self.report()
        self.assert_reason(r, 't1', 'retained-shell')
        self.assert_reason(r, 't3', 'unverified-task')
        self.assertEqual(r['counts']['assistant'], 0)
        self.assertEqual(r['counts']['uncertain'], 2)
        self.assertNotIn('status', self.rows(r)['t1'])
        print('Stale blocked Bash and unrecorded Worker:', r['counts'], 'not stopped or ready')

    def test_wrong_owner_account_session_and_task_creation_refuse(self):
        for bad, reason in [('owner', 'owner-mismatch'), ('account', 'unverified-session'), ('slot', 'unverified-space')]:
            with self.subTest(bad=bad):
                original = copy.deepcopy(self.k)
                if bad == 'owner':
                    self.k['labels'][R.REMOTE] = 'another-core'
                if bad == 'account':
                    self.profile.write_text('{"profiles":[]}')
                if bad == 'slot':
                    self.k['labels']['herdr.chat.slot'] = 'wrong-slot'
                self.assert_reason(self.report(), 't1', reason)
                self.k.clear(); self.k.update(original)
                self.profile.write_text(json.dumps({'profiles': [{'id': 'fixture', 'agent': 'codex', 'home': str(self.home)}]}))
        worker, _ = self.worker()
        worker['created_ms'] += 1000  # same address and PID, different terminal creation
        self.assert_reason(self.report(), 't3', 'unverified-task')
        self.assertEqual(self.sent, [])

    def test_duplicate_role_and_dependent_excluded_child_refuse(self):
        child, _ = self.agent('t4', 'helper', 400)
        child.update(parent='t1', die_with_parent=True)
        r = self.report()
        self.assert_reason(r, 't1', 'dependent-child')
        self.assertEqual(self.rows(r)['t1']['dependentChildren'], ['t4'])
        self.assertEqual(self.rows(r)['t4']['state'], 'excluded')
        child['die_with_parent'] = False
        twin, rec = self.agent('t5', 'coordinator', 500, **{'herdr.coordinator.space': 's1', 'herdr.chat.slot': 'slot', 'herdr.chat.origin': 'slot:slot'})
        twin['labels'][R.LABEL] = json.dumps(rec)
        r = self.report()
        for addr in ('t1', 't5'):
            self.assert_reason(r, addr, 'duplicate-identity')

    def test_pid_reuse_same_terminal_and_core_restart_downgrade(self):
        def reuse(method, params):
            if method == 'terminal.get' and len([c for c in self.core.calls if c[0] == method]) == 2:
                self.starts[101] = {'boot': 'boot-fixture', 'ticks': 99999}
        self.core.hook = reuse
        self.assert_reason(self.report(), 't1', 'terminal-changed')
        self.core.calls.clear()
        def restart(method, params):
            if method == 'server.status' and len([c for c in self.core.calls if c[0] == method]) == 2:
                self.core.status.update(pid=199, uptime_ms=1)
        self.core.hook = restart
        r = self.report()
        self.assert_reason(r, 't1', 'inventory-changed')
        self.assertIsNone(r['counts'])
        print('Same-PID replacement and same-core-ID restart rejected; no action token or exit assertion')

    def test_terminal_generation_and_same_process_session_switch_refuse(self):
        def replace(method, params):
            if method == 'terminal.get' and len([c for c in self.core.calls if c[0] == method]) == 2:
                self.k['created_ms'] += 1
        self.core.hook = replace
        r = self.report()
        self.assert_reason(r, 't1', 'terminal-changed')
        self.assertIsNone(r['counts'])
        self.k['created_ms'] -= 1
        self.core.calls.clear()
        def clear(method, params):
            if method == 'terminal.get' and len([c for c in self.core.calls if c[0] == method]) == 2:
                self.sessions[101] = ('another-session', str(self.log))
        self.core.hook = clear
        self.assert_reason(self.report(), 't1', 'terminal-changed')

    def test_native_feature_claim_and_task_binding_are_not_adopted(self):
        k, feature = self.feature()
        worker, task = self.worker(feature)
        before = self.feature_path.read_bytes()
        k['labels'][L.START] = 'stale'
        self.assert_reason(self.report(), 't2', 'unverified-feature')
        worker['labels'][FT.LABEL] = json.dumps({**task['featureOwner'], 'owner': 'other'})
        self.assert_reason(self.report(), 't3', 'unverified-task')
        self.assertEqual(self.feature_path.read_bytes(), before)

    def test_lost_role_labels_do_not_turn_durable_claims_into_zero(self):
        feature, _ = self.feature()
        worker, _ = self.worker()
        for k in (feature, worker):
            k['labels'] = {}
        r = self.report()
        self.assert_reason(r, 't2', 'unverified-feature')
        self.assert_reason(r, 't3', 'unverified-task')
        self.assertEqual(r['counts']['uncertain'], 2)

    def test_duplicate_foreground_shared_with_unmanaged_terminal_is_uncertain(self):
        duplicate, _ = self.agent('t4', '', 400)
        duplicate['labels'] = {}
        duplicate['foreground'] = copy.deepcopy(self.k['foreground'])
        self.assert_reason(self.report(), 't1', 'duplicate-identity')

    def test_missing_full_list_is_not_zero(self):
        real_call = self.core.call
        def truncated(method, params=None):
            if method == 'terminal.list':
                return {'terminals': [], 'hidden_finished': 0}
            return real_call(method, params)
        self.core.call = truncated
        r = self.report()
        self.assertIsNone(r['counts'])
        self.assertEqual(r['reasons'][0]['code'], 'incomplete-list')

    def test_missing_schema_duplicate_bare_id_and_missing_process_are_unknown(self):
        self.core.schema['methods'] = []
        r = self.report()
        self.assertEqual(r['capability']['code'], 'core-schema-unverified')
        self.assertIsNone(r['counts'])
        self.core.schema['methods'] = [{'name': m} for m in METHODS]
        self.core.duplicate = True
        self.assertIsNone(self.report()['counts'])
        self.core.duplicate = False
        self.starts[101] = None
        self.assert_reason(self.report(), 't1', 'unverified-process')
        self.core.hello['core']['id'] = 'wrong-core'
        self.assertIsNone(self.report()['counts'])

    def test_actual_entry_refuses_remote_before_migration_or_install(self):
        entry = Path(__file__).resolve().parents[1] / 'mods/tasks/bin/herdr-task'
        r = subprocess.run([sys.executable, str(entry), '--on', 'fixture', 'reboot-inventory', '--owner', CORE], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('installed owner helper', r.stderr)
        self.assertFalse((self.root / '.remote').exists())
        # An arbitrary method is refused before any socket access.
        with self.assertRaises(ValueError):
            B.OwnerCore.__new__(B.OwnerCore).call('terminal.kill', {'terminal': 't1'})


if __name__ == '__main__':
    unittest.main()
