"""Scratch-only CLI/tick processes for the durable admission handoff tests."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import home_guard  # noqa: F401, before any helper imports
import os
import subprocess
import time

root = Path(sys.argv[1])
os.environ.update(HOME=str(root), HERDR_TASK_STORE=str(root/"tasks"),
                  HERDR_TASK_SETTINGS=str(root/"settings.json"))
assert not root.samefile(home_guard.REAL)
sys.path.insert(0, str(Path(__file__).resolve().parents[2]/"mods/tasks/bin"))
from herdr_task import admission as A, automations, cli, commands, launch, queues, tick, base

# The actual add/start parser, store, queue rules, begin and launch are used.
# No provider/core calls: retain the real durable dispatching/receipt edge.
def fake_run(argv, **kwargs):
    assert argv[:2] == ["hc", "run"], argv[:2]
    assert A.status()["claim"]["phase"] == "dispatching"
    assert argv[-1] == "fixture first message"
    with (root/"dispatches").open("a") as f:
        f.write("first message\n")
    if (root/"lose-receipt").exists():
        return subprocess.CompletedProcess(argv, 1, "", "fixture lost receipt")
    return subprocess.CompletedProcess(argv, 0, '{"address":"t9"}', "")

for mod, name, value in (
    (commands, "caller_space", lambda: None),
    (commands, "default_space", lambda: "sp1"),
    (commands, "parent_for", lambda p, s: None),
    (commands, "worker_argv", lambda *a: ["claude"]),
    (commands, "live_agents", lambda *a: []),
    (commands, "ensure_scheduler", lambda **kw: {}),
    (commands, "brief", lambda *a: "fixture first message"),
    (queues, "live_agents", lambda *a: []),
    (queues, "machine_hold", lambda: None),
    (launch, "worker_command", lambda argv, *a: argv),
    (launch, "hc_json", lambda *a: None),
    (launch, "agent_process_command", lambda cmd, *a: ["hc","run",*cmd]),
    (launch, "track", lambda *a: None),
    (launch, "run", fake_run),
):
    # Process-local substitutes; base's real environment guard remains intact.
    setattr(mod, name, value)

if sys.argv[2] in ("merge", "accept"):
    # Exercise the real parser and decorated completion entry point. Stop at
    # its first store read: this proves admission ordering without merging,
    # accepting, contacting GitHub, or retiring any actual worker.
    def completion_store(args):
        claim = A.status()["claim"]
        assert claim and claim["kind"] == "task-" + sys.argv[1]
        with (root/"completion-reads").open("a") as f:
            f.write(sys.argv[1] + "\n")
        raise base.Fail("fixture completion reached task validation")
    commands.open_store = completion_store

if sys.argv[2] in ("add", "start", "merge", "accept"):
    if (root/"short-wait").exists():
        A.HANDOFF_WAIT = 0.25
    if (root/"pause-waiter").exists():
        sleep = time.sleep
        paused = False
        def pause(seconds):
            global paused
            if seconds == 0.1 and not paused:
                paused = True
                print("waiter between attempts", flush=True)
                sys.stdin.readline()
            else:
                sleep(seconds)
        A.time.sleep = pause

# A real cmd_tick or admitted_pass with inert external observations. The
# synthetic delayed discovery represents the expensive read/maintenance
# portion, before any launch or task mutation. Test orchestrates its end.
def discovery(*args, **kwargs):
    claim = A.status()["claim"]
    if kwargs.get("capture_only"):
        return
    assert claim and claim["phase"] == "admitted"
    print("scheduler admitted", flush=True)
    directive = sys.stdin.readline().strip()
    if directive == "crash":
        os._exit(29)
    if directive in ("dispatch", "uncertain"):
        A.dispatching()
        print("scheduler dispatching", flush=True)
        sys.stdin.readline()
        if directive == "dispatch":
            A.received()
        else:
            A.uncertain()

if sys.argv[2] in ("tick", "scheduler-pass"):
    def inert(*a, **kw):
        pass
    for mod, names in ((tick, ("retry_pass","archive_pass","news_pass","end_done_pass",
                                "memory_guard","lost_logs_pass","browser_pass")),
                       (automations, ("archive_pass","news_pass","end_done_pass","memory_guard",
                                      "lost_logs_pass","backup_pass","cli_check_pass","machines_pass"))):
        for name in names:
            setattr(mod, name, inert)
    # No pending work in the synthetic scheduler poll. The real pass's
    # discovery surfaces remain inside the same durable owner claim.
    tick.store_files = lambda *a: []
    automations.store_files = lambda *a: []
    tick.revive_pass = discovery
    automations.retry_pass = discovery
    automations.feeds_for = lambda *a: {}
    from herdr_task import autopilot, home
    autopilot.autopilot_pass = home.home_pass = inert
    if sys.argv[2] == "scheduler-pass":
        os.makedirs(base.STORE, exist_ok=True)
        automations.admitted_pass({"started": [], "done": [], "attention": [], "fired": []})
        sys.exit(0)
sys.argv = [sys.argv[0], *sys.argv[2:]]
sys.exit(cli.main())
