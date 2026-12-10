"""Real hook, policy helper, independent review broker; synthetic core/reviewer only."""
import home_guard  # noqa: F401
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT/'mods/tasks/bin'))
from herdr_task import approvals as A, approval_review as R


def run_hook_review(case, role, decision):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp);app = root/'app';chat = app/'mods/chat';chat.mkdir(parents=True)
        (app/'mods/tasks').mkdir();(app/'mods/tasks/bin').symlink_to(ROOT/'mods/tasks/bin',target_is_directory=True)
        for name in ('ask-hook.sh','approval-policy.py','ask-end.py'):shutil.copy2(ROOT/'mods/chat'/name,chat/name)
        bin_dir=root/'bin';bin_dir.mkdir();account=str(root/'worker-account');project=str(root/'project');Path(project).mkdir()
        owner_labels={'herdr.role':role,'herdr.coordinator.space':'fixture-space'}
        worker_labels={'herdr.role':'worker','herdr.task.space':'fixture-space','herdr.task':'FIX-1','herdr.owner':'towner'}
        if role=='feature':owner_labels['herdr.feature']=worker_labels['herdr.feature']='feature-one'
        records={
            'towner':{'address':'towner','state':'live','pid':42,'status':{'state':'working','app':'codex'},'argv':['codex'],'labels':owner_labels},
            'tworker':{'address':'tworker','state':'live','status':{'state':'working'},'argv':['env','CODEX_HOME='+account,'codex'],'cwd':project,'labels':worker_labels},
        }
        state=root/'core.json';state.write_text(json.dumps(records));log=root/'sends.jsonl';hc=bin_dir/'hc'
        hc.write_text('''#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
rows=json.loads(Path(os.environ['FIXTURE_CORE']).read_text());a=sys.argv[1:]
if a[0]=='get':print(json.dumps(rows.get(a[1],{'state':'gone'})))
elif a[0]=='ls':print(json.dumps({'terminals':list(rows.values())}))
elif a[0]=='send':
 with open(os.environ['FIXTURE_SENDS'],'a') as f:f.write(json.dumps({'to':a[1],'text':a[2]})+'\\n')
 print('{}')
else:sys.exit(1)
''');hc.chmod(0o755)
        settings=root/'settings.json';settings.write_text(json.dumps({'everywhere':{'approvals':{'mode':'assistant'}}}))
        env={**os.environ,'PATH':str(bin_dir)+os.pathsep+os.environ['PATH'],'HERDR_APP_HOME':str(app),
             'HERDR_TASK_SETTINGS':str(settings),'HERDR_TASK_STORE':str(root/'tasks'),'HC_TERMINAL_ID':'tworker',
             'HERDR_ASK_CHAINED':'1','FIXTURE_CORE':str(state),'FIXTURE_SENDS':str(log)}
        req={'session_id':'fixture-worker-session','cwd':project,'tool_name':'Bash','tool_input':{'command':'git status --short'}}
        hook=subprocess.Popen(['sh',str(chat/'ask-hook.sh')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env)
        try:
            hook.stdin.write(json.dumps(req));hook.stdin.close();hook.stdin=None
            until=time.monotonic()+10
            while time.monotonic()<until:
                tickets=list((app/'data/approvals/review').glob('*.json'))
                if tickets:
                    ticket=json.loads(tickets[0].read_text())
                    if ticket.get('status')=='processing':break
                if hook.poll() is not None:case.fail('Hook closed before independent review admission')
                time.sleep(.02)
            else:case.fail('The real hook did not admit an independent review')
            case.assertEqual(ticket['context']['account'],account);case.assertEqual(ticket['context']['cwd'],project)
            case.assertEqual(ticket['context']['task'],'FIX-1');case.assertEqual(ticket['context']['feature'],'feature-one' if role=='feature' else '')
            case.assertNotIn('token',ticket);case.assertFalse((app/'data/approvals/pending').exists())
            workers={};result={'decision':decision,'reason':'Inert fixture review judgment.'}
            def start(job,ctx,request):
                case.assertEqual(request,req);address='fixture-independent-reviewer';workers[job['attempt']]={'address':address,'state':'live','turn':1,'status':{'state':'done'}};return address
            def stop(job,meta):workers.pop(job['attempt'],None)
            with mock.patch.dict(os.environ,env),mock.patch.object(R.W,'start',side_effect=start) as started, \
                 mock.patch.object(R.W,'inspect',side_effect=lambda job:workers.get(job['attempt'],{})), \
                 mock.patch.object(R.W,'observe',return_value=result),mock.patch.object(R.W,'stop',side_effect=stop) as stopped, \
                 mock.patch.object(R.W,'cleanup_scratch',return_value=True):
                R.worker_pass();started.assert_called_once();case.assertFalse(log.exists())
                case.assertIsNone(hook.poll())
                # An unrelated ordinary message to the existing busy owner
                # is independent of review delivery; fake transport only.
                sent=subprocess.run([str(hc),'send','towner','Fixture chat during independent review'],env=env,capture_output=True,text=True,timeout=3)
                case.assertEqual(sent.returncode,0,sent.stderr)
                R.worker_pass();R.worker_pass();stopped.assert_called_once();case.assertEqual(R.jobs(),[])
            out,err=hook.communicate(timeout=10);case.assertEqual(hook.returncode,0,err)
            case.assertEqual(json.loads(out)['hookSpecificOutput']['decision']['behavior'],decision)
            case.assertEqual([json.loads(line)['text'] for line in log.read_text().splitlines()],['Fixture chat during independent review'])
            history=json.loads((app/'data/approvals/history.json').read_text());case.assertEqual(len(history),1)
            case.assertEqual((history[0]['source'],history[0]['decision']),('independent-review',decision))
            case.assertEqual(json.loads(state.read_text()),records);case.assertEqual(json.loads(settings.read_text())['everywhere']['approvals']['mode'],'assistant')
            case.assertFalse(list((app/'data/chat-asks/req').glob('*.json')))
            case.assertFalse(list((app/'data/approvals/review').glob('*.json')))
        finally:
            if hook.poll() is None:hook.terminate()
            hook.communicate(timeout=5)


@unittest.skipUnless(shutil.which('jq'),'jq is required by the hook protocol')
class AssistantResponsiveness(unittest.TestCase):
    def test_space_and_feature_owner_remain_independent_from_permission_reviewer(self):
        for role,decision in (('coordinator','allow'),('feature','deny')):
            with self.subTest(role=role):run_hook_review(self,role,decision)
