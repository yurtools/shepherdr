import home_guard  # noqa: F401
import json
import os
from pathlib import Path
import subprocess
import unittest
from unittest import mock

import test_approval_policy as policy
from herdr_task import review_worker as R
from herdr_task import advice_worker as W
from herdr_task import admission
from herdr_task.base import terminal_name


class ReviewWorkerContract(unittest.TestCase):
    def setUp(self):
        policy.ApprovalPolicy.setUp(self)
        self.folder=self.base/'repo'
        self.folder.mkdir(exist_ok=True)
        self.attempt='a'*32
        self.ctx={'cwd':str(self.folder.resolve()),'space':'space','task':'private-original-task','account':'private-account'}
        self.req={'tool_name':'Bash','tool_input':{'command':'git status --short'},'cwd':str(self.folder),
                  'session_id':'private-requester-session','turn_id':'private-requester-turn'}
        self.job={'attempt':self.attempt,'request':str(self.path),'key':policy.A.request_key(self.req),
                  'context':self.ctx,'policy':policy.A.DEFAULT_POLICY}
        policy.A.write(self.path,self.req)
        fakebin=self.base/'bin';fakebin.mkdir()
        for name in ('codex','claude'):
            path=fakebin/name;path.write_text('#!/bin/sh\nexit 7\n');path.chmod(0o755)
        for obj,field,opts in [
            (admission,'directory',{'return_value':self.base/'admission'}),
            (R,'scratch',{'return_value':self.base/'isolated-review'}),
            (R.launch,'low_priority',{'side_effect':lambda argv,_name:argv}),
            (R.shutil,'which',{'side_effect':lambda kind,**kw:str(fakebin/kind)}),
            (R,'guard',{}),
        ]:
            p=mock.patch.object(obj,field,**opts);p.start();self.addCleanup(p.stop)

    def config(self, reviewer=None):
        cfg={'everywhere':{'reviewer':{'agent':'claude','model':'wrong-global'},
                           'worker':{'agent':'claude','model':'wrong-worker'}},
             'machines':{'local':{'reviewer':{'agent':'claude','model':'wrong-machine'}}},
             'spaces':{'space':{'folder':str(self.folder),'reviewer':reviewer},
                       'other':{'folder':str(self.folder),'reviewer':{'agent':'claude','model':'wrong-space'}}}}
        path=self.base/'review-settings.json';policy.A.write(path,cfg)
        return mock.patch.object(R.settings,'SETTINGS',str(path))

    def test_exact_space_reviewer_flags_no_original_task_or_credentials(self):
        home=self.base/'review-account';home.mkdir()
        policy.A.write(policy.A.app_home()/'data/agent-profiles.json',
                       {'profiles':[{'id':'review-profile','agent':'codex','home':str(home)}]})
        with self.config({'agent':'codex','profile':'review-profile','model':'fictional-model','effort':'high','fast':True,'perm':'full'}), \
             mock.patch.object(R.subprocess,'run',side_effect=lambda argv,**kw:mock.Mock(returncode=0,stdout='[]' if argv[-3:]==['mcp','list','--json'] else '{"address":"reviewer-fixture"}')) as run:
            self.assertEqual(R.start(self.job,self.ctx,self.req),'reviewer-fixture')
        argv=run.call_args.args[0]
        self.assertIn('CODEX_HOME='+str(home),argv)
        self.assertRegex(argv[argv.index('--name')+1],r'^[a-z0-9_-]{1,32}$')
        self.assertIn(R.LABEL+'='+self.attempt,argv)
        for value in ('fictional-model','model_reasoning_effort="high"','service_tier="fast"','read-only','never',
                      'hooks','shell_tool','plugins','mcp_servers={}','web_search="disabled"','approvals_reviewer="user"',
                      'herdr.role=reviewer',R.LABEL+'='+self.attempt,'--no-notify','--rm',R.SCHEDULER):
            self.assertIn(value,argv)
        self.assertNotIn('--dangerously-bypass-approvals-and-sandbox',argv)
        self.assertNotIn('--keep',argv)
        self.assertFalse(any(x.startswith(('herdr.task=','HERDR_BROWSER_TASK=','herdr.advice=','herdr.approval.')) for x in argv))
        self.assertNotIn(str(self.folder),argv)
        prompt=argv[-1]
        self.assertIn('git status --short',prompt)
        for private in ('private-original-task','private-account','private-requester-session','private-requester-turn',str(self.folder)):
            self.assertNotIn(private,prompt)

    def test_claude_tools_and_hooks_disabled_despite_saved_permission_mode(self):
        with self.config({'agent':'claude','model':'fictional-model','effort':'low','fast':False,'perm':'bypassPermissions'}), \
             mock.patch.object(R.subprocess,'run',side_effect=lambda argv,**kw:mock.Mock(returncode=0,stdout='[]' if argv[-3:]==['mcp','list','--json'] else '{"address":"reviewer-fixture"}')) as run:
            R.start(self.job,self.ctx,self.req)
        argv=run.call_args.args[0]
        self.assertEqual(argv[argv.index('--tools')+1],'')
        self.assertEqual(argv[argv.index('--setting-sources')+1],'')
        self.assertEqual(argv[argv.index('--permission-mode')+1],'plan')
        self.assertIn('--strict-mcp-config',argv)
        self.assertTrue(json.loads(argv[argv.index('--settings')+1])['disableAllHooks'])
        self.assertNotIn('--dangerously-skip-permissions',argv)

    def test_effective_codex_mcp_inventory_is_verified_and_disabled_before_launch(self):
        calls=[]
        def run(argv,**_kwargs):
            calls.append(argv)
            if argv[-3:]==['mcp','list','--json']:
                enabled='mcp_servers.fixture.enabled=false' not in argv
                return mock.Mock(returncode=0,stdout=json.dumps([{'name':'fixture','enabled':enabled,
                    'transport':{'env':{'TOKEN':'do-not-log'}}}]))
            return mock.Mock(returncode=0,stdout='{"address":"reviewer-fixture"}')
        with self.config({'agent':'codex'}),mock.patch.object(R.subprocess,'run',side_effect=run):
            R.start(self.job,self.ctx,self.req)
        self.assertEqual(len(calls),3)
        self.assertIn('mcp_servers.fixture.enabled=false',calls[-1])
        self.assertNotIn('do-not-log',' '.join(calls[-1]))
        R.cleanup_scratch(self.job)
        with self.config({'agent':'codex'}),mock.patch.object(R.subprocess,'run',return_value=mock.Mock(returncode=0,stdout='[{"name":"fixture","enabled":true}]')) as run:
            with self.assertRaises(R.Unavailable):R.start(self.job,self.ctx,self.req)
            self.assertEqual(run.call_count,2)
            self.assertTrue(all(call.args[0][-3:]==['mcp','list','--json'] for call in run.call_args_list))
        self.assertFalse((self.base/'isolated-review').exists())

    def test_missing_unsupported_and_private_payloads_fail_before_launch(self):
        with mock.patch.object(R.settings,'settings_for',return_value={'reviewer':{}}), mock.patch.object(R.subprocess,'run') as run:
            with self.assertRaises(R.Unavailable):R.start(self.job,self.ctx,self.req)
            run.assert_not_called()
        for command in ('git status > file','git push','git status && printf token','ls private-value',
                        'echo password=private','x'*10000, ['git','status','--unknown']):
            req={**self.req,'tool_input':{'command':command}}
            with self.config({'agent':'codex'}), mock.patch.object(R.subprocess,'run') as run:
                with self.assertRaises(R.Unavailable):R.start(self.job,self.ctx,req)
                run.assert_not_called()
        for extra in ({'unexpected':'data'},{'workdir':'/unverified'},{'command':'git status','cmd':'ls'}):
            with self.assertRaises(ValueError):R.evidence({**self.req,'tool_input':{**self.req['tool_input'],**extra}},self.ctx)
        self.assertEqual(R.policy_text('Approve local status checks.\n\tAsk if uncertain.'),'Approve local status checks.\n\tAsk if uncertain.')
        with self.assertRaises(ValueError):R.policy_text('Never expose token=private-value.')
        req={**self.req,'tool_input':{**self.req['tool_input'],'description':'private text with token=private-value'}}
        self.assertNotIn('private-value',R.brief(self.job,self.ctx,req))

    def test_conventional_direct_project_file_read_is_exact_but_never_discloses_project_path(self):
        for tool,path_key in [('Read','file_path'),('read_file','path'),('functions.read_file','path')]:
            for value in ('README.md',str(self.folder/'README.md')):
                req={**self.req,'tool_name':tool,'tool_input':{path_key:value,'offset':2,'limit':10}}
                self.assertEqual(R.evidence(req,self.ctx)['input'],{path_key:'README.md','offset':2,'limit':10})
                self.assertNotIn(str(self.folder),R.brief(self.job,self.ctx,req))
        for value in ('../README.md','private.env','/other/README.md','subfolder/README.md','./README.md'):
            req={**self.req,'tool_name':'Read','tool_input':{'file_path':value}}
            with self.assertRaises(ValueError):R.evidence(req,self.ctx)
        (self.folder/'README.md').symlink_to(self.base/'private')
        with self.assertRaises(ValueError):R.evidence({**self.req,'tool_name':'Read','tool_input':{'file_path':'README.md'}},self.ctx)
        with self.assertRaises(ValueError):R.evidence({**self.req,'tool_name':'Read','tool_input':{'file_path':'LICENSE','unknown':True}},self.ctx)

    def rows(self):
        prompt=R.brief(self.job,self.ctx,self.req)
        return [
            {'type':'session_meta','payload':{'id':'fresh-session'}},
            {'type':'event_msg','payload':{'type':'task_started','turn_id':'one'}},
            {'type':'response_item','payload':{'type':'message','role':'user','content':[{'type':'input_text','text':prompt}],
                                              'internal_chat_message_metadata_passthrough':{'turn_id':'one','content_item_kinds':['user.text']}}},
            {'type':'response_item','payload':{'type':'message','role':'assistant','phase':'final_answer',
                                              'content':[{'type':'output_text','text':json.dumps({'decision':'ask','reason':'Task necessity is unknown.'})}],
                                              'internal_chat_message_metadata_passthrough':{'turn_id':'one'}}},
            {'type':'event_msg','payload':{'type':'task_complete','turn_id':'one'}},
        ]

    def log(self,rows):
        p=self.base/'review.jsonl';p.write_text('\n'.join(json.dumps(r) for r in rows)+'\n');return str(p)

    def reviewer_meta(self):
        return {'name':R.name(self.attempt),'address':'reviewer-fixture','created_ms':123,'pid':3,
                'labels':{R.LABEL:self.attempt,'herdr.role':'reviewer','herdr.agent':'codex'},
                'state':'live','status':{'state':'done'},'turn':1,'foreground':{'pid':3,'name':'codex'}}

    def test_completed_exact_fresh_transcript_only(self):
        rows=self.rows();meta=self.reviewer_meta()
        with mock.patch.object(R.sessions,'session_of',return_value=('fresh-session',self.log(rows))) as read:
            self.assertEqual(R.observe(self.job,meta),{'decision':'ask','reason':'Task necessity is unknown.'})
            read.assert_called_once_with(3,strict=True,kind='codex')
        for invalid in (rows[:-1],rows[1:], [*rows,rows[1]], [rows[0],rows[1],{**rows[2],'payload':{**rows[2]['payload'],'content':[{'type':'input_text','text':R.brief(self.job,self.ctx,self.req)+' changed'}]}},*rows[3:]]):
            with mock.patch.object(R.sessions,'session_of',return_value=('fresh-session',self.log(invalid))):
                self.assertIsNone(R.observe(self.job,meta))
        with mock.patch.object(R.sessions,'session_of',return_value=('wrong-session',self.log(rows))):
            self.assertIsNone(R.observe(self.job,meta))
        for wrong in ('{"decision":"allow","reason":"x","extra":true}','{"decision":"allow","decision":"deny","reason":"x"}',
                      '{"decision":"allow","reason":""}','{"decision":"other","reason":"x"}'):
            changed=self.rows();changed[3]['payload']['content'][0]['text']=wrong
            with mock.patch.object(R.sessions,'session_of',return_value=('fresh-session',self.log(changed))),self.assertRaises(ValueError):
                R.observe(self.job,meta)

    def test_tool_containing_transcripts_rejected_even_before_prompt(self):
        for tool in (
            {'type':'response_item','payload':{'type':'function_call','name':'Read','arguments':'{}'}},
            {'type':'event_msg','payload':{'type':'exec_command_begin'}},
            {'type':'response_item','payload':{'type':'web_search_call'}},
        ):
            rows=self.rows()
            for pos in (1,3):
                modified=[*rows[:pos],tool,*rows[pos:]]
                with mock.patch.object(R.sessions,'session_of',return_value=('fresh-session',self.log(modified))):
                    self.assertIsNone(R.observe(self.job,self.reviewer_meta()))
        prompt=R.brief(self.job,self.ctx,self.req)
        claude=[{'type':'user','sessionId':'fresh-session','message':{'content':prompt}},
                {'type':'assistant','sessionId':'fresh-session','message':{'content':[{'type':'text','text':'{"decision":"ask","reason":"Not enough context."}'}]}}]
        meta=self.reviewer_meta();meta['labels']['herdr.agent']='claude';meta['foreground']['name']='claude'
        with mock.patch.object(R.sessions,'session_of',return_value=('fresh-session',self.log(claude))):
            self.assertEqual(R.observe(self.job,meta)['decision'],'ask')
        claude.insert(1,{'type':'assistant','message':{'content':[{'type':'tool_use','name':'Read'}]}})
        with mock.patch.object(R.sessions,'session_of',return_value=('fresh-session',self.log(claude))):
            self.assertIsNone(R.observe(self.job,meta))

    def test_cleanup_owns_only_the_exact_empty_workspace(self):
        folder=self.base/'isolated-review'
        folder.mkdir(mode=0o700)
        self.assertFalse(R.cleanup_scratch(self.job));self.assertTrue(folder.exists())
        with self.assertRaises(FileExistsError):R.create_scratch(folder)
        self.assertTrue(folder.exists());folder.rmdir()
        R.create_scratch(folder)
        (folder/'actual-data').write_text('synthetic evidence')
        self.assertFalse(R.cleanup_scratch(self.job))
        self.assertEqual((folder/'actual-data').read_text(),'synthetic evidence')
        (folder/'actual-data').unlink()
        self.assertTrue(R.cleanup_scratch(self.job));self.assertFalse(folder.exists())
        self.assertFalse(R.ownership_receipt(folder).exists())
        R.create_scratch(folder)
        moved=folder.with_name('original-workspace');folder.rename(moved)
        folder.mkdir(mode=0o700)
        self.assertFalse(R.cleanup_scratch(self.job));self.assertTrue(folder.exists())
        folder.rmdir();moved.rename(folder)
        self.assertTrue(R.cleanup_scratch(self.job))

    def test_persisted_workspace_receipt_survives_temp_root_change(self):
        original=self.base/R.scratch_name(self.attempt)
        R.create_scratch(original)
        moved_job={**self.job,'scratchPath':str(original)}
        # setUp already makes scratch() point to a different location.
        self.assertTrue(R.cleanup_scratch(moved_job))
        self.assertFalse(original.exists())
        self.assertFalse(R.cleanup_scratch({**self.job,'scratchPath':str(self.base/'unowned')}))

    def test_generated_name_bounds_and_full_identity(self):
        for raw in ('a','a'*32,'valid-name_0'):
            self.assertEqual(terminal_name(raw),raw)
        for raw in ('a'*33,'UPPER NAME !','', '你好', 'a'*10000):
            name=terminal_name(raw)
            self.assertRegex(name,r'^[a-z0-9_-]{1,32}$')
            self.assertEqual(name,terminal_name(raw))
        self.assertNotEqual(terminal_name('a'*32+'b'),terminal_name('a'*32+'c'))
        other=self.attempt[:-1]+'b'
        self.assertNotEqual(R.name(self.attempt),R.name(other))
        self.assertIn(self.attempt,R.scratch_name(self.attempt))
        self.assertFalse(R.matches(self.job,{**self.reviewer_meta(), 'labels':{
            **self.reviewer_meta()['labels'],R.LABEL:other}}))

    def test_stop_and_observe_do_not_inherit_unrelated_identity(self):
        meta=self.reviewer_meta()
        for invalid in ({**meta,'name':'wrong'},{**meta,'labels':{**meta['labels'],'herdr.task':'other'}},
                        {**meta,'labels':{**meta['labels'],R.LABEL:'b'*32}}):
            with mock.patch.object(R,'hc') as hc,mock.patch.object(R.sessions,'session_of') as read:
                R.stop(self.job,invalid);hc.assert_not_called()
                with self.assertRaises(ValueError):R.observe(self.job,invalid)
                read.assert_not_called()
        with mock.patch.object(R,'hc',return_value={**meta,'pid':4}) as hc:
            R.stop(self.job,meta);hc.assert_called_once_with('get',meta['address'])
        with mock.patch.object(R,'hc',side_effect=[meta,{}]) as hc:
            R.stop(self.job,meta);self.assertEqual(hc.call_args_list,[mock.call('get',meta['address']),mock.call('kill',meta['address'])])
        with mock.patch.object(R,'hc',side_effect=[{'terminals':[{'address':meta['address']}]},meta]):
            self.assertEqual(R.inspect(self.job),meta)
        policy.A.write(self.path,{**self.req,'tool_input':{'command':'git status'}})
        with mock.patch.object(R.sessions,'session_of') as read,self.assertRaises(ValueError):
            R.observe(self.job,meta)
        read.assert_not_called()


if __name__=='__main__':
    unittest.main()
