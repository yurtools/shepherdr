// Native task detail and artifact index collector. Unlike the artifact helper's
// tolerant list/--on path, this reads only the selected source, without locks,
// provisioning helpers or mutating any store. The task parser is the accepted
// taskSnapshot protocol; artifact records have their own strict schema.
import { SH, LAYOUT, LEGACY, ROLLBACK } from "./paths.js";

export const READ_DETAIL = SH + 'exec python3 -c "$1" "$SHEP_TASKS" "$SHEP_ARTIFACTS" "$SHEP_DATA" "$HOME" "$2" "$3" "$4"';
// The task projection is bounded on the file owner, before crossing exec (8 MiB).
// Routing needs neither prompts nor unrelated task bodies. The header
// keeps its record fields plus a digest for full-record action equality.
export const TASK_SOURCE_LIMIT = 64 * 1024 * 1024;
export const TASK_PROJECTION_LIMIT = 4 * 1024 * 1024;
export const TASK_ROUTE_LIMIT = 512 * 1024;
export const DETAIL_SCRIPT = `
import hashlib, json, os, re, stat, subprocess, sys
tasks, artifacts, data, home, mode, arg, extra = sys.argv[1:]
owner_projection = mode == "artifact-owners"
projected = owner_projection or mode in ("task-open", "task-folder", "task-prefix", "task-record", "task-close")
kind = "tasks" if mode == "task" or projected else "artifacts"
root = tasks if kind == "tasks" else artifacts
store, folder, said = None, None, None
selected = {}
receipts = {}
class TaskIdentityError(ValueError):
    pass
class TaskFolderError(ValueError):
    pass
class TaskSizeError(ValueError):
    pass

def file_stamp(s):
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)

def unique_object(pairs):
    obj = {}
    for k, v in pairs:
        if k in obj:
            raise TaskIdentityError()
        obj[k] = v
    return obj

def invalid_constant(value):
    raise ValueError("Invalid JSON constant")

def read_task_file(name, directory=root, stamps=receipts):
    path = os.path.join(directory, name)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as f:
        s = os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode):
            raise OSError()
        if s.st_size > ${TASK_SOURCE_LIMIT}:
            raise TaskSizeError()
        receipt = file_stamp(s)
        raw = f.read(s.st_size + 1)
        if len(raw) != s.st_size or file_stamp(os.fstat(f.fileno())) != receipt or file_stamp(os.stat(path)) != receipt:
            raise OSError()
    stamps[name] = receipt
    return json.loads(raw.decode("utf8"), object_pairs_hook=unique_object, parse_constant=invalid_constant)

def task_slug(key):
    return isinstance(key, str) and bool(key) and key not in (".", "..") and "/" not in key and chr(92) not in key and chr(0) not in key

def task_id(n):
    return type(n) is int and 0 < n <= 9007199254740991

def strings(obj, keys):
    return all(obj.get(k) is None or isinstance(obj[k], str) for k in keys)

def agents(values):
    return values is None or isinstance(values, list) and all(isinstance(a, dict) and strings(a, ("address", "log", "agent", "session")) for a in values)

def task_list(name, d):
    if not isinstance(d, dict) or not ("folder" in d or "tasks" in d):
        return False
    slug = name[:-5]
    if (not task_slug(slug) or not isinstance(d.get("folder"), str) or not d["folder"].startswith("/")
        or d.get("slug") not in (None, slug) or not strings(d, ("prefix", "name")) or not isinstance(d.get("tasks"), list)):
        raise TaskIdentityError()
    ids = set()
    for t in d["tasks"]:
        if (not isinstance(t, dict) or not task_id(t.get("id")) or t["id"] in ids
            or not isinstance(t.get("title"), str) or t.get("state") not in ("todo", "queued", "scheduled", "running", "ready", "done")
            or not strings(t, ("space", "feature")) or not agents(t.get("agents")) or not agents(t.get("reviewers"))):
            raise TaskIdentityError()
        ids.add(t["id"])
    return True

def project_document(t):
    record = t.get("planning")
    if t.get("kind") not in ("plan", "spec") or not isinstance(record, dict):
        return None
    approval = record.get("approval") or {}
    revisions = record.get("revisions")
    if not isinstance(approval, dict) or not isinstance(revisions, list):
        return None
    if record.get("abandoned"):
        return None
    revision = approval.get("revision") or record.get("submitted")
    phase = "approved" if approval else "submitted"
    retired_phase = "superseded" if record.get("spec_superseded_by") else "closed" if t.get("closure") else None
    if retired_phase and not approval:
        revision = revisions[-1].get("revision") if revisions and isinstance(revisions[-1], dict) else None
        phase = retired_phase
    if not task_id(revision):
        return None
    item = next((r for r in revisions if isinstance(r, dict) and r.get("revision") == revision), None)
    if not item or not isinstance(item.get("digest"), str) or not re.fullmatch("[a-f0-9]{64}", item["digest"]):
        return None
    return dict(title=t["title"], created=t.get("created"), feature=t.get("feature"), featureOwner=t.get("featureOwner"),
                at=item.get("at"), planning=dict(kind=t["kind"], phase=phase,
                revision=revision, digest=item["digest"]))

def project_artifact_owners(name, d, documents_only=False):
    # Carry only ownership and published document metadata, never a body.
    if not task_list(name, d):
        return None
    result = dict(slug=name[:-5], folder=d["folder"], prefix=d.get("prefix"), tasks=[])
    for t in d["tasks"]:
        proof = t.get("proof")
        if isinstance(proof, dict):
            proof = proof.get("id")
        if proof is not None and not isinstance(proof, str):
            raise TaskIdentityError()
        row = dict(id=t["id"], space=t.get("space"), proof=proof)
        document = project_document(t)
        if document:
            row["document"] = document
        if document or not documents_only:
            result["tasks"].append(row)
    return result

def artifact_documents():
    def task_names():
        try:
            with os.scandir(tasks) as entries:
                return sorted(e.name for e in entries if e.name.endswith(".json") and not e.name.startswith("."))
        except FileNotFoundError:
            return []
    before, stamps, result, size = task_names(), {}, [], 0
    for name in before:
        row = project_artifact_owners(name, read_task_file(name, tasks, stamps), documents_only=True)
        if row is not None:
            size += len(json.dumps(row, allow_nan=False))
            if size > ${TASK_PROJECTION_LIMIT}:
                raise TaskSizeError()
            result.append([name, row])
    if task_names() != before or any(file_stamp(os.stat(os.path.join(tasks, name))) != stamp for name, stamp in stamps.items()):
        raise OSError("Task index changed")
    return result

def project_task(name, d, query):
    # A known folder conflict must not turn into an unavailable-metadata
    # fallback just because another record in the list is malformed.
    if mode != "task-folder" and isinstance(d, dict) and isinstance(d.get("folder"), str) and query.get("folder") is not None and d["folder"] != query["folder"]:
        raise TaskFolderError()
    if not task_list(name, d):
        if mode == "task-folder":
            return None
        raise TaskIdentityError()
    if mode == "task-folder":
        if d["folder"] != arg:
            return None
        # Prefix calculation and case rules remain in core/task-owner.js.
        # Return at most one candidate per matching folder/list for that ID.
        matching = [t for t in d["tasks"] if t["id"] == query]
    else:
        matching = [] if mode == "task-prefix" else [t for t in d["tasks"] if t["id"] == query["id"]]
    result = {k: d[k] for k in ("folder", "prefix") if k in d}
    result["slug"] = name[:-5]
    if mode in ("task-record", "task-close"):
        # All fields previously compared by taskActionStamp are still
        # compared, including the prompt and list configuration. Neither
        # is displayed by the header or required by its independent action
        # verifier. Do not transport their potentially huge text.
        if matching and mode == "task-record":
            identity = [name[:-5], d["folder"], d.get("project_id"), d.get("kind"), d.get("config"),
                        d.get("prefix"), matching[0]]
            encoded = json.dumps(identity, sort_keys=True, allow_nan=False, separators=(",", ":")).encode("ascii")
            result["recordDigest"] = hashlib.sha256(encoded).hexdigest()
        matching = [{k: v for k, v in t.items() if k != "prompt"} for t in matching]
        if mode == "task-close":
            original = next((t for t in d["tasks"] if t["id"] == query["id"]), None)
            prompt = original.get("prompt") if original else None
            result.update({k: d[k] for k in ("project_id", "kind", "config") if k in d})
            result["promptDigest"] = hashlib.sha256(prompt.encode("utf8")).hexdigest() if isinstance(prompt, str) else None
            if original and "prompt" in original and not isinstance(prompt, str):
                matching[0]["prompt"] = prompt
    else:
        fields = ("id", "title", "state", "space", "feature", "featureOwner", "started", "created")
        matching = [{**{k: t[k] for k in fields if k in t},
                     **{k: [{a: row[a] for a in ("address", "agent", "log", "session") if a in row}
                            for row in t[k]] for k in ("agents", "reviewers") if t.get(k) is not None}} for t in matching]
    result["tasks"] = matching
    return result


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
    if projected and mode not in ("task-folder", "task-close", "artifact-owners"):
        if not task_slug(arg):
            raise TaskIdentityError()
        candidates = (arg + ".json", ".task-usage.json") if mode == "task-record" else (arg + ".json",)
        return [n for n in candidates if present(n)]
    if mode == "task":
        if not arg or arg in (".", "..") or "/" in arg or chr(92) in arg:
            raise ValueError("Invalid task key")
        return [n for n in (arg + ".json", ".task-usage.json") if present(n)]
    if mode in ("all", "task-folder", "task-close", "artifact-owners"):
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

def emit(complete, files=None, error=None, documents=None):
    packet = dict(version=1, store=store, folder=folder, complete=complete, files=files, error=error, said=said)
    if documents is not None:
        packet["documents"] = documents
    wire = json.dumps(packet, allow_nan=False, sort_keys=True)
    if projected and len(wire) + 1 > (${TASK_PROJECTION_LIMIT} if mode in ("task-record", "task-close", "artifact-owners") else ${TASK_ROUTE_LIMIT}):
        raise TaskSizeError()
    print(wire)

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
    elif mode not in ("all", "task") and not projected:
        raise ValueError("Invalid read")
    if projected and not owner_projection:
        query = json.loads(extra)
        if mode == "task-folder":
            if not os.path.isabs(arg) or not task_id(query):
                raise TaskIdentityError()
        elif (not isinstance(query, dict) or not strings(query, ("folder",))
              or mode != "task-prefix" and not task_id(query.get("id"))):
            raise TaskIdentityError()
        if mode == "task-close" and (not task_slug(arg) or not isinstance(query.get("folder"), str) or not os.path.isabs(query["folder"])):
            raise TaskIdentityError()
    before = names()
    files = []
    folder_bytes = 0
    for name in before:
        if not present(name):
            raise OSError("Index changed")
        if mode == "task-close":
            d = read_task_file(name)
            if not task_list(name, d):
                continue
            if d["folder"] == query["folder"]:
                if name != arg + ".json" or files:
                    raise TaskIdentityError()
                files.append([name, project_task(name, d, query)])
            elif name == arg + ".json":
                raise TaskFolderError()
        elif owner_projection:
            # Usage is not ownership evidence; all task files are validated,
            # including ones outside the selected workspace.
            if name == ".task-usage.json":
                continue
            record = project_artifact_owners(name, read_task_file(name))
            if record is not None:
                folder_bytes += len(json.dumps([name, record], allow_nan=False))
                if folder_bytes > ${TASK_PROJECTION_LIMIT}:
                    raise TaskSizeError()
                files.append([name, record])
        elif projected:
            if name == ".task-usage.json" and mode == "task-folder":
                continue
            d = read_task_file(name)
            if name == ".task-usage.json":
                if mode == "task-record":
                    if not isinstance(d, dict):
                        raise TaskIdentityError()
                    key = arg + "#" + str(query["id"])
                    files.append([name, {key: d[key]} if key in d else {}])
                continue
            record = project_task(name, d, query)
            if record is not None:
                if mode == "task-folder":
                    folder_bytes += len(json.dumps([name, record], allow_nan=False))
                    if len(files) >= 1024 or folder_bytes > ${TASK_ROUTE_LIMIT}:
                        raise TaskSizeError()
                files.append([name, record])
        else:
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
    documents = None
    if mode == "all" and json.loads(extra) == "documents":
        try:
            documents = artifact_documents()
        except (OSError, ValueError, TypeError, RecursionError):
            pass
    layout_check()
    after = identity()
    after_names = names()
    after_folder = canonical(arg) if mode == "folder" else folder
    if after != store or after_names != before or after_folder != folder or any(
        file_stamp(os.stat(os.path.join(root, name))) != receipt for name, receipt in receipts.items()):
        store, folder = after, after_folder
        emit(False, error="Source changed during the read.")
    else:
        emit(True, files, documents=documents)
except TaskFolderError:
    emit(False, error="The task list no longer matches the requested folder.")
except TaskIdentityError:
    emit(False, error="The task list identity or records are invalid or duplicated.")
except TaskSizeError:
    emit(False, error="The task source or selected record exceeds its read budget.")
except (ValueError, UnicodeError, TypeError, RecursionError):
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
    ["Source changed during the read.", "An index contains invalid data.", "An index or folder could not be read.",
      "The task list identity or records are invalid or duplicated.", "The task source or selected record exceeds its read budget.",
      "The task list no longer matches the requested folder."].includes(d.error)
      ? d.error : "The index read is incomplete.", source);
  if (d.store[1] === null && d.files.length) return fail("The index source changed.", source);
  return { ok: true, source, envelope: d };
}

// The compact, independently observed owner registry. Validate again at the
// receiving boundary and keep old #id refs exactly as the artifact helper does.
/** @param {any} d @param {string | null} [machine] */
export function artifactOwnerSnapshot(d, machine = null) {
  const fail = () => ({ ok: false, error: "Artifact workspace ownership could not be verified." });
  if (d?.folder !== null || !Array.isArray(d.files)) return fail();
  const files = new Set(), owners = [], documents = [], folders = new Map();
  for (const pair of d.files) {
    if (!Array.isArray(pair) || pair.length !== 2) return fail();
    const [name, list] = pair;
    if (typeof name !== "string" || !name.endsWith(".json") || /[/\\]/.test(name) || files.has(name)
      || !object(list) || list.slug !== name.slice(0,-5) || !list.slug || [".",".."].includes(list.slug) || list.slug.includes("\0") || typeof list.folder !== "string" || !list.folder.startsWith("/")
      || !optionalString(list.prefix) || !Array.isArray(list.tasks)) return fail();
    files.add(name);
    folders.set(list.folder, (folders.get(list.folder) ?? 0) + 1);
    const ids = new Set();
    for (const t of list.tasks) {
      if (!object(t) || !positiveInt(t.id) || ids.has(t.id) || !optionalString(t.space) || !optionalString(t.proof)) return fail();
      ids.add(t.id);
      const owner = { key: `${list.slug}#${t.id}`, ref: list.prefix ? `${list.prefix}-${t.id}` : `#${t.id}`,
        folder: list.folder, space: t.space ?? null, proof: t.proof ?? null, machine };
      owners.push(owner);
      const doc = t.document, p = doc?.planning;
      if (typeof doc?.title === "string" && positiveInt(doc.created) && optionalString(doc.feature)
          && optionalNumber(doc.at) && (doc.featureOwner == null || object(doc.featureOwner))
          && ["plan", "spec"].includes(p?.kind) && ["submitted", "approved", "superseded", "closed"].includes(p.phase)
          && positiveInt(p.revision) && typeof p.digest === "string" && /^[a-f0-9]{64}$/.test(p.digest)) {
        documents.push({ ...owner, title: doc.title, created: doc.created, feature: doc.feature, featureOwner: doc.featureOwner,
          at: doc.at ?? doc.created, planning: { kind: p.kind, phase: p.phase, revision: p.revision, digest: p.digest } });
      }
    }
  }
  return { ok: true, owners, documents: documents.filter(doc => folders.get(doc.folder) === 1) };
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
