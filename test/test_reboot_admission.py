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


class Cleanup(unittest.TestCase):
    setUp, op, hold, spawn = Journal.setUp, Journal.op, Journal.hold, Journal.spawn

    def cleanup(self, state):
        candidate = state['cleanup']
        return self.op('cleanup', operation=candidate['operation'], revision=state['revision'],
                       held=candidate['held'], lanes=candidate['lanes'])

    def test_same_core_released_cleanup_reproduction(self):
        self.hold()
        released=self.op('release',operation='prepare-1')
        self.assertIsNone(released['hold'])
        self.assertEqual(released['automaticPending'],list(A.LANES))
        with self.assertRaises(A.Refused):
            self.op('claim',kind='scheduler-pass',lane='scheduler')
        result=self.op('cleanup',operation='prepare-1',revision=released['revision'],held=False,lanes=list(A.LANES))
        self.assertEqual(result['automaticPending'],[])
        token=self.op('claim',kind='scheduler-pass',lane='scheduler')['token']
        self.op('finish',token=token,outcome='settled')
        print('Same-core manual release left scheduler disarmed; explicit cleanup restored admission without dispatch.')

    def test_same_core_held_and_released_disarmed_cleanup(self):
        # Reproduce the original same-core condition, including partial rearm.
        self.assertEqual(self.op('status')['cleanup']['lanes'], [])
        held = self.hold()
        self.assertTrue(held['cleanup']['held'])
        cancelled = self.op('cancel', operation='prepare-1')
        self.assertTrue(cancelled['cleanup']['cancelled'])
        self.assertIn('changed', self.cleanup(held)['cleanupRefused'])
        released = self.op('release', operation='prepare-1')
        self.assertFalse(released['cleanup']['held'])
        self.op('rearm', operation='prepare-1', lane='native')
        partial = self.op('status')
        self.assertEqual(partial['cleanup']['lanes'], [lane for lane in A.LANES if lane!='native'])
        result = self.cleanup(partial)
        self.assertIsNone(result['hold'])
        self.assertEqual(result['automaticPending'], [])
        self.assertEqual(result['lanes']['native'], partial['lanes']['native'])
        self.assertEqual(result['last']['cleanup']['revision'], partial['revision'])
        self.assertEqual(self.op('status')['last']['cleanup'], result['last']['cleanup'])
        self.assertIn('changed', self.cleanup(partial)['cleanupRefused'])
        # All old pending work remains fenced; newly admitted work is allowed.
        for lane in A.LANES:
            with self.assertRaises(A.Refused):
                self.op('claim', kind='old-intent', lane=lane, born=0)
        h = self.op('hold', operation='prepare-2', revision=result['revision'])
        result = self.cleanup(h)
        self.assertIsNone(result['hold'])
        self.assertEqual(result['automaticPending'], [])
        self.assertEqual(result['revision'], h['revision']+1)
        self.assertEqual(result['last']['cleanup']['operation'], 'prepare-2')
        print('Verified same-core hold and released/disarmed cleanup; only pending lanes restored, exact receipt retained, old intents refused.')

    def test_claim_and_live_execution_lock_refuse_without_mutation(self):
        h = self.hold()
        with A.executing():
            self.assertIn('unresolved',self.cleanup(h)['cleanupRefused'])
        self.assertEqual(self.op('status'), h)
        self.op('release', operation='prepare-1')
        token = self.op('claim', kind='manual-resume')['token']
        pending = self.op('status')
        self.assertIn('Outstanding manual-resume', pending['cleanup']['blocked'])
        self.assertIn('Outstanding manual-resume', self.cleanup(pending)['cleanupRefused'])
        self.assertEqual(self.op('status'), pending)
        self.op('finish', token=token, outcome='settled')
        self.assertIn('changed', self.cleanup(pending)['cleanupRefused'])
        self.assertEqual(self.cleanup(self.op('status'))['automaticPending'], [])

    def test_corrupt_cleanup_receipt_is_not_authority(self):
        clean = self.cleanup(self.hold())
        path = A.directory()/'journal.json'
        disk = json.loads(path.read_text())
        disk['last']['cleanup']['revision'] = clean['revision']
        path.write_text(json.dumps(disk))
        with self.assertRaisesRegex(A.Refused,'invalid'):
            self.op('status')

    def test_owner_and_concurrent_successor_are_fenced(self):
        held = self.hold()
        with self.assertRaises(A.Refused):
            A.owner_call(dict(version=1, owner=OWNER, op='cleanup', operation='prepare-1',
                              revision=held['revision'], held=True, lanes=list(A.LANES)), 'other-owner')
        self.op('release', operation='prepare-1')
        new = self.op('hold', operation='prepare-2', revision=self.op('status')['revision'])
        self.assertIn('changed', self.cleanup(held)['cleanupRefused'])
        self.assertEqual(self.op('status'), new)


