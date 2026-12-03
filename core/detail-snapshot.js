// Native task detail and artifact index collector. Unlike the artifact helper's
// tolerant list/--on path, this reads only the selected source, without locks,
// provisioning helpers or mutating any store. The task parser is the accepted
// taskSnapshot protocol; artifact records have their own strict schema.
import { SH, LAYOUT, LEGACY, ROLLBACK } from "./paths.js";

export const READ_DETAIL = SH + 'exec python3 -c "$1" "$SHEP_TASKS" "$SHEP_ARTIFACTS" "$SHEP_DATA" "$HOME" "$2" "$3" "$4"';
export const DETAIL_SCRIPT = `
import hashlib, json, os, re, stat, subprocess, sys
tasks, artifacts, data, home, mode, arg, extra = sys.argv[1:]
kind = "tasks" if mode == "task" else "artifacts"
root = tasks if kind == "tasks" else artifacts
store, folder, said = None, None, None
selected = {}

def layout_check():
    try:
        with open(os.path.join(data, "LAYOUT"), encoding="utf8") as f:
            migrated = f.read(1) == "${LAYOUT}"
    except FileNotFoundError:
        if os.path.lexists(os.path.join(data, "LAYOUT")):
            raise
        migrated = False
    try:
        os.lstat(os.path.join(home, "${LEGACY}", "${ROLLBACK}"))
        migrated = False
    except FileNotFoundError:
        pass
    expected = os.path.join(data, kind) if migrated else os.path.join(home, "${LEGACY}", kind)
    if os.path.normpath(root) != os.path.normpath(expected):
        raise OSError("Store location changed")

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

def present(name):
    try:
        s = os.stat(os.path.join(root, name))
    except FileNotFoundError:
        if os.path.lexists(os.path.join(root, name)):
            raise
        return False
    if not stat.S_ISREG(s.st_mode):
        raise OSError("Not a file")
    return True

def read(name):
    with open(os.path.join(root, name), encoding="utf8") as f:
        return json.load(f)

def canonical(path):
    path = os.path.realpath(os.path.expanduser(path or "~"))
    try:
        if not stat.S_ISDIR(os.stat(path).st_mode):
            raise OSError("Not a folder")
    except FileNotFoundError:
        # Preserve the sidebar's fallback for a genuinely deleted folder,
        # not for permission errors or an unavailable mount/read.
        path = home
        if not stat.S_ISDIR(os.stat(path).st_mode):
            raise OSError("Not a folder")
    r = subprocess.run(["git", "--no-optional-locks", "-C", path, "rev-parse",
                        "--path-format=absolute", "--git-common-dir", "--show-toplevel"],
                       capture_output=True, text=True)
    if r.returncode:
        if "not a git repository" not in r.stderr:
            raise OSError("Folder lookup failed")
        return path
    common, top = r.stdout.splitlines()
    return common[:-5] if common.endswith("/.git") else top

def names():
    if mode == "task":
        if not arg or arg in (".", "..") or "/" in arg or chr(92) in arg:
            raise ValueError("Invalid task key")
        return [n for n in (arg + ".json", ".task-usage.json") if present(n)]
    if mode == "all":
        try:
            with os.scandir(root) as entries:
                return sorted(e.name for e in entries if e.name.endswith(".json"))
        except FileNotFoundError:
            if os.path.lexists(root):
                raise
            return []
    rel = os.path.relpath(folder, home) if folder == home or folder.startswith(home + "/") else folder
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", "home" if rel == "." else rel.strip("/")).strip("-") or "root"
    name = slug + ".json"
    if present(name):
        info = read(name)
        # A slug collision has a second key. Broken metadata isn't evidence
        # of a collision (and must not become a false empty list).
        if not isinstance(info, dict) or not isinstance(info.get("folder"), str) or not isinstance(info.get("artifacts"), list):
            raise ValueError("Invalid artifact index")
        if info["folder"] == folder:
            selected[name] = info
        else:
            name = slug + "-" + hashlib.sha1(folder.encode()).hexdigest()[:6] + ".json"
    return [name] if present(name) else []

def emit(complete, files=None, error=None):
    print(json.dumps(dict(version=1, store=store, folder=folder, complete=complete,
                          files=files, error=error, said=said), allow_nan=False, sort_keys=True))

try:
    layout_check()
    store = identity()
    if mode == "folder":
        folder = canonical(arg)
    elif mode == "task-artifacts":
        # This is the already recorded canonical list folder, not the
        # selected terminal's cwd. A removed worktree doesn't change it.
        if not os.path.isabs(arg):
            raise ValueError("Invalid task folder")
        folder = arg
    elif mode not in ("all", "task"):
        raise ValueError("Invalid read")
    before = names()
    files = []
    for name in before:
        if not present(name):
            raise OSError("Index changed")
        files.append([name, selected[name] if name in selected else read(name)])
    if mode == "task-artifacts":
        from subprocess import run
        logs, pattern = json.loads(extra)
        if not isinstance(logs, list) or any(not isinstance(x, str) or not os.path.isabs(x) for x in logs):
            raise ValueError("Invalid task logs")
        said = ""
        if logs:
            r = run(["grep", "-ohE", pattern, "--", *logs], capture_output=True, text=True)
            if r.returncode not in (0, 1) or r.returncode == 1 and r.stdout or r.stderr:
                raise OSError("Task log read failed")
            said = r.stdout
    layout_check()
    after = identity()
    after_names = names()
    after_folder = canonical(arg) if mode == "folder" else folder
    if after != store or after_names != before or after_folder != folder:
        store, folder = after, after_folder
        emit(False, error="Source changed during the read.")
    else:
        emit(True, files)
except (ValueError, UnicodeError, TypeError):
    emit(False, error="An index contains invalid data.")
except OSError:
    emit(False, error="An index or folder could not be read.")
`;

