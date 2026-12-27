"""Synthetic registry launches, account recovery, and capability proof."""
import home_guard  # noqa:F401
import json
import os
import platform
import shutil
import time
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'mods/tasks/bin'))
from herdr_task import agent_registry as G, settings as S, approvals as A, launch as L, revive, sessions, review_worker as R
from herdr_task import admission, features, local_recovery, reboot_startup, store
from herdr_task.base import Fail

SID='01234567-89ab-cdef-0123-456789abcdef'


class RegistryRuntime(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(prefix='registry-runtime-')
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.app=self.root/'app'
        self.profile=self.app/'data/agent-profiles.json'
        self.profile.parent.mkdir(parents=True)
        self.project=self.root/'project';self.project.mkdir()
        self.bin=self.root/'bin';self.bin.mkdir()
        # Inert process shims, not provider CLIs. One local sleep child
        # supplies an actual ancestry and environment observation.
        for kind in ('codex','claude'):
            exe=self.bin/kind
            exe.write_text('#!/bin/sh\nif [ "${1-}" = wrong-home ]; then export CODEX_HOME=/fixture/wrong; fi\nsleep 15 &\nchild=$!\ntrap \'kill "$child" 2>/dev/null; exit 0\' TERM INT\necho "$child"\nwait "$child"\n')
            exe.chmod(0o700)
        self.codex=self.root/'codex-account';self.codex.mkdir()
        self.claude=self.root/'claude-account';self.claude.mkdir()
        self.config=self.root/'settings.json'
        self.manifest={'version':2,'installations':[],
            'profiles':[{'id':'fixture-codex','name':'Fixture Codex','agent':'codex','installation':'builtin-codex','home':str(self.codex)},
                        {'id':'fixture-claude','name':'Fixture Claude','agent':'claude','installation':'builtin-claude','home':str(self.claude)}]}
        self.profile.write_text(json.dumps(self.manifest))
        self.config.write_text(json.dumps({'everywhere':{'approvals':{'mode':'codex-review'}}}))
        for patch in (mock.patch.dict(os.environ,{'HERDR_APP_HOME':str(self.app),'HERDR_TASK_SETTINGS':str(self.config),
                                                'PATH':str(self.bin)+os.pathsep+os.environ['PATH']}),
                      mock.patch.object(S,'SETTINGS',str(self.config))):
            patch.start();self.addCleanup(patch.stop)
        self.pick={'agent':'codex','profile':'fixture-codex','installation':'builtin-codex'}
        self.claude_pick={'agent':'claude','profile':'fixture-claude','installation':'builtin-claude'}
        self.log=self.codex/'sessions/2026/12/10'/f'rollout-fixture-{SID}.jsonl'
        self.log.parent.mkdir(parents=True)
        self.log.write_text(json.dumps({'type':'session_meta','payload':{'id':SID,'cwd':str(self.project)}})+'\n')
        self.req={'tool_name':'Bash','tool_input':{'command':'git status'},'session_id':SID,'cwd':str(self.project)}
        self.ask=self.app/'data/chat-asks/req/worker.1.json';A.write(self.ask,self.req)

    def capability(self, native=False, reviewer=True):
        original=G.resolve
        def resolve(pick,*args,**kwargs):
            bound=original(pick,*args,**kwargs)
            return {**bound,'capabilities':{**bound['capabilities'],'nativeReview':native and bound['agent']=='codex',
                                         'independentReviewer':reviewer}}
        return mock.patch.object(G,'resolve',side_effect=resolve)

    def inert_process(self, argv, wrong=False):
        prefix=G.resolve(self.pick)['prefix']
        p=subprocess.Popen(prefix+(['wrong-home'] if wrong else []),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        self.addCleanup(self.stop,p)
        pid=int(p.stdout.readline())
        # Fake core provider names; real local inert PID chain and selected
        # environment are read independently from /proc.
        return {'address':'worker','state':'live','created_ms':1,'pid':p.pid,'cwd':str(self.project),
                'labels':{'herdr.role':'worker','herdr.task.space':'space'},
                'argv':['/bin/sh','-c','inert-launch','fixture',*argv],
                'foreground':{'name':'codex','pid':pid,'cwd':str(self.project),'argv':['/fixture/native/codex','-c','approvals_reviewer="auto_review"']},
                'status':{'app':'codex','state':'blocked'}}


    def npm_process(self):
        # Reproduce the npm layout and a same-PID POSIX exec using ONLY a
        # local inert executable. No provider or network interaction.
        machine=platform.machine()
        cpu={'x86_64':'x64','aarch64':'arm64'}.get(machine)
        if sys.platform!='linux' or cpu is None:self.skipTest('Linux npm runtime fixture')
        package=self.root/'lib/node_modules/@openai/codex'
        launcher=package/'bin/codex.js';launcher.parent.mkdir(parents=True)
        companion=package/'node_modules/@openai'/('codex-linux-'+cpu)
        native=companion/'vendor'/(machine+'-unknown-linux-musl')/'bin/codex'
        native.parent.mkdir(parents=True)
        shutil.copy2(shutil.which('sleep'),native)
        version='0.175.0';native_version=version+'-linux-'+cpu
        (package/'package.json').write_text(json.dumps({'name':'@openai/codex','version':version,
            'bin':{'codex':'bin/codex.js'},'optionalDependencies':{'@openai/codex-linux-'+cpu:'npm:@openai/codex@'+native_version}}))
        (companion/'package.json').write_text(json.dumps({'name':'@openai/codex','version':native_version,'os':['linux'],'cpu':[cpu]}))
        launcher.write_text('#!/bin/sh\nexec "'+str(native)+'" 15\n');launcher.chmod(0o700)
        (self.bin/'codex').unlink();(self.bin/'codex').symlink_to(launcher)
        argv=S.argv_for(self.pick)
        p=subprocess.Popen(G.resolve(self.pick)['prefix'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        self.addCleanup(self.stop,p)
        until=time.monotonic()+2
        while time.monotonic()<until:
            if p.poll() is not None:self.fail('Inert npm process ended')
            if os.readlink(f'/proc/{p.pid}/exe')==str(native):break
            time.sleep(.01)
        else:self.fail('Inert npm process did not exec')
        meta={'address':'worker','state':'live','created_ms':1,'pid':p.pid,'cwd':str(self.project),
            'labels':{'herdr.role':'worker','herdr.task.space':'space'},
            'argv':['/bin/sh','-c','inert-launch','fixture',*argv],
            'foreground':{'name':'codex','pid':p.pid,'cwd':str(self.project),'argv':[str(native),'-c','approvals_reviewer="auto_review"']},
            'status':{'app':'codex','state':'blocked'}}
        return meta,package,companion,native

    def test_exact_same_pid_npm_exec_observation(self):
        with self.capability(native=True):
            meta,_,_,native=self.npm_process()
            self.assertEqual(G.codex_npm_runtime(str(self.bin/'codex')),str(native))
            with mock.patch.object(sessions,'session_of',return_value=(SID,str(self.log))):
                self.assertEqual(S.observed_registry(meta,SID),{k:v for k,v in G.resolve(self.pick).items() if k!='args'})
                ctx=A.context(self.req,'worker',meta)
                self.assertFalse(ctx.get('registry_error'))
                self.assertTrue(A.native_review_supported(ctx))
            with mock.patch.object(sessions,'session_of',return_value=('wrong-session',str(self.log))):
                with self.assertRaises(Fail):S.observed_registry(meta,SID)

    def test_retained_registered_shell_verifies_the_resumed_writer(self):
        meta, _, _, _ = self.npm_process()
        meta.update(keep=True, argv=["/bin/bash"], status="idle")
        meta["labels"]["herdr.resume"] = json.dumps(dict(
            pid=meta["pid"], created=meta["created_ms"], owner=revive.ownership(meta),
            resumedShell=True, how=local_recovery.METHOD, session=SID, argv=S.argv_for(self.pick)))
        with mock.patch.object(sessions, "session_of", return_value=(SID, str(self.log))):
            self.assertEqual(S.observed_registry(meta), {k:v for k,v in G.resolve(self.pick).items() if k!='args'})
        with mock.patch.object(sessions, "session_of", return_value=("another-conversation", str(self.log))):
            with self.assertRaises(Fail):
                S.observed_registry(meta)

    def test_open_feature_resumes_once_and_never_replaces_the_conversation(self):
        k = dict(address="t2", pid=30, created_ms=10, keep=True, state="live", argv=["/bin/bash"],
                 cwd=str(self.project), foreground=dict(name="bash", pid=30, cwd=str(self.project)),
                 labels={"herdr.role":"feature", "herdr.feature":"feat", "herdr.coordinator.space":"space"})
        saved = dict(pid=12, core="core", created=10, owner=revive.ownership(k), cwd=k["cwd"],
                     session=SID, log=str(self.log), kind="codex", argv=S.argv_for(self.pick))
        row = dict(id="feat", space="space", status="active", tab="tab", pane="pane", terminal="t2",
                   folder=k["cwd"], session=SID, kind="codex", home=str(self.codex))
        space = {"id":"space", "tabs":[{"id":"tab", "root":{"id":"pane", "content":{"terminal":"t2"}}}]}
        layout = {"herdr-app":{"value":{"spaces":[space]}}}
        k["labels"][revive.LABEL] = json.dumps(saved)

        def write(meta, value):
            meta["labels"][revive.LABEL] = json.dumps(value)
            return True

        with mock.patch.object(features, "owner_id", return_value="core"), mock.patch.object(features, "check_space"), \
                mock.patch.object(features, "rows", return_value={"feat":row}), mock.patch.object(features, "load", return_value=layout), \
                mock.patch.object(revive, "hc_json", return_value=k), \
                mock.patch.object(revive, "write_record", side_effect=write), mock.patch.object(admission, "admitted"), \
                mock.patch.object(admission, "status", return_value={"attempts":{}}), \
                mock.patch.object(admission, "dispatching"), mock.patch.object(admission, "received"), \
                mock.patch.object(revive, "run", return_value=mock.Mock(returncode=0)) as send:
            self.assertFalse(local_recovery.resume(k, saved, {SID}, None))
            self.assertTrue(local_recovery.resume(k, saved, set(), None))
            line = send.call_args.args[0][-1]
            self.assertIn(" resume ", line)
            self.assertTrue(line.endswith(" " + SID))
            self.assertEqual(revive.read_record(k)["how"], local_recovery.METHOD)
            self.assertFalse(local_recovery.resume(k, revive.read_record(k), set(), None))
            space["tabs"].clear()
            with self.assertRaises(Fail):
                local_recovery.resume(k, saved, set(), None)
            self.assertEqual(send.call_count, 1)

    def test_pre_restart_recovery_admission_requires_exact_receipts(self):
        role = "role:space:coordinator"
        terminal = "terminal:t2:10"
        old = dict(token="old", kind="role-start", phase="receipted", scope=role, receipt={"address":"t2"}, at=20)
        current = dict(token="current", kind="provider-nudge", phase="admitted", lane="recovery", scope=terminal, at=60)
        unknown = dict(token="unknown", kind="provider-nudge", phase="dispatching", lane="recovery", scope=terminal, at=20)
        state = {"revision":1, "attempts":{a["token"]:a for a in (old,current,unknown)}}
        with mock.patch.object(admission, "status", return_value=state), \
                mock.patch.object(reboot_startup, "observe", return_value={"before":50}), \
                mock.patch.object(admission, "_owner_call", return_value={"revision":2, "attempts":{}}) as resolve:
            local_recovery.reconcile_admission({"address":"t2"}, "core", role, terminal)
            self.assertEqual(resolve.call_count, 1)
            self.assertEqual(resolve.call_args.args[0]["token"], "old")

    def test_missing_feature_recipe_requires_a_preboot_open_tab_and_exact_catalog_session(self):
        k = dict(address="t2", pid=30, created_ms=10, keep=True, state="live", argv=["/bin/bash"],
                 cwd=str(self.project), foreground=dict(name="bash", pid=30, cwd=str(self.project)),
                 labels={"herdr.role":"feature", "herdr.feature":"feat", "herdr.coordinator.space":"space"})
        row = dict(id="feat", space="space", status="active", tab="tab", pane="pane", terminal="t2",
                   folder=k["cwd"], session=SID, kind="codex", home=str(self.codex), argv=S.argv_for(self.pick))
        pane = {"id":"pane", "content":{"terminal":"t2"}}
        space = dict(id="space", tabs=[{"id":"tab", "root":pane}])
        layout = {"herdr-app":{"value":{"spaces":[space]}}}
        boot = dict(bootAt=10000, generation={"boot":"current"})
        with mock.patch.object(features, "rows", return_value={"feat":row}), mock.patch.object(features, "load", return_value=layout), \
                mock.patch.object(reboot_startup, "observe", return_value=boot), \
                mock.patch.object(local_recovery.reboot, "process_start", return_value={"boot":"current"}):
            recipe = local_recovery.catalog_record(k, "core")
            self.assertEqual((recipe["session"], recipe["log"]), (SID, str(self.log)))
            self.assertIsNone(local_recovery.catalog_record(dict(k, created_ms=10001), "core"))
            self.assertIsNone(local_recovery.catalog_record(dict(k,labels={**k["labels"],revive.LABEL:"{}"}),"core"))
            row["status"]="completed"
            self.assertIsNone(local_recovery.catalog_record(k, "core"))
            row["status"]="active"
            pane["content"]["terminal"]="t9"
            self.assertIsNone(local_recovery.catalog_record(k, "core"))
            pane["content"]["terminal"]="t2"
            self.log.with_name(f"rollout-duplicate-{SID}.jsonl").write_bytes(self.log.read_bytes())
            self.assertIsNone(local_recovery.catalog_record(k, "core"))

    def test_recovered_worker_renews_only_its_verified_attempt(self):
        root = self.root / "tasks"
        root.mkdir()
        slug = store.slug_of(str(self.project))
        path = root / (slug + ".json")
        argv = S.argv_for(self.pick)
        k = dict(address="t2", pid=30, created_ms=10, state="live", cwd=str(self.project), parent="t1",
                 labels={"herdr.role":"worker", "herdr.task":slug+"#2", "herdr.task.space":"space",
                         "herdr.owner":"t1", "herdr.agent":"codex"},
                 foreground=dict(name="codex", pid=31, cwd=str(self.project)))
        claim = dict(how=local_recovery.METHOD, pid=30, created=10, core="core", owner=revive.ownership(k),
                     workerAttempt=20, sent=41, cwd=k["cwd"], session=SID, log=str(self.log), argv=argv, kind="codex")
        k["labels"][revive.LABEL] = json.dumps(claim)
        agent = dict(address="t2", at=20, ended=40, agent="codex", parent="t1", argv=argv, session=SID, log=str(self.log))
        task = dict(id=2, space="space", state="running", agents=[agent])
        path.write_text(json.dumps(dict(slug=slug, prefix="demo", folder=k["cwd"], kind="folder",
                                        name=self.project.name, tasks=[task])))
        parent = dict(address="t1", state="live", foreground=dict(name="codex", pid=11),
                      labels={"herdr.role":"coordinator", "herdr.coordinator.space":"space"})
        with mock.patch.object(features, "owner_id", return_value="core"), mock.patch.object(store, "STORE", str(root)), \
                mock.patch.object(revive, "hc_json", side_effect=lambda _, address: parent if address=="t1" else k):
            self.assertFalse(local_recovery.settle(k, claim, dict(claim, session="wrong")))
            self.assertEqual(json.loads(path.read_text())["tasks"][0]["agents"][0]["ended"], 40)
            self.assertTrue(local_recovery.settle(k, claim, claim))
            recovered = json.loads(path.read_text())["tasks"][0]["agents"][0]
            self.assertNotIn("ended", recovered)
            self.assertGreater(recovered["at"], 20)
            self.assertTrue(local_recovery.settle(k, claim, claim))
            self.assertEqual(json.loads(path.read_text())["tasks"][0]["agents"], [recovered])

    def test_same_pid_npm_exec_rejects_unverified_replacements(self):
        meta,package,companion,native=self.npm_process()
        with mock.patch.object(sessions,'session_of',return_value=(SID,str(self.log))):
            # An unrelated executable with the right basename cannot match.
            wrong={**meta,'foreground':{**meta['foreground'],'argv':['/fixture/other/codex']}}
            with self.assertRaises(Fail):S.observed_registry(wrong,SID)
            # Claiming an approved path without executable evidence fails closed.
            real_stat=os.stat
            def unavailable(path,*args,**kwargs):
                if str(path)==f"/proc/{meta['pid']}/exe":raise PermissionError('fixture')
                return real_stat(path,*args,**kwargs)
            with mock.patch.object(S.os,'stat',side_effect=unavailable),self.assertRaises(Fail):
                S.observed_registry(meta,SID)
            # Even an exact argv and package path cannot excuse a different inode.
            replacement=native.with_name('replacement')
            shutil.copy2(native,replacement);os.replace(replacement,native)
            with self.assertRaises(Fail):S.observed_registry(meta,SID)
        manifest=companion/'package.json'
        data=json.loads(manifest.read_text())
        manifest.write_text(json.dumps({**data,'version':'0.0.0-linux-x64'}))
        self.assertIsNone(G.codex_npm_runtime(str(self.bin/'codex')))
        manifest.write_text(json.dumps(data))
        manifest=package/'package.json'
        data=json.loads(manifest.read_text())
        manifest.write_text(json.dumps({**data,'optionalDependencies':{}}))
        self.assertIsNone(G.codex_npm_runtime(str(self.bin/'codex')))
        manifest.write_text(json.dumps(data))
        other=native.with_name('other')
        native.rename(other);native.symlink_to(other)
        self.assertIsNone(G.codex_npm_runtime(str(self.bin/'codex')))

    @staticmethod
    def stop(p):
        if p.poll() is None:p.terminate()
        try:p.wait(timeout=2)
        except subprocess.TimeoutExpired:p.kill();p.wait(timeout=2)
        p.stdout.close()

    def test_named_claude_exact_fresh_account_and_worker_hook_prefix(self):
        argv=S.argv_for({**self.claude_pick,'model':'fixture-model','perm':'bypassPermissions'})
        self.assertEqual(argv[S.agent_index(argv)],str(self.bin/'claude'))
        self.assertIn('CLAUDE_CONFIG_DIR='+str(self.claude),argv)
        self.assertIn('ANTHROPIC_API_KEY',argv)
        self.assertEqual(S.agent_key(argv),'claude')
        with mock.patch.object(L,'own_rules',return_value=[]):
            hooked=L.own_argv(argv)
        self.assertEqual(hooked[:S.agent_index(argv)+1],argv[:S.agent_index(argv)+1])
        fallback=A.launch_argv(hooked,'space','worker',str(self.project),'codex-review')
        self.assertNotIn('--dangerously-skip-permissions',fallback)
        self.assertEqual(fallback[fallback.index('--permission-mode')+1],'default')
        self.assertNotIn('auto_review',' '.join(fallback))
        S.validate_account(fallback)

    def test_unprobed_explicit_native_fallback_rules_first(self):
        argv=A.launch_argv(S.argv_for({**self.pick,'perm':'full'}),'space','worker',str(self.project),'codex-review')
        self.assertNotIn('approvals_reviewer="auto_review"',argv)
        self.assertNotIn('--dangerously-bypass-approvals-and-sandbox',argv)
        self.assertIn('on-request',argv)
        meta=self.inert_process(argv)
        with mock.patch.object(sessions,'session_of',return_value=(SID,str(self.log))),mock.patch.object(A,'hc_get',return_value=meta):
            self.assertEqual(A.evaluate(self.ask,'worker')['action'],'wait')
            self.assertEqual(A.read(self.ask.with_suffix('.status'))['reason'],'native-unavailable')
            A.grant(self.ask,'worker',decision='deny')
            self.assertEqual(A.evaluate(self.ask,'worker')['action'],'deny')

    def test_verified_native_child_handoff_requires_proof_and_current_capability(self):
        with self.capability(native=True):
            argv=A.launch_argv(S.argv_for({**self.pick,'perm':'read-only'}),'space','worker',str(self.project),'codex-review')
            self.assertIn('approvals_reviewer="auto_review"',argv)
            self.assertEqual(argv[argv.index('-s')+1],'read-only')
            meta=self.inert_process(argv)
            with mock.patch.object(sessions,'session_of',return_value=(SID,str(self.log))):
                ctx=A.context(self.req,'worker',meta)
                self.assertEqual(ctx['registry']['home'],str(self.codex))
                self.assertTrue(A.native_review_supported(ctx))
                wrong={**meta,'foreground':{**meta['foreground'],'argv':['/fixture/native/codex','-c','approvals_reviewer="user"']}}
                self.assertFalse(A.native_review_supported(A.context(self.req,'worker',wrong)))
        self.assertFalse(A.native_review_supported(ctx))

    def test_bad_home_ancestry_marker_or_session_never_handoffs(self):
        with self.capability(native=True):
            argv=A.launch_argv(S.argv_for(self.pick),'space','worker',str(self.project),'codex-review')
            bad=self.inert_process(argv,wrong=True)
            good=self.inert_process(argv)
            other={**good,'pid':good['foreground']['pid']+100000000}
            mutated={**good,'argv':[a.replace('fixture-codex','wrong-profile') if a.startswith('SHEPHERDR_AGENT_PROFILE=') else a for a in good['argv']]}
            with mock.patch.object(sessions,'session_of',return_value=(SID,str(self.log))):
                for meta in (bad,other,mutated):
                    ctx=A.context(self.req,'worker',meta)
                    self.assertTrue(ctx.get('registry_error'))
                    self.assertFalse(A.native_review_supported(ctx))
            with mock.patch.object(sessions,'session_of',return_value=('other-session',str(self.log))):
                self.assertFalse(A.native_review_supported(A.context(self.req,'worker',good)))

    def test_exact_named_claude_log_and_saved_session_resume(self):
        log=self.claude/'projects'/'fixture'/f'{SID}.jsonl';log.parent.mkdir(parents=True)
        log.write_text(json.dumps({'type':'assistant','sessionId':SID,'cwd':str(self.project),'isSidechain':False})+'\n')
        reg=self.claude/'sessions'/'99999999.json';reg.parent.mkdir();reg.write_text(json.dumps({'sessionId':SID}))
        argv=S.argv_for(self.claude_pick)
        with mock.patch.object(sessions,'kids',return_value=[]):
            self.assertEqual(sessions.session_of(99999999,strict=True,kind='claude',home=str(self.claude)),(SID,str(log)))
            self.assertEqual(sessions.session_of(99999999,strict=True,kind='claude',home=str(self.codex)),(None,None))
        kind,base=revive.base_argv(argv)
        rec={'kind':kind,'argv':base,'session':SID,'log':str(log),'cwd':str(self.project)}
        self.assertEqual(revive.saved_account(rec),base)
        self.assertIn('CLAUDE_CONFIG_DIR='+str(self.claude),L.resume_argv(argv,SID,str(self.project)))
        other=log.parent.parent/'duplicate'/log.name;other.parent.mkdir();other.write_text(log.read_text())
        with self.assertRaises(Fail):revive.saved_account(rec)

    def test_selected_account_change_invalidates_old_prefix(self):
        argv=S.argv_for(self.pick)
        self.manifest['profiles'][0]['home']=str(self.claude)
        self.profile.write_text(json.dumps(self.manifest))
        with self.assertRaises(Fail):S.bind_account(argv)
        with self.assertRaises(Fail):L.resume_argv(argv,SID)
        with self.assertRaises(Fail):A.launch_argv(argv,'space','worker',str(self.project),'codex-review')

    def test_independent_reviewer_exact_account_and_no_fallback(self):
        cfg={'reviewer':{**self.claude_pick,'perm':'bypassPermissions','model':'fixture-model'}}
        with mock.patch.object(S,'settings_for',return_value=cfg):
            kind,argv=R.reviewer_argv({'space':'space','cwd':str(self.project)},self.project)
            self.assertEqual(kind,'claude')
            self.assertIn('CLAUDE_CONFIG_DIR='+str(self.claude),argv)
            self.assertEqual(argv[argv.index('--tools')+1],'')
            self.assertTrue(json.loads(argv[argv.index('--settings')+1])['disableAllHooks'])
            self.assertNotIn('--dangerously-skip-permissions',argv)
            with self.capability(reviewer=False),self.assertRaises(ValueError):
                R.reviewer_argv({'space':'space','cwd':str(self.project)},self.project)


if __name__=='__main__':unittest.main()