class HeldTasks(unittest.TestCase):
    run_cmd, add, tick_at, task = TH.Scheduled.run_cmd, TH.Scheduled.add, TH.Scheduled.tick_at, TH.Scheduled.task

    def setUp(self):
        TH.Scheduled.setUp(self)
        p=mock.patch.dict(os.environ,{"HERDR_TASK_STORE":str(Path(self.tmp)/"tasks")})
        p.start()
        self.addCleanup(p.stop)

    def hold(self):
        return A.control("hold","prepare",revision=A.status()["revision"])

    def test_cleanup_leaves_pauses_queue_and_settings_untouched(self):
        self.add("Existing task")
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            s.data['automations']=[dict(id=1,title='Paused',paused=True)]
            s.dirty=True
        settings=Path(self.tmp,"settings.json")
        settings.write_text('{"everywhere":{"automations":{"enabled":false},"tasks":{"max_running":1}}}')
        pressure=Path(self.tmp,"machine-hold.json")
        pressure.write_text('{"user":"unchanged"}')
        files=[next(Path(self.tmp,"tasks").glob("*.json")),settings,pressure]
        before=[p.read_bytes() for p in files]
        held=self.hold()
        r=A.cleanup(None,dict(operation='prepare',revision=held['revision'],held=True,lanes=list(A.LANES)))
        self.assertEqual(r['automaticPending'],[])
        self.assertEqual([p.read_bytes() for p in files],before)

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


