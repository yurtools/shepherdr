"""Inert permission ingress replay. No real policy, core, provider or tool is called.

Run this same file against an archived base with SHEP_INITIAL_ROOT pointing to
that archive. --benchmark emits aggregate, payload-free timing observations.
"""
import home_guard  # noqa: F401 (before imports or subprocesses)
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = Path(os.environ.get('SHEP_INITIAL_ROOT', Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(ROOT / 'mods/tasks/bin'))
from herdr_task import approvals as A

# This helper runs the checkout's real CLI and publication/response protocol,
# but replaces evaluation, ownership, policy reads and history with inert
# results. The requested tool is fictional, not a command to execute.
EVALUATOR = r'''
import os, runpy, sys, time
from unittest import mock
from pathlib import Path
sys.path.insert(0, os.environ['FIXTURE_PACKAGE'])
from herdr_task import approvals as A
command = sys.argv[2]
if command == 'evaluate':
    time.sleep(float(os.environ['FIXTURE_STARTUP']))
    if os.environ['FIXTURE_OUTCOME'] == 'startup-failed':
        sys.exit(1)

def outcome(path, terminal):
    time.sleep(float(os.environ['FIXTURE_DELAY']))
    req = A.read(path)
    kind = os.environ['FIXTURE_OUTCOME']
    if kind in ('allow', 'deny'):
        return A.response(kind, 'Fictional outcome', 'rule')
    if kind == 'native':
        return {'action':'native'}
    if kind == 'unavailable':
        raise A.RequestContextUnavailable('Fictional context unavailable')
    if kind == 'error':
        raise OSError('Fictional policy error')
    if kind == 'crash':
        os._exit(1)
    return A.waiting(path, req, 'manual', 'Fictional manual attention')

def forbidden(*args, **kwargs):
    raise AssertionError('Fixture attempted a real policy or core operation')

with mock.patch.multiple(A, _evaluate=outcome, request_context=lambda p,t: (A.read(p), {'terminal':t}),
                         audit_result=lambda *args: None, rules=forbidden, settings=forbidden,
                         matching_decision=forbidden, hc_get=forbidden, review_ticket=forbidden):
    sys.argv = sys.argv[1:]
    runpy.run_path(sys.argv[0], run_name='__main__')
'''

REQUEST = {'session_id':'fictional-session', 'tool_name':'FictionalRead',
           'tool_input':{'label':'sample', 'value':[1, 'é']}, 'cwd':'/fictional/project'}


def replay(outcome, startup=0, delay=.12, tool=None):
    """Timing begins at hook launch; samples are filesystem observations, not paint."""
    req = {**REQUEST, **({'tool_name':tool} if tool else {})}
    raw = json.dumps(req, ensure_ascii=False).encode()
    expected = A.status_key(req)
    with tempfile.TemporaryDirectory(prefix='initial-permission-') as tmp:
        root = Path(tmp)
        chat = root/'app/mods/chat'
        chat.mkdir(parents=True)
        for name in ('ask-hook.sh','approval-policy.py','ask-end.py'):
            if name != 'approval-policy.py' or outcome != 'missing':
                shutil.copy2(ROOT/'mods/chat'/name, chat/name)
        bin_dir = root/'bin'; bin_dir.mkdir()
        hc = bin_dir/'hc'
        hc.write_text('#!/bin/sh\n[ "$1" = get ] || exit 1\nprintf \'%s\\n\' \'{"state":"live","status":"blocked","argv":["fixture"]}\'\n')
        hc.chmod(0o755)
        wrapper = bin_dir/'python3'
        wrapper.write_text('#!'+sys.executable+'\n'+EVALUATOR)
        wrapper.chmod(0o755)
        env = {**os.environ, 'HOME':str(root), 'PATH':str(bin_dir)+os.pathsep+os.environ['PATH'],
               'HERDR_APP_HOME':str(root/'app'), 'HC_TERMINAL_ID':'fixture', 'HERDR_ASK_CHAINED':'1',
               'FIXTURE_PACKAGE':str(ROOT/'mods/tasks/bin'), 'FIXTURE_OUTCOME':outcome,
               'FIXTURE_STARTUP':str(startup), 'FIXTURE_DELAY':str(delay)}
        asks = root/'app/data/chat-asks'
        states = []; first = None; attention = None; person = None; reason = None; seen = False; answered = False
        start = time.perf_counter()
        p = subprocess.Popen(['sh',str(chat/'ask-hook.sh')], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, env=env)
        try:
            p.stdin.write(raw); p.stdin.close(); p.stdin = None
            while p.poll() is None and time.perf_counter()-start < 8:
                for path in (asks/'req').glob('*.json'):
                    answer = asks/'ans'/path.name
                    if answer.exists(): continue
                    try:
                        assert path.read_bytes() == raw, 'The original provider bytes changed'
                    except FileNotFoundError:
                        continue
                    marker = A.read(path.with_suffix('.status'))
                    # A closing row is not a visible open permission. Like
                    # the inventory readers, reject a sample split by closure.
                    if answer.exists() or not path.exists(): continue
                    seen = True
                    state = marker['state'] if isinstance(marker,dict) and marker.get('request_hash') == expected else 'unknown'
                    reason = marker.get('reason') if marker and state=='person' else reason
                    elapsed = (time.perf_counter()-start)*1000
                    if first is None: first = elapsed
                    if not states or states[-1] != state: states.append(state)
                    if state in ('person','unknown') and attention is None: attention = elapsed
                    if state == 'person' and person is None: person = elapsed
                    # Only a fictional empty hand-back ends manual fixtures.
                    # A delayed startup fixture is observed until it reports
                    # its actual unavailable result, rather than answered early.
                    if not answered and (state == 'person' or (outcome in ('missing','startup-failed') or tool) and state == 'unknown'):
                        A.answer_once(answer, '')
                        answered = True
                time.sleep(.002)
            out, err = p.communicate(timeout=2)
            assert p.returncode == 0, 'Inert hook did not exit normally'
            assert not list((asks/'req').glob('*.json')), 'Request was not cleaned up'
            assert not list((asks/'req').glob('*.status')), 'Sidecar was not cleaned up'
            if outcome in ('allow','deny'):
                assert json.loads(out)['hookSpecificOutput']['decision']['behavior'] == outcome
            else:
                assert out == b'', 'Expected only the fictional empty hand-back'
            return {'states':states, 'first_ms':first, 'attention_ms':attention, 'person_ms':person,
                    'exit_ms':(time.perf_counter()-start)*1000, 'reason':reason, 'seen':seen, 'exit':p.returncode}
        finally:
            if p.poll() is None:
                p.terminate()
                p.communicate(timeout=5)


@unittest.skipUnless(shutil.which('jq'), 'hook terminal monitor requires jq')
class PermissionInitial(unittest.TestCase):
    def test_first_visible_permission_is_checked_and_auto_outcome_not_actionable(self):
        for result in ('allow','deny','native'):
            with self.subTest(result=result):
                got = replay(result, startup=.4, delay=.15)
                self.assertEqual(got['states'], ['checking'], got)
                self.assertIsNone(got['attention_ms'])

    def test_manual_unavailable_error_and_crash_return_attention(self):
        for result, reason in [('manual','manual'),('unavailable','context-unavailable'),
                               ('error','policy-error'),('crash','policy-error')]:
            with self.subTest(result=result):
                got = replay(result, delay=.25)
                self.assertEqual(got['states'], ['checking','person'], got)
                self.assertEqual(got['reason'], reason)
                self.assertLess(got['attention_ms'], 2500)

    def test_missing_or_delayed_startup_exposes_unknown_instead_of_suppression(self):
        missing = replay('missing')
        self.assertEqual(missing['states'], ['unknown'])
        self.assertLess(missing['first_ms'], 1000)
        failed = replay('startup-failed')
        self.assertEqual(failed['states'][0], 'unknown')
        self.assertLess(failed['first_ms'], 1000)
        delayed = replay('unavailable', startup=1.15)
        self.assertEqual(delayed['states'][0], 'unknown', delayed)
        self.assertLess(delayed['first_ms'], 1100)
        self.assertEqual(delayed['reason'], 'context-unavailable')

    def test_existing_question_path_has_no_checking_status(self):
        self.assertEqual(replay('manual', tool='AskUserQuestion')['states'], ['unknown'])


def pure_scan():
    # No persisted rules/configuration or real context: the eligibility check
    # is explicitly stubbed. All these fictional rows use the same immutable
    # input facts. This counts repeated fingerprints, not actual permission use.
    req = {'tool_name':'FictionalRead','tool_input':{'label':'x'*2048}}
    key = A.action_key(req)
    rows = [{'match':'request','scope':'global','id':f'fixture-{i}','action_key':key,
             'decision':'allow'} for i in range(500)]
    with mock.patch.object(A,'rule_context_matches',return_value=True) as eligibility, \
         mock.patch.object(A,'action_key',wraps=A.action_key) as fingerprints, \
         mock.patch.object(A,'pipeline_syntax',wraps=A.pipeline_syntax) as pipelines:
        start = time.perf_counter()
        result = A.matching_decision(rows,req,{})
        elapsed = (time.perf_counter()-start)*1000
    return result, elapsed, (eligibility.call_count,fingerprints.call_count,pipelines.call_count)


def pure_seed():
    req = {'tool_name':'Bash','tool_input':{'command':'printf fixture'}}
    ctx = {'account':'fixture','cwd':'/fictional/project'}
    with mock.patch.object(A,'request_analysis',wraps=A.request_analysis) as analysis:
        start = time.perf_counter()
        seed = A.rule_seed(req,ctx)
        elapsed = (time.perf_counter()-start)*1000
    return seed, elapsed, analysis.call_count


class RequestFacts(unittest.TestCase):
    def test_payload_facts_are_once_per_scan_not_eligibility(self):
        result, _, calls = pure_scan()
        self.assertEqual(result[0]['reason'], 'global request rule fixture-0')
        self.assertEqual(calls, (500,1,1))
        self.assertEqual(pure_scan()[2], calls)  # a new scan computes them again

    def test_history_seed_keeps_analysis_and_bounds(self):
        seed, _, count = pure_seed()
        self.assertEqual(count, 1)
        self.assertEqual(seed['words'], ['printf','fixture'])
        self.assertEqual(seed['stages'], [['printf','fixture']])
        self.assertEqual(seed['analysis'], A.request_analysis({'tool_name':'Bash','tool_input':{'command':'printf fixture'}}))

    def test_manual_wait_skips_only_unused_previous_status_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'req/fixture.json'; A.write(path,REQUEST)
            side=path.with_suffix('.status')
            A.status(path,REQUEST,'person','assistant-asked',reviewer='space',review_reason='Fictional note')
            with mock.patch.object(A,'read',wraps=A.read) as reads:
                A.waiting(path,REQUEST,'manual','Fictional wait')
            self.assertEqual([c for c in reads.call_args_list if Path(c.args[0])==side],[])
            self.assertEqual(sum(Path(c.args[0])==path for c in reads.call_args_list),2)
            self.assertEqual(A.read(side)['reason'],'manual')
            A.status(path,REQUEST,'person','assistant-asked',reviewer='space',review_reason='Fictional note')
            with mock.patch.object(A,'read',wraps=A.read) as reads:
                A.waiting(path,REQUEST,'rule-partial','Fictional wait')
            self.assertEqual(sum(Path(c.args[0])==side for c in reads.call_args_list),1)
            self.assertEqual(A.read(side)['review_reason'],'Fictional note')
            self.assertEqual(A.read(side)['rule_note'],'rule-partial')


def summary(values):
    values = sorted(v for v in values if v is not None)
    if not values: return None
    return {'n':len(values),'p50':round(statistics.median(values),2),
            'p95':round(values[(95*len(values)+99)//100-1],2),'max':round(values[-1],2)}


def benchmark(n=12, attention_only=False):
    result = {}
    for name, args in [('auto-fast',('allow',0,.12)),('auto-slow',('allow',.4,.3)),
                       ('manual',('manual',0,.12)),('unavailable',('unavailable',0,.12))]:
        if attention_only and name.startswith('auto-'): continue
        rows = [replay(*args) for _ in range(n)]
        result[name] = {key:summary([r[key] for r in rows]) for key in ('first_ms','attention_ms','person_ms','exit_ms')}
        result[name]['sequences'] = {sequence:sum('>'.join(r['states'])==sequence for r in rows)
                                     for sequence in set('>'.join(r['states']) for r in rows)}
        result[name]['exits'] = sorted(set(r['exit'] for r in rows))
    if not attention_only:
        scans = [pure_scan() for _ in range(50)]
        seeds = [pure_seed() for _ in range(100)]
        result['synthetic-payload-scan'] = {'ms':summary([r[1] for r in scans]), 'calls':scans[-1][2],
                                          'outcome':scans[-1][0][0]['action']}
        result['synthetic-history-seed'] = {'ms':summary([r[1] for r in seeds]), 'analysis_calls':seeds[-1][2]}
    print(json.dumps(result,indent=2,sort_keys=True))


if __name__ == '__main__':
    if '--benchmark' in sys.argv: benchmark(attention_only='--attention-only' in sys.argv)
    else: unittest.main()
