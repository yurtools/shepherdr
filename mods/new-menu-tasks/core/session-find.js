// Locate the main conversation held by one exact agent process.
// One Codex process can hold its main rollout and guardian/reviewer rollouts.
// File-descriptor ordering does not identify the conversation shown to the user.
export const CODEX_LOG_PICKER = String.raw`
import json, sys
paths = list(dict.fromkeys(line.strip() for line in sys.stdin if line.strip()))
for path in paths:
    try:
        with open(path, encoding="utf-8") as f:
            meta = json.loads(f.readline())
        source = (meta.get("payload") or {}).get("source")
        if isinstance(source, dict) and "subagent" in source:
            continue
    except (OSError, ValueError):
        continue
    print(path)
    break
`;

// Receipt discovery is used by transcript readers only. Keep the path-only
// interface for callers that already perform their own verification.
// No process environments, command lines, transcript contents or account search.
export const FIND_RECEIPT = String.raw`
import json, os, re, sys

ID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
ROLLOUT = re.compile(r"rollout-.*?(" + ID + r")(?:_(" + ID + r"))?\.jsonl$")

def file_id(st):
    return str(st.st_dev) + ":" + str(st.st_ino)

def proc(pid):
    if os.path.exists("/proc/self/stat"):
        with open("/proc/"+str(pid)+"/stat") as f:
            fields = f.read().rsplit(")", 1)[1].split()
        return fields[19]
    import subprocess
    return subprocess.check_output(["ps", "-p", str(pid), "-o", "lstart="], text=True).strip() or None

def process_tree(pid):
    children = {}
    if Path("/proc/self/stat").exists():
        for p in Path("/proc").iterdir():
            if not p.name.isdecimal():
                continue
            try:
                parent = int((p / "stat").read_text().rsplit(")", 1)[1].split()[1])
                children.setdefault(parent, []).append(int(p.name))
            except (OSError, ValueError, IndexError):
                continue
    else:
        for row in subprocess.check_output(["ps", "-axo", "pid=,ppid="], text=True).splitlines():
            child, parent = map(int, row.split())
            children.setdefault(parent, []).append(child)
    seen, todo = set(), [pid]
    while todo:
        p = todo.pop()
        if p in seen:
            continue
        if len(seen) >= 512:
            raise ValueError("process tree limit")
        seen.add(p)
        todo.extend(children.get(p, []))
    return sorted(seen)

def writer_paths(pid, budget):
    fd = Path("/proc", str(pid), "fd")
    if Path("/proc/self/stat").exists():
        for d in fd.iterdir():
            budget[0] -= 1
            if budget[0]<0:
                raise ValueError("writer inventory budget")
            try:
                target = os.readlink(d)
                deleted = target.endswith(" (deleted)")
                check_name = Path(target[:-10] if deleted else target).name
                if not ROLLOUT.fullmatch(check_name):
                    continue
                info = (fd.parent / "fdinfo" / d.name).read_text().splitlines()
                flags = next(l.split()[1] for l in info if l.startswith("flags:"))
                if int(flags, 8) & 3 not in (1, 2):
                    continue
                if deleted:
                    raise ValueError("unlinked writable rollout")
                yield Path(target), file_id(d.stat())
            except FileNotFoundError:
                continue
    else:
        # lsof access field: w/u only; a read-only parent is not a writer.
        r = subprocess.run(["lsof", "-a", "-p", str(pid), "-FfanDi"], stdout=subprocess.PIPE, text=True)
        record = {}
        for line in r.stdout.splitlines() + ["f"]:
            budget[0]-=1
            if budget[0]<0:
                raise ValueError("writer inventory budget")
            if not line:
                continue
            key, value = line[0], line[1:]
            if key == "f":
                if record.get("a") in ("w", "u") and ROLLOUT.fullmatch(Path(record.get("n", "")).name):
                    yield Path(record["n"]), str(int(record["D"], 16)) + ":" + record["i"]
                record = {}
            else:
                record[key] = value

def invalid_constant(_):
    raise ValueError("invalid JSON constant")

def decode_json(raw):
    return json.loads(raw, parse_constant=invalid_constant)

def internal_source(source):
    return isinstance(source, dict) and any(k in source for k in ("subagent", "guardian", "review")) or source in ("subagent", "guardian", "review")

def bounded_json(path, first=False):
    with open(path, "rb") as stream:
        raw = stream.readline(1024 * 1024 + 1) if first else stream.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024 or (first and not raw.endswith(b"\n")):
        raise ValueError("incomplete metadata")
    return decode_json(raw)

def discover(kind, pid):
    # Heavy stdlib modules are needed for discovery, not a healthy simple
    # transcript tail sample.
    global Path, subprocess
    from pathlib import Path
    import subprocess
    generation = proc(pid)
    if not generation:
        raise ValueError("foreground unavailable")
    candidates, pending, descriptor_budget = [], 0, [32768]
    for p in process_tree(pid):
        try:
            stamp = proc(p)
        except (OSError, subprocess.CalledProcessError):
            continue
        if kind == "claude":
            # A configured Claude account is identified by this process's own
            # config-directory setting, not by scanning other account homes.
            root = Path.home() / ".claude"
            if Path("/proc/self/stat").exists():
                env = (Path("/proc") / str(p) / "environ").read_bytes().split(b"\0")
                own = next((os.fsdecode(value.split(b"=", 1)[1]) for value in env if value.startswith(b"CLAUDE_CONFIG_DIR=")), None)
                if own is not None:
                    if not Path(own).is_absolute():
                        raise ValueError("invalid Claude account home")
                    root = Path(own)
            root = root.resolve()
            registry = root / "sessions" / (str(p) + ".json")
            if not registry.is_file():
                continue
            if registry.resolve().parent != root / "sessions":
                raise ValueError("registry outside account")
            reg = bounded_json(registry)
            sid = reg.get("sessionId")
            if not isinstance(sid, str) or not re.fullmatch(ID, sid) or reg.get("pid", p) != p:
                raise ValueError("invalid Claude registration")
            # A registration predating this PID generation cannot describe
            # this process. No mtime/age selection or broader account search.
            if isinstance(reg.get("startedAt"), (int, float)) and Path("/proc/stat").exists():
                boot = next(int(l.split()[1]) for l in Path("/proc/stat").read_text().splitlines() if l.startswith("btime "))
                if reg["startedAt"] < (boot + int(stamp) / os.sysconf("SC_CLK_TCK") - 1) * 1000:
                    raise ValueError("stale Claude registration")
            paths = []
            projects = root / "projects"
            if projects.is_dir():
                for n, project in enumerate(projects.iterdir()):
                    if n >= 32768:
                        raise ValueError("registry inventory budget")
                    path = project / (sid + ".jsonl")
                    if path.is_file():
                        paths.append(path)
            if not paths:
                pending += 1
                continue
            if len(paths) != 1:
                raise ValueError("Claude recording ambiguous")
            path = paths[0].resolve(strict=True)
            if path.parent.parent != root / "projects":
                raise ValueError("Claude path outside registry")
            candidates.append([kind, str(root), sid, str(path), file_id(path.stat()), p, stamp])
        elif kind == "codex":
            try:
                writers = list(writer_paths(p, descriptor_budget))
            except FileNotFoundError:
                continue
            for path, ident in writers:
                path = path.resolve(strict=True)
                match = ROLLOUT.fullmatch(path.name)
                roots = [a.parent for a in path.parents if a.name == "sessions"]
                if not match or len(roots) != 1 or file_id(path.stat()) != ident:
                    raise ValueError("unverified writable rollout")
                m = bounded_json(path, True)
                payload = m.get("payload") or {}
                source = payload.get("source")
                if internal_source(source):
                    continue
                if m.get("type") != "session_meta" or payload.get("id") != match[1] or not source:
                    raise ValueError("unverified rollout metadata")
                candidates.append([kind, str(roots[0]), match[1], str(path), ident, p, stamp])
        else:
            raise ValueError("unsupported provider")
    unique = {tuple(c) for c in candidates}
    if pending:
        if unique or pending != 1:
            raise ValueError("ambiguous registry")
        return "pending"
    if not unique:
        return None
    if len(unique) != 1 or proc(pid) != generation:
        raise ValueError("ambiguous or changed writer")
    candidate = list(next(iter(unique)))
    if proc(candidate[5]) != candidate[6]:
        raise ValueError("writer changed")
    return [pid, generation, *candidate]
`;

