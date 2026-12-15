import { SH, LAYOUT, LEGACY, ROLLBACK } from "./paths.js";
import { isTaskList } from "./tasklists.js";

// Native Tasks' strict protocol. Keep the tolerant reader in tasklists.js for existing
// consumers until each migrates. Python is already required by herdr-task;
// this reader never runs herdr-task, takes its write lock, or creates a store.
// The terminal success marker is inside a single JSON envelope: truncated
// output cannot be mistaken for a complete (possibly empty) snapshot.
export const SNAPSHOT_SCRIPT = `
import hashlib, json, math, os, stat, sys
root, data, home = sys.argv[1:4]
previous = sys.argv[4] if len(sys.argv) > 4 else ""
store = None

def check_layout():
    # SH is the common path resolver, but a failed marker read must not
    # silently select an empty legacy store. Verify its inputs strictly.
    marker = os.path.join(data, "LAYOUT")
    try:
        with open(marker, encoding="utf8") as f:
            migrated = f.read(1) == "${LAYOUT}"
    except FileNotFoundError:
        if os.path.lexists(marker):
            raise
        migrated = False
    try:
        os.lstat(os.path.join(home, "${LEGACY}", "${ROLLBACK}"))
        migrated = False
    except FileNotFoundError:
        pass
    expected = os.path.join(data, "tasks") if migrated else os.path.join(home, "${LEGACY}", "tasks")
    if os.path.normpath(root) != os.path.normpath(expected):
        raise OSError("Task store location changed")


def identity():
    try:
        s = os.stat(root)
    except FileNotFoundError:
        if os.path.lexists(root):
            raise
        return [os.path.realpath(root), None, None]
    if not stat.S_ISDIR(s.st_mode):
        raise OSError("Not a directory")
    return [os.path.realpath(root), str(s.st_dev), str(s.st_ino)]

def names():
    try:
        with os.scandir(root) as entries:
            return sorted(e.name for e in entries if e.name.endswith(".json"))
    except FileNotFoundError:
        if os.path.lexists(root):
            raise
        return []

def emit(complete, files=None, error=None):
    raw = json.dumps(dict(version=1, store=store, complete=complete, files=files, error=error),
                     allow_nan=False, sort_keys=True, separators=(",", ":"))
    if not complete:
        print(raw)
        return
    # An unchanged receipt binds the exact validated collector output, including
    # its store identity, all names, task bodies, usage and remote pilot data.
    receipt = hashlib.sha256(raw.encode("utf8")).hexdigest()
    if previous == receipt:
        print(json.dumps(dict(version=1, store=store, complete=True, unchanged=receipt)))
    else:
        print(raw[:-1] + ',"receipt":"' + receipt + '"}')

def finite_number(raw):
    value = float(raw)
    if not math.isfinite(value):
        raise ValueError("Invalid JSON number")
    return value

def invalid_constant(raw):
    raise ValueError("Invalid JSON constant")

try:
    check_layout()
    store = identity()
    before = names()
    files = []
    for name in before:
        path = os.path.join(root, name)
        if not stat.S_ISREG(os.stat(path).st_mode):
            raise OSError("Not a regular file")
        with open(path, encoding="utf8") as f:
            value = json.load(f, parse_float=finite_number, parse_constant=invalid_constant)
        # Task, usage and remote pilot records retain their entire content.
        # Other auxiliary files (.news, .seen, .held, etc.) never affect task
        # projection. Keep their NAME so a formerly valid list replaced with
        # a non-list still fails the client's cached-list validation, but do
        # not transfer unrelated bodies or invalidate the exact raw cache.
        # A dot-prefixed, potentially malformed list is not auxiliary.
        if name not in (".task-usage.json", ".autopilot.json") and not (isinstance(value, dict) and ("folder" in value or "tasks" in value)):
            value = None
        files.append([name, value])
    check_layout()
    after = identity()
    if after != store or names() != before:
        store = after
        emit(False, error="Task store changed during the read.")
    else:
        emit(True, files)
except (ValueError, UnicodeError):
    emit(False, error="A task store file contains invalid JSON.")
except OSError:
    emit(False, error="A task store file or directory could not be read.")
`;
export const READ_TASK_SNAPSHOT = SH + 'exec python3 -c "$1" "$SHEP_TASKS" "$SHEP_DATA" "$HOME" "${2-}"';

const object = x => !!x && typeof x === "object" && !Array.isArray(x);
const optionalArray = (x, predicate) => x == null || Array.isArray(x) && x.every(predicate);
const optionalString = x => x == null || typeof x === "string";
const validAgent = a => object(a) && optionalString(a.address) && optionalString(a.log) && optionalString(a.agent);
const taskStates = new Set(["todo", "queued", "scheduled", "running", "ready", "done"]);
const validTask = t => object(t) && Number.isSafeInteger(t.id) && t.id > 0 && typeof t.title === "string" && taskStates.has(t.state)
  && optionalString(t.space) && optionalString(t.feature) && optionalString(t.attention) && optionalString(t.waits) && optionalString(t.held)
  && optionalArray(t.agents, validAgent) && optionalArray(t.reviewers, validAgent)
  && optionalArray(t.after, Number.isSafeInteger) && optionalArray(t.after_ext, object)
  && (t.progress == null || object(t.progress) && optionalString(t.progress.text))
  && (t.retry == null || object(t.retry) && optionalString(t.retry.reason));
const validAutomation = a => object(a) && (typeof a.id === "string" || Number.isSafeInteger(a.id)) && typeof a.title === "string"
  && optionalArray(a.on, x => typeof x === "string");
