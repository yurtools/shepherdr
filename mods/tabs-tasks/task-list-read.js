// Task-opening metadata, not the transcript or document editor. The host's
// readTextFile is limited to 1 MiB; exec is limited to 8 MiB. Read one
// regular task-list file in bounded, UTF-8-aligned chunks, on its own machine.
// No temporary files, helper installation, or task-store mutation.
import { exec } from "herdr";
import { SH } from "./core/paths.js";
import { isTaskList } from "./core/tasklists.js";

export const TASK_LIST_LIMIT = 10 * 1024 * 1024;
export const TASK_LIST_CHUNK = 512 * 1024;
export const validTaskSlug = slug => typeof slug === "string" && !!slug &&
  !slug.includes("/") && !slug.includes("\\") && !slug.includes("\0") && slug !== "." && slug !== "..";

export class TaskListReadError extends Error {}

export const READ_TASK_LIST = SH + 'exec python3 -c "$1" "$SHEP_TASKS" "$2" "$3" "$4"';
export const TASK_LIST_SCRIPT = `
import json, os, stat, sys
root, slug, offset, expected = sys.argv[1:]
limit, chunk = ${TASK_LIST_LIMIT}, ${TASK_LIST_CHUNK}
def stamp(s):
    return [str(x) for x in (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)]
def emit(**result):
    print(json.dumps(result, ensure_ascii=False))
try:
    if not slug or slug in (".", "..") or "/" in slug or chr(92) in slug:
        raise ValueError()
    path = os.path.join(root, slug + ".json")
    offset = int(offset)
    # O_NONBLOCK also prevents a raced FIFO from blocking the read.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as f:
        s = os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode):
            raise OSError()
        if s.st_size > limit:
            emit(error="The task list exceeds 10 MiB.")
            sys.exit(0)
        receipt = stamp(s)
        if expected and json.loads(expected) != receipt or not 0 <= offset <= s.st_size:
            raise OSError()
        f.seek(offset)
        # Read at most the admitted range; a changed snapshot is rejected.
        want = min(chunk, s.st_size - offset)
        data = f.read(want)
        if len(data) != want:
            raise OSError()
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError as e:
            if e.reason != "unexpected end of data" or offset + want == s.st_size:
                raise
            data = data[:e.start]
            text = data.decode("utf-8")
        if stamp(os.fstat(f.fileno())) != receipt or stamp(os.stat(path)) != receipt:
            raise OSError()
        emit(stamp=receipt, size=s.st_size, offset=offset, end=offset+len(data), text=text)
except UnicodeError:
    emit(error="The task list is not valid UTF-8.")
except (OSError, ValueError):
    emit(error="The task list could not be read or changed during the read.")
`;

// Count UTF-8 bytes, not JavaScript string units. This also catches a
// truncated or lossy transport reply without requiring a host TextEncoder.
function bytes(text) {
  let n = 0;
  for (const c of text) {
    const cp = c.codePointAt(0);
    n += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
  }
  return n;
}

