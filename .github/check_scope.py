"""Select lightweight CI only for known documentation and agent-prompt changes."""

import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess


DOCUMENTS = {"README.md", "CONTRIBUTING.md", "CHANGELOG.md", "RECIPE.md", "LICENSE"}


def classify(paths):
    if not paths:
        return "full"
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
            return "full"
    return scope


def select(root, event_name, event):
    # A manual dispatch is the explicit way to request complete verification.
    if event_name == "workflow_dispatch":
        return "full", "", "manual full verification"
    if event_name == "pull_request":
        base = event.get("pull_request", {}).get("base", {}).get("sha")
    elif event_name == "push":
        base = event.get("before")
    else:
        return "full", "", "unknown event"
    if not isinstance(base, str) or not re.fullmatch(r"[0-9a-f]{40}", base) or base == "0" * 40:
        return "full", "", "no usable comparison commit"
    try:
        # Include both sides of renames, so moving runtime code into docs cannot skip its checks.
        diff = subprocess.run(
            ["git", "diff", "--name-only", "-z", "--no-renames", base, "HEAD", "--"],
            cwd=root, check=True, capture_output=True)
    except (OSError, subprocess.CalledProcessError):
        return "full", "", "comparison unavailable"
    paths = [os.fsdecode(name) for name in diff.stdout.split(b"\0") if name]
    return classify(paths), base, f"{len(paths)} changed paths"


def main():
    try:
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        if not isinstance(event, dict):
            raise ValueError("event is not an object")
        scope, base, reason = select(Path.cwd(), os.environ.get("GITHUB_EVENT_NAME", ""), event)
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        scope, base, reason = "full", "", "event unavailable"
    print(f"CI scope: {scope} ({reason})")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.write(f"scope={scope}\nbase={base}\n")


if __name__ == "__main__":
    main()