export const object = x => !!x && typeof x === "object" && !Array.isArray(x);
const optionalString = x => x == null || typeof x === "string";
const optionalNumber = x => x == null || Number.isFinite(x);
const positiveInt = x => Number.isSafeInteger(x) && x > 0;
export const validStore = s => Array.isArray(s) && s.length === 3 && typeof s[0] === "string" && s[0].startsWith("/")
  && (s[1] === null && s[2] === null || typeof s[1] === "string" && typeof s[2] === "string");

export function detailEnvelope(result) {
  const fail = (error, source = null) => ({ ok: false, error, source });
  if (result?.code !== 0) return fail("The index reader did not finish successfully.");
  let d;
  try { d = JSON.parse(result.stdout); } catch { return fail("The index output is incomplete or malformed."); }
  if (d?.version !== 1 || !validStore(d.store) || !(d.folder === null || typeof d.folder === "string" && d.folder.startsWith("/"))) return fail("The index source is invalid.");
  // A known new store retires an old one even when its contents are broken.
  const source = [d.store, typeof d.folder === "string" ? d.folder : null];
  if (d.complete !== true || d.error != null || !Array.isArray(d.files)) return fail(
    ["Source changed during the read.", "An index contains invalid data.", "An index or folder could not be read."].includes(d.error)
      ? d.error : "The index read is incomplete.", source);
  if (d.store[1] === null && d.files.length) return fail("The index source changed.", source);
  return { ok: true, source, envelope: d };
}

export function artifactSnapshot(d, mode, folder) {
  const fail = () => ({ ok: false, error: "An artifact index has invalid or duplicate records." });
  if (mode === "all" && d.folder !== null || mode !== "all" && (typeof d.folder !== "string" || !d.folder.startsWith("/") || d.files.length > 1)
      || mode === "task-artifacts" && d.folder !== folder) return fail();
  const ids = new Set(), folders = new Set(), files = new Set(), items = [];
  for (const pair of d.files) {
    if (!Array.isArray(pair) || pair.length !== 2) return fail();
    const [name, list] = pair;
    if (typeof name !== "string" || !name.endsWith(".json") || /[/\\\\]/.test(name) || files.has(name)
      || !object(list) || typeof list.folder !== "string" || !list.folder.startsWith("/") || folders.has(list.folder)
      || mode !== "all" && list.folder !== d.folder || list.slug != null && list.slug !== name.slice(0, -5) || !Array.isArray(list.artifacts)) return fail();
    files.add(name); folders.add(list.folder);
    for (const a of list.artifacts) {
      if (!object(a) || typeof a.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(a.id) || ids.has(a.id)
        || typeof a.title !== "string" || !positiveInt(a.version) || a.folder !== list.folder
        || !optionalString(a.publisher) || !optionalString(a.task) || !optionalString(a.taskKey) || !optionalString(a.space)
        || !optionalNumber(a.at) || !optionalNumber(a.created) || !Array.isArray(a.versions)
        || !a.versions.every(v => object(v) && positiveInt(v.v) && optionalNumber(v.at) && optionalString(v.publisher))
        || new Set(a.versions.map(v => v.v)).size !== a.versions.length
        || a.versions.at(-1)?.v !== a.version) return fail();
      ids.add(a.id); items.push(a);
    }
  }
  if (mode === "all") items.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return { ok: true, items, folder: d.folder };
}
