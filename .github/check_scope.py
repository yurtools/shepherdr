"""Select change scope independently of the explicitly chosen verification level."""

import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess


DOCUMENTS = {"README.md", "CONTRIBUTING.md", "CHANGELOG.md", "RECIPE.md", "LICENSE"}


def classify(paths):
    if not paths:
        return "code"
    scope = "docs"
    for name in paths:
        path = PurePosixPath(name)
        if path.name in {"AGENTS.md", "CLAUDE.md"} or (
                len(path.parts) == 2 and path.parts[0] == "templates" and path.suffix == ".md"):
            scope = "prompts"
        elif name in DOCUMENTS or (
                len(path.parts) > 1 and path.parts[0] == "docs" and path.suffix == ".md"):
            continue
        else:
            return "code"
    return scope


def select(root, event_name, event):
    if event_name == "workflow_dispatch":
        ref = event.get("inputs", {}).get("base", "main")
        if not isinstance(ref, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]*", ref):
            return "code", "", "invalid comparison branch"
        try:
            base = subprocess.check_output(["git", "rev-parse", "--verify", f"refs/remotes/origin/{ref}^{{commit}}"],
                                           cwd=root, text=True, stderr=subprocess.PIPE).strip()
        except (OSError, subprocess.CalledProcessError):
            return "code", "", "comparison branch unavailable"
    elif event_name == "pull_request":
        base = event.get("pull_request", {}).get("base", {}).get("sha")
    elif event_name == "push":
        base = event.get("before")
    else:
        return "code", "", "unknown event; no automatic full-suite fallback"
    if not isinstance(base, str) or not re.fullmatch(r"[0-9a-f]{40}", base) or base == "0" * 40:
        return "code", "", "no usable comparison commit"
    try:
        # Include both sides of renames, so moving runtime code into docs cannot skip its checks.
        if event_name in {"pull_request", "workflow_dispatch"}:
            base = subprocess.check_output(["git", "merge-base", base, "HEAD"], cwd=root, text=True,
                                           stderr=subprocess.PIPE).strip()
        diff = subprocess.run(
            ["git", "diff", "--name-only", "-z", "--no-renames", base, "HEAD", "--"],
            cwd=root, check=True, capture_output=True)
    except (OSError, subprocess.CalledProcessError):
        return "code", "", "comparison unavailable; no automatic full-suite fallback"
    paths = [os.fsdecode(name) for name in diff.stdout.split(b"\0") if name]
    return classify(paths), base, f"{len(paths)} changed paths"


def main():
    try:
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        if not isinstance(event, dict):
            raise ValueError("event is not an object")
        scope, base, reason = select(Path.cwd(), os.environ.get("GITHUB_EVENT_NAME", ""), event)
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        event = {}
        scope, base, reason = "code", "", "event unavailable"
    level = event.get("inputs", {}).get("verification", "targeted") if os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch" else "targeted"
    if level not in {"targeted", "full-unit", "extended"}:
        raise ValueError("Unknown verification level")
    print(f"CI scope: {scope}; verification: {level} ({reason})")
    if not base:
        raise SystemExit("A valid comparison base is required; no automatic full-suite fallback")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.write(f"scope={scope}\nbase={base}\nlevel={level}\n")


if __name__ == "__main__":
    main()
