"""Real broker, policy and exclusive hook answer; only the reviewer is inert."""
import home_guard  # noqa: F401
import importlib.util
import json
import threading
import time
import unittest
from unittest import mock
from pathlib import Path

import test_approval_policy as policy
from herdr_task import admission, approval_review as R

A, W = policy.A, R.W
ALLOW = {'decision': 'allow', 'reason': 'Bounded read-only fixture inspection.'}
DENY = {'decision': 'deny', 'reason': 'The fixture policy does not permit this operation.'}
ASK = {'decision': 'ask', 'reason': 'The intended scope is not established.'}


class IndependentReview(unittest.TestCase):
    def setUp(self):
        policy.ApprovalPolicy.setUp(self)
        patch = mock.patch.object(admission, 'directory', lambda: self.base / 'admission')
        patch.start(); self.addCleanup(patch.stop)
        self.meta['status'] = {'state': 'blocked'}
        self.meta['labels'].update({'herdr.feature': 'fixture-feature', 'herdr.owner': 'assistant'})
        self.workers = {}
        def start(job, ctx, req):
            self.assertEqual(job['context'], ctx)
            self.assertEqual(A.request_key(req), job['key'])
            self.assertNotIn('token', job)
            self.assertEqual(A.read(Path(job['request']).with_suffix('.status'))['delivery'], 'sending')
            address = 'review-fixture-' + job['attempt']
            with admission.admitted('permission-review-launch:'+job['attempt'], 'advice', scope='permission-review:'+job['attempt'], launch=True):
                admission.dispatching(scope='permission-review:'+job['attempt'])
                self.workers[job['attempt']] = {'address': address, 'state': 'live', 'status': {'state': 'done'}, 'turn': 1}
                admission.received(address)
            return address
        def stop(job, meta):
            self.assertEqual(meta, self.workers[job['attempt']])
            self.workers.pop(job['attempt'])
        for field, kwargs in [('start', {'side_effect': start}),
                              ('inspect', {'side_effect': lambda job:self.workers.get(job['attempt'], {})}),
                              ('observe', {'return_value': ALLOW}),
                              ('stop', {'side_effect': stop}),
                              ('cleanup_scratch', {'return_value': True})]:
            patch = mock.patch.object(W, field, **kwargs)
            setattr(self, field, patch.start())
            self.addCleanup(patch.stop)
        no_owner = mock.patch.object(A, 'resolve_reviewer', side_effect=AssertionError('New review must not use a current Assistant'))
        no_owner.start(); self.addCleanup(no_owner.stop)
        self.ans = self.path.parent.parent / 'ans' / self.path.name
        self.file = R.ticket_path(self.path.stem)
        self.side = self.path.with_suffix('.status')
        spec = importlib.util.spec_from_file_location('review_ui', policy.ROOT/'mods/chat/approval-policy.py')
        self.ui = importlib.util.module_from_spec(spec); spec.loader.exec_module(self.ui)

    mode = policy.ApprovalPolicy.mode

    def state(self): return A.read(self.side)

    def explicit(self, path=None, req=None):
        p = path or self.path; req = req or self.req
        return self.ui.main(self.ui.parser().parse_args(['review','--request',str(p),'--terminal','worker','--hash',A.status_key(req)]))

    def automatic(self, path=None):
        self.mode('assistant'); return A.evaluate(path or self.path)

    def launch(self, automatic=False):
        (self.automatic if automatic else self.explicit)()
        ticket = A.read(self.file)
        self.assertEqual((self.state()['state'], self.state()['reviewer'],self.state()['expires']), ('processing','independent',ticket['expires']))
        self.assertFalse(self.ans.exists()); self.start.assert_not_called()
        R.worker_pass()
        self.assertEqual((self.state()['state'],self.state()['delivery'],self.state()['expires']),('assistant','sent',ticket['expires']))
        self.start.assert_called_once(); return ticket

    def test_configured_and_explicit_routes_use_new_worker_and_one_exact_answer(self):
        for automatic, decision in ((True, ALLOW), (False, DENY), (True, ASK)):
            with self.subTest(automatic=automatic, decision=decision):
                self.mode('manual'); self.file.unlink(missing_ok=True); self.ans.unlink(missing_ok=True)
                (self.ans.parent.parent/'end'/self.path.stem).unlink(missing_ok=True)
                self.start.reset_mock(); self.stop.reset_mock(); self.observe.reset_mock(); self.observe.return_value=decision
                t=self.launch(automatic)
                self.explicit(); A.evaluate(self.path)  # click/poll never duplicates
                self.assertEqual(A.read(self.file)['attempt'],t['attempt'])
                self.start.assert_called_once(); R.worker_pass(); R.worker_pass()
                self.stop.assert_called_once(); self.observe.assert_called_once(); self.assertEqual(R.jobs(),[])
                row=A.history_rows()[-1]
                self.assertEqual((row['source'],row['decision']),('independent-review',decision['decision']))
                if decision==ASK:
                    self.assertFalse(self.ans.exists()); self.assertEqual(self.state()['review_reason'],ASK['reason'])
                    self.assertEqual((self.state()['state'],self.state()['reviewer']),('person','independent'))
                    A.evaluate(self.path); self.assertEqual(A.read(self.file)['attempt'],t['attempt'])
                else:
                    self.assertEqual(A.read(self.ans)['hookSpecificOutput']['decision']['behavior'],decision['decision'])
                    self.assertIn('by independent reviewer', (self.ans.parent.parent/'end'/self.path.stem).read_text())
                self.assertEqual(len(A.history_rows()), (1 if decision==ALLOW else 2 if decision==DENY else 3))

    def test_policy_mode_change_and_saved_deny_stop_queued_and_running_reviews(self):
        self.automatic(); self.mode('manual'); R.worker_pass()
        self.start.assert_not_called(); self.assertEqual(self.state()['reason'],'policy-changed'); self.assertEqual(R.jobs(),[])
        self.file.unlink(); self.launch(automatic=True)
        self.mode('manual'); A.evaluate(self.path)
        self.assertEqual(self.state()['reason'],'policy-changed')
        R.worker_pass(); R.worker_pass()
        self.assertFalse(self.ans.exists()); self.assertEqual(self.state()['reason'],'policy-changed')
        self.file.unlink(); self.start.reset_mock(); self.mode('manual'); self.launch()
        self.mode('rules'); A.grant(self.path,decision='deny')
        R.worker_pass(); R.worker_pass()
        self.assertFalse(self.ans.exists()); self.assertEqual(self.state()['reason'],'rule-denied')
        self.assertFalse([row for row in A.history_rows() if row['source']=='independent-review'])

    def test_new_matching_allow_rule_owns_automatic_request_before_review_result(self):
        self.launch(automatic=True); self.observe.return_value=DENY
        A.grant(self.path,decision='allow')
        R.worker_pass(); R.worker_pass()
        self.observe.assert_not_called();self.assertFalse(self.ans.exists())
        self.assertEqual(self.state()['reason'],'policy-changed')
        self.assertEqual(A.evaluate(self.path)['action'],'allow')
        self.assertFalse([row for row in A.history_rows() if row['source']=='independent-review'])

    def test_future_allow_does_not_take_over_an_existing_review(self):
        self.launch(automatic=True)
        captured=A.capture_rule_source(self.path,'worker',A.status_key(self.req))
        A.grant_rule_source(captured['rule_source'],decision='allow')
        self.observe.return_value=DENY
        R.worker_pass()
        self.assertEqual(A.read(self.ans)['hookSpecificOutput']['decision']['behavior'],'deny')
        self.assertEqual(A.history_rows()[-1]['source'],'independent-review')

    def test_future_deny_returns_existing_review_to_the_person_without_answering(self):
        self.launch(automatic=True)
        captured=A.capture_rule_source(self.path,'worker',A.status_key(self.req))
        A.grant_rule_source(captured['rule_source'],decision='deny')
        R.worker_pass()
        self.assertFalse(self.ans.exists())
        self.assertEqual(self.state()['reason'],'rule-denied')
        self.observe.assert_not_called()

    def test_policy_text_changed_while_observing_blocks_allow_or_deny(self):
        self.launch()
        def changed(*_):
            A.write(self.base/'settings.json',{'everywhere':{'approvals':{'mode':'manual','policy':'New fixture policy'}}})
            return ALLOW
        self.observe.side_effect=changed; R.worker_pass(); R.worker_pass()
        self.assertFalse(self.ans.exists());self.assertEqual(self.state()['reason'],'policy-changed')

    def test_human_answer_and_replaced_file_win_before_commit(self):
        for action in ('human','replace','context'):
            with self.subTest(action=action):
                self.file.unlink(missing_ok=True);self.ans.unlink(missing_ok=True)
                A.write(self.path,self.req);self.path.with_suffix('.context').unlink(missing_ok=True)
                self.start.reset_mock(); self.stop.reset_mock();self.launch()
                def changed(*_):
                    if action=='human':A.answer_once(self.ans,A.response('deny','Person won')['response'])
                    elif action=='replace':A.write(self.path,self.req)  # identical bytes, different inode
                    else:
                        context=A.read(self.path.with_suffix('.context'));context['cwd']='/different';A.write(self.path.with_suffix('.context'),context)
                    return ALLOW
                self.observe.side_effect=changed;R.worker_pass();R.worker_pass()
                self.stop.assert_called_once();self.assertFalse(A.history_rows())
                self.assertEqual(A.read(self.ans), A.response('deny','Person won')['response'] if action=='human' else None)

    def test_ambiguous_launch_and_observation_hand_back_without_late_decision(self):
        self.automatic(); original=A.read(self.file)
        def lost(job,ctx,req):
            # The fake worker may exist after a lost start receipt. Never
            # submit its late result or allocate another concurrent attempt.
            self.workers[job['attempt']]={'address':'late-fixture','state':'live'}
            raise RuntimeError('unknown receipt')
        self.start.side_effect=lost
        self.inspect.side_effect=lambda job: None  # unavailable inventory
        R.worker_pass();self.assertEqual((self.state()['state'],self.state()['delivery']),('person','unknown'))
        for _ in range(2):self.explicit();A.evaluate(self.path);R.worker_pass()
        self.start.assert_called_once(); self.observe.assert_not_called(); self.assertEqual(A.read(self.file)['attempt'],original['attempt'])
        self.inspect.side_effect=lambda job:self.workers.get(job['attempt'],{})
        R.worker_pass();R.worker_pass();self.stop.assert_called_once();self.assertEqual(R.jobs(),[])
        self.observe.assert_not_called(); self.assertFalse(self.ans.exists())
        A.evaluate(self.path);self.start.assert_called_once()  # never automatic retry
        self.explicit();self.assertNotEqual(A.read(self.file)['attempt'],original['attempt'])

    def test_orphan_pointer_does_not_allow_duplicate_launch(self):
        first=self.launch(automatic=True);self.file.unlink()
        self.explicit();self.assertEqual(self.state()['reason'],'review-unavailable')
        self.start.assert_called_once();self.assertEqual(len(R.jobs()),1)
        R.worker_pass();R.worker_pass();self.observe.assert_not_called();self.assertEqual(R.jobs(),[])
        A.evaluate(self.path);self.assertEqual(R.jobs(),[])
        self.explicit();self.assertNotEqual(A.read(self.file)['attempt'],first['attempt']);self.assertEqual(len(R.jobs()),1)

    def test_observation_failure_and_invalid_result_are_visible_not_answers(self):
        self.launch(); self.observe.return_value={'decision':'allow','reason':'fixture','extra':'bad'}
        R.worker_pass();R.worker_pass();self.assertEqual(self.state()['reason'],'review-invalid-result');self.assertFalse(self.ans.exists())
        self.start.reset_mock(); self.observe.reset_mock();self.launch()
        self.inspect.side_effect=lambda job:None
        R.worker_pass();self.assertEqual((self.state()['state'],self.state()['reason']),('person','review-observation-unavailable'))
        self.inspect.side_effect=lambda job:self.workers.get(job['attempt'],{})
        R.worker_pass();R.worker_pass();self.observe.assert_not_called();self.assertFalse(self.ans.exists())

    def test_expiry_capacity_and_closed_request_cleanup(self):
        self.automatic(); t=A.read(self.file)
        second=self.path.with_name('worker.2.json');third=self.path.with_name('worker.3.json')
        A.write(second,self.req);A.write(third,self.req);A.evaluate(second);A.evaluate(third)
        self.assertEqual(A.read(third.with_suffix('.status'))['reason'],'review-capacity'); self.assertEqual(len(R.jobs()),2)
        self.path.unlink();R.worker_pass();self.assertEqual(self.start.call_count,1)
        R.worker_pass();R.worker_pass();self.assertEqual(R.jobs(),[])
        A.evaluate(third);self.assertEqual(A.read(third.with_suffix('.status'))['reason'],'review-capacity')
        self.explicit(third);self.assertEqual(len(R.jobs()),1)
        ticket=A.read(R.ticket_path(third.stem));job=A.read(R.job_path(ticket['attempt']))
        ticket['expires']=job['expires']=time.time()-1;A.write(R.ticket_path(third.stem),ticket);A.write(R.job_path(ticket['attempt']),job)
        R.worker_pass();self.assertEqual(A.read(third.with_suffix('.status'))['reason'],'review-expired');self.assertEqual(R.jobs(),[])
        A.evaluate(third);self.assertEqual(R.jobs(),[])

    def test_no_recursive_review_or_saved_allow_for_transient_reviewer(self):
        self.meta['labels'].update({'herdr.role':'reviewer','herdr.permission-review':'a'*32})
        self.mode('rules');A.grant(self.path)
        self.assertEqual(A.evaluate(self.path)['action'],'wait')
        self.assertEqual(self.state()['reason'],'review-worker-blocked')
        self.mode('assistant');A.evaluate(self.path);self.explicit()
        self.assertEqual(R.jobs(),[]);self.assertFalse(self.file.exists());self.assertFalse(self.ans.exists())

    def test_fast_single_observer_outside_normal_round(self):
        class InlineThread:
            def __init__(self,target,**kwargs):self.target=target
            def start(self):self.target()
            def is_alive(self):return False
        stages=[]; clock=0
        def wait(seconds):
            nonlocal clock
            if clock==0:self.explicit()
            elif self.ans.exists():stages.append(('answer',clock));return True
            elif self.state()['state']=='assistant':stages.append(('launch',clock))
            clock+=seconds
            if clock>10:self.fail('Review did not settle within synthetic bound')
            return False
        with mock.patch.object(R,'_thread',None),mock.patch.object(R.threading,'Thread',InlineThread):
            with R.ordinary_round():R.schedule_worker_pass(continuous=True,wait=lambda _:True)
            R.schedule_worker_pass(continuous=True,wait=wait)
        self.assertEqual(stages,[('launch',1),('answer',2)])