const validStore = s => Array.isArray(s) && s.length === 3 && typeof s[0] === "string" && s[0].startsWith("/")
  && (s[1] === null && s[2] === null || typeof s[1] === "string" && typeof s[2] === "string");

// The caller can observe a verified store identity even on a read failure
// (the collector was able to stat the new root before reading its contents).
// No raw stderr, file body or paths appear in the error message.
/** @param {((metadata: any) => void) | null} [onInvalid] Diagnostic only; never receives payloads. */
export function taskSnapshot(result, cached = null, onInvalid = null) {
  const failure = (error, store = null) => ({ ok: false, error, store });
  if (result?.code !== 0) return failure(Number.isInteger(result?.code)
    ? `Task list reader exited with code ${result.code}.` : "Task list reader did not finish successfully.");
  const raw = result.stdout;
  if (typeof raw !== "string") return failure("Task list output is missing.");
  if (cached?.ok === true && cached.raw === raw) return cached;
  let envelope;
  try { envelope = JSON.parse(raw); } catch (error) {
    // A native execution interruption is not necessarily malformed JSON.
    // Report the original catch, without parsing again or exposing its body.
    if (typeof onInvalid === "function") try {
      const name = ["SyntaxError", "InternalError", "RangeError", "TypeError", "Error"].includes(error?.name) ? error.name : "other";
      const category = name === "InternalError" && /interrupt/i.test(String(error?.message ?? "")) ? "interrupted" : name === "SyntaxError" ? "syntax" : "other";
      const first = raw.slice(0, 64).trimStart()[0], last = raw.slice(-64).trimEnd().at(-1);
      onInvalid({ code: Number.isInteger(result.code) ? result.code : null, stdoutType: typeof raw, stdoutChars: raw.length,
        startsObject: first === "{", endsObject: last === "}", startsArray: first === "[", endsArray: last === "]",
        errorName: name, parseCategory: category });
    } catch {} // Observation cannot change rejection or cached authority.
    return failure("Task list output is malformed or incomplete.");
  }
  if (envelope?.version !== 1) return failure("Task list source or output is invalid.");
  const store = validStore(envelope.store) ? JSON.stringify(envelope.store) : null;
  const validReceipt = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  // The compact response can only reaffirm the exact already-verified full
  // snapshot for the same store. It cannot introduce a row or rebind an owner.
  if (Object.hasOwn(envelope, "unchanged")) {
    if (store && envelope.complete === true && envelope.error == null && !Object.hasOwn(envelope,"files") &&
      !Object.hasOwn(envelope,"receipt") && validReceipt(envelope.unchanged) && cached?.ok === true &&
      cached.store === store && cached.receipt === envelope.unchanged) return cached;
    return failure("Task list read is incomplete.", store);
  }
  if (Object.hasOwn(envelope,"receipt") && !validReceipt(envelope.receipt)) return failure("Task list source or output is invalid.",store);
  if (envelope.complete !== true || envelope.error != null || !Array.isArray(envelope.files)) return failure(
    ["Task store changed during the read.", "A task store file contains invalid JSON.", "A task store file or directory could not be read."].includes(envelope.error)
      ? envelope.error : "Task list read is incomplete.", store);
  if (!store) return failure("Task list source is invalid.");
  const lists = [], files = new Set(), folders = new Map();
  const known = new Set(cached?.store === store ? cached.lists.map(l => l.slug + ".json") : []);
  let usage = null, pilot = null;
  for (const pair of envelope.files) {
    if (!Array.isArray(pair) || pair.length !== 2) return failure("Task list entry is incomplete.", store);
    const [name, d] = pair;
    if (typeof name !== "string" || !name.endsWith(".json") || name.length <= 5 || /[/\\\\]/.test(name) || files.has(name))
      return failure("Task list file identity is invalid or repeated.", store);
    files.add(name);
    if (name === ".autopilot.json") pilot = d;
    if (name === ".task-usage.json") {
      if (!object(d)) return failure("Task usage data is invalid.", store);
      usage = d;
      continue;
    }
    if (!isTaskList(d)) {
      // Hidden folders can have dot slugs. Do not discard a malformed
      // task-list-shaped object just because its filename starts with a dot.
      if (known.has(name) || object(d) && (Object.hasOwn(d, "folder") || Object.hasOwn(d, "tasks")))
        return failure("A task list has an invalid folder or tasks field.", store);
      continue;
    }
    const slug = name.slice(0, -5);
    if (!d.folder.startsWith("/") || (d.slug != null && d.slug !== slug)
      || !optionalString(d.prefix) || !optionalString(d.name)
      || !d.tasks.every(validTask) || new Set(d.tasks.map(t => t.id)).size !== d.tasks.length
      || !optionalArray(d.automations, validAutomation))
      return failure("A task list has invalid or duplicate records.", store);
    folders.set(d.folder, (folders.get(d.folder) ?? 0) + 1);
    lists.push({ ...d, slug });
  }
  if (envelope.store[1] === null && files.size) return failure("Task store identity changed.", store);
  // A moved repository keeps its original list slug. Another valid list
  // can exist at the same current folder. File/slug + numeric ID is the
  // identity; folder equality is not corruption. Folder-routed mutations
  // must distinguish this case, not discard the entire machine's data.
  for (const list of lists) {
    delete list.folderCollision; // derived, never trusted from a store file
    if (folders.get(list.folder) > 1) list.folderCollision = true;
  }
  lists.sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  // Usage updates drive presentation but are not authority to act on a
  // task. Unrelated sidecar changes are neither content nor authority.
  const authorityKey = JSON.stringify(lists);
  return { ok: true, store, raw, receipt: envelope.receipt ?? null, lists, usage, pilot, authorityKey, contentKey: authorityKey + "\n" + JSON.stringify(usage) };
}
