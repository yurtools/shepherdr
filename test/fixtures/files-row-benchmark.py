"""SHEP-128: bounded native eager-description comparison, no live Files init.

Usage: python3 test/fixtures/files-row-benchmark.py BASE_ARCHIVE CHANGED_TREE OUT
BASE_ARCHIVE must be a clean archive of the accepted base. This driver runs only
the inert fixture in herdr-app check (not a normal app window); preserve HOME and
HERDR_APP_HOME for the native runtime. The controller tests run under preload.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import shutil
import statistics
import subprocess
import tempfile

FIXTURE = Path(__file__).with_name("files-row-benchmark-native.js")
COUNTS = (50, 200, 500, 1503, 5000)
SAMPLES = 20
# Cold rows replicate the audit's measurement boundary. Full descriptions
# also include the header, bounded status detail, pager and scroll container.
MODES = ((False, False, False), (False, False, True), (True, False, True),
         (False, True, True), (True, True, True))


def summary(values):
    if not values:
        return None
    return {"n": len(values), "p50": statistics.median(values),
            "p95": sorted(values)[math.ceil(len(values) * .95) - 1], "max": max(values)}


def sample(folder, count, warm, busy, full):
    (folder / "bench-config.js").write_text(
        "export const count=%d, warm=%s, busy=%s, full=%s;\n" %
        (count, str(warm).lower(), str(busy).lower(), str(full).lower()))
    try:
        run = subprocess.run(["herdr-app", "check", str(folder), "--print-spec"],
                             capture_output=True, text=True, timeout=12)
    except subprocess.TimeoutExpired:
        return {"failure": "check timed out"}
    if run.returncode:
        # Do not persist arbitrary logs or paths. Censor the duration.
        diagnostic = run.stdout + run.stderr
        return {"failure": "interrupted" if "interrupt" in diagnostic.lower() else f"check exit {run.returncode}"}
    for line in run.stdout.splitlines():
        if line.strip().startswith('text "FILES_BENCH '):
            return json.loads(json.loads(line.strip()[5:])[len("FILES_BENCH "):])
    return {"failure": "missing timing marker"}


def main(base, changed, out, reuse=None):
    results = []
    previous = {}
    if reuse:
        previous = {(r["count"], r["warm"], r["busy"], r["full"]): r
                    for r in json.loads(reuse.read_text()) if r["version"] == "base"}
    with tempfile.TemporaryDirectory(prefix="shep-files-bench-") as tmp:
        dirs, hashes = {}, {}
        for version, source in (("base", base), ("changed", changed)):
            folder = Path(tmp) / version
            shutil.copytree(source / "mods/workspace-files", folder)
            (folder / "main.js").rename(folder / "files.js")
            shutil.copyfile(FIXTURE, folder / "main.js")
            dirs[version] = folder
            hashes[version] = hashlib.sha256((folder / "files.js").read_bytes()).hexdigest()
        # Interleave versions, bounded sequential runs; stop a failing
        # workload after two censored samples rather than repeatedly hitting
        # the host's interrupt budget.
        for count in COUNTS:
            for warm, busy, full in MODES:
                # If interrupted while validating a candidate, the already
                # completed exact-base observations can be reused; never
                # reuse changed-source measurements for a later candidate.
                saved = previous.get((count, warm, busy, full))
                if saved and saved.get("source_sha256", hashes["base"]) != hashes["base"]:
                    raise ValueError("base source changed")
                samples = {version: [] for version in dirs}
                if saved:
                    samples["base"] = saved["samples"]
                for _ in range(SAMPLES):
                    for version, folder in dirs.items():
                        if version == "base" and saved:
                            continue
                        if sum("failure" in s for s in samples[version]) >= 2:
                            continue
                        samples[version].append(sample(folder, count, warm, busy, full))
                for version, values in samples.items():
                    good = [s for s in values if "failure" not in s]
                    record = {
                        "version": version, "source_sha256": hashes[version], "count": count, "warm": warm, "busy": busy, "full": full,
                        "attempts": len(values), "failures": [s["failure"] for s in values if "failure" in s],
                        "description_ms": summary([s["ms"] for s in good]),
                        "rows": sorted(set(s["rows"] for s in good)),
                        "prep_slice_ms": summary([v for s in good for v in s["prep"]]),
                        "prep_total_ms": summary([sum(s["prep"]) for s in good]),
                        "busy_ms": summary([s["busyMs"] for s in good]), "samples": values,
                    }
                    results.append(record)
                    print(json.dumps({k: v for k, v in record.items() if k != "samples"}), flush=True)
                out.write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("changed", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--reuse-base", type=Path, help="Completed modes of the same exact base and fixture")
    args = parser.parse_args()
    main(args.base.resolve(), args.changed.resolve(), args.out.resolve(), args.reuse_base)
