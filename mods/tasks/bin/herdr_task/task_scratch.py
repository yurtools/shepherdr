"""Private scratch for ordinary task launches and their reviewers.

The task record owns the directory identity for its whole lifetime. Cleanup
uses that identity, never a search for matching names under a configured root.
"""

import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

from .base import Fail, hc_json, now
from .settings import settings_for


RETRY_MS = 5 * 60_000
ENV_NAMES = ("TMPDIR", "TEMP", "TMP")


def prefix(task):
    return f"shepherdr-task-{int(task['id'])}-"


def root_for(s, space):
    configured = settings_for(s, space)["storage"]["temp_folder"]
    if not isinstance(configured, str) or re.search(r"[\x00-\x1f\x7f]", configured):
        raise Fail("Set Temporary folder to an absolute path or a path beginning with ~/ in Storage settings.")
    configured = configured.strip()
    if configured and not configured.startswith(("/", "~/")):
        raise Fail("Set Temporary folder to an absolute path or a path beginning with ~/ in Storage settings.")
    return Path(os.path.expanduser(configured) if configured else tempfile.gettempdir()).resolve()


def private_dir(info):
    return (stat.S_ISDIR(info.st_mode)
            and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700)


def verified_path(task):
    """Return the recorded path if its location and directory identity agree.

    A missing directory is returned to let cleanup settle an already removed
    receipt. Callers that need it to exist must check that separately.
    """
    record = task.get("scratch")
    if not isinstance(record, dict) or not isinstance(record.get("path"), str):
        return None
    path = Path(record["path"])
    if not path.is_absolute() or not re.fullmatch(re.escape(prefix(task)) + r"[a-z0-9_]{8}", path.name):
        return None
    if path.resolve() != path:
        return None
    try:
        current = path.lstat()
    except FileNotFoundError:
        return path
    if private_dir(current) and [current.st_dev, current.st_ino] == record.get("identity"):
        return path
    return None


def prepare(s, task, space):
    if "scratch" in task:
        path = verified_path(task)
        if path is None or not path.is_dir():
            raise Fail("This task's saved temporary folder is missing or changed.")
        return path

    folder = s.loc["folder"]
    project = re.sub(r"[^a-zA-Z0-9_.-]+", "-", Path(folder).name).strip(".-")[:80] or "project"
    try:
        root = root_for(s, space)
        parent = root / project
        parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = parent.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o022 or parent.resolve() != parent):
            raise Fail("The temporary project folder must be owned by this user and protected from other writers.")
        path = Path(tempfile.mkdtemp(prefix=prefix(task), dir=parent))
        stamp = path.lstat()
    except (OSError, RuntimeError) as error:
        raise Fail(f"Could not create temporary task folder: {error}") from error

    task["scratch"] = {"path": str(path), "identity": [stamp.st_dev, stamp.st_ino]}
    s.dirty = True
    if hasattr(s, "save"):
        # Persist ownership before the core can launch a process using it.
        s.save(durable=True)
    return path


def existing(task):
    """Older tasks may have no scratch receipt, including at review/restart."""
    if "scratch" not in task:
        return None
    path = verified_path(task)
    if path is None or not path.is_dir():
        raise Fail("This task's saved temporary folder is missing or changed.")
    return path


def command(argv, path):
    if path is None:
        return argv
    return ["env", *(f"{name}={path}" for name in ENV_NAMES), *argv]


def review_dir(path):
    if path is None:
        return None
    try:
        return Path(tempfile.mkdtemp(prefix="review-", dir=path))
    except OSError as error:
        raise Fail(f"Could not create temporary review folder: {error}") from error


def due(task):
    record = task.get("scratch")
    return (task.get("state") == "done" and isinstance(record, dict)
            and now() >= record.get("check_after", 0))


def below(path, root):
    return path == str(root) or path.startswith(str(root) + os.sep)


def linux_in_use(path):
    """Check detached helpers as well as processes known to herdr-core."""
    absolute = os.fsencode(path)
    match = re.compile(re.escape(absolute) + rb"(?=$|[/\s\x00'\":,})])")

    def link_uses(location):
        try:
            value = os.fsencode(os.readlink(location))
            return value == absolute or value.startswith((absolute + b"/", absolute + b" (deleted)"))
        except OSError:
            return False

    deadline = time.monotonic() + 3
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal():
            continue
        if time.monotonic() > deadline:
            return True
        try:
            if proc.stat().st_uid != os.getuid():
                continue
        except (FileNotFoundError, ProcessLookupError):
            continue
        if any(link_uses(proc / name) for name in ("cwd", "exe", "root")):
            return True
        for name in ("cmdline", "environ", "maps"):
            try:
                with (proc / name).open("rb") as stream:
                    if any(match.search(line) for line in stream):
                        return True
            except (FileNotFoundError, PermissionError, ProcessLookupError):
                pass
        try:
            if any(link_uses(fd) for fd in (proc / "fd").iterdir()):
                return True
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            pass

    for row in Path("/proc/self/mountinfo").read_text().splitlines():
        mountpoint = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), row.split()[4])
        if below(mountpoint, path):
            return True
    return False


def mac_in_use(path):
    result = subprocess.run(["lsof", "-nP", "-u", str(os.getuid()), "-Fn"],
                            capture_output=True, text=True, timeout=5)
    if result.returncode != 0:
        return True
    for line in result.stdout.splitlines():
        if line.startswith("n") and below(line[1:], path):
            return True
    processes = subprocess.run(["ps", "eww", "-U", str(os.getuid()), "-o", "command="],
                               capture_output=True, text=True, timeout=5)
    mounts = subprocess.run(["mount"], capture_output=True, text=True, timeout=5)
    return (processes.returncode != 0 or re.search(re.escape(str(path)) + r"(?=$|[/\s])", processes.stdout)
            or mounts.returncode != 0 or any(below(row.partition(" on ")[2].rsplit(" (", 1)[0], path)
                                               for row in mounts.stdout.splitlines()))


def in_use(path):
    if sys.platform.startswith("linux"):
        return linux_in_use(path)
    if sys.platform == "darwin":
        return mac_in_use(path)
    return True


def clean_done(s, task, report):
    if not due(task):
        return
    record = task["scratch"]
    try:
        path = verified_path(task)
        if path is None:
            return
        if path.exists():
            if not shutil.rmtree.avoids_symlink_attacks:
                return
            terms = hc_json("ls", "--label", f"herdr.task={s.key(task)}")
            if (not isinstance(terms, dict) or not isinstance(terms.get("terminals"), list)
                    or any(row.get("state") != "finished" for row in terms["terminals"])
                    or in_use(path) or verified_path(task) != path):
                return
            shutil.rmtree(path)
        task.pop("scratch")
        s.dirty = True
        report.setdefault("scratch_removed", []).append(s.ref(task))
    except (OSError, RuntimeError, subprocess.SubprocessError):
        return
    finally:
        if "scratch" in task:
            record["check_after"] = now() + RETRY_MS
            s.dirty = True
