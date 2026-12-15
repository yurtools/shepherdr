"""Cooperative preparation against a fake owner; no live core or messages."""
import home_guard  # noqa: F401
import copy
import unittest
from unittest import mock

import test_reboot_control as controls
from test_reboot_inventory import CORE
from herdr_task import admission as A, reboot_control as C, reboot_handoff as H


class HandoffCore(controls.StopFake):
    def __init__(self, test):
        super().__init__(test)
        next(m for m in self.schema['methods'] if m['name'] == 'terminal.send')['params'] = [
            {'name': p} for p in H.PARAMS]
        self.messages = []
        self.message_effect = lambda *_: {'sent': True}

    def send_handoff(self, address, text, condition):
        # It is durable before I/O, but it never owns a global admission slot.
        with A.transaction(CORE) as (_, d):
            p = d['rebootPlans'][self.test.plan]
            t = next(t for t in p['targets'].values() if t['info']['address'] == address)
            self.test.assertEqual(t['handoff']['state'], 'attempting')
            self.test.assertIsNone(d['claim'])
        self.messages.append((address, text, condition))
        return self.message_effect(address, text, condition)


class Handoffs(unittest.TestCase):
    patch, agent, feature, worker = controls.Control.patch, controls.Control.agent, controls.Control.feature, controls.Control.worker
    hold, call, freeze, rows = controls.Control.hold, controls.Control.call, controls.Control.freeze, controls.Control.rows

    def setUp(self):
        controls.Control.setUp(self)
        self.core = HandoffCore(self)

    def request(self, target=None):
        return self.call('request-handoff', target=target or self.target)

    def test_delivery_is_one_shot_not_checkpoint_task_completion_or_stop(self):
        self.freeze(C.YELLOW)
        r = self.request()
        t = self.rows(r)['t1']
        self.assertEqual(t['handoff']['state'], 'delivered')
        self.assertEqual(t['state'], 'requested')
        self.assertIsNone(t['checkpoint'])
        self.assertIsNone(r['claim'])
        self.assertFalse(r['ready'])
        self.assertEqual(len(self.core.messages), 1)
        self.assertEqual(self.request()['plan'], r['plan'])
        self.assertEqual(len(self.core.messages), 1)
        self.assertFalse(self.core.stops)
        self.assertFalse(self.core.launches)
        text = self.core.messages[0][1]
        for expected in ('safe stopping point', 'existing conventions', 'blockers', 'child work', 'Start no new tasks', 'pause further work'):
            self.assertIn(expected, text)
        self.assertIn('Do not force a commit, push, permission answer, or process exit', text)

    def test_ambiguous_receipt_never_resends_in_same_or_new_plan(self):
        self.freeze(C.YELLOW)
        self.core.message_effect = mock.Mock(side_effect=OSError('private provider detail'))
        r = self.request()
        self.assertEqual(self.rows(r)['t1']['handoff']['state'], 'unknown')
        self.assertNotIn('private provider', str(r))
        self.request()
        self.plan = 'second-plan'
        self.freeze(C.YELLOW)
        r = self.request()
        self.assertTrue(self.rows(r)['t1']['handoff']['inherited'])
        self.assertEqual(len(self.core.messages), 1)
        self.assertIsNone(r['claim'])

    def test_crash_before_receipt_retains_attempt_and_no_replay(self):
        self.freeze(C.YELLOW)
        self.core.message_effect = mock.Mock(side_effect=KeyboardInterrupt)
        with self.assertRaises(KeyboardInterrupt):
            self.request()
        r = self.request()
        self.assertEqual(self.rows(r)['t1']['handoff']['state'], 'attempting')
        self.assertEqual(len(self.core.messages), 1)

    def test_retained_shell_or_changed_provider_never_receives_message(self):
        self.freeze(C.YELLOW)
        self.terms['t1']['foreground']['name'] = 'bash'
        r = self.request()
        self.assertEqual(self.rows(r)['t1']['handoff']['state'], 'not-dispatched')
        self.assertFalse(self.core.messages)

    def test_blocked_prompt_refuses_before_send_and_later_explicit_retry_is_possible(self):
        self.freeze(C.YELLOW)
        self.terms['t1']['status']['state'] = 'blocked'
        r = self.request()
        self.assertEqual(self.rows(r)['t1']['handoff']['state'], 'not-dispatched')
        self.assertFalse(self.core.messages)
        self.terms['t1']['status']['state'] = 'idle'
        self.assertEqual(self.rows(self.request())['t1']['handoff']['state'], 'delivered')
        self.assertEqual(self.core.messages[0][2], 'idle')

    def test_cancellation_during_observation_prevents_dispatch(self):
        self.freeze(C.YELLOW)
        def cancel(*_):
            A.control('cancel', self.op, CORE)
            return 'idle'
        with mock.patch.object(H, 'final_check', side_effect=cancel):
            r = self.request()
        self.assertEqual(self.rows(r)['t1']['handoff']['state'], 'not-dispatched')
        self.assertFalse(self.core.messages)

    def test_one_unknown_target_does_not_prevent_other_handoff(self):
        self.feature()
        self.freeze(C.YELLOW)
        self.core.message_effect = mock.Mock(side_effect=OSError('lost'))
        r = self.request()
        other = self.rows(r)['t2']['identity']
        self.core.message_effect = lambda *_: {'sent': True}
        r = self.request(other)
        self.assertEqual(self.rows(r)['t1']['handoff']['state'], 'unknown')
        self.assertEqual(self.rows(r)['t2']['handoff']['state'], 'delivered')
        self.assertEqual(len(self.core.messages), 2)

    def test_helpers_are_explicitly_reported_as_excluded_and_never_messaged(self):
        helper, _ = self.agent('t4', 'reviewer', 400, **{'herdr.task': 'project#1'})
        self.freeze(C.YELLOW)
        r = self.request()
        self.assertEqual([r['address'] for r in r['plan']['excluded']], ['t4'])
        self.assertEqual([m[0] for m in self.core.messages], ['t1'])
        self.core.finish('t1')
        self.assertFalse(self.call('reconcile')['ready'], 'A live excluded Reviewer is still unprepared.')
        self.core.finish('t4')
        self.assertTrue(self.call('reconcile')['ready'])

    def test_unverified_send_contract_and_red_mode_refuse(self):
        self.freeze(C.RED)
        with self.assertRaisesRegex(A.Refused, 'cooperative'):
            self.request()
        self.plan = 'yellow-plan'
        next(m for m in self.core.schema['methods'] if m['name'] == 'terminal.send')['params'].pop()
        self.freeze(C.YELLOW)
        with self.assertRaisesRegex(A.Refused, 'route'):
            self.request()
        self.assertFalse(self.core.messages)

    def test_action_adapter_uses_conditional_send_without_force_exit_or_caller(self):
        c = object.__new__(C.StopCore)
        c._request = mock.Mock(return_value={'sent': True})
        c.send_handoff('t1', 'save progress', 'working')
        c._request.assert_called_once_with('terminal.send', {'terminal': 't1', 'text': 'save progress', 'if': 'working'})
        for addr, state in [('remote/t1', 'idle'), ('t1', 'blocked')]:
            with self.assertRaises(A.Refused):
                c.send_handoff(addr, 'save progress', state)
        cap = H.capability(copy.deepcopy(self.core.hello), copy.deepcopy(self.core.schema))
        self.assertTrue(cap['available'])
        self.assertFalse(cap['atomic'])
