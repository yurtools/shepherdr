"""SHEP-134: bounded, sequential native recipe/index description benchmark.

Usage: python3 test/fixtures/artifact-row-benchmark.py SOURCE OUTPUT.json
SOURCE is an accepted archive or candidate tree. Only fictional, validated
records and the exact render/row/table builders are used. This is an inert
native check, not a second normal app window, live mod init or layout/paint
timing. Keep HOME and HERDR_APP_HOME unchanged. Two failed samples stop a
condition; no duration is assigned to a failed check.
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

FIXTURE = Path(__file__).with_name("artifact-row-benchmark-native.js")
COUNTS = (20, 100, 250, 1000)
SOURCES = ("mods/artifacts/main.js", "mods/artifacts/recipe-view.js", "core/recipe.js")
CONDITIONS = (("table", ""), ("index", ""), ("index", "fixture report"), ("index", "FIX-999"))


def prepare(source, folder):
    shutil.copytree(source / "mods/artifacts", folder)
    (folder / "main.js").rename(folder / "artifacts.js")
    shutil.copyfile(FIXTURE, folder / "main.js")
    shutil.copyfile(source / "core/recipe.js", folder / "recipe.js")
    index = folder / "artifacts.js"
    index.write_text(index.read_text().replace('from "herdr";', 'from "./fixture-host.js";'))
    (folder / "fixture-host.js").write_text("""
export { theme } from "herdr";
const trip = () => { throw Error("unexpected fixture host call"); };
export const home = () => "/fixture", props = () => null,
  spaces = () => [{id:"fixture",active:true,folder:"/fixture/repo",tabs:[]}],
  panes = () => [], agents = () => [{address:"fixture",program:{name:"Fixture Agent"}}],
  shared = () => null, setShared = trip, closeOverlay = trip, readTextFile = trip, watchFolder = trip;
""")
    # No import-time discovery, actual reads, replies, mod navigation or
    # writes. Only the exact render/controller code and native builders run.
    stubs = {
        "dirs.js": 'export const dirs = () => { throw Error("unexpected dirs"); };',
        "usage.js": 'export const note = () => { throw Error("unexpected note"); };',
        "sidebar.js": 'export const showInSidebar = () => { throw Error("unexpected sidebar"); }; export const backToList = showInSidebar;',
        "artview.js": 'export const artifactCli = () => { throw Error("unexpected CLI"); }; export const showViewer = artifactCli, openViewer = artifactCli;',
        "detail-read.js": 'export const readDetail = () => { throw Error("unexpected read"); }; export const observeDetail = readDetail, sameValue = readDetail;',
        "recipe-data.js": 'export default {recipe:1,blocks:[]};',
        "artifact.js": 'export const asset = x => x; export const reply = () => { throw Error("unexpected reply"); };',
    }
    for name, source_text in stubs.items():
        (folder / name).write_text(source_text)


def summary(values):
    if not values:
        return None
    return {"n": len(values), "p50": statistics.median(values),
            "p95": sorted(values)[math.ceil(len(values) * .95) - 1], "max": max(values)}


def sample(folder, kind, count, busy, query):
    (folder / "bench-config.js").write_text(
        f"export const kind={json.dumps(kind)}, count={count}, busy={str(busy).lower()}, query={json.dumps(query)};\n")
    try:
        run = subprocess.run(["herdr-app", "check", str(folder), "--print-spec"],
                             capture_output=True, text=True, timeout=12)
    except subprocess.TimeoutExpired:
        return {"failure": "timeout"}
    if run.returncode:
        return {"failure": "interrupted" if "interrupt" in (run.stdout + run.stderr).lower() else f"check exit {run.returncode}"}
    for line in run.stdout.splitlines():
        if line.strip().startswith('text "ART_BENCH '):
            got = json.loads(json.loads(line.strip()[5:])[len("ART_BENCH "):])
            if kind == "table":
                cells = run.stdout.count('text "Cell-')
                if cells % 8:
                    return {"failure": "incomplete row"}
                got["built"] = cells // 8
            return got
    return {"failure": "missing timing marker"}


def main(source, out, samples, only):
    results = []
    hashes = {name: hashlib.sha256((source / name).read_bytes()).hexdigest() for name in SOURCES}
    with tempfile.TemporaryDirectory(prefix="shep134-native-") as tmp:
        folder = Path(tmp) / "fixture"
        prepare(source, folder)
        for kind, query in CONDITIONS:
            if only and kind != only:
                continue
            for count in COUNTS:
                for busy in (False, True):
                    values = []
                    for _ in range(samples):
                        values.append(sample(folder, kind, count, busy, query))
                        if sum("failure" in s for s in values) >= 2:
                            break
                    good = [s for s in values if "failure" not in s]
                    record = {
                        "source_sha256": hashes, "count": count, "kind": kind, "query": query, "busy": busy,
                        "attempts": len(values), "failures": [s["failure"] for s in values if "failure" in s],
                        "ms": summary([s["ms"] for s in good]), "built": sorted(set(s["built"] for s in good)),
                        "busyMs": summary([s["busyMs"] for s in good]), "samples": values,
                    }
                    results.append(record)
                    print(json.dumps({k: v for k, v in record.items() if k not in ("samples", "source_sha256")}), flush=True)
                    out.write_text(json.dumps(results, indent=2) + "\n")
                    if not good and any(s.get("failure") != "interrupted" for s in values):
                        raise SystemExit("Native checker or fixture failed, not a timing sample.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--only", choices=("table", "index"))
    args = parser.parse_args()
    main(args.source.resolve(), args.out.resolve(), args.samples, args.only)
