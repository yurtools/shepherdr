"""Scoped transport reuse; fake wire only, never the workstation core."""
import home_guard  # noqa: F401
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mods/tasks/bin'))
from herdr_task import base, core_reads as C, owner_core as O, reboot as B


class FakeCore:
    def __init__(self):
        self.calls = []
        self.closed = 0
        self.fail = False
        self.hello = dict(generation=1, core={'id': 'fixture-core'},
                          methods=['server.status', 'terminal.list', 'terminal.get'])

    def call(self, method, params):
        self.calls.append((method, params))
        if self.fail:
            raise O.Unknown('core-unavailable')
        if method == 'hello':
            return self.hello
        return {'method': method, 'params': params, 'sequence': len(self.calls)}

    def __exit__(self, *_):
        self.closed += 1


class ScopedReads(unittest.TestCase):
    def setUp(self):
        self.core = FakeCore()
        for target, name, value in (
            (base, 'not_real', mock.Mock(return_value=None)),
            (C, 'default_socket', mock.Mock(return_value=Path('/fixture/default.sock'))),
            (C, 'OwnerCore', mock.Mock(return_value=self.core)),
            (base, 'run', mock.Mock(side_effect=AssertionError('Unexpected CLI fallback'))),
        ):
            patch = mock.patch.object(target, name, value)
            patch.start()
            self.addCleanup(patch.stop)
        patch = mock.patch.dict(os.environ)
        patch.start()
        self.addCleanup(patch.stop)
        for key in ('HC_SESSION', 'HC_SOCKET', 'HC_TERMINAL_SOCKET'):
            os.environ.pop(key, None)

    def test_nested_scope_one_connection_but_every_read_is_fresh_and_caller_free(self):
        with base.core_reads():
            first = base.hc_json('get', 't1')
            with base.core_reads():
                second = base.hc_json('get', 't1')
                base.hc_json('ls', '--all', '--label', 'herdr.feature=f1')
                base.hc_json('server', 'status')
        C.OwnerCore.assert_called_once()
        self.assertNotEqual(first['sequence'], second['sequence'])
        self.assertEqual([m for m, _ in self.core.calls],
                         ['hello', 'terminal.get', 'terminal.get', 'terminal.list', 'server.status'])
        self.assertEqual(self.core.calls[3][1], {'all': True, 'labels': {'herdr.feature': 'f1'}})
        self.assertTrue(all('caller' not in p for _, p in self.core.calls))
        self.assertEqual(self.core.closed, 1)
        self.assertEqual(C.read(('get', 't1')), (False, None))

    def test_failed_active_connection_is_not_replaced_or_replayed(self):
        with base.core_reads():
            self.core.fail = True
            self.assertIsNone(base.hc_json('get', 't1'))
            self.assertIsNone(base.hc_json('get', 't1'))
        C.OwnerCore.assert_called_once()
        self.assertEqual(len(self.core.calls), 2)
        base.run.assert_not_called()
        self.assertEqual(self.core.closed, 1)

    def test_initial_unavailable_socket_keeps_existing_cli_path(self):
        C.OwnerCore.side_effect = OSError('no socket')
        base.run.side_effect = None
        base.run.return_value = subprocess.CompletedProcess([], 0, '{"address":"t1"}', '')
        with base.core_reads():
            self.assertEqual(base.hc_json('get', 't1'), {'address': 't1'})
        base.run.assert_called_once_with(['hc', 'get', 't1', '--json'])

    def test_future_protocol_closes_initial_connection_and_keeps_cli_path(self):
        self.core.hello['generation'] = 2
        base.run.side_effect = None
        base.run.return_value = subprocess.CompletedProcess([], 1, '', '')
        with base.core_reads():
            self.assertIsNone(base.hc_json('get', 't1'))
        self.assertEqual(self.core.closed, 1)
        base.run.assert_called_once()

    def test_malformed_handshakes_close_before_cli_fallback(self):
        for patch in [{'core':'invalid'}, {'core':[]}, {'core':None},
                      {'methods':[{}]}, {'generation':True}]:
            with self.subTest(patch=patch):
                self.core = FakeCore()
                self.core.hello.update(patch)
                C.OwnerCore.return_value = self.core
                base.run.side_effect = None
                base.run.return_value = subprocess.CompletedProcess([], 1, '', '')
                with base.core_reads() as reads:
                    self.assertIsNone(reads)
                    self.assertIsNone(base.hc_json('get', 't1'))
                self.assertEqual(self.core.closed, 1)
                self.assertEqual(C.read(('get', 't1')), (False, None))

    def test_interrupted_initial_handshake_closes_and_propagates(self):
        self.core.call = mock.Mock(side_effect=KeyboardInterrupt())
        with self.assertRaises(KeyboardInterrupt):
            with base.core_reads():
                self.fail('Interrupted handshake entered a scope')
        self.assertEqual(self.core.closed, 1)
        self.assertEqual(C.read(('get', 't1')), (False, None))

    def test_explicit_route_is_never_replaced_by_default_owner(self):
        for key, value in [('HC_SESSION', 'other'), ('HC_SOCKET', '/other.sock'),
                           ('HC_TERMINAL_SOCKET', '/other.sock')]:
            with self.subTest(key=key), mock.patch.dict(os.environ, {key: value}):
                with base.core_reads() as reads:
                    self.assertIsNone(reads)
        C.OwnerCore.assert_not_called()

    def test_changed_home_guard_prevents_direct_socket_access(self):
        base.not_real.return_value = 'scratch home'
        with base.core_reads() as reads:
            self.assertIsNone(reads)
        C.OwnerCore.assert_not_called()
        C.default_socket.assert_not_called()

    def test_scope_is_disposed_after_body_failure(self):
        with self.assertRaisesRegex(RuntimeError, 'body'):
            with base.core_reads():
                raise RuntimeError('body')
        self.assertEqual(self.core.closed, 1)
        self.assertEqual(C.read(('get', 't1')), (False, None))

    def test_only_known_local_reads_are_translated(self):
        for args in [('run', 'codex'), ('kill', 't1'), ('get', 'other/t1'), ('get', 't1', '--on', 'peer'),
                     ('ls', '--on', 'peer'), ('ls', '--label', 'x=1', '--label', 'x=2')]:
            with self.subTest(args=args):
                self.assertIsNone(C.command(args))
        self.assertEqual(C.command(('ls',)), ('terminal.list', {'all': False}))

    def test_inventory_retains_the_same_transport_and_error_contract(self):
        self.assertIs(B.OwnerCore, O.OwnerCore)
        self.assertIs(B.Unknown, O.Unknown)
        for method, params in [('terminal.kill', {'terminal': 't1'}),
                               ('terminal.get', {'terminal': 't1', 'caller': 't2'})]:
            with self.assertRaises(ValueError):
                O.OwnerCore.__new__(O.OwnerCore).call(method, params)
