"""Build changed components and run identifiable related tests; never infer a full-suite request."""
import argparse
import json
import os
from pathlib import Path
import subprocess


def plan(root, paths):
    python_tests = set()
    bun_tests = set()
    checks = []
    build = False
    for name in paths:
        path = root / name
        if name.split("/")[0] in {"service", "core", "web", "lib"} and path.suffix in {".js", ".ts", ".tsx"}:
            build = True
        if name.startswith("templates/") and path.suffix == ".md":
            python_tests.update({"test_herdr_task.HerdrTask.test_compiles", "test_herdr_task.ReviewAsAHelperAgent"})
        if not path.is_file():
            continue
        with path.open("rb") as source:
            prefix = source.read(100)
        if path.suffix == ".py":
            checks.append(("python", name))
            sibling = root / "test" / ("test_" + path.stem.removeprefix("test_") + ".py")
            if sibling.is_file():
                python_tests.add(sibling.stem)
            if name.startswith("mods/tasks/bin/herdr_task/"):
                python_tests.update({"test_herdr_task.HerdrTask.test_compiles", "test_herdr_task.ReviewAsAHelperAgent"})
            if name in {".github/check_scope.py", ".github/targeted_checks.py"}:
                python_tests.add("test_ci_scope")
        elif path.suffix in {".js", ".mjs"}:
            checks.append(("javascript", name))
        elif path.suffix == ".json":
            checks.append(("json", name))
        elif path.suffix in {".sh", ".bash"} or prefix.startswith((b"#!/bin/bash", b"#!/usr/bin/env bash")):
            checks.append(("shell", name))
        if path.suffix in {".js", ".ts", ".tsx"} and name.split("/")[0] in {"service", "core", "web", "lib"}:
            build = True
            for test in [path, path.with_name(path.stem + ".test" + path.suffix)]:
                if test.is_file() and ".test." in test.name:
                    bun_tests.add(str(test.relative_to(root)))
        if name in {"package.json", "bun.lock", "bun.lockb", "tsconfig.json"}:
            build = True
    return checks, sorted(python_tests), sorted(bun_tests), build


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    args = parser.parse_args()
    root = Path.cwd()
    if not args.base:
        raise SystemExit("No comparison commit. Supply a valid base; full verification is never selected implicitly.")
    changed = subprocess.check_output(["git", "diff", "--name-only", "-z", "--no-renames", args.base, "HEAD", "--"])
    paths = [os.fsdecode(p) for p in changed.split(b"\0") if p]
    checks, python_tests, bun_tests, build = plan(root, paths)

    def run(argv, **kw):
        print("RUN " + " ".join(argv), flush=True)
        subprocess.run(argv, check=True, **kw)

    for kind, name in checks:
        path = root / name
        if kind == "python":
            compile(path.read_bytes(), name, "exec")
        elif kind == "javascript":
            run(["node", "--input-type=module", "--check"], input=path.read_bytes())
        elif kind == "json":
            json.loads(path.read_text())
        elif kind == "shell":
            run(["bash", "-n", name])
    if python_tests:
        run(["python3", "-m", "unittest", "-v", *python_tests], env={**os.environ, "PYTHONPATH": "test"})
    if build or bun_tests:
        run(["bun", "install", "--frozen-lockfile"])
        run(["bun", "web/build-plugins.ts"])
        if build:
            run(["bunx", "tsc", "--noEmit", "-p", "."])
            run(["bun", "run", "build"])
        if bun_tests:
            run(["bun", "test", *bun_tests])
    summary = ("Targeted checks only. Changed files: %d; syntax/data checks: %d; Python selectors: %s; Bun files: %s; "
               "web/service build: %s. Other behavior needs the worker's recorded evidence; full suites were not run.\n" %
               (len(paths), len(checks), python_tests, bun_tests, build))
    print(summary)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
            out.write(summary)


if __name__ == "__main__":
    main()