// Receipt: foreground PID/generation, kind, canonical account root,
// logical UUID, physical path/device:inode, actual writer PID/generation.
export function foundLog(result) {
  try {
    if (result.code !== 0) throw Error();
    const r = JSON.parse(result.stdout);
    if (!Array.isArray(r) || r.length !== 9 || !Number.isInteger(r[0]) || !r[1] ||
        !["claude", "codex"].includes(r[2]) || !r[3]?.startsWith("/") ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(r[4]) ||
        !r[5]?.startsWith("/") || !r[5].endsWith(".jsonl") || !/^\d+:\d+$/.test(r[6]) ||
        !Number.isInteger(r[7]) || !r[8]) throw Error();
    return r;
  } catch { throw new Error("Cannot read the current session log yet."); }
}

export const FIND = `
kind="$1"; pid="$2"
if [ "$3" = receipt ] || [ "$kind" = claude ]; then
  # The receipt needs only stdlib. Linux's system interpreter avoids a
  # user's version-manager shim on every healthy read; don't use macOS's
  # potentially uninstalled system developer-tools stub.
  py=python3
  [ -r /proc/self/stat ] && [ -x /usr/bin/python3 ] && py=/usr/bin/python3
  exec "$py" -S - "$kind" "$pid" "$3" <<'SHEP_FIND_RECEIPT'
${FIND_RECEIPT}
try:
    result = discover(sys.argv[1], int(sys.argv[2]))
    if sys.argv[3] == "receipt":
        print(json.dumps(result, separators=(",", ":")))
    else:
        print(result[5] if isinstance(result, list) else result or "")
except Exception:
    sys.exit(1)
SHEP_FIND_RECEIPT
  exit $?
fi
procs() { if [ -r /proc/self/stat ]; then cat /proc/[0-9]*/stat 2>/dev/null | awk '{ p = $1; sub(/.*\\) /, ""); print p, $2 }'; else ps -axo pid=,ppid= 2>/dev/null; fi; }
kids() { procs | sort -n | awk -v r="$1" 'function walk(p,  c, m, j) { m = split(k[p], c, " "); for (j = 1; j <= m; j++) if (!(c[j] in s)) { s[c[j]] = 1; print c[j]; walk(c[j]) } } { k[$2] = k[$2] " " $1 } END { s[r] = 1; walk(r) }'; }
for p in "$pid" $(kids "$pid"); do
  if [ "$kind" = claude ]; then
    j="$HOME/.claude/sessions/$p.json"
    [ -f "$j" ] || continue
    id=$(sed -n 's/.*"sessionId":"\\([0-9a-fA-F-]*\\)".*/\\1/p' "$j")
    [ -n "$id" ] || continue
    for f in "$HOME"/.claude/projects/*/"$id".jsonl; do [ -f "$f" ] && { echo "$f"; exit 0; }; done
    echo "pending"; exit 0
  else
    if [ -d "/proc/$p/fd" ]; then
      # Only the writer identifies what this process is continuing. During a
      # paginated rewind it may also open older base rollouts for reading.
      f=$(for d in /proc/$p/fd/*; do
        target=$(readlink "$d")
        case "$target" in */rollout-*.jsonl)
          flags=""
          while read -r key val rest; do
            [ "$key" = "flags:" ] && { flags="$val"; break; }
          done < "/proc/$p/fdinfo/$(basename "$d")"
          case "$flags" in *[1256]) printf '%s\n' "$target";; esac
          ;;
        esac
      done 2>/dev/null | grep '/rollout-.*\\.jsonl$' | python3 -c '${CODEX_LOG_PICKER}')
    else
      f=$(lsof -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p' | grep '/rollout-.*\\.jsonl$' | python3 -c '${CODEX_LOG_PICKER}')
    fi
    [ -n "$f" ] && { echo "$f"; exit 0; }
  fi
done
true`;