class SchedulerHandoff(unittest.TestCase):
    """Real command/store and process locks; deliberately delayed harmless scheduler poll."""
    op, hold = Journal.op, Journal.hold

    def setUp(self):
        Journal.setUp(self)
        self.folder = self.root/"repo"
        subprocess.run(["git", "init", "-q", "-b", "main", str(self.folder)], check=True)
        subprocess.run(["git", "-C", str(self.folder), "commit", "-q", "--allow-empty", "-m", "base"], check=True)
        (self.root/"settings.json").write_text('{"everywhere":{"tasks":{"max_running":1}}}')
        token = self.op("claim", kind="fixture-bind-owner")["token"]
        self.op("finish", token=token, outcome="settled")

    def process(self, *args):
        fixture = Path(__file__).parent/"fixtures/admission-contention.py"
        p = subprocess.Popen([sys.executable, "-u", str(fixture), str(self.root), *args],
                             env=self.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True)
        self.addCleanup(self.close_process, p)
        return p

    @staticmethod
    def close_process(p):
        if p.poll() is None:
            p.communicate("\n\n", timeout=30)
        for f in (p.stdin, p.stdout, p.stderr):
            f.close()

    def manual(self, *args, epoch=None, owner=OWNER):
        flags = [] if epoch is None else ["--admission-protocol", "1", "--admission-owner", owner,
                                         "--admission-epoch", str(epoch)]
        start = ["--here", "--space", "sp1"] if args[0] in ("add", "start") else []
        return self.process(*args, *start, "--folder", str(self.folder), "--json", *flags)

    def result(self, p, success=True):
        out, err = p.communicate(timeout=30)
        self.assertEqual(p.returncode, 0 if success else 1, out+err)
        return json.loads(out)

    def poll(self, kind="tick"):
        p = self.process(kind, "--json")
        self.line(p, "scheduler admitted")
        state = self.op("status")
        self.assertEqual(state["claim"]["phase"], "admitted")
        self.assertEqual(state["claim"]["kind"], "task-tick" if kind == "tick" else kind)
        return p, state["claim"]

    def end_poll(self, p, directive=""):
        out, err = p.communicate(directive+"\n", timeout=10)
        self.assertEqual(p.returncode, 0, out+err)

    def line(self, p, expected):
        import select
        self.assertTrue(select.select([p.stdout], [], [], 10)[0], f"fixture did not reach {expected}")
        self.assertEqual(p.stdout.readline().strip(), expected)

    def handoff(self, kind, cmd, expected_state):
        import time
        # Duration reflects the observed installed pass (many last 4–9 s).
        poll, claim = self.poll(kind)
        try:
            manual = self.manual(*cmd)
            time.sleep(0.45)
            # Before fix: real CLI exits immediately with BUSY, before
            # the same harmless scheduler claim has even settled.
            if manual.poll() is not None:
                out, err = manual.communicate()
                self.fail(f"{cmd[0]} refused during active pre-dispatch poll: {out.strip()} {err.strip()}")
            self.assertEqual(self.op("status")["claim"], claim)
            time.sleep(4.6)
        finally:
            self.end_poll(poll)
        v = self.result(manual)
        self.assertEqual(v["id"], 1)
        self.assertEqual(v["state"], expected_state)
        state = self.op("status")
        self.assertIsNone(state["claim"])
        preceding, receipt = state["recent"][-2:]
        self.assertEqual(preceding["token"], claim["token"])
        self.assertEqual(preceding["phase"], "admitted")
        self.assertEqual(preceding["outcome"], "settled")
        self.assertGreaterEqual(preceding["settledAt"] - preceding["at"], 5000)
        self.assertEqual(receipt["kind"], "task-"+cmd[0])
        self.assertGreaterEqual(receipt["at"], preceding["settledAt"])
        print(f"{cmd[0]} succeeded after {preceding['kind']} settled "
              f"({preceding['settledAt']-preceding['at']} ms); manual receipt {receipt['phase']}/{receipt['outcome']}.")

    def test_active_scheduler_manual_add(self):
        self.handoff("tick", ("add", "Harmless"), "todo")
        self.assertEqual(len(self.tasks()), 1)

    def test_active_scheduler_manual_start(self):
        self.assertEqual(self.result(self.manual("add", "Harmless"))["id"], 1)
        self.handoff("scheduler-pass", ("start", "1"), "running")
        self.assertEqual((self.root/"dispatches").read_text().splitlines(), ["first message"])
        # A repeated start is refused as already running, never re-dispatched.
        self.assertIn("already running", self.result(self.manual("start", "1"), False)["error"])
        self.assertEqual((self.root/"dispatches").read_text().splitlines(), ["first message"])
        # Another ordinary task still queues under the same resource limit.
        self.assertEqual(self.result(self.manual("add", "Next"))["id"], 2)
        poll, _ = self.poll()
        manual = self.paused_manual("start", "2")
        self.end_poll(poll)
        waiting = self.result_after_pause(manual)
        self.assertTrue(waiting["queued"])
        self.assertEqual(waiting["state"], "queued")
        self.assertEqual((self.root/"dispatches").read_text().splitlines(), ["first message"])
        poll, _ = self.poll()  # scheduler remains eligible after manual handoff
        self.end_poll(poll)
        print("One first-message invocation; duplicate start refused, queue limit retained; next scheduler poll admitted.")

    def test_completion_commands_handoff_before_task_validation(self):
        for kind, command in (("tick", "merge"), ("scheduler-pass", "accept")):
            with self.subTest(command=command):
                poll, claim = self.poll(kind)
                try:
                    manual = self.paused_manual(command, "1")
                    self.assertIsNone(manual.poll())
                    self.assertFalse((self.root/"completion-reads").exists())
                    self.assertEqual(self.op("status")["claim"], claim)
                finally:
                    self.end_poll(poll)
                result = self.result_after_pause(manual, False)
                self.assertEqual(result["error"], "fixture completion reached task validation")
                self.assertEqual((self.root/"completion-reads").read_text(), command + "\n")
                (self.root/"completion-reads").unlink()
                state = self.op("status")
                self.assertIsNone(state["claim"])
                self.assertEqual(state["recent"][-2]["token"], claim["token"])
                self.assertEqual(state["recent"][-1]["kind"], "task-" + command)
                self.assertEqual(state["recent"][-1]["outcome"], "settled")

    def tasks(self):
        return next((d["tasks"] for p in (self.root/"tasks").glob("*.json")
                     if "tasks" in (d := json.loads(p.read_text()))), [])

    def paused_manual(self, *cmd, **kwargs):
        (self.root/"pause-waiter").touch()
        p = self.manual(*cmd, **kwargs)
        self.line(p, "waiter between attempts")
        return p

    def result_after_pause(self, p, success=True):
        p.stdin.write("\n")
        p.stdin.flush()
        return self.result(p, success)

    def test_waiting_manual_gets_handoff_before_next_poll(self):
        poll, claim = self.poll()
        manual = self.paused_manual("add", "Harmless")
        self.end_poll(poll)
        # The original claim is settled and execution lock is free, but
        # neither source of scheduler passes can jump the existing waiter.
        self.assertTrue(self.op("status")["admissionDrained"])
        tick = self.process("tick", "--json")
        self.assertIn("admission", self.result(tick))
        scheduler = self.process("scheduler-pass")
        out, err = scheduler.communicate("\n", timeout=10)
        self.assertEqual((scheduler.returncode, out), (0, ""), err)
        self.assertEqual(self.op("status")["recent"][-1]["token"], claim["token"])
        self.assertEqual(self.result_after_pause(manual)["id"], 1)
        # The gate is not itself a durable claim or a scheduler hold.
        poll, _ = self.poll("scheduler-pass")
        self.end_poll(poll)
        print("Both polling sources yielded a drained gap to the waiting manual CLI; subsequent poll admitted.")

    def test_hold_wins_against_waiter(self):
        poll, claim = self.poll()
        manual = self.paused_manual("add", "Harmless")
        held = self.hold()
        self.assertEqual(held["state"], "draining")
        self.assertEqual(held["claim"], claim)
        self.assertIn("preparing", self.result_after_pause(manual, False)["error"])
        self.assertEqual(self.tasks(), [])
        self.end_poll(poll)
        state = self.op("status")
        self.assertEqual(state["state"], "held")
        self.assertEqual(state["recent"][-1]["token"], claim["token"])

    def test_hold_release_epoch_invalidates_local_and_linked_waiters(self):
        for linked in (False, True):
            with self.subTest(linked=linked):
                poll, _ = self.poll()
                epoch = self.op("status")["epoch"]
                manual = self.paused_manual("add", "Harmless", epoch=epoch if linked else None)
                operation = f"hold-{epoch}"
                self.op("hold", operation=operation, revision=self.op("status")["revision"])
                self.end_poll(poll)
                self.op("release", operation=operation)
                self.assertIn("predates preparation", self.result_after_pause(manual, False)["error"])
                self.assertEqual(self.tasks(), [])
                self.assertEqual(set(self.op("status")["automaticPending"]), set(A.LANES))
                self.op("rearm", operation=operation, lane="scheduler")
        print("Hold/release between retries refused both local and linked old-epoch intents; no task allocated.")

    def test_linked_owner_revalidated_before_task_open(self):
        poll, _ = self.poll()
        manual = self.paused_manual("add", "Harmless", epoch=0)
        core = self.root/".local/state/herdr-core/default/core.json"
        core.write_text('{"id":"replacement"}')
        try:
            self.assertIn("owner core identity changed", self.result_after_pause(manual, False)["error"])
        finally:
            core.write_text(json.dumps({"id":OWNER}))
        self.end_poll(poll)
        self.assertEqual(self.tasks(), [])
        self.assertEqual(self.result(self.manual("add", "Harmless", epoch=0))["id"], 1)

    def test_crashed_admitted_pass_never_cleared_by_waiter(self):
        poll, claim = self.poll()
        manual = self.paused_manual("add", "Harmless")
        _, err = poll.communicate("crash\n", timeout=10)
        self.assertEqual(poll.returncode, 29, err)
        self.assertEqual(self.result_after_pause(manual, False)["error"], A.BUSY)
        self.assertEqual(self.op("status")["claim"], claim)
        self.assertEqual(self.result(self.manual("add", "Again"), False)["error"], A.BUSY)
        self.assertEqual(self.tasks(), [])
        print("Crashed admitted scheduler claim retained exactly; free OS lock did not authorize retry.")

    def test_dispatching_uncertain_pass_refuses_waiter_and_new_cli(self):
        poll, claim = self.poll()
        manual = self.paused_manual("add", "Harmless")
        poll.stdin.write("uncertain\n")
        poll.stdin.flush()
        self.line(poll, "scheduler dispatching")
        self.assertEqual(self.result_after_pause(manual, False)["error"], A.BUSY)
        self.assertEqual(self.result(self.manual("add", "Again"), False)["error"], A.BUSY)
        self.end_poll(poll)
        state = self.op("status")
        self.assertEqual(state["claim"], {**claim, "phase": "uncertain"})
        self.assertEqual(self.result(self.manual("start", "1"), False)["error"], A.BUSY)
        self.assertEqual(self.tasks(), [])

    def test_lost_worker_receipt_is_not_retried(self):
        self.assertEqual(self.result(self.manual("add", "Harmless"))["id"], 1)
        poll, _ = self.poll()
        manual = self.paused_manual("start", "1")
        (self.root/"lose-receipt").touch()
        self.end_poll(poll)
        self.assertIn("fixture lost receipt", self.result_after_pause(manual, False)["error"])
        claim = self.op("status")["claim"]
        self.assertEqual((claim["kind"], claim["phase"]), ("task-start", "uncertain"))
        self.assertEqual(self.result(self.manual("start", "1"), False)["error"], A.BUSY)
        self.assertEqual(self.result(self.manual("add", "Again"), False)["error"], A.BUSY)
        self.assertEqual(self.op("status")["claim"], claim)
        self.assertEqual((self.root/"dispatches").read_text().splitlines(), ["first message"])
        print("Lost first-message launch receipt retained uncertain; one invocation only, no replay.")

    def test_wait_is_bounded_and_keeps_scheduler_claim(self):
        (self.root/"short-wait").touch()
        poll, claim = self.poll()
        manual = self.manual("add", "Harmless")
        self.assertIn("scheduler is still busy", self.result(manual, False)["error"])
        self.assertEqual(self.op("status")["claim"], claim)
        self.assertEqual(self.tasks(), [])
        self.end_poll(poll)
        self.assertEqual(self.result(self.manual("add", "Harmless"))["id"], 1)
