"""Sequential inert native description benchmark (no live Tasks.init).
Usage: python3 test/fixtures/tasks-render-benchmark.py TREE OUT [--samples 5]
TREE is an accepted git archive or the candidate tree. HOME is unchanged.
"""
import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

HERE = Path(__file__).parent

def benchmark(tree, out, samples, only=None, diagnostics=False):
    results = []
    with tempfile.TemporaryDirectory(prefix="shep-tasks-render-") as tmp:
        mod = Path(tmp) / "tasks"
        shutil.copytree(tree / "mods/tasks", mod)
        (mod / "main.js").rename(mod / "tasks.js")
        # Replace only scratch module imports, not production source.
        for p in mod.rglob("*.js"):
            rel = "../" * (len(p.relative_to(mod).parts) - 1) or "./"
            p.write_text(re.sub(r'from (["\'])herdr\1', f'from "{rel}fixture-host.js"', p.read_text()))
        shutil.copyfile(HERE / "task-pane-inert-herdr.js", mod / "inert-herdr.js")
        shutil.copyfile(HERE / "tasks-render-host.js", mod / "fixture-host.js")
        shutil.copyfile(HERE / "tasks-render-native.js", mod / "main.js")
        for count, mode, long in [(30,"you",False),(120,"you",False),(500,"you",False),(500,"space",False),
                                  (2000,"archive",False),(5000,"archive",False),(5000,"archive-search",False),(5000,"archive-search-ready",False),(500,"search",False),
                                  (30,"you",True),(120,"you",True),(30,"blocked",True),(30,"blocked-ready",True),(120,"tail-search",True)]:
            if only and mode not in only: continue
            (mod / "bench-config.js").write_text(
                f"export const count={count}, mode={json.dumps(mode)}, long={str(long).lower()};\n")
            trials = []
            for _ in range(samples):
                try:
                    run = subprocess.run(["herdr-app", "check", str(mod), "--print-spec"],
                                         capture_output=True, text=True, timeout=15)
                    line = next((l.strip()[5:] for l in run.stdout.splitlines()
                                 if l.strip().startswith('text "TASKS_BENCH ')), None)
                    if run.returncode == 0 and line:
                        trials.append(json.loads(json.loads(line)[len("TASKS_BENCH "):]))
                    else:
                        failure = "interrupted" if "interrupt" in (run.stdout + run.stderr).lower() else f"check exit {run.returncode}"
                        trials.append({"failure": failure})
                        if diagnostics or failure != "interrupted":
                            print((run.stderr + run.stdout)[:1000], flush=True)
                except subprocess.TimeoutExpired:
                    trials.append({"failure": "timed out"})
                if sum("failure" in t for t in trials) >= 2: break
            record = dict(count=count, mode=mode, long=long, trials=trials)
            results.append(record)
            print(json.dumps(record), flush=True)
            out.write_text(json.dumps(results, indent=2) + "\n")

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("tree", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--samples", type=int, default=5)
    p.add_argument("--only", nargs="+")
    p.add_argument("--diagnostics", action="store_true")
    a = p.parse_args()
    benchmark(a.tree, a.out, a.samples, a.only, a.diagnostics)
