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
with A.admitted('worker-start',owner='fixture-owner',scope='task:one',launch=True):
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
            attempt=next(iter(report['attempts'].values()))
            self.assertEqual(attempt["phase"],"dispatching")
            with self.assertRaisesRegex(A.Refused,"preparing"):
                self.op("claim",kind="web-role-start")
            with self.assertRaises(A.Refused):
                self.op("resolve",token=attempt["token"],revision=report["revision"],inspected=True)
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
        print("Competing owner processes: hold draining -> held; late starts refused while admitted dispatch settles.")

    def test_crash_and_release_are_durable_no_automatic_replay(self):
        child=self.spawn("""
import os
with A.admitted('start-crash',owner='fixture-owner',scope='task:one',launch=True):
 A.dispatching()
 os._exit(29)
""")
        _,err=child.communicate(timeout=10)
        self.assertEqual(child.returncode,29,err)
        held=self.hold()
        attempt=next(iter(held['attempts'].values()))
        self.assertEqual(attempt["phase"],"dispatching")
        # A fresh owner process observes the same durable hold without any controller.
        child=self.spawn("import json; print(json.dumps(A.status('fixture-owner')))")
        out,err=child.communicate(timeout=10)
        self.assertEqual(child.returncode,0,err)
        self.assertEqual(json.loads(out)['attempts'],held['attempts'])
        cancelled=self.op("cancel",operation="prepare-1")
        self.assertIsNone(cancelled['hold'])
        self.assertEqual(cancelled['automaticPending'],[])
        with self.assertRaises(A.Refused):
            self.op('claim',kind='same-target',scope='task:one')
        released=self.op("release",operation="prepare-1")
        self.assertEqual(released['attempts'],held['attempts'])
        self.assertEqual(released['automaticPending'],[])
        for lane in A.LANES:
            token=self.op("claim",kind="automatic",lane=lane,scope='task:other:'+lane)["token"]
            self.op("finish",token=token,outcome="settled")
        self.op("rearm",operation="prepare-1",lane="first-send")
        with self.assertRaises(A.Refused):
            self.op("claim",kind="old-first",lane="first-send",born=0)
        token=self.op("claim",kind="new-first",lane="first-send",born=base.now()+1)["token"]
        self.op("finish",token=token,outcome="settled")
        with self.assertRaises(A.Refused):
            self.op("hold",operation="prepare-1",revision=self.op("status")["revision"])
        self.assertEqual(self.op('status')['attempts'],held['attempts'])
        print("Crash receipt survives fresh process and cancel; same target fenced, unrelated scheduling restored; old intent not replayed.")

    def test_controller_launch_claim_is_one_shot_and_owner_scoped(self):
        token=self.op("claim",kind="native-role")["token"]
        with self.assertRaises(A.Refused):
            A.owner_call({"version":1,"op":"status"}, "other-owner")
        args=["run","--bg","--json","--no-parent","--label","herdr.role=coordinator","assistant"]
        # fake hc records the exact final invocation; no live core.
        with mock.patch.object(base,"run",return_value=subprocess.CompletedProcess(args,0,'{"address":"t9"}',"")) as run:
            with self.assertRaises(A.Refused):
                self.op("dispatch",token=token,argv=[*args[:4],"--on","another",*args[4:]])
            self.hold()
            # A launch admitted just before preparation may finish. It
            # remains visible as draining until its receipt is settled.
            self.assertEqual(self.op('status')['state'],'draining')
            self.assertEqual(self.op("dispatch",token=token,argv=args)["result"]["code"],0)
            with self.assertRaises(A.Refused):
                self.op("dispatch",token=token,argv=args)
            run.assert_called_once()
        self.assertEqual(self.op('status')['attempts'][token]['phase'],'receipted')
        self.op("finish",token=token,outcome="settled")
        self.assertTrue(self.op("status")["admissionDrained"])
        print("Final owner launch: admitted-before-hold completes once; linked --on and duplicate dispatch refused.")

    def test_linked_managed_dispatch_requires_installed_owner_epoch_without_install(self):
        from herdr_task import cli, link
        calls=[]
        def run(argv):
            calls.append(argv)
            if argv[:3]==["hc","machine","ls"]:
                return subprocess.CompletedProcess(argv,0,json.dumps({"machines":[{"name":"peer","id":OWNER,"state":"connected"}]}),"")
            self.assertEqual(argv[:4],["hc","exec","--on","peer"])
            return subprocess.CompletedProcess(argv,0,json.dumps({"version":1,"admissionMode":"scoped","owner":OWNER,"epoch":3,"hold":None}),"")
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
        def legacy_global(argv):
            if argv[:3] == ['hc', 'machine', 'ls']:
                return run(argv)
            return subprocess.CompletedProcess(argv, 0, json.dumps({'version': 1, 'owner': OWNER, 'epoch': 3, 'hold': None}), '')
        with mock.patch.object(cli, 'run', side_effect=legacy_global), mock.patch.object(link, 'action') as action:
            with self.assertRaisesRegex(base.Fail, 'no verified managed admission'):
                cli.remote_run('peer', ['start', 'T-1', '--now'])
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
        self.assertEqual(released['automaticPending'],[])
        # Compatibility cleanup still repairs old released/disarmed state;
        # current release no longer creates that extra required workflow.
        with A.transaction(OWNER) as (root,d):
            d['lanes']=dict.fromkeys(A.LANES)
            A.write(root,d)
        released=self.op('status')
        with self.assertRaises(A.Refused):
            self.op('claim',kind='scheduler-pass',lane='scheduler')
        result=self.op('cleanup',operation='prepare-1',revision=released['revision'],held=False,lanes=list(A.LANES))
        self.assertEqual(result['automaticPending'],[])
        token=self.op('claim',kind='scheduler-pass',lane='scheduler')['token']
        self.op('finish',token=token,outcome='settled')
        print('Current release restores scheduling; compatibility cleanup repairs legacy disarms without dispatch.')

    def test_same_core_held_and_released_disarmed_cleanup(self):
        # Reproduce the original same-core condition, including partial rearm.
        self.assertEqual(self.op('status')['cleanup']['lanes'], [])
        held = self.hold()
        self.assertTrue(held['cleanup']['held'])
        cancelled = self.op('cancel', operation='prepare-1')
        self.assertIsNone(cancelled['hold'])
        self.assertTrue(cancelled['last']['cancelled'])
        self.assertEqual(cancelled['automaticPending'],[])
        self.assertIn('changed', self.cleanup(held)['cleanupRefused'])
        released = self.op('release', operation='prepare-1')
        self.assertFalse(released['cleanup']['held'])
        with A.transaction(OWNER) as (root,d):
            d['lanes']={lane:d['lanes'][lane] if lane=='native' else None for lane in A.LANES}
            A.write(root,d)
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

    def test_cleanup_unpauses_without_waiting_for_unrelated_execution_or_settling_attempt(self):
        h = self.hold()
        with A.executing():
            cleaned=self.cleanup(h)
        self.assertIsNone(cleaned['hold'])
        token = self.op('claim', kind='manual-resume',scope='task:one')['token']
        pending=self.op('hold',operation='prepare-2',revision=self.op('status')['revision'])
        self.assertIsNone(pending['cleanup']['blocked'])
        result=self.cleanup(pending)
        self.assertIsNone(result['hold'])
        self.assertEqual(result['attempts'],pending['attempts'])
        self.assertEqual(result['automaticPending'],[])
        with self.assertRaises(A.Refused):
            self.op('claim',kind='same-target',scope='task:one')
        self.op('finish', token=token, outcome='settled')
        self.assertIn('changed', self.cleanup(pending)['cleanupRefused'])
        self.assertEqual(self.op('status')['automaticPending'], [])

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

    def test_denied_effects_keep_records_while_bookkeeping_can_continue(self):
        self.add("Waiting")
        self.add("Scheduled",at="tomorrow 09:00")
        self.add("Running")
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            t=s.find(1);t["state"]="queued";t["queued_at"]=100;t["queue"]={"space":"sp1","argv":["claude"]}
            t=s.find(3);t["state"]="running";t["agents"]=[{"address":"t1","agent":"claude","argv":["claude"],"session":"saved"}]
            s.dirty=True
        before = [self.task(n) for n in (1,2,3)]
        self.hold()
        for name,n in (("cmd_resume","3"),("cmd_switch","3"),("cmd_fix","3")):
            with self.assertRaises(base.Fail):
                self.run_cmd(getattr(self.commands,name),id=n,now=True)
        with self.store_mod.Store(self.store_mod.locate(self.folder)) as s:
            from herdr_task import news
            with mock.patch.object(self.commands,'workers',return_value=[{'address':'t1'}]), \
                    mock.patch.object(news,'send_or_hold',return_value=True) as send:
                self.commands.tell(s,s.find(3),'save current progress',None)
                send.assert_called_once()
            with self.assertRaises(A.Refused): automations.fire(s,{"id":1,"title":"No allocation"},"run now")
        self.assertEqual(self.add("New record while held", here=True)["state"], "todo")
        self.assertEqual(self.tick_at(9999999999999),[])
        self.assertEqual(self.task(1),before[0])
        self.assertEqual(self.task(3),before[2])
        self.assertEqual(self.task(2)["state"],"queued")
        self.assertNotIn("attention", self.task(2))
        A.control("release","prepare")
        self.assertEqual(len(self.tick_at(9999999999999)),2)
        self.assertEqual(self.tick_at(9999999999999),[])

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
    """Real command/store/process locks; observation does not reserve dispatch."""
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
        self.line(p, "scheduler observing")
        self.assertIsNone(self.op("status")["claim"])
        return p

    def end_poll(self, p, directive=""):
        out, err = p.communicate(directive+"\n", timeout=10)
        self.assertEqual(p.returncode, 0, out+err)

    def line(self, p, expected):
        import select
        self.assertTrue(select.select([p.stdout], [], [], 10)[0], f"fixture did not reach {expected}")
        self.assertEqual(p.stdout.readline().strip(), expected)

    def tasks(self):
        return next((d["tasks"] for p in (self.root/"tasks").glob("*.json")
                     if "tasks" in (d := json.loads(p.read_text()))), [])

    def test_poll_observation_does_not_serialize_add_or_start(self):
        for kind in ("tick", "scheduler-pass"):
            poll = self.poll(kind)
            try:
                n = len(self.tasks()) + 1
                self.assertEqual(self.result(self.manual("add", "Independent"))["id"], n)
                started = self.result(self.manual("start", str(n)))
                self.assertEqual(started["state"], "running" if n == 1 else "queued")
            finally:
                self.end_poll(poll)
        self.assertEqual((self.root/"dispatches").read_text().splitlines(), ["first message"])

    def test_completion_validates_without_waiting_for_observation(self):
        for kind, command in (("tick", "merge"), ("scheduler-pass", "accept")):
            poll = self.poll(kind)
            try:
                result = self.result(self.manual(command, "1"), False)
                self.assertEqual(result["error"], "fixture completion reached task validation")
                self.assertEqual((self.root/"completion-reads").read_text(), command + "\n")
                (self.root/"completion-reads").unlink()
            finally:
                self.end_poll(poll)

    def test_hold_can_enter_during_observation_and_blocks_actual_start(self):
        poll = self.poll()
        try:
            self.assertEqual(self.hold()["state"], "held")
            self.assertEqual(self.result(self.manual("add", "Record during hold"))["id"], 1)
            self.assertIn("preparing", self.result(self.manual("start", "1"), False)["error"])
            self.assertEqual(self.tasks()[0]["state"], "todo")
            self.assertFalse((self.root/"dispatches").exists())
        finally:
            self.end_poll(poll)

    def test_dispatching_and_uncertain_effect_refuse_same_target_but_allow_unrelated_start(self):
        self.result(self.manual("add", "First"))
        poll = self.poll()
        poll.stdin.write("uncertain\n")
        poll.stdin.flush()
        self.line(poll, "scheduler dispatching")
        self.assertIn('target is unresolved', self.result(self.manual("start", "1"), False)["error"])
        self.assertEqual(self.result(self.manual("add", "During dispatch"))["id"], 2)
        self.end_poll(poll)
        claim = next(c for c in self.op('status')['attempts'].values() if c['kind']=='fixture-dispatch')
        self.assertEqual(claim["phase"], "uncertain")
        self.assertIn('target is unresolved', self.result(self.manual("start", "1"), False)["error"])
        self.assertEqual(self.result(self.manual('start','2'))['state'],'running')
        self.assertEqual(self.op('status')['attempts'][claim['token']], claim)
        self.assertEqual((self.root/'dispatches').read_text().splitlines(),['first message'])

    def test_lost_worker_receipt_is_not_retried(self):
        self.result(self.manual("add", "First"))
        (self.root/"lose-receipt").touch()
        self.assertIn("fixture lost receipt", self.result(self.manual("start", "1"), False)["error"])
        claim = next(c for c in self.op('status')['attempts'].values() if c['kind']=='begin')
        self.assertEqual((claim["kind"], claim["phase"]), ("begin", "uncertain"))
        self.assertIn('target is unresolved', self.result(self.manual("start", "1"), False)["error"])
        self.assertEqual(self.result(self.manual("add", "Independent"))["id"], 2)
        self.assertEqual(self.op('status')['attempts'][claim['token']], claim)
        self.assertEqual((self.root/"dispatches").read_text().splitlines(), ["first message"])
        (self.root/'lose-receipt').unlink()
        self.assertEqual(self.result(self.manual('start','2'))['state'],'running')
        self.assertEqual(self.op('status')['attempts'][claim['token']], claim)
        self.assertEqual((self.root/'dispatches').read_text().splitlines(),['first message','first message'])

    def test_same_task_concurrent_start_dispatches_once(self):
        self.result(self.manual("add", "First"))
        first, second = self.manual("start", "1"), self.manual("start", "1")
        results = [p.communicate(timeout=10) for p in (first, second)]
        self.assertEqual(sorted(p.returncode for p in (first, second)), [0, 1], results)
        self.assertEqual((self.root/"dispatches").read_text().splitlines(), ["first message"])
        self.assertIn("already running", next(json.loads(out)["error"] for p, (out, _) in zip((first, second), results) if p.returncode))

    def test_epoch_change_still_fences_actual_dispatch(self):
        self.result(self.manual("add", "First"))
        epoch = self.op("status")["epoch"]
        self.hold()
        self.op("release", operation="prepare-1")
        self.assertIn("predates preparation", self.result(self.manual("start", "1", epoch=epoch), False)["error"])
        self.assertFalse((self.root/"dispatches").exists())
