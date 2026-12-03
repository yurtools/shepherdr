"""Owner preparation admission: real durable journal, guarded scratch tasks and fake dispatch."""
import home_guard  # noqa: F401
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import test_herdr_task as TH
BIN = TH.BIN
sys.path.insert(0, BIN)
from herdr_task import admission as A, base, automations

OWNER = "fixture-owner"


class Journal(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="reboot-admission-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = {**os.environ, "HOME":str(self.root), "HERDR_TASK_STORE":str(self.root/"tasks")}
        p = mock.patch.dict(os.environ, self.env)
        p.start()
        self.addCleanup(p.stop)
        core = self.root/".local/state/herdr-core/default"
        core.mkdir(parents=True)
        (core/"core.json").write_text(json.dumps({"id":OWNER}))

    def op(self, op, **fields):
        return A.owner_call({"version":1,"owner":OWNER,"op":op,**fields}, OWNER)

    def hold(self):
        return self.op("hold", operation="prepare-1", revision=self.op("status")["revision"])

    def spawn(self, code):
        return subprocess.Popen([sys.executable,"-u","-c",
                                 "import sys;sys.path.insert(0,sys.argv[1]);from herdr_task import admission as A;"+code,
                                 BIN],env=self.env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)

    def test_competing_process_hold_drains_previously_admitted_start(self):
        child=self.spawn("""
with A.admitted('worker-start',owner='fixture-owner'):
 A.dispatching()
 print('admitted',flush=True)
 sys.stdin.readline()
 A.received()
 print('receipt',flush=True)
""")
        try:
            self.assertEqual(child.stdout.readline().strip(),"admitted")
            report=self.hold()
            self.assertEqual(report["state"],"draining")
            self.assertFalse(report["admissionDrained"])
            self.assertEqual(report["claim"]["phase"],"dispatching")
            with self.assertRaisesRegex(A.Refused,"preparing"):
                self.op("claim",kind="web-role-start")
            with self.assertRaises(A.Refused):
                self.op("release",operation="prepare-1")
            with self.assertRaises(A.Refused):
                self.op("resolve",token=report["claim"]["token"],revision=report["revision"],inspected=True)
            out,err=child.communicate("\n",timeout=10)
            self.assertEqual((child.returncode,out.strip()),(0,"receipt"),err)
        finally:
            if child.poll() is None:
                child.communicate("\n",timeout=10)
        status=self.op("status")
        self.assertEqual(status["state"],"held")
        self.assertTrue(status["admissionDrained"])
        self.assertFalse(status["ready"])
        self.assertEqual(status["recent"][-1]["kind"],"worker-start")
        print("Competing owner processes: hold draining -> held; late start and release refused until receipt.")

    def test_crash_and_release_are_durable_no_automatic_replay(self):
        child=self.spawn("""
import os
with A.admitted('start-crash',owner='fixture-owner'):
 A.dispatching()
 os._exit(29)
""")
        _,err=child.communicate(timeout=10)
        self.assertEqual(child.returncode,29,err)
        held=self.hold()
        self.assertEqual(held["claim"]["phase"],"dispatching")
        # A fresh owner process observes the same durable hold without any controller.
        child=self.spawn("import json; print(json.dumps(A.status('fixture-owner')))")
        out,err=child.communicate(timeout=10)
        self.assertEqual(child.returncode,0,err)
        self.assertEqual(json.loads(out)["claim"],held["claim"])
        cancelled=self.op("cancel",operation="prepare-1")
        self.assertTrue(cancelled["hold"]["cancelled"])
        with self.assertRaises(A.Refused):
            self.op("release",operation="prepare-1")
        self.op("resolve",token=held["claim"]["token"],revision=cancelled["revision"],inspected=True)
        released=self.op("release",operation="prepare-1")
        self.assertEqual(set(released["automaticPending"]),set(A.LANES))
        for lane in A.LANES:
            with self.assertRaises(A.Refused):
                self.op("claim",kind="automatic",lane=lane)
        token=self.op("claim",kind="manual-resume")["token"]
        self.op("finish",token=token,outcome="settled")
        self.op("rearm",operation="prepare-1",lane="first-send")
        with self.assertRaises(A.Refused):
            self.op("claim",kind="old-first",lane="first-send",born=0)
        token=self.op("claim",kind="new-first",lane="first-send",born=base.now()+1)["token"]
        self.op("finish",token=token,outcome="settled")
        with self.assertRaises(A.Refused):
            self.op("hold",operation="prepare-1",revision=self.op("status")["revision"])
        print("Crash: journal retained across fresh process, cancel leaves hold, release needs reconciliation; old first-send not replayed.")

    def test_controller_launch_claim_is_one_shot_and_owner_scoped(self):
        token=self.op("claim",kind="native-role")["token"]
        with self.assertRaises(A.Refused):
            A.owner_call({"version":1,"op":"status"}, "other-owner")
        args=["run","--bg","--json","--no-parent","--label","herdr.role=coordinator","assistant"]
        # fake hc records the exact final invocation; no live core.
        with mock.patch.object(base,"run",return_value=subprocess.CompletedProcess(args,0,'{"address":"t9"}',"")) as run:
            with self.assertRaises(A.Refused):
                self.op("dispatch",token=token,argv=[*args[:4],"--on","another",*args[4:]])
            self.hold()  # an already admitted operation may complete, readiness remains draining
            self.assertEqual(self.op("dispatch",token=token,argv=args)["result"]["code"],0)
            with self.assertRaises(A.Refused):
                self.op("dispatch",token=token,argv=args)
            run.assert_called_once()
        self.assertEqual(self.op("status")["claim"]["phase"],"receipted")
        self.op("finish",token=token,outcome="settled")
        self.assertTrue(self.op("status")["admissionDrained"])
        print("Final owner launch: admitted-before-hold runs once; linked --on and duplicate dispatch refused.")

    def test_linked_managed_dispatch_requires_installed_owner_epoch_without_install(self):
        from herdr_task import cli, link
        calls=[]
        def run(argv):
            calls.append(argv)
            if argv[:3]==["hc","machine","ls"]:
                return subprocess.CompletedProcess(argv,0,json.dumps({"machines":[{"name":"peer","id":OWNER,"state":"connected"}]}),"")
            self.assertEqual(argv[:4],["hc","exec","--on","peer"])
            return subprocess.CompletedProcess(argv,0,json.dumps({"version":1,"owner":OWNER,"epoch":3,"hold":None}),"")
        with mock.patch.object(cli,"run",side_effect=run), mock.patch.object(cli,"bundle",side_effect=AssertionError("remote install")),                 mock.patch.object(cli,"install_secret",side_effect=AssertionError("remote install")), mock.patch.object(link,"action",return_value=None) as action:
            cli.remote_run("peer",["start","T-1","--now"])
            self.assertEqual(len(calls),2)
            self.assertEqual(action.call_args.args[0],"peer")
            self.assertEqual(action.call_args.args[1][-6:],["--admission-protocol","1","--admission-owner",OWNER,"--admission-epoch","3"])
        def old(argv):
            return run(argv) if argv[:3]==["hc","machine","ls"] else subprocess.CompletedProcess(argv,2,"","unknown helper")
        with mock.patch.object(cli,"run",side_effect=old), mock.patch.object(cli,"bundle",side_effect=AssertionError("remote install")), mock.patch.object(link,"action") as action:
            with self.assertRaisesRegex(base.Fail,"no verified managed admission"):
                cli.remote_run("peer",["start","T-1","--now"])
            action.assert_not_called()
        print("Linked task dispatch requires the installed owner protocol and epoch; old helper refused without install or action.")

    def test_corrupt_state_and_stale_operation_fail_closed(self):
        state=self.op("status")
        self.hold()
        self.op("release",operation="prepare-1")
        with self.assertRaises(A.Refused):
            self.op("hold",operation="late",revision=state["revision"])
        (A.directory()/"journal.json").write_text("{truncated")
        with self.assertRaises(A.Refused):
            self.op("claim",kind="worker")


class HeldTasks(unittest.TestCase):
    run_cmd, add, tick_at, task = TH.Scheduled.run_cmd, TH.Scheduled.add, TH.Scheduled.tick_at, TH.Scheduled.task

    def setUp(self):
        TH.Scheduled.setUp(self)
        p=mock.patch.dict(os.environ,{"HERDR_TASK_STORE":str(Path(self.tmp)/"tasks")})
        p.start()
        self.addCleanup(p.stop)

    def hold(self):
        return A.control("hold","prepare",revision=A.status()["revision"])

    def test_no_mutation_on_denied_start_now_resume_switch_fix_tell_and_tick(self):
        self.add("Waiting")
        self.add("Scheduled",at="tomorrow 09:00")
        self.add("Running")
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            t=s.find(1);t["state"]="queued";t["queued_at"]=100;t["queue"]={"space":"sp1","argv":["claude"]}
            t=s.find(3);t["state"]="running";t["agents"]=[{"address":"t1","agent":"claude","argv":["claude"],"session":"saved"}]
            s.dirty=True
        p=next(Path(self.tmp,"tasks").glob("*.json"))
        settings=Path(self.tmp,"settings.json")
        settings.write_text('{"everywhere":{"automations":{"enabled":true},"tasks":{"max_running":2}}}')
        pressure=Path(self.tmp,"machine-hold.json")
        pressure.write_text('{"user":"unchanged"}')
        before=p.read_bytes(),settings.read_bytes(),pressure.read_bytes()
        worktrees=subprocess.check_output(["git","-C",self.folder,"worktree","list","--porcelain"])
        self.hold()
        for name,n in (("cmd_start","1"),("cmd_resume","3"),("cmd_switch","3"),("cmd_fix","3")):
            with self.assertRaises(A.Refused):
                self.run_cmd(getattr(self.commands,name),id=n,now=True)
        with self.assertRaises(A.Refused): self.add("No new task")
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            with self.assertRaises(A.Refused): self.commands.tell(s,s.find(3),"no",None)
            with self.assertRaises(A.Refused): automations.fire(s,{"id":1,"title":"No allocation"},"run now")
        self.assertEqual(self.tick_at(9999999999999),[])
        self.assertEqual((p.read_bytes(),settings.read_bytes(),pressure.read_bytes()),before)
        self.assertEqual(subprocess.check_output(["git","-C",self.folder,"worktree","list","--porcelain"]),worktrees)
        A.control("release","prepare")
        self.assertEqual(self.tick_at(9999999999999),[])
        self.assertEqual(p.read_bytes(),before[0])
        # Deliberate rearm, not release, authorizes the existing queue. No duplicate.
        A.control("rearm","prepare",lane="scheduler")
        self.assertEqual(len(self.tick_at(9999999999999)),2)
        self.assertEqual(self.tick_at(9999999999999),[])
        self.assertEqual((settings.read_bytes(),pressure.read_bytes()),before[1:])
        print("Real scratch task list and Git worktree list unchanged while held/released; explicit queue rearm starts two exactly once.")

    def test_rearmed_automation_does_not_create_missed_task(self):
        now=base.now()
        self.add("Existing task")
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            s.data["automations"]=[{"id":1,"title":"Daily","space":"sp1","every":automations.parse_every("every day at 09:00"),
                                     "next_run":now-1000,"paused":False,"runs":[]}]
            s.dirty=True
        self.hold()
        A.control("release","prepare")
        A.control("rearm","prepare",lane="scheduler")
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            report={"fired":[]}
            automations.automations_pass(s,{},report)
            self.assertEqual(report["fired"],[])
            self.assertEqual(len(s.data["tasks"]),1)
            self.assertEqual(s.data["automations"][0]["reboot_missed"][-1]["count"],1)
            self.assertGreater(s.data["automations"][0]["next_run"],now)
        print("Missed automation occurrence recorded, no historical task allocated after rearm.")
