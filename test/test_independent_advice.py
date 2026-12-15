import home_guard  # noqa: F401
import importlib.util
import json
import subprocess
import threading
import time
import unittest
from unittest import mock

import test_approval_policy as policy

A, D = policy.A, policy.D
W, E = D.W, D.W.E
RESULT = {'explanation': 'Normally lists changed files.',
          'risks': 'The executable and options are not verified.',
          'uncertainties': 'The project and operands were omitted.',
          'recommendation': 'Check the original request before deciding.'}


class IndependentAdvice(unittest.TestCase):
    def setUp(self):
        policy.ApprovalPolicy.setUp(self)
        from herdr_task import admission
        patch=mock.patch.object(admission,"directory",lambda:self.base/"admission")
        patch.start();self.addCleanup(patch.stop)
        self.meta['status'] = {'state': 'blocked'}
        self.meta['labels'].update({'herdr.feature': 'fixture-feature', 'herdr.owner': 'assistant'})
        self.workers = {}
        self.real_observe = W.observe
        def start(job, ctx, req):
            address = 'advice-fixture-' + job['attempt']
            self.workers[job['attempt']] = {'address': address, 'state': 'live', 'status': {'state': 'done'}}
            return address
        def stop(job, meta):
            self.assertEqual(meta, self.workers[job['attempt']])
            self.workers.pop(job['attempt'])
        for field, kwargs in [('start', {'side_effect':start}),
                              ('inspect', {'side_effect':lambda job:self.workers.get(job['attempt'], {})}),
                              ('observe', {'return_value':RESULT}), ('stop', {'side_effect':stop})]:
            patch = mock.patch.object(W, field, **kwargs)
            setattr(self, field, patch.start())
            self.addCleanup(patch.stop)
        self.ans = self.path.parent.parent/'ans'/self.path.name
        self.file = D.ticket_path(self.path.stem)
        self.side = self.path.with_suffix('.advice')

    def request(self, path=None, req=None):
        return D.request(path or self.path, A.status_key(req or self.req), 'worker')

    def state(self, path=None):
        return A.read((path or self.path).with_suffix('.advice'))

    def complete(self):
        self.assertEqual(self.request()['state'], 'processing')
        D.worker_pass()
        self.assertEqual(self.state()['state'], 'pending')
        D.worker_pass()
        self.assertEqual(self.state()['state'], 'ready')
        D.worker_pass()  # confirm the ended worker is gone
        return self.state()

    def test_scheduler_advice_cadence_is_independent_of_automation_round(self):
        # Fictional clock and actual guarded broker. No thread, core or provider
        # runs. Submit just after the empty scheduler observation; compare the
        # regular 15s automation trigger with the independent observer.
        class InlineThread:
            def __init__(self, target, **kwargs): self.target = target
            def start(self): self.target()
            def is_alive(self): return False
        with mock.patch.object(D, '_pass_thread', None), mock.patch.object(D.threading, 'Thread', InlineThread):
            D.schedule_worker_pass()  # automation round at t=0, no job
            self.request()            # immediately after round
            D.schedule_worker_pass()  # next round at t=15
            self.assertEqual(self.state()['state'], 'pending')
            D.schedule_worker_pass()  # next round at t=30
            self.assertEqual(self.state()['state'], 'ready')
            D.schedule_worker_pass()  # cleanup receipt
            print('15s automation cadence: launch at 15s; result at 30s (synthetic clock)')
            self.file.unlink(); self.side.unlink()
            self.start.reset_mock(); self.observe.reset_mock()
            clock = 0
            stages = []
            def wait(seconds):
                nonlocal clock
                if clock == 0:
                    self.request()  # submit just after empty observation
                elif self.state()['state'] == 'ready':
                    stages.append(('result', clock))
                    return True
                elif self.state()['state'] == 'pending':
                    stages.append(('launch', clock))
                clock += seconds
                if clock > 10:
                    self.fail('Advice did not settle within fictional bound')
                return False
            D.schedule_worker_pass(continuous=True, wait=wait)
            self.assertEqual(stages, [('launch', 1), ('result', 2)])
            self.start.assert_called_once(); self.observe.assert_called_once()
            self.assertFalse(self.ans.exists())
            print('Independent observation: launch at 1s; result at 2s (synthetic clock)')

    def test_fast_observer_yields_new_passes_during_ordinary_scheduler_round(self):
        class InlineThread:
            def __init__(self, target, **kwargs): self.target = target
            def start(self): self.target()
            def is_alive(self): return False
        self.request()
        with mock.patch.object(D, '_pass_thread', None), mock.patch.object(D.threading, 'Thread', InlineThread):
            with D.ordinary_round():
                D.schedule_worker_pass(continuous=True, wait=lambda _: True)
            self.start.assert_not_called()
            D.schedule_worker_pass(continuous=True, wait=lambda _: True)
        self.start.assert_called_once(); self.assertEqual(self.state()['state'], 'pending')
        self.assertFalse(self.ans.exists())

    def test_public_stage_tracks_admitted_start_receipt_and_verified_observation(self):
        self.request(); self.assertEqual(self.state()['stage'], 'queued')
        original = self.start.side_effect
        def start(*args):
            self.assertEqual(self.state()['stage'], 'starting')
            return original(*args)
        self.start.side_effect = start
        D.worker_pass(); self.assertEqual(self.state()['stage'], 'waiting')
        self.inspect.side_effect = None; self.inspect.return_value = None
        D.worker_pass(); self.assertEqual(self.state()['stage'], 'observation-unavailable')
        before = self.side.stat().st_mtime_ns
        D.worker_pass(); self.assertEqual(self.side.stat().st_mtime_ns, before)
        self.workers[self.state()['attempt']].update(status={'state':'done'},turn=1)
        self.inspect.side_effect = lambda job:self.workers.get(job['attempt'], {})
        self.observe.return_value = None
        D.worker_pass(); self.assertEqual(self.state()['stage'], 'attaching')
        self.observe.return_value = RESULT
        D.worker_pass(); self.assertEqual(self.state()['state'], 'ready')
        self.assertNotIn('stage', self.state())
        self.start.assert_called_once(); self.assertFalse(self.ans.exists())

    def test_completed_but_unattachable_reply_fails_promptly_after_grace(self):
        self.request(); D.worker_pass(); attempt=self.state()['attempt']
        self.workers[attempt].update(status={'state':'done'}, turn=1)
        self.observe.return_value = None
        D.worker_pass(); self.assertEqual(self.state()['stage'], 'attaching')
        ticket=A.read(self.file); ticket['attachingAt']=time.time()-30; A.write(self.file,ticket)
        D.worker_pass()
        self.assertEqual((self.state()['state'], self.state().get('reason')), ('failed','invalid-result'))
        self.stop.assert_called_once(); self.assertFalse(self.ans.exists())
        D.worker_pass(); self.assertFalse(D.jobs())

    def test_unavailable_observation_resets_attachment_grace(self):
        self.request(); D.worker_pass(); attempt=self.state()['attempt']
        self.workers[attempt].update(status={'state':'done'}, turn=1)
        self.observe.return_value = None
        D.worker_pass(); self.assertEqual(self.state()['stage'], 'attaching')
        ticket=A.read(self.file); ticket['attachingAt']=time.time()-30; A.write(self.file,ticket)
        inspect=self.inspect.side_effect; self.inspect.side_effect=lambda job: None
        D.worker_pass(); self.assertEqual(self.state()['stage'],'observation-unavailable')
        self.inspect.side_effect=inspect
        D.worker_pass(); self.assertEqual(self.state()['stage'],'attaching')
        self.assertGreater(A.read(self.file)['attachingAt'],ticket['attachingAt'])
        self.stop.assert_not_called(); self.assertFalse(self.ans.exists())

    def test_available_verified_reply_wins_even_after_attachment_grace(self):
        self.request(); D.worker_pass(); attempt=self.state()['attempt']
        self.workers[attempt].update(status={'state':'done'}, turn=1)
        self.observe.return_value = None
        D.worker_pass(); self.assertEqual(self.state()['stage'], 'attaching')
        ticket=A.read(self.file); ticket['attachingAt']=time.time()-30; A.write(self.file,ticket)
        self.observe.return_value = RESULT
        D.worker_pass()
        self.assertEqual(self.state()['state'], 'ready')
        self.assertFalse(self.ans.exists())

    def test_ambiguous_first_launch_does_not_block_other_admitted_slot(self):
        from herdr_task import admission
        second=self.path.with_name('worker.2.json'); A.write(second,self.req)
        self.request(); self.request(second)
        starts=[]
        def start(job,ctx,req):
            scope='advice:'+job['attempt']
            # Actual scoped admission, synthetic core dispatch/receipt only.
            with admission.admitted('advice-launch','advice',scope=scope,launch=True):
                admission.dispatching(scope=scope)
                starts.append(job['attempt'])
                if len(starts)==1:
                    raise subprocess.TimeoutExpired('fixture',1)
                address='advice-fixture-'+job['attempt']
                self.workers[job['attempt']]={'address':address,'state':'live','status':'done'}
                admission.received(address)
                return address
        self.start.side_effect=start
        D.worker_pass()
        self.assertEqual(len(starts),2)
        self.assertEqual({self.state()['state'],self.state(second)['state']},{'unavailable','pending'})
        # Keep the first uncertain scope, never merge or clear the unrelated launch.
        self.assertEqual([a['scope'] for a in admission.status()['attempts'].values()],['advice:'+starts[0]])
        D.worker_pass()
        self.assertIn('ready', {self.state()['state'],self.state(second)['state']})
        self.assertEqual(len(starts),2); self.assertFalse(self.ans.exists())

    def test_queued_attempt_held_before_pass_never_enters_launching(self):
        from herdr_task import admission
        self.request(); attempt=self.state()['attempt']
        admission.control('hold','advice-hold',revision=admission.status()['revision'])
        D.worker_pass()
        self.start.assert_not_called()
        self.assertEqual(A.read(D.job_path(attempt))['phase'],'queued')
        self.assertEqual((self.state()['state'],self.state().get('reason')),('busy','reboot-preparation'))
        admission.control('release','advice-hold')
        D.worker_pass(); self.start.assert_not_called()
        self.assertEqual(self.request()['state'],'processing')
        self.assertNotEqual(self.state()['attempt'],attempt)
        self.assertFalse(self.ans.exists())

    def test_busy_admission_is_not_mislabeled_as_reboot_or_worker_capacity(self):
        from herdr_task import admission
        with mock.patch.object(admission, 'admitted', side_effect=admission.Refused(admission.BUSY)):
            self.assertEqual(self.request()['state'], 'busy')
        self.assertEqual(self.state()['reason'], 'admission-busy')
        self.assertFalse(D.jobs()); self.start.assert_not_called(); self.assertFalse(self.ans.exists())

    def test_blocked_worker_stage_is_redacted_and_no_question_is_answered(self):
        self.request(); D.worker_pass(); attempt=self.state()['attempt']
        self.observe.side_effect = self.real_observe
        self.workers[attempt].update(name=W.name(attempt),labels={W.LABEL:attempt,'herdr.role':'worker'},status='blocked')
        D.worker_pass()
        self.assertEqual((self.state()['state'], self.state()['reason']), ('failed','worker-blocked'))
        self.assertFalse(self.ans.exists()); self.stop.assert_called_once()

    def test_preparation_defers_advice_without_creating_a_worker_or_decision(self):
        from herdr_task import admission
        original=self.path.read_bytes()
        admission.control("hold","advice-hold",revision=admission.status()["revision"])
        self.assertEqual(self.request()["state"],"busy")
        self.assertEqual(self.state()["reason"],"reboot-preparation")
        D.worker_pass()
        self.start.assert_not_called()
        self.assertFalse(D.jobs())
        self.assertFalse(self.ans.exists())
        self.assertEqual(self.path.read_bytes(),original)
        admission.control("release","advice-hold")
        self.assertEqual(self.request()["state"],"processing")
        D.worker_pass()
        self.start.assert_called_once()
        self.assertFalse(self.ans.exists())
        print("Advice held and released: no worker or decision; a new deliberate request after release permits a worker.")

    def test_old_queued_advice_requires_a_new_explicit_request(self):
        from herdr_task import admission
        self.assertEqual(self.request()["state"],"processing")
        old=self.state()["attempt"]
        admission.control("hold","advice-hold",revision=admission.status()["revision"])
        self.assertEqual(self.request()["state"],"busy")
        self.assertEqual(self.state()["attempt"],old)
        admission.control("release","advice-hold")
        admission.control("rearm","advice-hold",lane="advice")
        D.worker_pass()
        self.start.assert_not_called()
        self.assertEqual(self.request()["state"],"processing")
        self.assertNotEqual(self.state()["attempt"],old)
        D.worker_pass()
        self.start.assert_called_once()
        self.assertFalse(self.ans.exists())

    def test_blocked_requester_and_busy_or_missing_owner_use_no_owner_lookup(self):
        for _ in range(3):
            self.file.unlink(missing_ok=True)
            A.hc_get.side_effect = lambda t:self.meta if t=='worker' else self.fail('No owner lookup')
            with mock.patch.object(A, 'resolve_reviewer', side_effect=AssertionError('Owner lookup')), \
                 mock.patch.object(A, 'answer_once', side_effect=AssertionError('No answer')), \
                 mock.patch.object(A, 'rules', side_effect=AssertionError('Rules access')), \
                 mock.patch.object(A, 'settings', side_effect=AssertionError('Policy access')):
                public = self.complete()
            self.assertEqual(public['summary'], RESULT['explanation'])
            self.assertIn('Recommendation:', public['detail'])
            self.assertEqual(public['request_id'], self.path.stem)
            self.assertEqual(public['source'], 'worker')
            self.assertFalse(self.ans.exists())
        self.assertEqual(self.start.call_count, 3)
        self.assertEqual(self.stop.call_count, 3)

    def test_launch_error_is_explicit_no_fallback_or_replay(self):
        self.start.side_effect = W.Unavailable('private-launch-error')
        self.assertEqual(self.request()['state'], 'processing')
        D.worker_pass();D.worker_pass()
        self.assertEqual(self.state()['state'], 'unavailable')
        self.start.assert_called_once()
        self.assertNotIn('private-launch-error', self.side.read_text())
        self.assertFalse(self.ans.exists())

    def test_duplicate_pending_and_ready_are_deduplicated(self):
        self.assertEqual(self.request()['state'], 'processing')
        self.assertEqual(self.request()['state'], 'processing')
        D.worker_pass()
        self.assertEqual(self.request()['state'], 'pending')
        D.worker_pass()
        self.assertEqual(self.request()['state'], 'ready')
        D.worker_pass()
        self.start.assert_called_once();self.observe.assert_called_once()
        self.assertFalse(D.jobs());self.assertFalse(self.ans.exists())

    def test_scheduler_does_not_wait_for_a_worker_pass_or_start_another(self):
        self.request();entered=threading.Event();release=threading.Event()
        def slow():
            entered.set();release.wait(3)
        with mock.patch.object(D,'_pass_thread',None),mock.patch.object(D,'worker_pass',side_effect=slow) as run:
            try:
                D.schedule_worker_pass();self.assertTrue(entered.wait(1))
                thread=D._pass_thread
                D.schedule_worker_pass();self.assertIs(D._pass_thread,thread);run.assert_called_once()
            finally:
                release.set();D._pass_thread.join(3)
            self.assertFalse(thread.is_alive())

    def test_policy_settings_rules_history_and_decision_ticket_byte_identical(self):
        for name,value in [('rules.json', []), ('overrides.json', {}), ('history.json', [])]:
            A.write(A.store()/name,value)
        policy.ApprovalPolicy.mode(self,'assistant')
        A.hc_get.side_effect=lambda t:self.meta if t=='worker' else {'state':'live','pid':42,'argv':['claude'],
            'labels':{'herdr.role':'feature','herdr.coordinator.space':'space','herdr.feature':'fixture-feature'}}
        with mock.patch.object(A.subprocess,'run',return_value=mock.Mock(returncode=0,stdout='{}')):
            policy.legacy_request(self.path)
        ticket=A.store()/'pending'/self.path.name;review=A.read(ticket)
        paths=[self.path,self.path.with_suffix('.status'),self.base/'settings.json',ticket,
               *(A.store()/n for n in ('rules.json','overrides.json','history.json'))]
        before={p:p.read_bytes() for p in paths}
        self.complete()
        self.assertEqual({p:p.read_bytes() for p in paths},before)
        with self.assertRaisesRegex(ValueError,'designated'):
            A.decide(review['id'],review['token'],'allow','Fixture',terminal=self.start.call_args.args[0]['address'])
        self.assertFalse(self.ans.exists());self.assertFalse(hasattr(D,'submit'))

    def test_original_identity_checked_after_worker_completes(self):
        for case in ('payload','identical-replacement','closed','answered','ended','context','account','cwd','space','feature','task','session'):
            with self.subTest(case=case):
                self.file.unlink(missing_ok=True);self.side.unlink(missing_ok=True);self.ans.unlink(missing_ok=True)
                end=self.path.parent.parent/'end'/self.path.stem;end.unlink(missing_ok=True)
                self.path.with_suffix('.context').unlink(missing_ok=True);A.write(self.path,self.req)
                self.assertEqual(self.request()['state'],'processing');D.worker_pass()
                def observe(*_):
                    if case=='payload':A.write(self.path,{**self.req,'session_id':'replacement'})
                    elif case=='identical-replacement':A.write(self.path,self.req)
                    elif case=='closed':self.path.unlink()
                    elif case=='answered':A.write(self.ans,{'synthetic':'closed'})
                    elif case=='ended':end.parent.mkdir(parents=True,exist_ok=True);end.write_text('closed')
                    else:
                        ctx=A.read(self.path.with_suffix('.context'))
                        ctx['request_key' if case=='context' else case]='changed'
                        A.write(self.path.with_suffix('.context'),ctx)
                    return RESULT
                self.observe.side_effect=observe
                D.worker_pass();D.worker_pass()
                self.assertFalse(self.side.exists())
                self.assertFalse(D.jobs());self.assertFalse(self.workers)

    def test_cancel_queued_and_running_and_retry_new_attempt(self):
        self.assertEqual(self.request()['state'],'processing');attempt=self.state()['attempt']
        self.assertEqual(D.cancel(self.path,A.status_key(self.req),attempt,'worker')['state'],'cancelled')
        D.worker_pass();self.start.assert_not_called();self.assertFalse(D.jobs())
        self.assertEqual(self.request()['state'],'processing');new=self.state()['attempt'];self.assertNotEqual(attempt,new)
        D.worker_pass();self.assertEqual(self.state()['state'],'pending')
        with self.assertRaisesRegex(ValueError,'attempt changed'):D.cancel(self.path,A.status_key(self.req),attempt,'worker')
        self.assertEqual(D.cancel(self.path,A.status_key(self.req),new,'worker')['state'],'cancelled')
        D.worker_pass();D.worker_pass();self.observe.assert_not_called();self.assertFalse(self.workers)
        self.complete();self.assertFalse(self.ans.exists())

    def test_cancel_or_replace_during_launch_has_no_late_result(self):
        original=self.start.side_effect
        for case in ('cancel','replace'):
            with self.subTest(case=case):
                self.file.unlink(missing_ok=True);self.side.unlink(missing_ok=True)
                A.write(self.path,self.req);self.assertEqual(self.request()['state'],'processing')
                def start(job,ctx,req):
                    address=original(job,ctx,req)
                    if case=='cancel':D.cancel(self.path,A.status_key(req),job['attempt'],'worker')
                    else:A.write(self.path,req)
                    return address
                self.start.side_effect=start;D.worker_pass();D.worker_pass()
                self.assertFalse(self.workers);self.assertFalse(D.jobs());self.observe.assert_not_called()
                self.assertNotEqual((self.state() or {}).get('state'),'ready')

    def test_ambiguous_launch_reaped_no_relaunch(self):
        original=self.start.side_effect
        def start(*args):
            original(*args)
            raise subprocess.TimeoutExpired('fixture',1)
        self.start.side_effect=start
        self.request();D.worker_pass();D.worker_pass()
        self.assertEqual(self.state()['state'],'unavailable');self.start.assert_called_once()
        self.assertFalse(self.workers);self.assertFalse(D.jobs())

    def test_late_worker_after_lost_receipt_is_reaped_without_replay(self):
        self.start.side_effect=subprocess.TimeoutExpired('fixture',1)
        self.request();D.worker_pass();D.worker_pass()
        self.assertEqual(self.state()['state'],'unavailable')
        self.assertEqual(len(D.jobs()),1)
        attempt=self.state()['attempt'];self.workers[attempt]={'address':'late-advisor'}
        D.worker_pass();D.worker_pass()
        self.start.assert_called_once();self.observe.assert_not_called()
        self.assertFalse(D.jobs());self.assertFalse(self.workers)

    def test_late_result_cannot_replace_successor(self):
        self.request();D.worker_pass();old=self.state()['attempt']
        def observe(*_):
            D.cancel(self.path,A.status_key(self.req),old,'worker')
            self.request()
            return RESULT
        self.observe.side_effect=observe;D.worker_pass()
        latest=self.state();self.assertNotEqual(latest['attempt'],old);self.assertEqual(latest['state'],'processing')
        self.assertFalse(self.ans.exists())

    def transcript_worker(self, attempt, marker_attempt=None):
        meta=self.workers[attempt]
        meta.update(name=W.name(attempt),labels={W.LABEL:attempt,'herdr.role':'worker'},
                    turn=1,foreground={'pid':123,'name':'codex'})
        rows=[
            {'type':'response_item','payload':{'type':'message','role':'user',
                'content':[{'type':'input_text','text':W.brief(self.req,marker_attempt or attempt)}],
                'internal_chat_message_metadata_passthrough':{'turn_id':'turn','content_item_kinds':['user.text']}}},
            {'type':'response_item','payload':{'type':'message','role':'assistant','phase':'final_answer',
                'content':[{'type':'output_text','text':json.dumps(RESULT)}],
                'internal_chat_message_metadata_passthrough':{'turn_id':'turn','content_item_kinds':['unknown']}}},
            {'type':'event_msg','payload':{'type':'task_complete','turn_id':'turn'}},
        ]
        log=self.base/'worker.jsonl'
        log.write_text(''.join(json.dumps(row)+'\n' for row in rows[:-1]))
        return log, json.dumps(rows[-1])+'\n'

    def test_actual_reader_incremental_attachment_to_original_card_only(self):
        self.request();D.worker_pass();attempt=self.state()['attempt']
        log, end=self.transcript_worker(attempt)
        before=self.path.read_bytes()
        self.observe.side_effect=self.real_observe
        with mock.patch.object(W.sessions,'session_of',return_value=('fixture',log)):
            D.worker_pass();self.assertEqual(self.state()['state'],'pending')
            with log.open('a') as f:f.write(end)
            D.worker_pass();self.assertEqual(self.state()['state'],'ready')
        self.assertEqual(self.state()['attempt'],attempt)
        self.assertEqual(self.state()['request_hash'],A.status_key(self.req))
        self.assertEqual(self.state()['summary'],RESULT['explanation'])
        self.assertEqual(self.path.read_bytes(),before);self.assertFalse(self.ans.exists())

    def test_actual_reader_cannot_publish_after_cancellation_or_replacement(self):
        for action in ('cancel','retry','replace'):
            with self.subTest(action=action):
                self.file.unlink(missing_ok=True);self.side.unlink(missing_ok=True)
                self.request();D.worker_pass();attempt=self.state()['attempt']
                log,end=self.transcript_worker(attempt)
                with log.open('a') as f:f.write(end)
                def observe(job,meta):
                    result=self.real_observe(job,meta)
                    self.assertEqual(result,RESULT)
                    if action=='replace':A.write(self.path,self.req)
                    else:
                        D.cancel(self.path,A.status_key(self.req),attempt,'worker')
                        if action=='retry':self.request()
                    return result
                self.observe.side_effect=observe
                with mock.patch.object(W.sessions,'session_of',return_value=('fixture',log)):
                    D.worker_pass();D.worker_pass()
                self.assertNotEqual((self.state() or {}).get('state'),'ready')
                self.assertFalse(self.ans.exists())
                # The retry might already have launched: the old marked
                # transcript must not become the new attempt's result.
                if action=='retry':
                    new=self.state()['attempt']
                    self.assertNotEqual(new,attempt)
                    stale,end=self.transcript_worker(new,attempt)
                    with stale.open('a') as f:f.write(end)
                    self.observe.side_effect=self.real_observe
                    with mock.patch.object(W.sessions,'session_of',return_value=('fixture',stale)):
                        D.worker_pass()
                    self.assertEqual(self.state()['state'],'pending')
                    D.cancel(self.path,A.status_key(self.req),new,'worker')
                    D.worker_pass();D.worker_pass()

    def test_timeout_stops_worker_and_does_not_replay(self):
        self.request();D.worker_pass();ticket=A.read(self.file);job=D.job_path(ticket['attempt'])
        rec=A.read(job);rec['expires']=time.time()-1;A.write(job,rec)
        ticket['expires']=rec['expires'];A.write(self.file,ticket)
        D.worker_pass();D.worker_pass()
        self.assertEqual(self.state()['state'],'expired');self.start.assert_called_once();self.observe.assert_not_called()
        self.assertFalse(self.workers);self.assertFalse(D.jobs())

    def test_two_slots_no_queue_and_explicit_retry(self):
        paths=[self.path,self.path.with_name('worker.2.json'),self.path.with_name('worker.3.json')]
        for p in paths[1:]:A.write(p,self.req)
        self.assertEqual(self.request(paths[0])['state'],'processing')
        self.assertEqual(self.request(paths[1])['state'],'processing')
        self.assertEqual(self.request(paths[2])['state'],'busy')
        D.worker_pass();self.assertEqual(self.start.call_count,2)
        self.assertEqual(len(self.workers),2)
        D.worker_pass();D.worker_pass();self.assertFalse(D.jobs())
        self.assertEqual(self.request(paths[2])['state'],'processing')
        self.assertEqual(self.start.call_count,2)

    def test_stale_hash_wrong_terminal_paths_product_choices_rejected(self):
        for path,hash,terminal in [(self.path,'wrong','worker'),(self.path,A.status_key(self.req),'other'),(self.base/'worker.1.json',A.status_key(self.req),'worker')]:
            with self.assertRaises(ValueError):D.request(path,hash,terminal)
        for name in A.QUESTION_TOOLS:
            req={**self.req,'tool_name':name};A.write(self.path,req)
            with self.assertRaises(ValueError):D.request(self.path,A.status_key(req),'worker')
        self.start.assert_not_called();self.assertFalse(D.jobs())

    def test_ui_routes_only_request_and_cancel_no_agent_submission(self):
        spec=importlib.util.spec_from_file_location('advice_ui',policy.ROOT/'mods/chat/approval-policy.py')
        ui=importlib.util.module_from_spec(spec);spec.loader.exec_module(ui)
        args=['--request',str(self.path),'--terminal','worker','--hash',A.status_key(self.req)]
        self.assertEqual(ui.main(ui.parser().parse_args(['advice',*args]))['state'],'processing')
        for name in ('advise','advice-input'):
            with mock.patch('sys.stderr'),self.assertRaises(SystemExit):ui.parser().parse_args([name])
        self.assertFalse(self.ans.exists())