export async function readTaskList(machine, slug, expectedFolder = null) {
  if (!validTaskSlug(slug)) throw new Error("The task list key is invalid.");
  const fail = reason => { throw new TaskListReadError(reason); };
  const parts = [], started = Date.now();
  let stamp = null, offset = 0, size = null;
  // At most three bytes can be deferred at a UTF-8 boundary.
  for (let i = 0; i <= Math.ceil(TASK_LIST_LIMIT / (TASK_LIST_CHUNK - 3)); i++) {
    if (Date.now() - started > 30000) fail("The task list read timed out.");
    let r, page;
    try {
      r = await exec("sh", ["-c", READ_TASK_LIST, "task-list", TASK_LIST_SCRIPT, slug, String(offset), stamp ? JSON.stringify(stamp) : ""],
        { on: machine ?? undefined, timeout: 10000 });
      if (r.code !== 0 || typeof r.stdout !== "string" || r.stdout.length > TASK_LIST_CHUNK * 6 + 1024) throw new Error();
      page = JSON.parse(r.stdout);
    } catch { fail("The task list could not be read."); }
    if (page?.error) fail(["The task list exceeds 10 MiB.", "The task list is not valid UTF-8.", "The task list could not be read or changed during the read."].includes(page.error)
      ? page.error : "The task list could not be read.");
    if (!page || !Array.isArray(page.stamp) || page.stamp.length !== 5 || page.stamp.some(x => typeof x !== "string") ||
        !Number.isSafeInteger(page.size) || page.size < 0 || page.size > TASK_LIST_LIMIT ||
        page.offset !== offset || !Number.isSafeInteger(page.end) || page.end < offset ||
        page.end > page.size || page.end - offset > TASK_LIST_CHUNK ||
        typeof page.text !== "string" || bytes(page.text) !== page.end - offset ||
        stamp && (JSON.stringify(stamp) !== JSON.stringify(page.stamp) || size !== page.size) ||
        page.end < page.size && page.end - offset < TASK_LIST_CHUNK - 3)
      fail("The task list output is incomplete or changed during the read.");
    stamp = page.stamp; size = page.size; offset = page.end;
    parts.push(page.text);
    if (offset === size) {
      let list;
      try { list = JSON.parse(parts.join("")); } catch { fail("The task list contains invalid JSON."); }
      // Known conflicting source identity is not a read failure. Check
      // it even if a different part of that list contains malformed data.
      if (list?.slug != null && list.slug !== slug) throw new Error("The task list identity is invalid.");
      if (expectedFolder && typeof list?.folder === "string" && list.folder !== expectedFolder)
        throw new Error("The task list no longer matches the requested folder.");
      const validAgent = a => a && typeof a === "object" && !Array.isArray(a) &&
        ["address", "log", "agent", "session"].every(k => a[k] == null || typeof a[k] === "string");
      const validTask = t => t && Number.isSafeInteger(t.id) && t.id > 0 && typeof t.title === "string" &&
        ["todo", "queued", "scheduled", "running", "ready", "done"].includes(t.state) &&
        ["space", "feature"].every(k => t[k] == null || typeof t[k] === "string") &&
        ["agents", "reviewers"].every(k => t[k] == null || Array.isArray(t[k]) && t[k].every(validAgent));
      if (!isTaskList(list) || !list.folder.startsWith("/") || list.prefix != null && typeof list.prefix !== "string" || !list.tasks.every(validTask) ||
          new Set(list.tasks.map(t => t.id)).size !== list.tasks.length)
        fail("The task list contains invalid or duplicate records.");
      return { ...list, slug };
    }
  }
  fail("The task list read did not complete.");
}

// Ref-only links do not carry a slug. Find matching list names on the owning
// machine, then use the same bounded keyed reader. Never infer uniqueness
// from a transport-truncated concatenation of every task list.
const FIND_TASK_LISTS = SH + 'exec python3 -c "$1" "$SHEP_TASKS" "$2"';
const FIND_SCRIPT = `
import json, os, stat, sys
root, folder = sys.argv[1:]
limit = ${TASK_LIST_LIMIT}
matches = []
try:
    with os.scandir(root) as entries:
        for entry in entries:
            if not entry.name.endswith(".json"):
                continue
            with os.fdopen(os.open(entry.path, os.O_RDONLY | os.O_NONBLOCK), "rb") as f:
                s = os.fstat(f.fileno())
                if not stat.S_ISREG(s.st_mode) or s.st_size > limit:
                    raise OSError()
                data = f.read(limit + 1)
                if len(data) > limit or len(data) != s.st_size:
                    raise OSError()
                a = json.loads(data.decode("utf-8"))
                if isinstance(a, dict) and a.get("folder") == folder and isinstance(a.get("tasks"), list):
                    matches.append(entry.name[:-5])
            if len(matches) > 1024:
                raise OSError()
    print(json.dumps(dict(matches=matches)))
except (OSError, ValueError):
    print(json.dumps(dict(error=True)))
`;
export async function taskListsForFolder(machine, folder, matchesTask) {
  const r = await exec("sh", ["-c", FIND_TASK_LISTS, "task-list-find", FIND_SCRIPT, folder], { on: machine ?? undefined, timeout: 15000 });
  let found;
  try { found = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !Array.isArray(found?.matches) || found.matches.length > 1024 ||
      !found.matches.every(validTaskSlug) || new Set(found.matches).size !== found.matches.length)
    throw new Error("The task lists on the requested machine could not be verified.");
  const lists = [];
  for (const slug of found.matches) {
    const list = await readTaskList(machine, slug, folder);
    if (list.folder !== folder) throw new Error("The task list changed during the lookup.");
    lists.push({ folder: list.folder, slug, prefix: list.prefix, tasks: list.tasks.filter(task => matchesTask(list, task)) });
  }
  return lists;
}
