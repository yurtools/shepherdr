"""Stage 3b: real scratch task stores/worktrees, synthetic machines and core metadata.

No real hc/gh invocation, worker start, setting push, or Feature recovery input.
The accepted provider capture/recovery fixture supplies exact native identity.
"""
import home_guard  # noqa: F401
import argparse
import contextlib
import copy
import io
import json
import os
import subprocess
import unittest
from unittest import mock
from pathlib import Path

import test_feature_session as sessions
import test_herdr_task as task_tests
from herdr_task import base, features as F, feature_tasks as FT, launch, commands, settings, store, tick, queues, news, assistant_settings as AS, approvals as A, agents, github
from herdr_task import decisions, planning

CORE, SID = sessions.CORE, sessions.SID


class FeatureTasks(unittest.TestCase):
    run_cmd = task_tests.Scheduled.run_cmd
    add = task_tests.Scheduled.add
    task = task_tests.Scheduled.task
    capture = sessions.NativeFeatureRecovery.capture
    saved = sessions.NativeFeatureRecovery.saved
    call = sessions.NativeFeatureRecovery.call
    layout = sessions.NativeFeatureRecovery.layout
    crash = sessions.NativeFeatureRecovery.crash
    request = sessions.NativeFeatureRecovery.request
    reopen = sessions.NativeFeatureRecovery.reopen

    def patch(self, mod, attr, value):
        p = mock.patch.object(mod, attr, value)
        p.start()
        self.addCleanup(p.stop)

    def setUp(self):
        sessions.NativeFeatureRecovery.setUp(self)
        self.folder = self.cwd
        self.argparse, self.io, self.redirect = argparse, io, contextlib.redirect_stdout
        self.commands, self.store_mod = commands, store
        self.starts, self.deliveries, self.kills = [], [], []
        self.clock = 2_000_000_000_000
        self.repo(self.folder)
        self.peer = self.root / 'other-machine' / 'project'
        self.peer.mkdir(parents=True)
        self.repo(str(self.peer))
        self.local = self.root / 'controller' / 'project'
        self.local.mkdir(parents=True)
        self.repo(str(self.local))
        self.tasks = self.root / 'tasks'
        self.tasks.mkdir()
        self.config = self.root / 'settings.json'
        self.config.write_text(json.dumps({'here':'destination','pushed_from':'herdr-app',
            'everywhere':{'worker':{'agent':'codex'}},
            'machines':{'destination':{'worker':{'agent':'claude','model':'destination-model'},'machine':{'low_priority':False}}},
            'spaces':{'s1':{'worker':{'agent':'claude','model':'fixture-worker'},'reviewer':{'agent':'codex','profile':'fixture'},'tasks':{'branch':'task/{id}','worktree_root':str(self.root/'worktrees'),'review_rounds':1}},
                      's2':{'worker':{'agent':'codex','model':'wrong-worker'}}}}))
        self.terms['peer/t1'] = dict(copy.deepcopy(self.k),address='peer/t1')
        self.terms['local/t1'] = dict(copy.deepcopy(self.k),address='local/t1')
        self.terms['t-space'] = {'address':'t-space','state':'live','foreground':{'name':'claude','pid':45},'labels':{'herdr.role':'coordinator','herdr.coordinator.space':'s1'}}
        self.terms['t-sibling'] = {'address':'t-sibling','state':'live','foreground':{'name':'claude','pid':46},'labels':{'herdr.role':'feature','herdr.feature':'sibling','herdr.coordinator.space':'s1'}}
        self.terms.pop('t-worker',None)
        accepted_hc=base.hc_json
        def hc(*args):
            if args[0]=="ls" and "--label" in args:
                key,val=args[args.index("--label")+1].split("=",1)
                return {"terminals":[copy.deepcopy(k) for k in self.terms.values() if k.get("labels",{}).get(key)==val]}
            return accepted_hc(*args)
        self.patch(base,"hc_json",hc)
        for mod, attr, value in [
            (store,'STORE',str(self.tasks)), (base,'STORE',str(self.tasks)), (settings,'SETTINGS',str(self.config)),
            (AS,'SETTINGS',str(self.config)), (AS,'STATE',str(self.tasks/'.settings.json')),
            (news,'STORE',str(self.tasks)), (news,'NEWS',str(self.tasks/'.news.json')),
            (launch,'hc_json',base.hc_json), (agents,'hc_json',base.hc_json), (news,'hc_json',base.hc_json),
            (AS,'hc_json',base.hc_json), (tick,'hc_json',base.hc_json),
            (launch,'run',self.core_run),(commands,'run',self.core_run),(AS,'run',self.core_run),
            (launch,'track',lambda *_:None),(commands,'ensure_scheduler',lambda **_:None),
            (queues,'machine_hold',lambda:None),(tick,'machine_hold',lambda:None),(tick,'now',lambda:self.clock),
            (news,'now',lambda:self.clock),(AS,'now',lambda:self.clock),(news,'typing',lambda *_:False),
            (news,'news_send',lambda addr,*_:self.fail('wrong generic news route: '+addr)),
            (news,'news_read',lambda *_:None),(news,'held_pass',lambda *_:None),
            (FT,'conditional_rpc',self.rpc),(github,'github',lambda *_:None),
            (AS,'addon_off',lambda *_:False),(AS,'coordinators',lambda:[]),
            (AS,'autopilot_of',lambda *_:(False,'','')),
        ]:self.patch(mod,attr,value)
        self.capture()
        self.binding = FT.binding(self.saved(), CORE)
        self.k['turn'] = 2
        self.k['labels'][AS.LABEL] = AS.digest(AS.rows('s1',auto=(False,'','')))
        self.patch(AS.reactions,'reactions_pass',lambda *_:None)
        self.patch(news,'sample_pass',lambda *_:None)
        self.patch(news,'backup_news',lambda *_:'backup')
        from herdr_task import home
        self.patch(home,'log_news',lambda *_:None)

    def repo(self,path):
        for args in (['init','-q','-b','main',path], ['-C',path,'commit','-q','--allow-empty','-m','base']):
            subprocess.run(['git',*args],check=True)

    def core_run(self,args,**kw):
        if args[:2]==['hc','run']:
            labels = dict(args[i+1].split('=',1) for i,x in enumerate(args[:-1]) if x=='--label')
            addr = 't' + str(len(self.starts)+10)
            folder = args[args.index('--cwd')+1]
            parent = args[args.index('--parent')+1] if '--parent' in args else None
            self.starts.append(dict(address=addr,labels=labels,parent=parent,folder=folder,argv=args))
            self.terms[addr] = {'address':addr,'state':'live','pid':999,'foreground':{'name':'claude','pid':1000,'cwd':folder},
                                'status':{'app':'claude','state':'idle'},'cwd':folder,'labels':labels,'parent':parent}
            return subprocess.CompletedProcess(args,0,json.dumps({'address':addr}),'')
        if args[:2]==['hc','label']:
            key,val=args[3].split('=',1);self.terms[args[2]]['labels'][key]=val
        elif args[:2]==['hc','kill']:
            self.kills.append(args[2]);self.terms.pop(args[2],None)
        else:
            self.fail('unexpected mocked core call '+str(args[:2]))
        return subprocess.CompletedProcess(args,0,'','')

    def rpc(self,request):
        self.assertEqual(request['method'],'terminal.send')
        self.assertIn(request['params']['if'],('idle','working'))
        self.deliveries.append(request['params'])
        return subprocess.CompletedProcess(['fake-core'],0,json.dumps({'jsonrpc':'2.0','id':1,'result':{}}),'')
    
    def owner_add(self,title,**kw):
        with mock.patch.dict(os.environ,{'HC_TERMINAL_ID':'t1'}):
            return self.add(title,**kw)

    def tick_once(self):
        report={'started':[],'done':[],'attention':[],'fired':[]}
        with store.Store(store.locate(self.folder)) as s:tick.tick_store(s,report)
        return report

    def test_real_repository_dispatch_queue_and_worker_settings(self):
        self.add('Unrelated',space='s2',here=True)
        self.add('Unassigned dependency',here=True)
        item=self.owner_add('Native work',after='2')
        self.assertEqual(item[FT.BINDING],self.binding)
        self.assertEqual(item['folder'],self.folder)
        with mock.patch.dict(os.environ,{'HC_TERMINAL_ID':'t1'}):
            self.assertTrue(self.run_cmd(commands.cmd_start,id='3')['queued'])
        self.assertFalse(self.starts)
        self.crash()
        with store.Store(store.locate(self.folder)) as s:
            s.find(2)['state']='done';s.dirty=True
        self.assertEqual(self.tick_once()['started'],[])
        self.assertEqual(self.task(3)['state'],'queued')
        self.assertFalse((self.root/'worktrees').exists())
        self.reopen()  # exact stage-3a fixture, not a real input
        self.assertEqual(len(self.tick_once()['started']),1)
        started=self.starts[-1];t=self.task(3)
        self.assertEqual(started['parent'],'t1')
        self.assertEqual(json.loads(started['labels'][FT.LABEL]),self.binding)
        self.assertEqual(started['labels']['herdr.task.space'],'s1')
        self.assertIn('fixture-worker',started['argv'])
        self.assertIn('Reviewer:',started['argv'][-1])
        self.assertEqual(store.locate(t['worktree'])['folder'],self.folder)
        self.assertTrue(t['worktree'].startswith(str(self.root/'worktrees')))
        for path in [self.peer,self.local]:
            self.assertEqual(base.git(str(path),'worktree','list','--porcelain')[1].count('worktree '),1)
        self.assertIsNone(self.task(1).get('feature'))
        self.assertEqual(self.task(1)['space'],'s2')
        print('Queued task held on retained shell; exact recovered parent launched once in owner-only Git worktree with destination Worker/Reviewer settings.')

    def test_feature_plan_requires_the_exact_approved_spec(self):
        config = json.loads(self.config.read_text())
        config['spaces']['s1']['planning'] = {'enable_spec': True, 'spec_approval': 'ask'}
        self.config.write_text(json.dumps(config))
        self.patch(planning, 'STORE', str(self.tasks))

        with self.assertRaisesRegex(base.Fail, 'Link the approved spec'):
            self.owner_add('Formal plan', kind='plan')
        spec = self.owner_add('Scope', kind='spec', request='scope-request', prompt='Record scope only.')
        self.assertEqual(self.owner_add('Scope', kind='spec', request='scope-request')['ref'], spec['ref'])
        with self.assertRaisesRegex(base.Fail, 'Feature Assistant writes the spec'):
            self.run_cmd(commands.cmd_start, id=spec['ref'])
        document = self.root / 'scope.md'
        document.write_text('# Agreed scope', encoding='utf-8')
        with mock.patch.dict(os.environ, {'HC_TERMINAL_ID': 't1'}):
            self.run_cmd(planning.cmd_planning, id=spec['ref'], planning_action='publish', file=str(document))
            self.run_cmd(planning.cmd_planning, id=spec['ref'], planning_action='submit', revision=1)
        with self.assertRaisesRegex(base.Fail, 'current approved spec'):
            self.owner_add('Formal plan', kind='plan', spec=spec['ref'])
        with store.Store(store.locate(self.folder), write=False) as s:
            token = decisions.decision(s, s.find(spec['ref']))['decision_token']
        accepted = self.run_cmd(commands.cmd_accept, id=spec['ref'], expect=token)
        self.assertEqual(accepted['prompt'], 'Record scope only.')
        self.assertEqual(accepted['planning']['approval']['source'], 'user')
        self.assertFalse(self.starts)
        self.assertEqual(len(self.run_cmd(commands.cmd_list, read_only=True, all=False, archived=False)['tasks']), 1)

        # A later planning request can reuse the approved spec, with an exact revision link.
        plan = self.owner_add('Formal plan', kind='plan', spec=spec['ref'], request='plan-request')
        linked = plan['planning']['spec']
        self.assertEqual((linked['ref'], linked['revision']), (spec['ref'], 1))
        self.assertEqual(linked['digest'], accepted['planning']['approval']['digest'])

    def test_wrong_or_ambiguous_parent_and_cross_space_never_bind(self):
        self.add('Unrelated',space='s2',here=True)
        with mock.patch.dict(os.environ,{'HC_TERMINAL_ID':'t1'}):
            for other in ('s2','peer/s1'):
                with self.assertRaises(base.Fail):self.add('Wrong',space=other)
            with self.assertRaises(base.Fail):self.run_cmd(commands.cmd_start,id='1',space='s1')
        first=self.owner_add('Feature',here=True)
        for parent in ('peer/t1','t-sibling','t-space'):
            with self.assertRaises(base.Fail):self.run_cmd(commands.cmd_start,id='2',parent=parent)
        self.terms['t2'] = dict(copy.deepcopy(self.k), address='t2')
        with self.assertRaises(base.Fail):self.run_cmd(commands.cmd_start,id='2',parent='t1')
        self.terms.pop('t2')
        self.crash()
        with self.assertRaises(base.Fail):self.run_cmd(commands.cmd_start,id='2',parent='t1')
        self.assertEqual(self.task(2)['state'],'todo')
        self.assertEqual(self.task(2)[FT.BINDING],first[FT.BINDING])
        self.assertEqual(self.task(1)['space'],'s2')
        self.assertEqual(self.starts,[])
        print('Explicit foreign/sibling/ordinary/ambiguous/stale-shell parents and unrelated space all refuse before dispatch.')

    def test_resume_and_fix_use_same_owner_and_canonical_task(self):
        self.owner_add('Fix',here=False)
        self.run_cmd(commands.cmd_start,id='1')
        t=self.task(1);old=t['agents'][-1]['address'];self.terms.pop(old)
        with store.Store(store.locate(self.folder)) as s:
            row=s.find(1);row['agents'][-1]['at']=1;row['agents'][-1]['session']=SID;s.dirty=True
        self.crash()
        with self.assertRaises(base.Fail):self.run_cmd(commands.cmd_resume,id='1')
        self.reopen()
        self.run_cmd(commands.cmd_resume,id='1')
        self.assertEqual(self.starts[-1]['parent'],'t1')
        self.assertIn('--resume',self.starts[-1]['argv'])
        resumed=self.task(1)['agents'][-1]['address'];self.terms.pop(resumed)
        with store.Store(store.locate(self.folder)) as s:
            row=s.find(1);row['agents'][-1]['at']=1;s.dirty=True
        with self.assertRaises(base.Fail):self.run_cmd(commands.cmd_fix,id='1',space='s2',reason='checks')
        self.run_cmd(commands.cmd_fix,id='1',reason='checks')
        self.assertEqual(self.starts[-1]['folder'],t['worktree'])
        self.assertEqual(self.starts[-1]['parent'],'t1')
        self.assertEqual(self.task(1)[FT.BINDING],self.binding)
        print('Resume and Fix preserve the exact Feature session, original canonical list and worktree.')

    def test_news_and_settings_hold_then_deliver_once(self):
        self.owner_add('Held news',here=True)
        news.news_pass({},self.folder)
        self.deliveries.clear()
        self.crash()
        cfg=json.loads(self.config.read_text());cfg['spaces']['s1']['tasks']['review_rounds']=2
        self.config.write_text(json.dumps(cfg))
        with store.Store(store.locate(self.folder)) as s:
            s.find(1).update(state='ready',summary='Done',ready_at=self.clock);s.dirty=True
        self.clock+=7000;news.news_pass({},self.folder)
        self.clock+=65000;news.news_pass({},self.folder)
        self.assertEqual(self.deliveries,[])
        self.assertTrue(json.loads(Path(news.NEWS).read_text())['outbox'])
        self.reopen()
        self.clock+=65000;news.news_pass({},self.folder)
        self.assertEqual([d['terminal'] for d in self.deliveries],['t1','t1'])
        self.assertTrue(any('<herdr-news' in d['text'] for d in self.deliveries))
        self.assertTrue(any('<herdr-setting' in d['text'] for d in self.deliveries))
        self.clock+=65000;news.news_pass({},self.folder)
        self.assertEqual(len(self.deliveries),2)
        self.assertFalse(json.loads(Path(news.NEWS).read_text())['outbox'])
        print('Missing owner holds news/settings; exact recovered parent receives each once through conditional core transport.')

    def test_provider_retry_is_held_until_exact_owner_and_worker_return(self):
        self.owner_add("Retry",here=True)
        self.run_cmd(commands.cmd_start,id="1")
        worker=self.starts[-1]["address"]
        twin=copy.deepcopy(self.terms[worker]);twin["address"]="t-other"
        twin["labels"]["herdr.feature"]="sibling"
        self.terms["t-other"]=twin
        self.terms["peer/"+worker]=dict(copy.deepcopy(self.terms[worker]),address="peer/"+worker)
        self.crash()
        called=[]
        with mock.patch.object(tick,"RETRIES",str(self.tasks/".retries.json")), \
             mock.patch.object(tick,"retry_one",side_effect=lambda row,k,log,report:called.append(k["address"])), \
             mock.patch.object(tick,"refresh_sessions",return_value=None),mock.patch.object(tick,"held_ask",return_value=False), \
             mock.patch.object(tick,"session_of",return_value=(None,None)):
            tick.retry_pass({})
            self.assertEqual([a for a in called if a!="t-space"],[])
            called.clear()
            self.reopen()
            tick.retry_pass({})
        # Ordinary space Assistant retry is unchanged; only this native
        # Feature task's recorded worker may be considered.
        self.assertEqual([a for a in called if a!="t-space"],[worker])

    def test_owner_fenced_task_list_and_action_refuse_twins(self):
        a=self.owner_add("One",here=True)
        self.add("Unrelated",space="s1",here=True)
        args=dict(id="1",feature_owner=json.dumps(self.binding),task_key=a["key"])
        self.assertEqual(self.run_cmd(commands.cmd_show,**args)[FT.BINDING],self.binding)
        with self.assertRaises(base.Fail):
            self.run_cmd(commands.cmd_show,**{**args,"feature_owner":json.dumps({**self.binding,"owner":"peer-core"})})
        with self.assertRaises(base.Fail):
            self.run_cmd(commands.cmd_start,**{**args,"task_key":self.task(2).get("key","wrong#2")})
        with self.assertRaises(base.Fail):
            self.run_cmd(commands.cmd_start,**{**args,"id":"2"})
        self.assertFalse(self.starts)
        result=self.run_cmd(commands.cmd_list,all=True,archived=False,read_only=True,feature_owner=json.dumps(self.binding))
        self.assertEqual([t["id"] for g in result for t in g["tasks"]],[1])
        # Distinct machine-local task store with the same bare ref/key,
        # same canonical path in the simulated host namespace, different owner.
        for core in ("local-core","peer-core"):
            root=self.root/core;root.mkdir()
            path=Path(store.store_path(self.folder)[1])
            twin=json.loads(path.read_text())
            twin["tasks"][0][FT.BINDING]={**self.binding,"owner":core}
            (root/path.name).write_text(json.dumps(twin))
            before=(root/path.name).read_bytes()
            with mock.patch.object(store,"STORE",str(root)):
                with self.assertRaises(base.Fail):self.run_cmd(commands.cmd_start,**args)
            self.assertEqual((root/path.name).read_bytes(),before)
        self.run_cmd(commands.cmd_start,**args)
        self.assertEqual(self.starts[-1]["parent"],"t1")
        print("Owner-fenced list/action requires core, canonical folder, task key and original session; independent twin stores untouched.")

    def test_scoped_cli_flags_are_consumed_on_owner_not_remote_install(self):
        from herdr_task import cli
        import sys
        row=self.owner_add("CLI",here=True)
        argv=["herdr-task","show",row["ref"],"--folder",self.folder,"--json","--feature-owner",json.dumps(self.binding),"--task-key",row["key"]]
        out=io.StringIO()
        with mock.patch.object(sys,"argv",argv),contextlib.redirect_stdout(out):
            self.assertEqual(cli.main(),0)
        self.assertEqual(json.loads(out.getvalue())[FT.BINDING],self.binding)
        out=io.StringIO()
        with mock.patch.object(sys,"argv",[argv[0],"--on","peer",*argv[1:]]),mock.patch.object(cli,"remote",side_effect=AssertionError("no install or remote helper call")),contextlib.redirect_stdout(out):
            self.assertEqual(cli.main(),1)
        self.assertIn("verified owner",json.loads(out.getvalue())["error"])

    def test_scoped_feature_start_validates_binding_before_admitting_dispatch(self):
        """Scope validation remains independent; an unresolved effect still blocks launch."""
        from herdr_task import cli, admission
        import sys
        row = self.owner_add("Scoped admission", here=True)
        def invoke(binding):
            state = admission.status(CORE)
            argv = ["herdr-task", "start", row["ref"], "--folder", self.folder, "--json",
                    "--feature-owner", json.dumps(binding), "--task-key", row["key"],
                    "--admission-protocol", "1", "--admission-owner", CORE,
                    "--admission-epoch", str(state["epoch"])]
            out = io.StringIO()
            with mock.patch.object(sys, "argv", argv), contextlib.redirect_stdout(out):
                rc = cli.main()
            return rc, json.loads(out.getvalue())
        token = admission.owner_call(dict(version=1, op='claim', kind='fixture-effect'), CORE)['token']
        try:
            rc, refused = invoke({**self.binding, "session": "wrong-session"})
            self.assertEqual(rc, 1)
            self.assertIn("Feature task owner changed", refused["error"])
            rc, refused = invoke(self.binding)
            self.assertEqual(rc, 1)
            self.assertEqual(refused["error"], admission.BUSY)
            self.assertEqual(self.starts, [])
            self.assertEqual(self.task(1)["state"], "todo")
        finally:
            admission.transition(token, 'settled', CORE)
        rc, _ = invoke(self.binding)
        self.assertEqual(rc, 0)
        self.assertEqual(len(self.starts), 1)
        self.assertEqual(self.starts[0]["parent"], "t1")
        self.assertEqual(json.loads(self.starts[0]["labels"][FT.LABEL]), self.binding)
        self.assertTrue(admission.status(CORE)["admissionDrained"])

    def test_unrelated_destination_owned_settings_are_not_replaced(self):
        # Destination-owned settings (no pushed_from). The Feature's Codex
        # account does not influence Worker or Reviewer choices.
        cfg={"everywhere":{"worker":{"agent":"claude","model":"own-worker"},"reviewer":{"agent":"claude","model":"own-reviewer"}},
             "spaces":{"s1":{"tasks":{"worktrees":False,"review_rounds":1}}},"machines":{"local":{"machine":{"low_priority":False}}}}
        self.config.write_text(json.dumps(cfg))
        before=self.config.read_bytes()
        self.owner_add("Own settings")
        self.run_cmd(commands.cmd_start,id="1")
        self.assertIn("own-worker",self.starts[-1]["argv"])
        self.assertIn("own-reviewer",self.starts[-1]["argv"][-1])
        self.assertEqual(self.starts[-1]["folder"],self.folder)
        self.assertEqual(self.config.read_bytes(),before)

    def test_misplaced_qualified_feature_task_news_never_uses_local_bare_twin(self):
        self.add("Misplaced",space="s1",here=True)
        with store.Store(store.locate(self.folder)) as s:
            s.find(1).update(space="peer/s1",feature="f1");s.dirty=True
        news.news_pass({},self.folder)
        with store.Store(store.locate(self.folder)) as s:
            s.find(1).update(state="ready",summary="Done",ready_at=self.clock);s.dirty=True
        for _ in range(2):
            self.clock+=65000;news.news_pass({},self.folder)
        self.assertEqual(self.deliveries,[])
        out=json.loads(Path(news.NEWS).read_text())["outbox"]
        self.assertEqual(out[0]["space"],"peer/s1")

    def test_uncertain_delivery_never_replays_native_news_or_settings(self):
        self.owner_add("Held news",here=True)
        news.news_pass({},self.folder);self.deliveries.clear()
        cfg=json.loads(self.config.read_text());cfg["spaces"]["s1"]["tasks"]["review_rounds"]=2
        self.config.write_text(json.dumps(cfg))
        with store.Store(store.locate(self.folder)) as s:
            s.find(1).update(state="ready",summary="Done",ready_at=self.clock);s.dirty=True
        def unknown(request):
            self.deliveries.append(request["params"])
            return subprocess.CompletedProcess(["fake-core"],1,"","lost receipt")
        with mock.patch.object(FT,"conditional_rpc",side_effect=unknown):
            for _ in range(3):
                self.clock+=65000;news.news_pass({},self.folder)
        self.assertEqual(len(self.deliveries),2)
        outbox=json.loads(Path(news.NEWS).read_text())["outbox"]
        self.assertTrue(all(x.get("delivery_unknown") for x in outbox))
        self.assertTrue(json.loads(Path(AS.STATE).read_text())["nativeNotices"])

    def test_native_review_ticket_is_request_bound_to_owner_helper(self):
        self.owner_add("Request",here=True)
        self.run_cmd(commands.cmd_start,id="1")
        worker=self.terms[self.starts[-1]["address"]]
        req={"tool_name":"Read","tool_input":{"file_path":"/fixture/readme"},"session_id":SID}
        ctx=A.context(req,worker["address"],worker)
        path=self.app/"data/chat-asks/req"/(worker["address"]+".1.2.json")
        A.write(path,req)
        # No configured hook: explicit unavailable, never a generic path/send.
        with mock.patch.object(A,"hc_get",side_effect=lambda addr:copy.deepcopy(self.terms.get(addr,{}))):
            A.review_ticket(path,req,ctx,True)
            self.assertEqual(A.read(path.with_suffix(".status"))["reason"],"review-unavailable")
            self.assertFalse(self.deliveries)
            # Accepted compatible_hook sees a real scratch registration;
            # use the helper-only path on the simulated owner.
            import shlex
            helper_root=self.root/"hook-owner-home"
            helper=helper_root/base.ASK_HOME
            helper.mkdir(parents=True)
            (helper/"ask-hook.sh").write_text("# feature-launch-capability: 1")
            (helper/"ask-end.py").write_text("")
            (helper/"approval-policy.py").write_text("# scratch helper")
            (self.home/"hooks.json").write_text(json.dumps({"hooks":{"PermissionRequest":[{"hooks":[{"type":"command","command":shlex.join(["sh",str(helper/"ask-hook.sh")]),"timeout":1800}]}]}}))
            with mock.patch.object(Path,"home",return_value=helper_root):
                A.review_ticket(path,req,ctx,True)
            # A.store() uses the isolated HERDR_APP_HOME; the helper path
            # remains the exactly selected registered hook's companion.
            ticket=A.read(A.store()/"pending"/path.name)
            self.assertEqual(ticket["helper"],str(helper/"approval-policy.py"))
            self.assertEqual(ticket["status"],"pending")
            self.assertEqual(self.deliveries[-1]["terminal"],"t1")
            self.assertEqual(A.review_input(ticket["id"],ticket["token"],"t1")[2],req)
            command=[ticket["helper"],"review-input","--id",ticket["id"],"--token",ticket["token"]]
            self.assertTrue(A.own_review_command({"tool_name":"Bash","tool_input":{"command":shlex.join(command)}},{"terminal":"t1"}))
            self.assertFalse(A.own_review_command({"tool_name":"Bash","tool_input":{"command":shlex.join(["/tmp/wrong-helper",*command[1:]])}},{"terminal":"t1"}))
            with self.assertRaises(ValueError):A.review_input(ticket["id"],ticket["token"],worker["address"])
            A.write(path,{**req,"tool_input":{"file_path":"/different"}})
            with self.assertRaises(ValueError):A.review_input(ticket["id"],ticket["token"],"t1")
            A.write(path,req)
            # Losing the native conditional RPC receipt cannot invalidate a
            # legitimate late decision or replay the same private ticket.
            uncertain=path.with_name(worker["address"]+".1.3.json");A.write(uncertain,req)
            with mock.patch.object(Path,"home",return_value=helper_root),mock.patch.object(FT,"conditional_rpc",return_value=subprocess.CompletedProcess(["fake-core"],1,"","lost receipt")) as send:
                A.review_ticket(uncertain,req,ctx,True)
                unknown=A.read(A.store()/"pending"/uncertain.name)
                status=A.read(uncertain.with_suffix(".status"))
                self.assertEqual((unknown["status"],unknown["delivery"],status["state"]),("pending","unknown","person"))
                A.review_ticket(uncertain,req,ctx,True);A.review_ticket(uncertain,req,ctx)
                send.assert_called_once()
                self.assertEqual(A.read(A.store()/"pending"/uncertain.name),unknown)
                self.assertEqual(A.decide(unknown["id"],unknown["token"],"deny","Inert fixture decision.",terminal="t1")["decision"],"deny")
            self.crash()
            with self.assertRaises(ValueError):A.review_input(ticket["id"],ticket["token"],"t1")
            self.assertFalse((path.parent.parent/"ans"/path.name).exists())
        print("Request-bound native delegate: compatible owner helper only, wrong terminal/hash/path and retained shell cannot answer.")

    def test_request_bound_native_worker_scope_and_unavailable(self):
        self.owner_add('Approval fixture',here=True)
        self.run_cmd(commands.cmd_start,id='1')
        start=self.starts[-1];worker=self.terms[start['address']]
        req={'tool_name':'Read','tool_input':{'file_path':'/fixture/readme'},'session_id':SID}
        ctx=A.context(req,worker['address'],worker)
        with mock.patch.object(A,'hc_get',side_effect=lambda addr:copy.deepcopy(self.terms.get(addr,{}))):
            self.assertEqual(A.resolve_reviewer(ctx)[0],'t1')
            # Invalid explicit parent can never bypass the verified catalog.
            for addr in ('peer/t1','t-space','t-sibling'):
                self.assertEqual(A.resolve_reviewer({**ctx,'reviewer':addr})[0],'t1')
                self.assertEqual(A.reviewer_type(self.terms[addr],ctx,addr),'')
            self.assertEqual(A.resolve_reviewer({**ctx,'featureOwner':{**self.binding,'session':'foreign'}})[0],'')
            self.assertEqual(A.resolve_reviewer({**ctx,'task':'other#1'})[0],'')
            self.crash()
            self.assertEqual(A.resolve_reviewer(ctx)[0],'')
            self.reopen()
            self.assertEqual(A.resolve_reviewer(ctx)[0],'t1')
        print('Delegated review routes only to the exact captured owner for the canonical request task; stale shell and changed identity unavailable.')


if __name__ == '__main__':
    unittest.main()