class WorkerContract(unittest.TestCase):
    def setUp(self):
        policy.ApprovalPolicy.setUp(self)
        self.folder=self.base/'repo';self.folder.mkdir()
        self.attempt='a'*32;self.job={'attempt':self.attempt};self.ctx={'cwd':str(self.folder),'space':'space','feature':'fixture-feature'}

    def test_ordinary_worker_launch_reuses_settings_account_permissions_and_no_approval_capability(self):
        settings=W.settings;home=self.base/'configured-account';home.mkdir()
        A.write(A.app_home()/'data/agent-profiles.json',{'profiles':[{'id':'fixture','agent':'codex','home':str(home)}]})
        cfg={'everywhere':{'worker':{'agent':'claude'}},'spaces':{'space':{'worker':{'agent':'codex','profile':'fixture','model':'fixture-model','effort':'high','perm':'read-only','fast':True}}}}
        A.write(self.base/'settings.json',cfg)
        with mock.patch.object(settings,'SETTINGS',str(self.base/'settings.json')), \
             mock.patch.object(W.launch,'low_priority',side_effect=lambda a,n:a), \
             mock.patch.object(W.launch,'trust_roots',return_value=[]), \
             mock.patch.object(W.launch,'own_codex_hooks',return_value={}), \
             mock.patch.object(W,'guard'),mock.patch.object(W.subprocess,'run',return_value=mock.Mock(returncode=0,stdout='{"address":"fixture-advisor"}')) as run:
            self.assertEqual(W.start(self.job,self.ctx,self.req),'fixture-advisor')
        argv=run.call_args.args[0]
        self.assertIn('CODEX_HOME='+str(home),argv);self.assertIn('fixture-model',argv)
        self.assertIn('model_reasoning_effort="high"',argv);self.assertIn('read-only',argv);self.assertIn('on-request',argv)
        self.assertIn('herdr.role=worker',argv);self.assertIn('herdr.advice='+self.attempt,argv)
        self.assertIn('--no-notify',argv);self.assertIn('--rm',argv);self.assertIn(W.SCHEDULER,argv)
        self.assertFalse(any(x.startswith(('herdr.task=','HERDR_BROWSER_TASK=')) for x in argv))
        self.assertNotIn('--outlive-parent',argv);self.assertNotIn('--keep',argv);self.assertNotIn('reviewer',argv)
        self.assertIn('Do not execute',argv[-1]);self.assertNotIn(self.req['session_id'],argv[-1].split('Redacted evidence:')[-1]);self.assertNotIn(str(self.folder),argv[-1])

    def test_claude_normal_full_access_kept_not_tool_free_mode(self):
        A.write(self.base/'settings.json',{'spaces':{'space':{'worker':{'agent':'claude','model':'fixture-model','effort':'low','perm':'bypassPermissions'}}}})
        with mock.patch.object(W.settings,'SETTINGS',str(self.base/'settings.json')),mock.patch.object(W.launch,'low_priority',side_effect=lambda a,n:a),mock.patch.object(W,'guard'),mock.patch.object(W.subprocess,'run',return_value=mock.Mock(returncode=0,stdout='{"address":"fixture-advisor"}')) as run:
            W.start(self.job,self.ctx,self.req)
        argv=run.call_args.args[0];self.assertIn('--dangerously-skip-permissions',argv);self.assertNotIn('--tools',argv)
        self.assertIn('scope',W.__doc__);self.assertIn('Do not execute',argv[-1])

    def test_unsupported_custom_or_missing_worker_settings_do_not_launch(self):
        for pick in ({'agent':'custom'}, {'agent':'codex','argv':['codex','resume','existing']}):
            with mock.patch.object(W.settings,'worker_pick',return_value=pick),mock.patch.object(W.subprocess,'run') as run:
                with self.assertRaises(W.Fail):W.start(self.job,self.ctx,self.req)
                run.assert_not_called()

    def test_only_fixed_vocab_and_counts_in_prompt(self):
        req={'tool_name':'Bash','session_id':'fixture-session','cwd':'/fixture-cwd','tool_input':{'command':'git status --short /private-fixture-file','credentials':{'values':['fixture-secret']}}}
        prompt=W.brief(req,self.attempt)
        for private in ('fixture-session','fixture-cwd','private-fixture-file','fixture-secret'):
            self.assertNotIn(private,prompt)
        self.assertIn('"git_operation":"status"',prompt);self.assertIn('"all_private_values_omitted":true',prompt)
        self.assertIn('Do not execute',prompt);self.assertIn('answer permissions',prompt);self.assertIn('change settings or rules',prompt)

    def log(self, rows):
        path = self.base/'transcript.jsonl'
        path.write_text(''.join(json.dumps(row)+'\n' for row in rows))
        return path

    def test_transcript_only_four_text_fields_on_original_turn(self):
        def person(text):return {'type':'user','message':{'content':text}}
        def assistant(value):return {'type':'assistant','message':{'content':[{'type':'text','text':json.dumps(value)}]}}
        first=person(W.brief(self.req,self.attempt));reply=assistant(RESULT)
        self.assertEqual(W.result(self.log([first,reply]),self.attempt),RESULT)
        for rows in ([person('other prompt'),reply], [first,reply,person('another turn'),reply], [first,{'type':'tool_result','content':json.dumps(RESULT)}]):
            self.assertIsNone(W.result(self.log(rows),self.attempt))
        for bad in ({**RESULT,'decision':'allow'},{**RESULT,'risks':True},{**RESULT,'recommendation':'x'*601}):
            with self.assertRaises(ValueError):W.result(self.log([first,assistant(bad)]),self.attempt)

    def modern_rows(self, text=None):
        prompt = W.brief(self.req,self.attempt) if text is None else text
        return [
            {'type': 'event_msg', 'payload': {'type': 'task_started', 'turn_id': 'turn-1'}},
            {'type': 'response_item', 'payload': {'type': 'message', 'role': 'user',
                'content': [{'type': 'input_text', 'text': prompt}]}},
            {'type': 'response_item', 'payload': {'type': 'message', 'role': 'assistant',
                'content': [{'type': 'output_text', 'text': json.dumps(RESULT)}]}},
            {'type': 'event_msg', 'payload': {'type': 'task_complete', 'turn_id': 'turn-1'}},
        ]

    def test_modern_codex_marked_user_response_item_delivers_advice(self):
        # Minimal sanitized shape of the SHEP-76 rollout: no legacy user_message.
        self.assertEqual(W.result(self.log(self.modern_rows()), self.attempt), RESULT)

    def test_modern_metadata_and_legacy_event_mirror_are_one_prompt(self):
        start, prompt, reply, end = self.modern_rows()
        prompt['payload']['internal_chat_message_metadata_passthrough'] = {
            'turn_id':'turn-1', 'content_item_kinds':['user.text']}
        context = {'type':'response_item','payload':{'type':'message','role':'user',
            'content':[{'type':'input_text','text':'<environment_context>fixture</environment_context>'}],
            'internal_chat_message_metadata_passthrough':{'turn_id':'turn-1','content_item_kinds':['environments.environment_context']}}}
        mirror = {'type':'event_msg','payload':{'type':'user_message','message':W.brief(self.req,self.attempt)}}
        commentary = {'type':'response_item','payload':{'type':'message','role':'assistant','phase':'commentary',
            'content':[{'type':'output_text','text':'Preparing an explanation.'}]}}
        reply['payload']['phase']='final_answer'
        for prompts in ([prompt], [mirror,prompt], [prompt,mirror]):
            self.assertEqual(W.result(self.log([start,context,*prompts,commentary,reply,end]),self.attempt),RESULT)
        for prompts in ([prompt,prompt], [mirror,mirror], [prompt,mirror,mirror]):
            self.assertIsNone(W.result(self.log([start,*prompts,reply,end]),self.attempt))

    def test_modern_native_turn_id_binds_completion_with_or_without_start_record(self):
        start,prompt,reply,end=self.modern_rows()
        prompt['payload']['internal_chat_message_metadata_passthrough']={
            'turn_id':'turn-1','content_item_kinds':['user.text']}
        reply['payload'].update(phase='final_answer',
            internal_chat_message_metadata_passthrough={'turn_id':'turn-1','content_item_kinds':['unknown']})
        startup={'type':'response_item','payload':{'type':'message','role':'developer',
            'content':[{'type':'input_text','text':'x'*65536}]}}
        for beginning in ([start,startup], [startup]):
            self.assertEqual(W.result(self.log([*beginning,prompt,reply,end]),self.attempt),RESULT)
            self.assertIsNone(W.result(self.log([*beginning,prompt,reply]),self.attempt))
        reply['payload']['internal_chat_message_metadata_passthrough']['turn_id']='different-turn'
        self.assertIsNone(W.result(self.log([start,startup,prompt,reply,end]),self.attempt))

    def test_incremental_and_aborted_codex_turns_never_publish_early(self):
        start,prompt,reply,end = self.modern_rows()
        log=self.log([start,prompt])
        with log.open('a') as f:
            f.write(json.dumps(reply)[:30]);f.flush()
            self.assertIsNone(W.result(log,self.attempt))
            f.write(json.dumps(reply)[30:]+'\n');f.flush()
            self.assertIsNone(W.result(log,self.attempt))
            f.write(json.dumps(end));f.flush()
            self.assertIsNone(W.result(log,self.attempt))
            f.write('\n');f.flush()
            self.assertEqual(W.result(log,self.attempt),RESULT)
        for rows in ([start,prompt,reply,{**end,'payload':{'type':'turn_aborted','turn_id':'turn-1'}}],
                     [start,prompt,reply,{**end,'payload':{'type':'task_complete','turn_id':'unrelated'}}],
                     [prompt,reply,end], [start,prompt,reply,reply,end],
                     [start,prompt,reply,end,start], [start,prompt,reply,end,prompt],
                     [start,prompt,start,reply,end]):
            self.assertIsNone(W.result(self.log(rows),self.attempt))
        log=self.log([start,prompt]); log.write_text(log.read_text()+'{malformed}\n'+json.dumps(reply)+'\n'+json.dumps(end)+'\n')
        with self.assertRaises(ValueError): W.result(log,self.attempt)

    def test_stale_marker_wrong_turn_and_nonperson_input_are_not_advice(self):
        original=W.brief(self.req,self.attempt)
        marker='Advice assignment marker: '+self.attempt
        for text in (original.replace(self.attempt,'b'*32),original.replace(marker,marker+'suffix'),
                     original.replace(marker,'quoted '+marker),original+'\n'+marker):
            self.assertIsNone(W.result(self.log(self.modern_rows(text)),self.attempt))
        start,prompt,reply,end=self.modern_rows()
        wrong={'type':'response_item','payload':{**prompt['payload'],
            'internal_chat_message_metadata_passthrough':{'turn_id':'unrelated','content_item_kinds':['user.text']}}}
        with self.assertRaises(ValueError):W.result(self.log([start,wrong,reply,end]),self.attempt)
        injected={'type':'response_item','payload':{**prompt['payload'],
            'internal_chat_message_metadata_passthrough':{'turn_id':'turn-1','content_item_kinds':['environments.environment_context']}}}
        self.assertIsNone(W.result(self.log([start,injected,reply,end]),self.attempt))
        self.assertIsNone(W.result(self.log([start,prompt,{'type':'response_item','payload':{'type':'function_call'}},reply,end]),self.attempt))
        duplicate=json.dumps(RESULT)[:-1]+', "risks": "Duplicate"}'
        reply['payload']['content'][0]['text']=duplicate
        with self.assertRaises(ValueError):W.result(self.log([start,prompt,reply,end]),self.attempt)

    def meta_for_observe(self):
        return {'name':W.name(self.attempt),'address':'fixture-advisor','labels':{W.LABEL:self.attempt,'herdr.role':'worker'},
                'state':'live','status':{'state':'idle'},'turn':1,'foreground':{'pid':123,'name':'codex'}}

    def test_codex_completed_turn_uses_its_own_log_not_startup_or_tool_output(self):
        meta=self.meta_for_observe()
        rows=[{'type':'event_msg','payload':{'type':'user_message','message':W.brief(self.req,self.attempt)}},
              {'type':'response_item','payload':{'type':'message','role':'assistant','content':[{'type':'output_text','text':json.dumps(RESULT)}]}}]
        with mock.patch.object(W.sessions,'session_of',return_value=('fixture',self.log(rows))) as session:
            self.assertIsNone(W.observe(self.job,{**meta,'turn':0}));session.assert_not_called()
            self.assertEqual(W.observe(self.job,meta),RESULT);session.assert_called_once_with(123)
            with self.assertRaises(ValueError):W.observe(self.job,{**meta,'turn':2})
            with self.assertRaises(ValueError):W.observe(self.job,{**meta,'labels':{W.LABEL:'other'}})
            self.assertEqual(session.call_count,1)

    def test_legacy_event_can_omit_explicit_start_without_losing_the_first_turn(self):
        start,prompt,reply,end=self.modern_rows()
        event={'type':'event_msg','payload':{'type':'user_message','message':W.brief(self.req,self.attempt)}}
        startup={'type':'turn_context','payload':{'data':'x'*65536}}
        for beginning in ([start,startup], [startup]):
            self.assertEqual(W.result(self.log([*beginning,event,reply,end]),self.attempt),RESULT)
        event['payload']['turn_id']='turn-1'
        for beginning in ([start,startup], [startup]):
            self.assertEqual(W.result(self.log([*beginning,event,reply,end]),self.attempt),RESULT)
        event['payload']['turn_id']='wrong-turn'
        self.assertIsNone(W.result(self.log([start,startup,event,reply,end]),self.attempt))

    def test_full_bounded_recording_keeps_marker_and_never_skips_prior_turn(self):
        start,prompt,reply,end=self.modern_rows()
        large={'type':'response_item','payload':{'type':'reasoning','data':'x'*160000}}
        # Healthy first turn with large reasoning record remains attributable.
        self.assertEqual(W.result(self.log([start,prompt,large,reply,end]),self.attempt),RESULT)
        # A prior user record must not fall out of the reader's verified scope.
        prior={'type':'event_msg','payload':{'type':'user_message','message':'An unrelated prompt'}}
        self.assertIsNone(W.result(self.log([prior,large,start,prompt,reply,end]),self.attempt))
        # The complete recording has a hard bound; no unverified tail is attached.
        over={'type':'response_item','payload':{'type':'reasoning','data':'x'*(1024*1024)}}
        with self.assertRaises(ValueError):W.result(self.log([start,prompt,over,reply,end]),self.attempt)

    def test_claude_tool_activity_never_attaches_a_clean_looking_advisory_reply(self):
        first={'type':'user','message':{'content':W.brief(self.req,self.attempt)}}
        reply={'type':'assistant','message':{'content':[{'type':'text','text':json.dumps(RESULT)}]}}
        tool={'type':'assistant','message':{'content':[{'type':'tool_use','id':'synthetic','name':'Read','input':{}}]}}
        output={'type':'user','message':{'content':[{'type':'tool_result','tool_use_id':'synthetic','content':'fixture'}]}}
        for rows in ([first,tool,output,reply], [first,output,reply], [first,{**tool,'message':{'content':tool['message']['content']+reply['message']['content']}}]):
            self.assertIsNone(W.result(self.log(rows),self.attempt))

    def test_current_session_and_bounded_recording_are_required(self):
        rows=self.modern_rows()
        meta=self.meta_for_observe()
        session={'type':'session_meta','payload':{'id':'wrong-session'}}
        with mock.patch.object(W.sessions,'session_of',return_value=('fixture',self.log([session,*rows]))):
            self.assertIsNone(W.observe(self.job,meta))
        # A recording with no initial marked prompt still cannot attach.
        self.assertIsNone(W.result(self.log([rows[0],{'type':'reasoning','data':'x'*65536},*rows[2:]]),self.attempt))

    def test_worker_identity_fences_other_terminal_and_never_reads_blocked_worker(self):
        meta={'name':W.name(self.attempt),'address':'fixture-advisor','labels':{W.LABEL:self.attempt,'herdr.role':'worker'},'state':'live','status':{'state':'blocked'}}
        with mock.patch.object(W,'hc') as hc:
            W.stop(self.job,{**meta,'name':'unrelated'});W.stop(self.job,{**meta,'labels':{'herdr.role':'coordinator'}});hc.assert_not_called()
            W.stop(self.job,meta);hc.assert_called_once_with('kill','fixture-advisor')
        with mock.patch.object(W.sessions,'session_of') as read,self.assertRaises(ValueError):W.observe(self.job,meta)
        read.assert_not_called()
        with mock.patch.object(W,'hc',side_effect=[{'terminals':[{'address':'fixture-advisor'}]},meta]):
            self.assertEqual(W.inspect(self.job),meta)
        with mock.patch.object(W,'hc',side_effect=[{'terminals':[{'address':'fixture-advisor'}]},{**meta,'name':'other'}]):
            self.assertIsNone(W.inspect(self.job))
