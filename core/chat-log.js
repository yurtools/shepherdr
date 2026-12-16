// Shared core: the source is core/chat-log.js (was mods/chat/log.js); the chat mod, the service and the web
// app read agents' logs with it. bin/sync-shared copies it into mods/chat/core/. Edit it here, never a copy.
// Finding an agent's own session log and reading it as a conversation.
// Claude Code: ~/.claude/sessions/<pid>.json names the session its process writes, so the
// log is ~/.claude/projects/*/<sessionId>.jsonl. Codex keeps its rollout file open, so the
// file is whatever rollout-*.jsonl its process (or a child) holds. Both are exact: no
// guessing by folder or time, so two agents in one folder never get mixed up.

// Prints the log's path on the agent's machine, or nothing. Args: kind, pid. The processes under pid come
// from one read of /proc, else one ps (macOS) (GitHub #1013: a pgrep per process read every process each
// time).
import { codexQuestions } from "./asks.js";
import { asyncQuestions, questionFrame, questionReplies } from "./codex-questions.js";

import { FIND_RECEIPT } from './session-find.js';
export { FIND, CODEX_LOG_PICKER, foundLog } from './session-find.js';

// Raw receipts include hidden provider records. Leave headroom for appends;
// projected-message counts alone cannot keep these windows bounded.
export const RETAINED_BYTES = 32 * 1024 * 1024;
const WINDOW_BYTES = 24 * 1024 * 1024;
const WINDOW_ROWS = 7500;

// Paginated Codex reverts and forks create a new physical rollout which references
// an exclusive prefix of an earlier physical file. Map logical offsets to the
// retained byte ranges without rewriting, copying, or reading a discarded tail.
// The filename's final UUID is the physical generation ID, not necessarily
// the logical conversation ID. Unknown/missing lineage fails closed.
const LINEAGE_FUNCTIONS = String.raw`
import json, os, re, sys, subprocess
from pathlib import Path

UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")

def meta(path):
    with path.open("rb") as f:
        line = f.readline(8 * 1024 * 1024)
    record = json.loads(line)
    if record.get("type") != "session_meta":
        raise ValueError("no session metadata")
    return record

def parent(root, ident):
    if not isinstance(ident, str) or not UUID.fullmatch(ident):
        raise ValueError("invalid parent id")
    paths = []
    for kind in ("sessions", "archived_sessions"):
        for p in (root / kind).glob("**/rollout-*" + ident + ".jsonl"):
            if p.is_file() and os.path.commonpath([p.resolve(), root]) == str(root):
                paths.append(p.resolve())
    paths = list(dict.fromkeys(paths))
    if len(paths) != 1:
        raise ValueError("missing or ambiguous parent rollout")
    return paths[0]

def check_cut(path, offset, ordinal):
    if type(offset) != int or type(ordinal) != int or offset < 0 or ordinal < 0:
        raise ValueError("invalid cutoff")
    with path.open("rb") as f:
        size = f.seek(0, 2)
        if offset > size:
            raise ValueError("cutoff beyond parent")
        if offset:
            f.seek(offset - 1)
            if f.read(1) != b"\n":
                raise ValueError("cutoff not at a line boundary")
        if offset < size:
            f.seek(offset)
            # Paginated lines place ordinal near the start; don't decode
            # arbitrary large images or tool outputs merely to find a cutoff.
            expected = re.search(rb'"ordinal"\s*:\s*(\d+)', f.read(512))
            if not expected or int(expected[1]) != ordinal:
                raise ValueError("cutoff ordinal mismatch")
        else:
            # EOF is a valid cutoff when forking at the end.
            start = max(0, offset - 8 * 1024 * 1024)
            f.seek(start)
            data = f.read(offset - start).rstrip(b"\n")
            pos = data.rfind(b"\n")
            if pos < 0 and start:
                raise ValueError("unverifiable end cutoff")
            expected = re.search(rb'"ordinal"\s*:\s*(\d+)', data[pos + 1:pos + 513])
            if not expected or int(expected[1]) + 1 != ordinal:
                raise ValueError("end cutoff ordinal mismatch")

def plan(path):
    path = Path(path).resolve()
    roots = [p.parent for p in path.parents if p.name in ("sessions", "archived_sessions")]
    if not roots:
        raise ValueError("not an account session directory")
    root = roots[0]
    segments, seen = [], set()
    length = path.stat().st_size
    for _ in range(128):
        if path in seen:
            raise ValueError("cyclic history")
        seen.add(path)
        record = meta(path)
        payload = record["payload"]
        if payload.get("history_mode") != "paginated":
            raise ValueError("unsupported history mode")
        segments.append([str(path), length])
        base = payload.get("history_base")
        if not base:
            return list(reversed(segments))
        path = parent(root, base["thread_id"])
        length = base["end_byte_offset"]
        ordinal = base["end_ordinal_exclusive"]
        if record.get("ordinal") != ordinal:
            raise ValueError("child ordinal mismatch")
        check_cut(path, length, ordinal)
    raise ValueError("history chain too deep")

def chunks(segments, lo, hi):
    for path, n in segments:
        if lo < n and hi > 0:
            start, end = max(0, lo), min(hi, n)
            with open(path, "rb") as f:
                f.seek(start)
                remaining = end - start
                while remaining:
                    data = f.read(min(remaining, 1024 * 1024))
                    if not data:
                        raise ValueError("rollout shortened during read")
                    yield data
                    remaining -= len(data)
        lo -= n
        hi -= n
        if hi <= 0:
            break

`;

const CODEX_LINEAGE = LINEAGE_FUNCTIONS + String.raw`
try:
    mode = sys.argv[1]
    if mode == "plan":
        segments = plan(sys.argv[2])
        print(str(sum(n for _, n in segments)) + ":" + json.dumps(segments))
    else:
        segments = json.loads(sys.argv[2])
        lo, hi = map(int, sys.argv[3:5])
        if mode == "awk":
            p = subprocess.Popen(sys.argv[5:], stdin=subprocess.PIPE)
            try:
                for data in chunks(segments, lo, hi):
                    p.stdin.write(data)
            finally:
                p.stdin.close()
                code = p.wait()
            if code:
                sys.exit(code)
        elif mode == "line":
            for data in chunks(segments, lo, hi):
                line, sep, _ = data.partition(b"\n")
                sys.stdout.buffer.write(line + sep)
                if sep:
                    break
        else:
            for data in chunks(segments, lo, hi):
                sys.stdout.buffer.write(data)
except (OSError, ValueError, KeyError, TypeError) as e:
    print("Cannot read Codex history lineage: " + str(e), file=sys.stderr)
    sys.exit(1)
`;

// Bounded raw-byte receipts for the interactive readers. A chunk hash covers
// *all* provider bytes (including projected-away events and tool results).
// The old LOG wire remains available for independent history/action readers.
const LOG_RECEIPTS = String.raw`
import hashlib
LIMIT = ${RETAINED_BYTES}
WINDOW = ${WINDOW_BYTES}
WINDOW_ROWS = ${WINDOW_ROWS}
WIRE = 8 * 1024 * 1024
ROWS = 10000
CHUNK = 256 * 1024
MAX_CHUNKS = 512

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def bounded_plan(path, first):
    from pathlib import Path
    root = next((p.parent for p in path.parents if p.name in ("sessions", "archived_sessions")), None)
    if not root:
        raise ValueError("not an account session directory")
    segments, seen, budget, stamps = [], set(), LIMIT, {}
    length = path.stat().st_size
    record = first
    inventory = None
    for _ in range(128):
        if path in seen:
            raise ValueError("cyclic history")
        seen.add(path)
        p = record.get("payload", {})
        match = ROLLOUT.fullmatch(os.path.basename(path))
        if not match or record.get("type") != "session_meta" or p.get("id") != match[1] or p.get("history_mode") != "paginated" or internal_source(p.get("source")):
            raise ValueError("invalid lineage metadata")
        segments.append([str(path), length])
        base = p.get("history_base")
        if base is None:
            return list(reversed(segments)), stamps
        ident, length, ordinal = base["thread_id"], base["end_byte_offset"], base["end_ordinal_exclusive"]
        if not isinstance(ident, str) or not re.fullmatch(ID, ident) or type(length) != int or type(ordinal) != int or length < 0 or ordinal < 0 or record.get("ordinal") != ordinal:
            raise ValueError("invalid lineage cut")
        if inventory is None:
            inventory, visited = {}, 0
            for directory in ("sessions", "archived_sessions"):
                for current, dirs, files in os.walk(root / directory):
                    visited += len(dirs) + len(files)
                    if visited > 32768:
                        raise ValueError("lineage inventory budget")
                    for name in files:
                        found = ROLLOUT.fullmatch(name)
                        if found:
                            inventory.setdefault(found[2] or found[1], []).append(Path(current) / name)
        matches = []
        for candidate in inventory.get(ident, []):
            candidate = candidate.resolve(strict=True)
            if os.path.commonpath([candidate, root]) != str(root):
                raise ValueError("lineage outside account")
            matches.append(candidate)
        matches = list(dict.fromkeys(matches))
        if len(matches) != 1:
            raise ValueError("missing or ambiguous parent")
        path = matches[0]
        with path.open("rb") as f:
            parent_observation = observation(path, os.fstat(f.fileno()))
            raw = f.readline(min(budget, 1024*1024)+1)
            if not raw.endswith(b"\n") or len(raw)>budget:
                raise ValueError("lineage metadata budget")
            budget -= len(raw)
            record = decode_json(raw)
            size = f.seek(0, 2)
            if length > size:
                raise ValueError("cut beyond parent")
            if length:
                f.seek(length-1)
                if f.read(1) != b"\n":
                    raise ValueError("cut not a line boundary")
            if length < size:
                f.seek(length)
                raw = f.readline(min(budget, 1024*1024)+1)
                if not raw.endswith(b"\n") or len(raw)>budget:
                    raise ValueError("unverified cut ordinal")
                cut_ordinal = decode_json(raw).get("ordinal")
            else:
                # EOF cut: inspect only the last bounded complete record.
                floor = max(0, length-min(budget,1024*1024))
                f.seek(floor)
                raw = f.read(length-floor)
                pos = raw[:-1].rfind(b"\n")
                if pos < 0 and floor:
                    raise ValueError("unverified EOF cut")
                cut_ordinal = decode_json(raw[pos+1:]).get("ordinal")
                if type(cut_ordinal)==int:
                    cut_ordinal += 1
            budget -= len(raw)
            if budget < 0 or type(cut_ordinal)!=int or cut_ordinal!=ordinal or observation(path, os.fstat(f.fileno())) != parent_observation:
                raise ValueError("parent ordinal mismatch")
            stamps[str(path)] = parent_observation
    raise ValueError("history chain too deep")

def observation(path, st):
    return [str(path), file_id(st), st.st_size, str(st.st_mtime_ns), str(st.st_ctime_ns)]

def grew(before, after):
    return before[:2] == after[:2] and after[2] > before[2]

def same_processes(source):
    return proc(source[0]) == source[1] and ((source[0],source[1]) == (source[7],source[8]) or proc(source[7]) == source[8])

def snapshot_plan(file, source, allow_append=False):
    path = os.path.realpath(file)
    if source and path != file:
        raise ValueError("recording moved")
    file = path
    st = os.stat(path)
    if source and (source[5] != file or source[6] != file_id(st) or not same_processes(source)):
        raise ValueError("writer changed")
    segments = [[file, st.st_size]]
    history, stamps, leaf_hash = "unknown", {}, ""
    # Live Codex has verified session_meta; fixed historical paths with a
    # rollout name must have it too. Do not mistake a generation for a thread.
    if source and source[2] == "codex" or ROLLOUT.fullmatch(os.path.basename(path)):
        with open(path,"rb") as stream:
            raw = stream.readline(1024*1024+1)
        if len(raw)>1024*1024 or not raw.endswith(b"\n"):
            raise ValueError("incomplete metadata")
        record,leaf_hash=decode_json(raw),digest(raw)
        p = record.get("payload", {})
        m = ROLLOUT.fullmatch(os.path.basename(path))
        if not m or record.get("type") != "session_meta" or p.get("id") != m[1] or internal_source(p.get("source")) or (source and m[1] != source[4]):
            raise ValueError("logical thread mismatch")
        history = p.get("history_mode", "unknown")
        if history not in ("legacy", "paginated"):
            history = "unknown"
        if p.get("history_base") is not None:
            from pathlib import Path
            segments, stamps = bounded_plan(Path(path), record)
            segments[-1][1] = st.st_size
    identity, observations = [], []
    for i, (p, length) in enumerate(segments):
        stat = os.stat(p)
        if length > stat.st_size:
            raise ValueError("lineage shortened")
        # Bind every physical generation and retained cut, including the
        # metadata bytes defining the lineage (not the discarded parent tail).
        metadata = ""
        if p==file and leaf_hash:
            metadata=leaf_hash
        elif ROLLOUT.fullmatch(os.path.basename(p)):
            with open(p,"rb") as stream:
                raw = stream.readline(1024 * 1024 + 1)
            if len(raw) > 1024 * 1024 or not raw.endswith(b"\n"):
                raise ValueError("incomplete lineage metadata")
            m = ROLLOUT.fullmatch(os.path.basename(p))
            parsed = decode_json(raw)
            if parsed.get("type") != "session_meta" or parsed.get("payload", {}).get("id") != m[1]:
                raise ValueError("invalid lineage thread")
            metadata = digest(raw)
        identity.append([p, file_id(stat), length if i < len(segments)-1 else None, metadata])
        observed=observation(p, stat)
        if p in stamps and observed!=stamps[p]:
            raise ValueError("parent changed during discovery")
        observations.append(observed)
    # The leaf metadata and logical length must come from the same physical
    # observation. A changed cut or inode cannot be disguised as an append.
    leaf = observation(file, st)
    if observations[-1] != leaf and not (allow_append and grew(leaf, observations[-1])):
        raise ValueError("recording changed during discovery")
    observations[-1] = leaf
    return segments, identity, observations, history

streams = {}
def open_snapshot(observed, allow_append=False):
    for i, obs in enumerate(observed):
        stream = open(obs[0], "rb")
        current = observation(obs[0], os.fstat(stream.fileno()))
        if current != obs and not (allow_append and i == len(observed)-1 and grew(obs, current)):
            stream.close()
            raise ValueError("recording changed before sample")
        streams[obs[0]] = stream

def unchanged(observed, file):
    return os.path.realpath(file) == observed[-1][0] and all(observation(obs[0], os.fstat(streams[obs[0]].fileno())) == obs and observation(obs[0], os.stat(obs[0])) == obs for obs in observed)


def raw_range(segments, lo, hi):
    if not 0 <= lo <= hi or hi-lo > LIMIT:
        raise ValueError("retained byte budget")
    length, data = hi-lo, []
    for path, n in segments:
        if lo < n and hi > 0:
            start, end = max(0, lo), min(hi, n)
            stream = streams[path]
            stream.seek(start)
            data.append(stream.read(end-start))
        lo -= n
        hi -= n
        if hi <= 0:
            break
    data = b"".join(data)
    if trace is not None:
        trace["rawRangeBytes"] += len(data)
    if len(data) != length:
        raise ValueError("short read")
    return data

def boundary(segments, off):
    return off == 0 or raw_range(segments, off-1, off) == b"\n"

def complete_end(segments, size):
    if boundary(segments, size):
        return size
    floor = max(0, size-LIMIT)
    for hi in range(size, floor, -CHUNK):
        lo = max(floor, hi-CHUNK)
        pos = raw_range(segments, lo, hi).rfind(b"\n")
        if pos >= 0:
            return lo+pos+1
    raise ValueError("incomplete record exceeds the sample or read budget")

def align_before(segments, off):
    if boundary(segments,off):
        return off
    floor=max(0,off-CHUNK)
    raw=raw_range(segments,floor,off)
    pos=raw.rfind(b"\n")
    if pos>=0:
        return floor+pos+1
    if floor==0:
        return 0
    raise ValueError("retained boundary exceeds read budget")

def spans(data, lo):
    # Split only on record boundaries. Large individual records are bounded
    # by LIMIT; ordinary appends merge the final short chunk.
    if not data:
        return []
    result, start, count = [], 0, 0
    pos = 0
    while pos < len(data):
        end = data.find(b"\n", pos) + 1
        if end <= pos:
            raise ValueError("incomplete record")
        count += 1
        if end-start >= CHUNK or count >= 128 or end == len(data):
            result.append([lo+start, lo+end, digest(data[start:end]), count])
            start, count = end, 0
        pos = end
    return result

def valid_spans(old):
    last = old["start"]
    if len(old["spans"]) > MAX_CHUNKS or old["end"]-last > LIMIT:
        raise ValueError("retained receipt budget")
    for lo, hi, h, n in old["spans"]:
        if lo != last or not lo < hi <= old["end"] or not re.fullmatch("[0-9a-f]{64}", h) or not 0 < n <= 128:
            raise ValueError("invalid receipt range")
        last = hi
    if last != old["end"]:
        raise ValueError("incomplete receipt")

last_verified = None
def verify_spans(segments, old, all_ranges):
    global last_verified
    valid_spans(old)
    wanted = old["spans"] if all_ranges else old["spans"][-1:]
    if all_ranges and sum(s[3] for s in wanted) > ROWS:
        raise ValueError("retained record budget")
    for i,(lo, hi, h, n) in enumerate(wanted):
        if trace is not None:
            trace["hashedRecords"] += n
        raw=raw_range(segments,lo,hi)
        if (i==0 and not boundary(segments,lo)) or digest(raw)!=h:
            return lo
        last_verified=(lo,hi,h,raw)
    return None

def verify_metadata(identity):
    for path, _, _, meta_hash in identity:
        if meta_hash:
            stream = streams[path]
            stream.seek(0)
            if digest(stream.readline(1024*1024+1)) != meta_hash:
                raise ValueError("lineage metadata changed during sample")

def grown_leaf_size(observed, file):
    if os.path.realpath(file) != observed[-1][0]:
        return None
    for i, obs in enumerate(observed):
        fd_seen = observation(obs[0], os.fstat(streams[obs[0]].fileno()))
        path_seen = observation(obs[0], os.stat(obs[0]))
        if i == len(observed)-1:
            if grew(obs, fd_seen) and (fd_seen == path_seen or grew(fd_seen, path_seen)):
                return path_seen[2]
        elif fd_seen != obs or path_seen != obs:
            return None
    return None

def verified_leaf_size(segments, observed, identity, file, receipt):
    if unchanged(observed, file):
        return observed[-1][2]
    grown = grown_leaf_size(observed, file)
    if grown is None or verify_spans(segments, receipt, True) is not None:
        return None
    # Growth can coincide with an in-place rewrite. Compare the entire
    # retained sample and its lineage, while keeping its original byte cut.
    verify_metadata(identity)
    after = grown_leaf_size(observed, file)
    return after if after is not None and after >= grown else None

def page_start(segments, end, want, budget=LIMIT, row_budget=ROWS, cold_page=False):
    import subprocess
    # Scan backward in bounded windows. On cold open, stop the initial
    # projection at the message target instead of including the whole window.
    start, width, count, rows = end, 1000000, 0, 0
    while start > 0 and count < want:
        lo = max(0, start-width, end-budget)
        at_budget = end-lo >= budget
        data = raw_range(segments, lo, start)
        if lo:
            first = data.find(b"\n")
            if first < 0 or first+1 == len(data):
                if at_budget:
                    raise ValueError("single record exceeds retained byte budget")
                width *= 2
                continue
            lo += first+1
            data = data[first+1:]
        added = data.count(b"\n")
        if rows + added > row_budget:
            keep = row_budget - rows
            data = b"\n".join(data.rsplit(b"\n", keep+1)[-keep-1:])
            lo = start-len(data)
            at_budget = True
        rows += data.count(b"\n")
        remaining = want-count
        p = subprocess.run(["awk", "-v", "base="+str(lo), "-v", "limit="+str(start), "-v", "skip=0", "-v", "count=1",
                            "-v", "newest="+str(remaining if cold_page else 0), sys.argv[1]],
                           input=data, stdout=subprocess.PIPE, check=True, env={**os.environ, "LC_ALL":"C"})
        fields = p.stdout.split(b"\t")
        messages = int(fields[2])
        if cold_page and messages > remaining:
            return int(fields[1])
        count += messages
        start = lo
        if at_budget:
            return start
        width = min(width*2, LIMIT)
    return start

def window_start(segments, old, end, want):
    if verify_spans(segments, old, True) is not None:
        raise ValueError("retained history changed; cannot advance the history window")
    if not boundary(segments,end):
        raise ValueError("incomplete recording")
    return page_start(segments, end, want, WINDOW, WINDOW_ROWS)

def projection(data, lo, hi, source):
    if not data:
        return b""
    if not data.endswith(b"\n") or data.count(b"\n") > ROWS:
        raise ValueError("record budget or incomplete record")
    # Validate even dropped JSON, then project the *same* sampled bytes.
    # Plain small text messages have an exact J-record projection without
    # starting another interpreter/process. Complex events (tool results,
    # media, queues, large calls, etc.) use the existing AWK filter unchanged.
    simple, pieces, pos, messages = True, [], lo, 0
    if trace is not None:
        trace["parsedRecords"] += data.count(b"\n")
    for line in data.split(b"\n")[:-1]:
        record = decode_json(line)
        if not isinstance(record, dict) or not isinstance(record.get("type"), str):
            raise ValueError("malformed provider record")
        if source and source[2] == "claude" and record.get("sessionId", source[4]) != source[4] and not record.get("isSidechain"):
            raise ValueError("Claude session mismatch")
        if simple:
            head = line[:400]
            # These are the existing filter's literal keep/count predicates.
            # Restrict the shortcut to unmodified J output; any ambiguity
            # about AWK's earlier branches or substitutions uses that filter.
            codex = b'"isSidechain":false' not in head and b'"type":"response_item"' in head and b'"type":"message"' in head and record.get("type")=="response_item" and isinstance(record.get("payload"),dict) and record["payload"].get("type")=="message"
            claude = b'"isSidechain":false' in head and record.get("type") in ("assistant","user") and (b'"type":"assistant","uuid"' in line or b'"type":"user","message"' in line)
            simple = (codex or claude) and b'"type":"queue-operation"' not in head and b'"tool_result"' not in line and b'"tool_use"' not in line and b'_call"' not in head and b'"function_call_output"' not in head and b'"custom_tool_call_output"' not in head and b'"data":' not in line and b'"image_url":' not in line and len(line)<=262144
            if simple:
                pieces.append(str(pos).encode()+b"\tJ\t"+line+b"\n")
                messages += int(b'"type":"text"' in line or b'"role":"user","content":"' in line or b'"type":"message"' in head)
        pos += len(line)+1
    if simple:
        out=b"".join(pieces)+("#\t%d\t%d\t%d\n" % (lo,messages,len(pieces))).encode()
    else:
        import subprocess
        p = subprocess.run(["awk", "-v", "base="+str(lo), "-v", "limit="+str(hi), "-v", "skip=0", "-v", "count=0", sys.argv[1]], input=data, stdout=subprocess.PIPE, check=True, env={**os.environ,"LC_ALL":"C"})
        out=p.stdout
    if len(out) > WIRE or out.count(b"\n") > ROWS+1:
        raise ValueError("projection budget")
    return out

def read_sample(file, options):
    global reconciling
    op, old, source = options["op"], options.get("old"), options.get("source")
    reconciling = op == "reconcile"
    segments, identity, observed, history = snapshot_plan(file, source, op != "results")
    open_snapshot(observed, op != "results")
    verify_metadata(identity)
    size = sum(n for _, n in segments)
    ident = identity[-1][1]
    if op == "results":
        if identity != old["identity"] or size < old["end"]:
            raise ValueError("result recording changed")
        valid_spans(old)
        offsets = options["offsets"]
        if not isinstance(offsets, list) or len(offsets)>40 or len(offsets)!=len(set(offsets)):
            raise ValueError("result count budget")
        verified, output = set(), []
        for off in offsets:
            if type(off)!=int or not old["start"]<=off<old["end"] or not boundary(segments, off):
                raise ValueError("unverified result offset")
            span = next((s for s in old["spans"] if s[0]<=off<s[1]), None)
            if span is None:
                raise ValueError("unverified result range")
            lo, hi, h, _ = span
            if lo not in verified:
                if digest(raw_range(segments, lo, hi)) != h:
                    raise ValueError("result range changed")
                verified.add(lo)
            raw = raw_range(segments, off, min(off+65536, old["end"], hi))
            line = raw.split(b"\n", 1)[0]
            output.append(b"\x1e"+str(off).encode()+b"\n"+line+b"\n")
        if not unchanged(observed, file):
            raise ValueError("result recording changed")
        sys.stdout.buffer.write(b"".join(output)+b"#done\n")
        return
    if op == "check":
        if identity != old["identity"] or size < old["end"] or not boundary(segments,old["end"]) or verify_spans(segments, old, options.get("full", False)) is not None:
            raise ValueError("sample changed")
        if source and (not same_processes(source) or options.get("full", False) and discover(source[2], source[0]) != source):
            raise ValueError("writer changed")
        # Verify that the observations did not change during the verification.
        leaf_size = verified_leaf_size(segments, observed, identity, file, old)
        if leaf_size is None:
            raise ValueError("sample changed during verification")
        verified_size = size + leaf_size-observed[-1][2]
        print("#verified" + (" more" if verified_size > old["size"] else ""))
        return
    before = options.get("before")
    if op == "earlier":
        if not old or old["identity"] != identity or before != old["start"] or verify_spans(segments, old, True) is not None:
            raise ValueError("earlier history changed")
        end = before
    else:
        end = complete_end(segments, size)
    if old and (old["identity"] != identity or size < old["end"]):
        # A verified replacement is a page, never an append. For a fixed path
        # identity retirement is explicit even if the following page fails.
        if not unchanged(observed, file):
            raise ValueError("recording changed during sample")
        print("retire "+ident+"\n#done")
        return
    rolling = False
    if old and op != "earlier" and end < old["end"]:
        raise ValueError("verified recording boundary changed")
    if op == "reconcile" and end < size and end == old["end"]:
        raise ValueError("incomplete recording")
    if op in ("page", "earlier"):
        if not boundary(segments,end):
            raise ValueError("incomplete recording")
        start = page_start(segments, end, options["want"], cold_page=op == "page" and options.get("coldPage") is True)
        retain = options.get("retainStart")
        if retain is not None and 0 <= retain < start:
            start=align_before(segments,retain)
            if end-start>LIMIT:
                raise ValueError("retained replacement budget")
        prefix = []
        page = True
    else:
        valid_spans(old)
        full = op == "reconcile" or size == old["size"] and observed != old.get("observed")
        rolling = options.get("allowWindow") is True and end > old["end"] and (end-old["start"] > WINDOW or sum(s[3] for s in old["spans"]) >= WINDOW_ROWS)
        if rolling:
            # Verify the complete old authority before dropping anything. A
            # failed Refresh/rewrite must never be cleared by skipping its bytes.
            reconciling = True
            start = window_start(segments, old, end, options["want"])
            prefix, page = [], True
        else:
            if end-old["start"] > LIMIT:
                raise ValueError("retained history exceeds 32 MiB; reopen recent history to continue")
            if full:
                reconciling = True
            mismatch = verify_spans(segments, old, full)
            if mismatch is not None:
                reconciling = True
                # Full reconciliation of the affected suffix. If an auto boundary
                # changed, check *every* retained chunk before keeping a prefix.
                if not full:
                    mismatch = verify_spans(segments, old, True)
                start = mismatch
                # An overwritten newline can straddle a receipt boundary. Re-read
                # from a known retained boundary, never parse a record fragment.
                while start > old["start"] and not boundary(segments, start):
                    start = next(lo for lo, hi, *_ in old["spans"] if hi == start)
                if not boundary(segments,start):
                    start=align_before(segments,start)
                if end-start>LIMIT:
                    raise ValueError("retained byte budget")
                prefix = [s for s in old["spans"] if s[1] <= start]
                page = False
            else:
                start = old["end"]
                prefix = old["spans"]
                page = False
    raw = raw_range(segments, start, end)
    new_spans = spans(raw, start)
    if not page and options.get("allowWindow") is True and end > old["end"] and sum(s[3] for s in prefix+new_spans) > WINDOW_ROWS:
        reconciling = True
        start = window_start(segments, old, end, options["want"])
        prefix, page, rolling = [], True, True
        raw = raw_range(segments, start, end)
        new_spans = spans(raw, start)
    out = projection(raw, start, end, source)
    if not page and prefix and new_spans and prefix[-1][1]-prefix[-1][0] + len(raw) <= CHUNK and prefix[-1][3] + raw.count(b"\n") <= 128:
        # Coalesce a succession of small appends into a bounded receipt.
        lo, hi, h, _ = prefix[-1]
        if last_verified and last_verified[:3]==(lo,hi,h):
            prev=last_verified[3]
        else:
            prev=raw_range(segments,lo,hi)
            if digest(prev)!=h:
                raise ValueError("boundary changed")
        new_spans = spans(prev+raw, lo)
        prefix = prefix[:-1]
    combined = prefix + new_spans
    if op == "earlier":
        combined += old["spans"]
    receipt = {"path":file, "identity":identity, "start":combined[0][0] if combined else end, "end":old["end"] if op=="earlier" else end,
               "size":size, "spans":combined, "observed":observed}
    valid_spans(receipt)
    if op in ("reconcile", "earlier") and sum(s[3] for s in combined) > ROWS:
        raise ValueError("retained record budget")
    leaf_size = verified_leaf_size(segments, observed, identity, file, receipt)
    if leaf_size is None or source and not same_processes(source):
        raise ValueError("recording changed during sample")
    if op != "earlier" and end < size:
        receipt["incomplete"] = True
    if leaf_size > observed[-1][2]:
        receipt["ahead"] = True
    if page:
        header = ("W" if rolling else "P") + " %d %d %s %s %d" % (start, end, history, ident, size)
    else:
        header = "T %d %d %d %s" % (size, start, end, ident)
    wire = header.encode()+b"\n"+out+b"#receipt\t"+json.dumps(receipt,separators=(",",":")).encode()+b"\n#done\n"
    if len(wire)>WIRE:
        raise ValueError("output budget")
    sys.stdout.buffer.write(wire)

reconciling = False
trace = None
try:
    options = json.loads(sys.argv[3])
    if options.get("trace") is True:
        trace = {"producer":"python","rawRangeBytes":0,"hashedRecords":0,"parsedRecords":0}
    read_sample(sys.argv[2], options)
except Exception as error:
    # Preserve the failure reason on stderr without changing the receipt wire.
    # No provider record or tool output is included in this diagnostic.
    print(json.dumps({"reader_error":type(error).__name__+": "+str(error)[:300]},separators=(",",":")),file=sys.stderr)
    print("partial reconcile" if reconciling else "partial")
    sys.exit(1)
finally:
    if trace is not None:
        print(json.dumps(trace,separators=(",",":")),file=sys.stderr)
`;

// Optional stdlib fast path on a machine already running Bun. Only simple,
// complete small appended records in a single physical file qualify. The
// exact same receipt schema/boundary and observation fences apply. Any
// unsupported event or changed identity falls through to the general reader.
const FAST_APPEND = String.raw`
import {openSync,closeSync,readSync,writeSync,fstatSync,statSync,realpathSync,readFileSync} from "node:fs";
import {createHash} from "node:crypto";
const LIMIT=${RETAINED_BYTES}, WINDOW=${WINDOW_BYTES}, WINDOW_ROWS=${WINDOW_ROWS}, CHUNK=256*1024;
const hash=raw=>createHash("sha256").update(raw).digest("hex");
const [file,request]=process.argv.slice(-2);
let fd;
function require(ok){if(!ok)throw Error("not a healthy small append");}
function observe(path,stat){
    require(typeof stat.mtimeNs==="bigint"&&typeof stat.ctimeNs==="bigint");
    const size=Number(stat.size);
    require(Number.isSafeInteger(size));
    return [path,String(stat.dev)+":"+String(stat.ino),size,String(stat.mtimeNs),String(stat.ctimeNs)];
}
function generation(pid){
    return readFileSync("/proc/"+pid+"/stat","utf8").split(")").at(-1).trim().split(/\s+/)[19];
}
function current(source){
    if(!source)return true;
    return source[5]===file&&generation(source[0])===source[1]&&
      (source[0]===source[7]&&source[1]===source[8]||generation(source[7])===source[8]);
}
function raw(lo,hi){
    require(0<=lo&&lo<=hi&&hi-lo<=LIMIT);
    const bytes=Buffer.alloc(hi-lo);
    require(readSync(fd,bytes,0,bytes.length,lo)===bytes.length);
    return bytes;
}
function plain(line,source){
    const record=JSON.parse(line);
    require(record&&typeof record==="object"&&typeof record.type==="string"&&!Array.isArray(record));
    const head=Buffer.from(line).subarray(0,400).toString();
    const has=(s,b)=>s.includes(b);
    const codex=!has(head,'"isSidechain":false')&&has(head,'"type":"response_item"')&&has(head,'"type":"message"')&&record.type==="response_item"&&record.payload?.type==="message";
    const claude=has(head,'"isSidechain":false')&&["assistant","user"].includes(record.type)&&(has(line,'"type":"assistant","uuid"')||has(line,'"type":"user","message"'));
    require((codex||claude)&&!has(head,'"type":"queue-operation"')&&!has(line,'"tool_result"')&&!has(line,'"tool_use"')&&!has(head,'_call"')&&!has(head,'"function_call_output"')&&!has(head,'"custom_tool_call_output"')&&!has(line,'"data":')&&!has(line,'"image_url":')&&Buffer.byteLength(line)<=262144);
    if(source?.[2]==="claude")require(("sessionId" in record?record.sessionId:source[4])===source[4]);
    return Number(has(line,'"type":"text"')||has(line,'"role":"user","content":"')||has(head,'"type":"message"'));
}
try{
    const options=JSON.parse(request),old=options.old,source=options.source;
    require(options.op==="tail"&&old&&old.path===file&&old.identity.length===1&&old.identity[0][0]===file&&old.size===old.end&&realpathSync(file)===file&&current(source));
    fd=openSync(file,"r");
    const observed=observe(file,fstatSync(fd,{bigint:true})),id=observed[1],size=observed[2];
    require(id===old.identity[0][1]&&(!source||source[6]===id)&&size>old.end&&size-old.end<=65536&&size-old.start<=LIMIT);
    require(!options.allowWindow||size-old.start<=WINDOW);
    const metadata=old.identity[0][3];
    if(metadata){
        let bytes=raw(0,Math.min(size,4096)),nl=bytes.indexOf(10);
        if(nl<0){bytes=raw(0,Math.min(size,1024*1024+1));nl=bytes.indexOf(10);}
        require(nl>=0&&hash(bytes.subarray(0,nl+1))===metadata);
    }
    const spans=old.spans.slice(),last=spans.at(-1);
    let previous=Buffer.alloc(0),checked=0;
    if(last){
        require(last[1]===old.end&&last[1]-last[0]<=CHUNK);
        if(last[0]){require(raw(last[0]-1,last[0])[0]===10);checked++;}
        previous=raw(last[0],last[1]);checked+=previous.length;
        require(hash(previous)===last[2]);
    }else require(old.end===0&&old.start===0);
    const added=raw(old.end,size);checked+=added.length;
    require(added.at(-1)===10);
    const decoded=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(added);
    require(Buffer.byteLength(decoded)===added.length);
    const lines=decoded.slice(0,-1).split("\n");
    require(lines.length<=128);
    let pos=old.end, msgs=0, projected=[];
    for(const line of lines){
        msgs+=plain(line,source);
        projected.push(String(pos)+"\tJ\t"+line+"\n");
        pos+=Buffer.byteLength(line)+1;
    }
    require(pos===size);
    if(last&&previous.length+added.length<=CHUNK&&last[3]+lines.length<=128){
        spans[spans.length-1]=[last[0],size,hash(Buffer.concat([previous,added])),last[3]+lines.length];
    }else spans.push([old.end,size,hash(added),lines.length]);
    require(spans.length<=512);
    require(JSON.stringify(observed)===JSON.stringify(observe(file,fstatSync(fd,{bigint:true})))&&
        JSON.stringify(observed)===JSON.stringify(observe(file,statSync(file,{bigint:true})))&&realpathSync(file)===file&&current(source));
    require(!options.allowWindow||spans.reduce((n,s)=>n+s[3],0)<=WINDOW_ROWS);
    const receipt={path:file,identity:old.identity,start:old.start,end:size,size,spans,observed:[observed]};
    const out="T "+size+" "+old.end+" "+size+" "+id+"\n"+projected.join("")+"#\t"+old.end+"\t"+msgs+"\t"+lines.length+"\n#receipt\t"+JSON.stringify(receipt)+"\n#done\n";
    if(options.trace)writeSync(2,JSON.stringify({producer:"bun-append",rawRangeBytes:checked,hashedRecords:last?.[3]??0,parsedRecords:lines.length})+"\n");
    const wire=Buffer.from(out);
    for(let at=0;at<wire.length;){const n=writeSync(1,wire,at,wire.length-at);require(n>0);at+=n;}
}catch{process.exitCode=75;}
finally{if(fd!==undefined)closeSync(fd);}
`;

// Reads a log on the agent's machine, sending back only what the chat shows. Each kept line
// comes back as "<offset>\t<kind>\t<data>": J a JSON line (images emptied), R a tool result's
// ids only (outputs stay in the file, fetched when a row is opened; "TASK=<id>" when the call
// left a job running in the background), T a call too big to send (its tool name), N a
// background job that ended ("<call id> <task id> <status>"). Lines the chat doesn't show
// (bookkeeping, thinking, requests) stay.
//   log tail <file> <from>            what was added since byte <from>: "T <size> <from> <end>"
//   log page <file> <before> <want>   about <want> messages ending at byte <before> (or the
//                                     last whole line), going back in growing chunks:
//                                     "P <start> <end>" (start 0: the very start)
//   log results <file> <offset>...    the first 64 KB of the lines at those offsets
export const LOG = String.raw`
mode="$1"; f="$2"
[ -f "$f" ] || { echo "missing"; exit 0; }
[ -r "$f" ] || exit 1
X='
BEGIN { pos = base; first = base; msgs = 0 }
{
  off = pos; pos += length($0) + 1
  if (NR == 1 && skip) { first = pos; next }
  line = $0
  head = substr(line, 1, 400)
  claude = index(head, "\"isSidechain\":false") && index(line, "\"type\":\"user\",\"message\"")
  codex = index(head, "\"type\":\"response_item\"")
  # A background job (a shell, a watcher, a helper) that ended: Claude Code notes it the moment it
  # ends, as a message queued for the agent (which may read it much later).
  if (index(head, "\"type\":\"queue-operation\",\"operation\":\"enqueue\"") && index(line, "<task-notification>") && index(line, "<status>")) {
    if (count) next
    u = "-"; k = "-"; st = "-"
    if (match(line, /<tool-use-id>[^<]+/)) u = substr(line, RSTART + 13, RLENGTH - 13)
    if (match(line, /<task-id>[^<]+/)) k = substr(line, RSTART + 9, RLENGTH - 9)
    if (match(line, /<status>[^<]+/)) st = substr(line, RSTART + 8, RLENGTH - 8)
    rows++; print off "\tN\t" u " " k " " st
    # and as a place in the queue below
    if (length(line) <= 262144) { rows++; print off "\tJ\t" line }
    next
  }
  if ((claude && index(line, "\"tool_result\"")) || (codex && (index(head, "\"function_call_output\"") || index(head, "\"custom_tool_call_output\"")))) {
    if (count) next
    ids = ""; t = line
    while (match(t, /"(tool_use_id|call_id)":"[^"]*"/)) { m = substr(t, RSTART, RLENGTH); sub(/^"[a-z_]*":"/, "", m); sub(/"$/, "", m); ids = ids " " m; t = substr(t, RSTART + RLENGTH) }
    # A helper (or job) launched to run on its own: its result came at once, it is not done yet.
    if (index(line, "Async agent launched") || index(line, "running in background")) ids = ids " ASYNC"
    # A shell or watcher left running in the background (or moved there mid-run): its task id.
    if (match(line, /"(backgroundTaskId|taskId)":"[^"]+"/)) { m = substr(line, RSTART, RLENGTH); sub(/^"[A-Za-z]*":"/, "", m); sub(/"$/, "", m); ids = ids " TASK=" m }
    rows++; print off "\tR\t" ids
    # An answer to a question, or words that declined a request: read whole (answers()).
    if (claude && length(line) <= 262144 && ((index(line, "\"answers\":{") && index(line, "\"questions\":[")) || index(line, "wrote in the chat instead: "))) { rows++; print off "\tJ\t" line }
    next
  }
  # The queue of messages typed while Claude Code works: what goes in (the words of the person)
  # and what comes out, so the chat shows them queued at once. (No apostrophes: X is quoted.)
  if (index(head, "\"type\":\"queue-operation\"")) {
    if (count || length(line) > 262144) next
    gsub(/"data":"[^"]*"/, "\"data\":\"\"", line)
    rows++; print off "\tJ\t" line
    next
  }
  keep = 0
  if (index(head, "\"isSidechain\":false")) {
    if (index(line, "\"type\":\"user\",\"message\"") || index(line, "\"type\":\"assistant\",\"uuid\"") || (index(line, "\"type\":\"attachment\",\"uuid\"") && index(line, "\"queued_command\""))) keep = 1
    # what a /fast run in place said (SHEP-181: the chat shows it runs on Fast at once)
    if (index(head, "\"subtype\":\"local_command\"") && index(line, "local-command-stdout")) keep = 1
  } else if (index(head, "\"type\":\"response_item\"")) {
    if (index(head, "\"type\":\"message\"") || index(head, "_call\"")) keep = 1
  } else if (index(head, "\"type\":\"event_msg\"")) {
    if (index(head, "\"task_started\"") || index(head, "\"task_complete\"") || index(head, "\"turn_aborted\"") || index(head, "\"token_count\"") || index(head, "\"thread_settings_applied\"")) keep = 1
  } else if (index(head, "\"type\":\"turn_context\"")) {
    keep = 1
  }
  if (!keep) next
  if (index(line, "\"type\":\"text\"") || index(line, "\"role\":\"user\",\"content\":\"") || index(head, "\"type\":\"message\"")) {
    msgs++
    if (newest) message_end[msgs] = pos
  }
  if (count) next
  gsub(/"data":"[^"]*"/, "\"data\":\"\"", line)
  gsub(/"image_url":"data:[^"]*"/, "\"image_url\":\"\"", line)
  big = (index(line, "\"tool_use\"") || index(head, "_call\"")) ? 32768 : 262144
  if (length(line) > big) {
    nm = ""
    if (match(line, /"name":"[^"]*"/)) nm = substr(line, RSTART + 8, RLENGTH - 9)
    # A call too big to send: its name and its small fields (what the working line says).
    n = split("file_path notebook_path description command pattern url query path activeForm", ks, " ")
    for (k = 1; k <= n; k++) if (match(line, "\"" ks[k] "\":\"[^\"]*")) nm = nm "\037" ks[k] "=" substr(line, RSTART + length(ks[k]) + 4, (RLENGTH - length(ks[k]) - 4 > 200) ? 200 : RLENGTH - length(ks[k]) - 4)
    rows++; print off "\tT\t" nm
    next
  }
  rows++; print off "\tJ\t" line
}
END {
  if (pos != limit) exit 1
  if (first > pos) first = pos
  # Keep non-message records between the preceding message and the first
  # retained message. A page boundary must remain an exact byte offset.
  if (newest && msgs > newest) printf "#\t%.0f\t%d\t%d\n", message_end[msgs-newest], msgs, rows+0
  else print "#\t" first "\t" msgs "\t" rows+0
}'
# Interactive reader protocol, separate from the established projection wire.
if [ "$mode" = receipt ]; then
  generation() {
    [ -z "$1" ] && return 0
    expected="$2"
    IFS= read -r proc_line < "/proc/$1/stat" || return 1
    proc_line=${"$"}{proc_line##*) }
    set -- $proc_line
    [ "$#" -ge 20 ] || return 1
    shift 19
    [ "$1" = "$expected" ]
  }
  if [ "$4" = equal ] && [ -r /proc/self/stat ] && command -v sha256sum >/dev/null 2>&1 &&
     [ "$(TZ=UTC0 stat -Lc '%d:%i %s %y %z' "$f" 2>/dev/null)" = "$5" ] &&
     [ "$(readlink -f "$f")" = "$f" ] && generation "$9" "${"$"}{10}" && generation "${"$"}{11}" "${"$"}{12}"; then
    # Equal only: hash the previous complete tail chunk. No old record is
    # replaced, no new byte is consumed, and this never serves manual Refresh.
    hash=""
    [ "$7" -gt "$6" ] && hash=$(tail -c +$(($6 + 1)) "$f" | head -c $(($7 - $6)) | sha256sum)
    if [ "${"$"}{hash%% *}" = "$8" ] &&
       [ "$(TZ=UTC0 stat -Lc '%d:%i %s %y %z' "$f" 2>/dev/null)" = "$5" ] &&
       generation "$9" "${"$"}{10}" && generation "${"$"}{11}" "${"$"}{12}"; then
      printf 'T %s %s %s %s\n#receipt\t%s\n#done\n' "$7" "$7" "$7" "${"$"}{13}" "${"$"}{14}"
      case "$3" in *'"trace":true'*) printf '{"producer":"shell-equal","rawRangeBytes":%s,"hashedRecords":%s,"parsedRecords":0}\n' "$(($7 - $6))" "${"$"}{15}" >&2;; esac
      exit 0
    fi
  fi
  # An existing Bun runtime can validate/project a simple small append
  # without Python startup. On any refusal, use the same general receipt
  # producer below, inside this single LOG request.
  if [ "$4" = equal ] && [ -r /proc/self/stat ] && command -v bun >/dev/null 2>&1; then
    bun --no-env-file -e "$(cat <<'SHEP_FAST_APPEND'
${FAST_APPEND}
SHEP_FAST_APPEND
)" -- "$f" "$3" && exit 0
  fi
  py=python3
  [ -r /proc/self/stat ] && [ -x /usr/bin/python3 ] && py=/usr/bin/python3
  exec "$py" -S - "$X" "$f" "$3" <<'SHEP_READ_RECEIPT'
${FIND_RECEIPT}
${LOG_RECEIPTS}
SHEP_READ_RECEIPT
  exit $?
fi
snapshot() { stat -Lc '%d:%i %s' "$f" 2>/dev/null || stat -Lf '%d:%i %z' "$f" 2>/dev/null; }
info=$(snapshot) || exit 1
id=$(printf '%s' "$info" | cut -d ' ' -f1)
physical=$(printf '%s' "$info" | cut -d ' ' -f2)
s="$physical"
layout=""
if head -n 1 "$f" | grep -q '"history_base"[[:space:]]*:[[:space:]]*{'; then
  lineage_code=$(cat <<'SHEP_LINEAGE'
${CODEX_LINEAGE}
SHEP_LINEAGE
)
  spec=$(python3 -c "$lineage_code" plan "$f") || { echo "lineage"; exit 1; }
  s=$(printf '%s' "$spec" | cut -d : -f1)
  layout=$(printf '%s' "$spec" | cut -d : -f2-)
fi
bytes() {
  if [ -n "$layout" ]; then
    python3 -c "$lineage_code" raw "$layout" "$1" "$2"
  else
    tail -c +$(($1 + 1)) "$f" | head -c $(($2 - $1))
  fi
}

range() {
  if [ -n "$layout" ]; then
    LC_ALL=C python3 -c "$lineage_code" awk "$layout" "$1" "$2" awk -v base="$1" -v limit="$2" -v skip="$3" -v count="$4" "$X"
  else
    bytes "$1" "$2" | LC_ALL=C awk -v base="$1" -v limit="$2" -v skip="$3" -v count="$4" "$X"
  fi
}
# Walk back to a real newline, even if the unfinished record spans multiple
# scan windows. Never put the next tail cursor in the middle of a record.
completeEnd() {
  hi="$s"; floor="$1"
  while [ "$hi" -gt "$floor" ]; do
    lo=$((hi - 1048576)); [ "$lo" -lt "$floor" ] && lo="$floor"
    if [ "$(bytes $((hi - 1)) "$hi" | wc -l | tr -d ' ')" = 1 ]; then echo "$hi"; return; fi
    part=$(bytes "$lo" "$hi" | LC_ALL=C awk 'END { if (!NR) exit 1; print NR, length($0) }') || return 1
    set -- $part
    if [ "$1" -gt 1 ]; then echo $((hi - $2)); return; fi
    hi="$lo"
  done
  echo "$floor"
}
case "$mode" in
tail)
  o="$3"; [ "$s" -lt "$o" ] && o=0
  e=$(completeEnd "$o") || exit 1
  echo "T $s $o $e $id"
  if [ "$e" -gt "$o" ]; then range "$o" "$e" 0 0 || exit 1; fi
  ;;
page)
  e="$3"; want="$4"
  # Provider storage mode is metadata, not inferred from message text or the
  # filename. The current native revert operates only on paginated history.
  history=$(head -n 1 "$f" | python3 -c '
import json, sys
try:
    record = json.load(sys.stdin)
    mode = record.get("payload", {}).get("history_mode") if record.get("type") == "session_meta" else None
    print(mode if mode in ("paginated", "legacy") else "unknown")
except (ValueError, TypeError, AttributeError):
    print("unknown")
' 2>/dev/null) || history=unknown
  if [ "$e" -ge "$s" ]; then
    e=$(completeEnd 0) || exit 1
  fi
  a="$e"; b="$e"; n=0; c=1000000
  while [ "$a" -gt 0 ] && [ "$n" -lt "$want" ]; do
    lo=$((b - c)); [ "$lo" -lt 0 ] && lo=0
    k=0; [ "$lo" -gt 0 ] && k=1
    r=$(range "$lo" "$b" "$k" 1) || exit 1
    r=$(printf '%s\n' "$r" | tail -n 1)
    first=$(echo "$r" | cut -f2); m=$(echo "$r" | cut -f3)
    if [ "$first" -ge "$b" ] && [ "$lo" -gt 0 ]; then c=$((c * 2)); continue; fi
    n=$((n + m)); a="$first"; b="$first"
    [ "$c" -lt 16000000 ] && c=$((c * 2))
  done
  echo "P $a $e $history $id $s"
  if [ "$e" -gt "$a" ]; then range "$a" "$e" 0 0 || exit 1; fi
  ;;
results)
  shift 2
  for o in "$@"; do
    printf '\036%s\n' "$o"; end=$((o + 65536)); [ "$end" -gt "$s" ] && end="$s"
    if [ "$o" -lt "$end" ]; then
      if [ -n "$layout" ]; then python3 -c "$lineage_code" line "$layout" "$o" "$end" || exit 1
      else bytes "$o" "$end" | head -n 1; fi
    fi
  done
  ;;
esac
# A path can be replaced while a read is in flight. Do not publish its bytes
# with the old file's cursor. Growth, including a partial append, is fine.
info=$(snapshot) || exit 1
[ "$(printf '%s' "$info" | cut -d ' ' -f1)" = "$id" ] || exit 1
[ "$(printf '%s' "$info" | cut -d ' ' -f2)" -ge "$physical" ] || exit 1
[ "$mode" = results ] || echo "#done"`;


const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
const time = (s) => Date.parse(s ?? "") || 0;

// Text Claude Code puts in a user line that the person didn't type.
const INJECTED = /^\s*(<(local-command-|system-reminder|bash-|task-notification|user-memory-input|user-prompt-submit-hook|command-message)|Caveat: The messages below|\[Request interrupted)/;
const CODEX_INJECTED = /^\s*(# AGENTS\.md instructions|<(environment_context|user_instructions|user_shell_command|turn_aborted|subagent_notification|skill|INSTRUCTIONS)\b)/;

// What the person typed, without what the CLI or herdr-core wrapped around it.
// A message another agent sent with `hc send` comes as <hc from="t3 name">text</hc>.
// Reactions travel as Herdr tag lines (taught to agents by session-note.sh):
//   the person  <hc from="person" reaction="👍" to="first words of the message"/>   (or reaction-removed=)
//   the agent   <hc react="👀" to="first words of the person's message"/>   on a line of its own
//               <hc no-reply/>   a reply that is only this shows nothing (<no-reply> too); on an Autopilot
//               wake <hc no-reply why="Waiting on your Accept of TG-2"/> puts its why on the wake's line
//   the agent   <hc suggest="yes, merge it"/>   last on its reply: the person's likely next message, shown as ghost
//               text in the box (suggest on the agent item; only the newest reply's counts, none when it has none)
// Task news Herdr sends an Assistant (herdr-task's news_pass) is one <herdr-news> tag per line:
// each is a news item of its own ({ kind: "news", ref, event, text }), shown as a slim line in
// an Assistant's chat (mods/chat newsLines()); the tags themselves never show.
// None of these lines show in the chat; the reactions show on the messages they name.
// A value ends at the quote before the next attribute or the tag's end, so a quote inside it
// (an agent quoting the person's "words" in to=) doesn't break the line (SHEP-47).
const VALUE = String.raw`"((?:[^"]|"(?!\s*\/>|\s+[\w-]+(?:="|\s*\/>)))*)"`;
const ATTRS = new RegExp(String.raw`\s+([\w-]+)(?:=${VALUE})?`, "gy");
// A tag line: the attributes of the <hc …/> it starts with, and the text after it (rest).
function tagAt(line) {
  const s = line.trim();
  if (!s.startsWith("<hc")) return null;
  const a = {};
  let i = 3;
  for (;;) {
    ATTRS.lastIndex = i;
    const m = ATTRS.exec(s);
    if (!m) break;
    a[m[1]] = m[2] ?? "";
    i = ATTRS.lastIndex;
  }
  const end = /^\s*\/>/.exec(s.slice(i));
  if (!end || i === 3 && !Object.keys(a).length) return null;
  return { a, rest: s.slice(i + end[0].length).trim() };
}
function tagOf(line) {
  const t = tagAt(line);
  return t && !t.rest ? t.a : null;
}
// A message's start, as a reaction names it: its first words, on one line, quotes made curly.
export function excerpt(text, n = 60) {
  const one = String(text ?? "").replace(/[`*_#>]/g, "").replace(/\s+/g, " ").trim().replace(/"/g, "”");
  return one.length > n ? one.slice(0, n - 1).trimEnd() + "…" : one;
}
// Does `text` start with what a reaction's `to` quotes (loose: an agent may shorten it)?
// Quotes don't count: an agent may drop them or make them curly in to= (SHEP-47).
export function names(text, to) {
  const bare = (x) => x.replace(/["“”„]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const a = bare(excerpt(text, 400)), b = bare(String(to ?? "").replace(/…$/, ""));
  if (!b) return false;
  return a.startsWith(b) || (b.length >= 12 && a.includes(b.slice(0, 24)));
}

// The person's reaction lines in a message, and the rest of its text.
function reactionLines(t) {
  const reactions = [], rest = [];
  for (const line of String(t).split("\n")) {
    const a = tagOf(line);
    if (a && (a.reaction || a["reaction-removed"])) reactions.push({ emoji: a.reaction ?? a["reaction-removed"], on: Boolean(a.reaction), to: a.to ?? "" });
    else rest.push(line);
  }
  return { reactions, text: rest.join("\n").trim() };
}

// A reply from the chat: its first line <hc reply-to="first words of the message"/> (older
// replies quoted the message as a "> " blockquote instead; the chat matches those to messages).
function replyOf(t) {
  const lines = String(t).split("\n");
  const a = tagOf(lines[0] ?? "");
  if (a && "reply-to" in a) return { replyTo: a["reply-to"], text: lines.slice(1).join("\n").trim() };
  const m = /^((?:>[^\n]*\n)+)\n*([\s\S]+)$/.exec(String(t));
  if (m) return { quoted: m[1].split("\n").map((l) => l.replace(/^>\s?/, "")).join(" ").trim(), text: m[2].trim() };
  return null;
}

// Where a message has code, fenced (```) or inline (`…`): [[start, end]]. Herdr's own tags never start inside code: a
// role template's or brief's examples there (assistant.md's <herdr-news> lines) are words, not tags (#589). A real
// tag may hold code (a failed check's log): only where it starts counts.
function codeRanges(t) {
  return [...String(t).matchAll(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g)].map((m) => [m.index, m.index + m[0].length]);
}
const inCode = (ranges, at) => ranges.some(([a, b]) => at >= a && at < b);
// t.replace(re, by) for the matches that start outside code.
const replaceOutsideCode = (t, re, by) => {
  const code = codeRanges(t);
  return t.replace(re, (m, ...rest) => (inCode(code, rest.find((x) => typeof x === "number")) ? m : by));
};

// Task news in a message: [{ ref, event, text }], one per <herdr-news task=… event=…> tag.
const unattr = (v) => String(v ?? "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
function newsOf(t) {
  const s = String(t), code = codeRanges(s);
  return [...s.matchAll(/<herdr-news\b([^>]*)>([\s\S]*?)<\/herdr-news\s*>/g)].filter((m) => !inCode(code, m.index)).map(([, a, text]) => ({
    ref: unattr(/\btask="([^"]*)"/.exec(a)?.[1]), event: unattr(/\bevent="([^"]*)"/.exec(a)?.[1]), ...( /\bfolder="([^"]*)"/.test(a) ? { folder: unattr(/\bfolder="([^"]*)"/.exec(a)?.[1]) } : {}), text: text.trim() })).filter((n) => n.ref && n.event);
}

// An Autopilot wake (herdr-task's <herdr-autopilot reason=…>): { reason }, else null. Its words never show; the chat
// shows one quiet line for it (pilotLine()).
// Only a message that is the wake itself (the CLI may wrap it as pasted): an Assistant's brief shows the tag as an example.
function pilotOf(t) {
  const m = /^<herdr-autopilot\b([^>]*)>/.exec(String(t).replace(/<\/?pasted_content\b[^>]*>/g, "").trim());
  return m ? { reason: unattr(/\breason="([^"]*)"/.exec(m[1])?.[1] ?? "") } : null;
}

// A message's words, with the task news it carries (news: shown as their own lines) and the Autopilot wake it is.
function cleanUser(t) {
  const news = newsOf(t), pilot = pilotOf(t);
  const u = cleanWords(t);
  const out = news.length ? { ...(u ?? { text: "" }), news } : u;
  return pilot ? { ...(out ?? { text: "" }), pilot } : out;
}

// Why Autopilot woke, in words: "on schedule", "Run now", "switched on", "HAT-4 is ready" (herdr-task's reasons).
const EVENT_WORDS = { added: "was added", ready: "is ready", failed: "failed", "needs-you": "needs you", merged: "was merged", stalled: "stalled" };
export function pilotWhy(reason) {
  const r = String(reason ?? "").trim();
  if (r === "schedule") return "on schedule";
  if (r === "run now") return "Run now";
  const ev = /^event:([\w-]+)\s+(.+)$/.exec(r);
  if (ev) return `${ev[2]} ${EVENT_WORDS[ev[1]] ?? ev[1]}`;
  return r || "on schedule";
}

// A wake's quiet line in the chat: "Autopilot woke · on schedule", then how it went once that shows in the log:
// its why when it answered <hc no-reply why="…"/> (" · Waiting on your Accept of TG-2", SHEP-40), else " · nothing to
// do" (a bare <hc no-reply/> without looking at anything), " · checked, nothing new" (it looked, then answered that),
// nothing more while it works or once it said something (its words follow as its message).
// item: { kind: "pilot", reason, steps, said, quiet, why }.
export const PILOT_WHY_MAX = 160;
export function pilotLine(item) {
  const head = `Autopilot woke · ${pilotWhy(item?.reason)}`;
  if (item?.said || !item?.quiet) return head;
  const why = String(item.why ?? "").replace(/\s+/g, " ").trim();
  if (why) return `${head} · ${why.length > PILOT_WHY_MAX ? why.slice(0, PILOT_WHY_MAX - 1).trimEnd() + "…" : why}`;
  return `${head} · ${item.steps ? "checked, nothing new" : "nothing to do"}`;
}

function cleanWords(t) {
  const r = reactionLines(t);
  if (r.reactions.length) {
    const u = r.text ? cleanWords(r.text) : null;
    return { ...(u ?? { text: "" }), reactions: r.reactions };
  }
  const cmd = /<command-name>([^<]*)<\/command-name>/.exec(t);
  if (cmd) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1] ?? "";
    return { text: `${cmd[1].trim()} ${args.trim()}`.trim() };
  }
  if (INJECTED.test(t)) return null;
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").replace(/<\/?pasted_content\b[^>]*>\n?/g, "");
  // Another Assistant's message (herdr-task tell-assistant): <herdr-assistant from="mac/t13" machine="mac"
  // space="Home" can-reply="no">text</herdr-assistant>, the whole message (the CLI may wrap it as pasted).
  const peer = /^\s*<herdr-assistant\b([^>]*)>([\s\S]*?)<\/herdr-assistant\s*>\s*$/.exec(t);
  if (peer) {
    const at = (k) => unattr(new RegExp(`\\b${k}="([^"]*)"`).exec(peer[1])?.[1] ?? "");
    const from = at("from");
    if (from) return { text: peer[2].replace(/&lt;\/herdr-assistant/g, "</herdr-assistant").trim(), from,
      assistant: { machine: at("machine"), space: at("space"), reply: at("can-reply") === "yes" } };
  }
  // Task mentions (#4) come with a tag line each for the agent; the chat shows the "#4".
  t = replaceOutsideCode(t, /<hc task="[^"]*"[^>]*>[\s\S]*?<\/hc>\n?/g, "");
  // Herdr's own tags for the agent (<herdr-news>, <herdr-github>, ...), wherever they are in a
  // message: never shown, the words typed around them are. Not in code: a template's examples stay.
  t = replaceOutsideCode(t, /<(herdr-[\w-]+)\b[^>]*>[\s\S]*?<\/\1\s*>\n?/g, "");
  t = replaceOutsideCode(t, /<herdr-[\w-]+\b[^>]*\/>\n?/g, "").trim();
  if (!t) return null;
  // Herdr's own wrapper (other attributes may follow from=, e.g. reach="…").
  const hc = /^<hc\b([^>]*)>([\s\S]*?)<\/hc>$/.exec(t);
  if (hc) {
    const from = /\bfrom="([^"]*)"/.exec(hc[1])?.[1];
    // An artifact's form (mods/artifacts) says which one: "Message from Coverage". Else the
    // whole from= ("t7 herd-12-fix"): the chat names the sender from it (main.js sender()).
    const title = from === "artifact" ? /\btitle="([^"]*)"/.exec(hc[1])?.[1] : null;
    return from ? { text: hc[2].trim(), from: title || from } : null;
  }
  // A message that is one tag from end to end was written by a program, not typed.
  if (/^<([a-z][\w-]*)\b[^>]*>[\s\S]*<\/\1>$/.test(t)) return null;
  // A quote (a reply from the chat) ends where the typed text starts: the CLI may have joined them.
  t = t.replace(/^(>.*)\n(?!>|\n)/gm, "$1\n\n");
  const reply = replyOf(t);
  if (reply?.replyTo !== undefined) return { text: reply.text, replyTo: reply.replyTo };
  if (reply?.quoted) return { text: t, quoted: reply.quoted, rest: reply.text };
  return t ? { text: t } : null;
}

function claudeUser(c) {
  if (typeof c === "string") return cleanUser(c);
  if (!Array.isArray(c) || c.some((b) => b?.type === "tool_result")) return null;
  // Images sent with the message (Claude Code turns an image path into one): counted, and the
  // "[Image #1]" markers it leaves in the text go.
  const images = c.filter((b) => b?.type === "image").length;
  const parts = c.filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => cleanUser(images ? b.text.replace(/\[Image #\d+\]\s*/g, "") : b.text)).filter(Boolean);
  if (!parts.length) return images ? { text: "", images } : null;
  const reactions = parts.flatMap((p) => p.reactions ?? []), news = parts.flatMap((p) => p.news ?? []);
  const pilot = parts.find((p) => p.pilot)?.pilot;
  return { text: parts.map((p) => p.text).filter(Boolean).join("\n\n"), from: parts[0].from, ...(parts[0].assistant ? { assistant: parts[0].assistant } : {}), images, reactions, news, ...(pilot ? { pilot } : {}),
    replyTo: parts[0].replyTo, quoted: parts[0].quoted, rest: parts[0].rest };
}

// Claude Code may show the person a message it wrote mid-turn (before a call) as a short update in other words
// (thinkingDisplay "updates"): what it wrote never reaches the log, nor its <hc react> lines. The update is a
// thinking block the terminal shows as a message, its signature naming it narration ("narration" in base64, at
// each of its three alignments): the chat shows it as the agent's message too. Real thinking stays hidden (empty
// in the log, or "summarized").
const NARRATION = /bmFycmF0aW9u|5hcnJhdGlvb|uYXJyYXRpb2/;
function narration(l, b) {
  if (b?.type !== "thinking" || typeof b.thinking !== "string" || !b.thinking.trim()) return false;
  return l.thinkingDisplay === "updates" || NARRATION.test(String(b.signature ?? "").slice(0, 80));
}

const short = (p) => {
  const s = String(p ?? "");
  const parts = s.split("/").filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join("/") : s;
};
const clip = (s, n = 90) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

// A command that publishes an artifact (mods/artifacts): the chat shows a card for it, found in
// the artifacts' registry by who published it and when.
const ARTIFACT = /\bherdr-artifact\b[^\n|;&]*\b(publish|update)\b/;

// The messages a shell command sends other agents: [{ to, text, how }], how "hc" (`hc send [flags] <terminal>
// <text>`, to a terminal) or "assistant" (`herdr-task tell-assistant <address or space> <text>`). Read with a small
// shell lexer: quotes, escapes, `;` `&&` `||` `|` and new lines between commands, heredoc bodies skipped, and a text
// given as "$VAR" taken from a VAR=… set earlier in the same command. A text it can't know is left out.
const VALUED = new Set(["--if", "--timeout", "--on"]);
export function sendsOf(command) {
  const s = String(command ?? "");
  if (!/\b(hc|herdr-task)\b/.test(s) || !/\b(send|tell-assistant)\b/.test(s)) return [];
  const cmds = [], vars = new Map();
  let words = [], w = null, i = 0, heredocs = [];
  // w: { text, var? (the word was only $NAME) }
  const end = () => { if (w) words.push(w); w = null; };
  const done = () => { end(); if (words.length) cmds.push(words); words = []; };
  const add = (c) => { w ??= { text: "", raw: "" }; w.text += c; };
  while (i < s.length) {
    const c = s[i];
    if (c === "\n") {
      done(); i++;
      // heredoc bodies follow the line that opened them
      for (const tag of heredocs) {
        const close = new RegExp(`^\\t*${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
        const m = close.exec(s.slice(i));
        i = m ? i + m.index + m[0].length + 1 : s.length;
      }
      heredocs = [];
      continue;
    }
    if (c === " " || c === "\t") { end(); i++; continue; }
    if (c === ";" || c === "|" || (c === "&" && s[i - 1] !== ">" && s[i + 1] !== ">")) { done(); i += s[i + 1] === c ? 2 : 1; continue; }
    if (c === "#" && !w) { while (i < s.length && s[i] !== "\n") i++; continue; }
    if (c === "<" && s[i + 1] === "<" && s[i + 2] !== "<") {
      end();
      const m = /^<<-?\s*(['"]?)([\w.-]+)\1/.exec(s.slice(i));
      if (m) { heredocs.push(m[2]); i += m[0].length; continue; }
    }
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      add(s.slice(i + 1, j < 0 ? s.length : j)); w.raw += "'"; i = j < 0 ? s.length : j + 1; continue;
    }
    if (c === '"') {
      let j = i + 1, out = "";
      while (j < s.length && s[j] !== '"') {
        if (s[j] === "\\" && '"\\$`\n'.includes(s[j + 1] ?? "")) { out += s[j + 1] === "\n" ? "" : s[j + 1]; j += 2; }
        else out += s[j++];
      }
      const raw = s.slice(i + 1, j);
      add(out); w.raw += /^\$\{?\w+\}?$/.test(raw) ? raw : "\"";
      i = j + 1; continue;
    }
    if (c === "\\") { add(s[i + 1] ?? ""); w.raw += "\\"; i += 2; continue; }
    add(c); w.raw += c; i++;
  }
  done();
  const out = [];
  for (const cmd of cmds) {
    // NAME=value words before a command (or alone) set a variable for what follows
    let k = 0;
    while (k < cmd.length && /^[A-Za-z_]\w*=/.test(cmd[k].text)) {
      const eq = cmd[k].text.indexOf("=");
      vars.set(cmd[k].text.slice(0, eq), cmd[k].text.slice(eq + 1));
      k++;
    }
    const a = cmd.slice(k).map((x) => {
      const v = /^\$\{?(\w+)\}?$/.exec(x.raw);
      return v ? (vars.has(v[1]) ? vars.get(v[1]) : null) : x.text;
    });
    const prog = String(a[0] ?? "").split("/").pop();
    let rest = null, how = null;
    if (prog === "hc" && a[1] === "send") { rest = a.slice(2); how = "hc"; }
    else if (prog === "herdr-task" && a.includes("tell-assistant")) { rest = a.slice(a.indexOf("tell-assistant") + 1); how = "assistant"; }
    if (!rest) continue;
    const args = [];
    for (let j = 0; j < rest.length; j++) {
      const x = rest[j];
      if (x === null) { args.push(null); continue; }
      if (/^\d*>/.test(x) || x === ">" ) { if (!/^\d*>&?\S/.test(x)) j++; continue; }
      if (x.startsWith("--")) { if (VALUED.has(x)) j++; continue; }
      args.push(x);
    }
    const [to, text] = args;
    if (to && typeof text === "string" && text.trim()) out.push({ to, text: text.trim(), how });
  }
  return out;
}

// One tool call in words: its kind (for the summary) and a line for the open row.
// A command that only waits (hc wait, sleep): what it waits for, in words; else null. While
// it runs the agent is waiting, not busy: a message wakes it (hc wait returns on one).
function waitWords(command, description) {
  const w = /(?:^|[;&|(]\s*)(hc\s+wait\b[^;&|)]*|sleep\s+\d+)/.exec(String(command ?? ""));
  if (!w) return null;
  if (description) return description;
  if (/--children/.test(w[1])) return "Waiting for workers";
  const who = /hc\s+wait\s+([^\s-][^\s]*)/.exec(w[1])?.[1];
  return who ? `Waiting for ${who}` : "Waiting";
}

// A command in a few words: "bun test", "git status".
export const cmdWords = (c) => clip(String(c ?? "").replace(/^(cd [^&;]+(&&|;)\s*)+/, "").split(/\s*(?:&&|\|\||;|\|)\s*/)[0], 48);
const base = (p) => String(p ?? "").split("/").filter(Boolean).pop() ?? "";
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return clip(u, 40); } };

// One tool call in words: its kind (for the summary), a line for the open row, and what it is
// doing (for the working line: "Editing main.js", "Run the auth tests").
function claudeStep(name, input = {}) {
  switch (name) {
    case "Read": return { kind: "read", line: `Read ${short(input.file_path)}`, doing: `Reading ${base(input.file_path)}` };
    case "Edit": case "MultiEdit": case "NotebookEdit":
      return { kind: "edit", line: `Edited ${short(input.file_path ?? input.notebook_path)}`, doing: `Editing ${base(input.file_path ?? input.notebook_path)}` };
    case "Write": return { kind: "edit", line: `Wrote ${short(input.file_path)}`, doing: `Writing ${base(input.file_path)}` };
    case "Bash": {
      const line = input.description ? `${input.description}: ${clip(input.command, 80)}` : `Ran ${clip(input.command, 80)}`;
      // `shell`: what it is, should it move to the background mid-run (Claude Code does so when a
      // message comes while it runs).
      const shell = { kind: "shell", label: input.description || cmdWords(input.command), cmd: String(input.command ?? "") };
      // A job left running in the background: the turn goes on; the chat watches the job.
      if (input.run_in_background) return { kind: "run", line, doing: `Started ${shell.label}`, bg: shell, shell };
      const wait = waitWords(input.command, input.description);
      return { kind: "run", line, doing: wait ?? (input.description || `Running ${cmdWords(input.command)}`), waiting: Boolean(wait), shell };
    }
    // A watcher runs its command in the background and tells the agent each line it prints.
    case "Monitor": return { kind: "tool", line: `Watched ${clip(input.description ?? input.command, 70)}`,
      doing: `Watching ${clip(input.description ?? input.command ?? "", 50)}`.trim(), waiting: true,
      bg: { kind: "monitor", label: clip(input.description || cmdWords(input.command), 60), cmd: String(input.command ?? "") } };
    case "Grep": return { kind: "search", line: `Searched for “${clip(input.pattern, 50)}”`, doing: `Searching for “${clip(input.pattern, 40)}”` };
    case "Glob": return { kind: "search", line: `Looked for ${clip(input.pattern, 60)}`, doing: `Looking for ${clip(input.pattern, 40)}` };
    case "WebSearch": return { kind: "web", line: `Searched the web for “${clip(input.query, 60)}”`, doing: `Searching the web for “${clip(input.query, 40)}”` };
    case "WebFetch": return { kind: "web", line: `Opened ${clip(input.url, 80)}`, doing: `Reading ${host(input.url)}` };
    // A helper it waits on (one launched to run on its own answers at once: then the call is over).
    case "Agent": case "Task": return { kind: "agent", line: `Asked a helper: ${clip(input.description, 70)}`,
      doing: input.description ? `Waiting for helper: ${clip(input.description, 50)}` : "Waiting for a helper", waiting: true };
    case "TodoWrite": {
      const now = (Array.isArray(input.todos) ? input.todos : []).find((x) => x?.status === "in_progress");
      return { kind: "plan", line: "Updated its plan", doing: clip(now?.activeForm || now?.content, 60) || "Planning" };
    }
    case "TaskCreate": case "TaskUpdate": return { kind: "plan", line: "Updated its plan", doing: clip(input.activeForm, 60) || "Planning" };
    case "AskUserQuestion": return null;
  }
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name);
  if (mcp) return { kind: "tool", line: `Used ${mcp[1]}: ${mcp[2]}`, doing: `${mcp[2].replace(/[_-]+/g, " ")} (${mcp[1]})` };
  return { kind: "tool", line: `Used ${name}`, doing: input.description ? clip(input.description, 60) : `Using ${name}` };
}

// A Codex call's shell command(s), as one text (sendsOf reads it), else "".
function codexCommand(args) {
  let a = args;
  if (typeof a === "string") { try { a = JSON.parse(a); } catch { return a; } }
  if (!a || typeof a !== "object") return "";
  const c = a.cmd ?? a.command ?? a.input ?? "";
  return Array.isArray(c) ? (/^(ba|z)?sh$/.test(c[0]) && c[1]?.startsWith("-") ? c.slice(2).join(" ") : c.map((x) => /\s/.test(x) ? `'${String(x).replace(/'/g, "'\\''")}'` : x).join(" ")) : String(c);
}

function codexStep(name, args) {
  let a = args;
  if (typeof a === "string") a = parse(a) ?? { input: a };
  a = a ?? {};
  if (name === "shell" || name === "exec_command" || name === "local_shell" || name === "container.exec") {
    const cmd = Array.isArray(a.command) ? a.command.join(" ") : a.cmd ?? a.command ?? "";
    const plain = String(cmd).replace(/^(bash|sh|zsh) -l?c /, "");
    const wait = waitWords(plain);
    return { kind: "run", line: `Ran ${clip(plain, 80)}`, doing: wait ?? `Running ${cmdWords(plain)}`, waiting: Boolean(wait) };
  }
  if (name === "exec") {
    // Code mode: a script that runs commands (tools.exec_command({cmd: "..."})).
    const cmds = [...String(a.input ?? args ?? "").matchAll(/exec_command\(\{\s*cmd:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\"/g, '"'));
    if (cmds.length) return { kind: "run", line: cmds.map((c) => `Ran ${clip(c, 80)}`).join("\n"), doing: `Running ${cmdWords(cmds[cmds.length - 1])}`, count: cmds.length };
    return { kind: "run", line: "Ran a script", doing: "Running a script" };
  }
  if (name === "apply_patch") {
    const files = [...String(a.input ?? args ?? "").matchAll(/\*\*\* (?:Update|Add|Delete) File: (.+)/g)].map((m) => short(m[1]));
    return { kind: "edit", line: files.length ? `Edited ${files.join(", ")}` : "Edited files", doing: files.length ? `Editing ${files.map(base).slice(0, 3).join(", ")}` : "Editing files", count: Math.max(1, files.length) };
  }
  if (name === "web_search" || name === "web.run") return { kind: "web", line: "Searched the web", doing: "Searching the web" };
  if (name === "update_plan") return { kind: "plan", line: "Updated its plan", doing: "Planning" };
  if (name === "spawn_agent") return { kind: "agent", line: `Asked a helper: ${clip(a.task ?? a.message ?? a.prompt ?? "", 70)}`, doing: "Starting a helper", spawn: clip(a.task ?? a.message ?? a.prompt ?? "a helper", 60) };
  if (name === "wait_agent") return { kind: "agent", line: "Waited for helpers", doing: "Waiting for helpers", waiting: true };
  return { kind: "tool", line: `Used ${name}`, doing: `Using ${name}` };
}

// The conversation in one log, built from LOG's records ({ off, kind, data }) in file order.
// Items (ids come from byte offsets, so they stay the same when earlier pages are added):
//   { kind: "user", id, text, from?, at, images, paths? }   { kind: "agent", id, text, at, suggest? }
//   (images: how many were sent; paths: where the ones Claude Code read from files came from;
//   replyTo: the start of the message it answers)
//   { kind: "mark", id }  (a message of only reactions: ends the turn, shows nothing)
//   { kind: "news", id, at, ref, event, text }  (one line of task news Herdr told an Assistant)
//   { kind: "sent", id, at, to, text, how }  (a message the agent sent another agent: sendsOf())
//   a user item's from: who sent it (another agent's address); assistant: { machine, space, reply } when it is
//   another Assistant's (<herdr-assistant>)
//   { kind: "pilot", id, at, reason, steps, said, quiet }  (an Autopilot wake, its quiet line: pilotLine())
//   { kind: "tools", id, steps: [{ id, kind, line, out? }] }  (calls in a row, between texts;
//                                             out: where the call's result line is)
//   { kind: "ask", id, text, questions?, closed? }  (the agent's own question tool, Codex's with its questions; closed once its dialog
//                                          is gone: "answered" | "dismissed")   { kind: "error", id, text }
// `doing` is what it does right now (the last call not answered yet), for the status line.
// `meta` is what the agent runs on, from its newest lines: { model, effort, speed, used, window }
// (used: tokens in its context window now; window: that window's size when the log says it;
// at: when the model was last named).
// What a Claude Code /model, /effort or /fast said it switched to (its <local-command-stdout>), as log meta: the model as
// the id its turns name ("Set model to `Opus 5.5 (1M context)`" → claude-opus-5-5, alias claude-opus-5-5[1m]: the
// row, 1M or not), the level, the speed; or null.
export function claudeSwitch(text) {
  const t = String(text ?? "").replace(/<\/?local-command-stdout>/g, "");
  let m = /^Set model to `?([A-Z][a-z]+) (\d+)(?:\.(\d+))?(?: \(([^)]*)\))?`?/.exec(t);
  if (m) {
    const model = `claude-${m[1].toLowerCase()}-${m[2]}${m[3] ? `-${m[3]}` : ""}`;
    return { model, alias: /1M/i.test(m[4] ?? "") ? `${model}[1m]` : model };
  }
  m = /^(?:Set effort level to|Effort level set to) (\w+)/.exec(t);
  if (m) return { effort: m[1] };
  m = /^Fast mode (ON|OFF)\b/.exec(t);
  if (m) return { speed: m[1] === "ON" ? "fast" : "standard" };
  return null;
}

export class Conversation {
  constructor(kind) {
    this.kind = kind;
    this.items = [];
    // The Autopilot wake whose turn runs now (its line fills in as it goes: pilotLine()).
    this.pilot = null;
    this.replies = new Map();
    this.calls = new Map();
    this.open = new Map();
    this.doing = null;
    this.meta = {};
    // Reactions by message id: [{ emoji, by: "you" | "agent" }].
    this.reactions = new Map();
    // The suggested next message the agent's words so far ended with (agentText), until the reply takes it.
    this.suggestion = null;
    // Calls that only wait, while open (`waiting`: the newest open call is one); and the jobs
    // the agent left running in the background, until their end is logged: { id (its call),
    // task (Claude Code's task id, once its result says), kind: "shell" | "monitor", label, cmd,
    // at } (core/bg-jobs.js checks they still run). `stops`: the agent's own TaskStop calls.
    this.waits = new Set();
    this.waiting = false;
    this.bg = [];
    this.stops = new Map();
    // Claude Code's own helpers (Agent/Task calls) by call id: { desc, done }. One launched to
    // run on its own is done when its task-notification comes.
    this.helpers = new Map();
    this.questions = new Map();
    // Exact async replies can precede their calls in a retained/partial history.
    this.asyncReplies = new Map();
    // Claude Code's queue of what was typed while it works, in order: { id, raw, at, text?,
    // images? } (text only for the person's words; a job's end has a place too).
    this.queue = [];
  }

  // An append transaction must never mutate the published prefix. Keep
  // immutable messages by reference; copy the mutable tail and every object
  // still addressable by a later result, question, reply or pilot event.
  fork() {
    const next = Object.assign(new Conversation(this.kind), this);
    const steps = new Map([...this.calls.values()].map(s => [s, { ...s }]));
    const mutable = new Set(this.questions.values());
    if (this.pilot) mutable.add(this.pilot);
    const last = this.items.at(-1);
    if (last && (last.kind === "tools" || this.kind === "claude" && ["user", "agent"].includes(last.kind))) mutable.add(last);
    const copies = new Map();
    next.items = this.items.map(item => {
      let copy = mutable.has(item) ? { ...item } : item;
      if (item.kind === "tools" && (copy !== item || item.steps.some(s => steps.has(s)))) {
        copy = { ...item, steps: item.steps.map(s => steps.get(s) ?? s) };
      } else if (copy !== item && item.paths) copy.paths = [...item.paths];
      if (copy !== item) copies.set(item, copy);
      return copy;
    });
    const remap = map => new Map([...map].map(([k, v]) => [k, copies.get(v) ?? v]));
    next.pilot = copies.get(this.pilot) ?? this.pilot;
    next.replies = remap(this.replies);
    next.questions = remap(this.questions);
    next.asyncReplies = new Map(this.asyncReplies);
    next.calls = new Map([...this.calls].map(([k, v]) => [k, steps.get(v)]));
    next.open = new Map(this.open);
    next.waits = new Set(this.waits);
    next.stops = new Map(this.stops);
    next.reactions = new Map(this.reactions); // react replaces the value, never modifies it
    next.bg = this.bg.map(j => ({ ...j }));
    next.helpers = new Map([...this.helpers].map(([k, v]) => [k, { ...v }]));
    next.queue = [...this.queue];
    return next;
  }

  push(item) {
    this.items.push(item);
    return item;
  }

  // The messages a command sent other agents (sendsOf), each its own item after the call's row:
  // { kind: "sent", id, at, to, text, how }.
  sent(command, off, at) {
    // A send tried again (`|| hc send …`, or `--force` after a refusal) shows once: one already sent this turn.
    const turn = this.items.slice(this.items.findLastIndex((x) => x.kind === "user" || x.kind === "mark") + 1);
    sendsOf(command).forEach((m, i) => {
      if (!turn.some((x) => x.kind === "sent" && x.to === m.to && x.text === m.text)) turn.push(this.push({ kind: "sent", id: `s${off}:${i}`, at, ...m }) ?? m);
    });
  }

  // Tool calls in a row join the last item when it is a tools row.
  step(id, off, st, helper = null) {
    if (!st) return;
    const last = this.items[this.items.length - 1];
    const s = { id, kind: st.kind, line: st.line, count: st.count ?? 1, helper, ...(st.shell ? { shell: st.shell, at: st.at } : {}) };
    if (last?.kind === "tools") last.steps.push(s);
    else this.push({ kind: "tools", id: `t${off}`, steps: [s] });
    if (this.pilot) this.pilot.steps++;
    this.calls.set(id, s);
    this.open.set(id, st.doing);
    if (st.waiting) this.waits.add(id);
    if (st.bg) this.bg = [...this.bg.slice(-20), { id, ...st.bg, at: st.at ?? Date.now() }];
    if (this.open.size > 50) this.open.delete(this.open.keys().next().value);
    this.doing = st.doing;
    this.waiting = Boolean(st.waiting);
  }

  // The agent's own question, by its call id: once the call has its result the dialog is gone,
  // answered or not (`closed`: "answered" | "dismissed").
  asked(id, item) {
    this.push(item);
    this.questions.set(id, item);
    if (this.questions.size > 20) this.questions.delete(this.questions.keys().next().value);
  }

  done(id, off) {
    const q = this.questions.get(id);
    if (q && !q.async) q.closed ??= "dismissed";
    const s = this.calls.get(id);
    if (s) { s.out = off; this.calls.delete(id); }
    this.waits.delete(id);
    if (!this.open.delete(id)) return;
    this.doing = this.open.size ? [...this.open.values()].pop() : null;
    this.waiting = this.open.size ? this.waits.has([...this.open.keys()].pop()) : false;
  }

  user(id, u) {
    this.waiting = false;
    // taken from the queue: it shows as said now
    const q = u?.text ? this.queue.findIndex((x) => x.text === u.text) : -1;
    if (q >= 0) this.queue.splice(q, 1);
    for (const r of u?.reactions ?? []) this.react("you", r);
    // Task news: an item per line, at the moment Herdr told it.
    (u?.news ?? []).forEach((n, i) => this.push({ kind: "news", id: `${id}:n${i}`, at: u.at, ...n }));
    // An Autopilot wake: its line, which what the Assistant then does fills in (pilotLine()); anything else said to it
    // ends that wake's watch.
    this.pilot = null;
    if (u?.pilot) {
      this.pilot = { kind: "pilot", id: `${id}:p`, at: u.at, reason: u.pilot.reason, steps: 0, said: false, quiet: false };
      this.push(this.pilot);
    }
    // Only reactions: nothing to show, but the agent's turn before it is over (its actions and
    // pills stay while it answers, and its answer is a turn of its own).
    if (!u?.text && !u?.images) { if (u?.reactions?.length) this.push({ kind: "mark", id }); return; }
    // A reply names the message it answers. An old blockquote reply counts when it matches an
    // earlier message's start; else it stays a quote.
    let text = u.text, replyTo = u.replyTo ?? null;
    if (u.quoted && this.items.some((x) => (x.kind === "user" || x.kind === "agent") && x.text && names(x.text, u.quoted.slice(0, 60)))) {
      replyTo = u.quoted;
      text = u.rest;
    }
    this.push({ kind: "user", id, text, replyTo, from: u.from, ...(u.assistant ? { assistant: u.assistant } : {}), at: u.at, images: u.images || 0 });
    this.doing = null;
  }

  // A change to Claude Code's queue: enqueue adds, dequeue takes the oldest, remove takes that
  // one (taken in mid-turn).
  queueOp(l, off) {
    const c = typeof l.content === "string" ? l.content : "";
    if (l.operation === "enqueue") {
      // its pictures are "[Image #1]" markers in the words there
      const images = (c.match(/\[Image #\d+\]/g) ?? []).length;
      const u = c && !c.includes("<task-notification>") ? claudeUser(c.replace(/\[Image #\d+\]\s*/g, "")) : null;
      if (u || images) this.queue.push({ id: `q${off}`, raw: c, at: time(l.timestamp), text: u?.text ?? "", images });
      else this.queue.push({ id: `q${off}`, raw: c, at: time(l.timestamp) });
      if (this.queue.length > 50) this.queue.shift();
    } else if (l.operation === "dequeue" || !c) this.queue.shift();
    else {
      const i = this.queue.findIndex((x) => x.raw === c);
      if (i >= 0) this.queue.splice(i, 1);
    }
  }

  // What the person typed that waits in the queue for the agent to take: [{ id, text, images, at }].
  queued() {
    return this.queue.filter((x) => x.text !== undefined);
  }

  // The helpers still running: [{ desc }]. One silent for three hours is taken as gone (its
  // session ended without telling).
  running() {
    const old = Date.now() - 3 * 3600000;
    return [...this.helpers.values()].filter((h) => !h.done && (!h.at || h.at > old));
  }

  // A call that left a job running in the background (its result named the task): a shell started
  // so, or one moved there mid-run, gets its task id.
  backgrounded(id, task) {
    const j = this.bg.find((x) => x.id === id);
    if (j) { j.task = task; return; }
    const s = this.calls.get(id);
    if (s?.shell) this.bg = [...this.bg.slice(-20), { id, task, ...s.shell, at: s.at ?? Date.now() }];
  }

  // A background job ended (by its call id or its task id): a shell, a watcher, a helper.
  ended(id, task) {
    if (id) { const h = this.helpers.get(id); if (h) h.done = true; }
    this.bg = this.bg.filter((j) => !(id && j.id === id) && !(task && j.task === task));
  }

  // Claude Code's note to the agent that a job ended (<task-notification>). A watcher's note of
  // one line it printed (no status) isn't an end.
  notified(text) {
    const id = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(text)?.[1];
    const task = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1];
    if (id || (task && /<status>/.test(text))) this.ended(id ?? null, /<status>/.test(text) ? task ?? null : null);
  }

  // What the person wrote to answer the agent, as their own message right after its question:
  // a question's answer in their words (an option picked on the card is not a message), or the
  // words that declined a request (mods/chat cards.js replyWith()).
  answers(l, off) {
    const at = time(l.timestamp);
    const said = [];
    const r = l.toolUseResult;
    if (r && typeof r === "object" && r.answers && typeof r.answers === "object") {
      const qs = Array.isArray(r.questions) ? r.questions : [];
      for (const [q, a] of Object.entries(r.answers)) {
        const labels = (qs.find((x) => x?.question === q)?.options ?? []).flatMap((o) => {
          const l = String(o?.label ?? o).trim();
          return [l, l.replace(/\s*\(recommended\)\s*$/i, "")];
        });
        const picked = String(a ?? "").split(",").map((x) => x.trim()).filter(Boolean);
        if (a && !(picked.length && picked.every((x) => labels.includes(x)))) said.push(String(a).trim());
      }
    }
    for (const b of l.message.content) {
      if (b?.type !== "tool_result") continue;
      // Its question got an answer: picked, written, or words from the chat (not dismissed).
      const q = this.questions.get(String(b.tool_use_id ?? ""));
      if (q) q.closed = "answered";
      const c = typeof b.content === "string" ? b.content : Array.isArray(b.content) ? b.content.map((x) => x?.text ?? "").join("\n") : "";
      const m = /wrote in the chat instead: ([\s\S]*)$/.exec(c);
      if (m && m[1].trim()) said.push(m[1].trim());
    }
    if (said.length) { this.waiting = false; this.push({ kind: "user", id: `ua${off}`, text: said.join("\n\n"), at, answer: true }); }
  }

  // A reaction lands on the latest message its `to` names: any message for the person's
  // reactions, the person's for the agent's.
  react(by, r) {
    const kinds = by === "you" ? ["agent", "user"] : ["user"];
    const target = [...this.items].reverse().find((x) => kinds.includes(x.kind) && x.text && names(x.text, r.to));
    if (!target) return;
    const list = (this.reactions.get(target.id) ?? []).filter((x) => !(x.by === by && x.emoji === r.emoji));
    if (r.on !== false) list.push({ emoji: r.emoji, by });
    this.reactions.set(target.id, list);
  }

  // The suggested next message a reply ends with: { suggest } for its item, else nothing. Taken once.
  takeSuggest() {
    const s = this.suggestion;
    this.suggestion = null;
    return s ? { suggest: s } : {};
  }

  // What the agent wrote, without its reaction and no-reply lines (those act instead).
  agentText(text) {
    const out = [];
    // the newest words decide: a suggestion belongs to the reply it ends, never to an earlier block's words
    this.suggestion = null;
    let fenced = false;
    for (const line of String(text).split("\n")) {
      // The suggestion line: kept for the reply (takeSuggest), never shown. An empty one counts as none; in a code
      // block it is just words.
      if (line.trim().startsWith("```")) fenced = !fenced;
      const sug = !fenced ? tagOf(line) : null;
      if (sug && "suggest" in sug) { this.suggestion = unattr(sug.suggest).trim() || null; continue; }
      // A react tag also counts at the start of a paragraph, its words after it on the same line;
      // one that still doesn't read (a broken tag) never shows as text either, only what follows it.
      const t = /^\s*<hc\s/.test(line) ? tagAt(line) : null;
      if (t?.a.react || /^\s*<hc\s+react=/.test(line)) {
        const end = line.indexOf("/>");
        if (t?.a.react) this.react("agent", { emoji: t.a.react, to: t.a.to ?? "", on: true });
        const rest = t ? t.rest : end < 0 ? "" : line.slice(end + 2).trim();
        if (rest) out.push(rest);
        continue;
      }
      const a = tagOf(line);
      // <no-reply> too (an Assistant's answer to task news it has nothing to add to).
      if (!(a && "no-reply" in a) && !/^<hc\s+no-reply\s*\/>/.test(line.trim()) && !/^<\/?no-reply\b/.test(line.trim())) out.push(line);
      else if (this.pilot) { this.pilot.quiet = true; if (a?.why) this.pilot.why = unattr(a.why); }
    }
    const said = out.join("\n").trim();
    if (said && this.pilot) this.pilot.said = true;
    return said;
  }

  feed(records) {
    for (const r of records) {
      if (r.kind === "R") {
        const ids = r.data.split(" ").filter(Boolean);
        const async = ids.includes("ASYNC");
        const task = ids.find((x) => x.startsWith("TASK="))?.slice(5);
        for (const id of ids) {
          if (id === "ASYNC" || id.startsWith("TASK=")) continue;
          if (task) this.backgrounded(id, task);
          // A background call answered without a task id never started (cancelled, denied, failed): no job.
          else this.bg = this.bg.filter((j) => j.id !== id || j.task);
          // The agent stopped a job itself (TaskStop): gone once that call is answered.
          if (this.stops.has(id)) { this.ended(null, this.stops.get(id)); this.stops.delete(id); }
          // A helper that answered (not one launched to run on its own) is done.
          const h = this.helpers.get(id);
          if (h && !async) h.done = true;
          this.done(id, r.off);
        }
        continue;
      }
      if (r.kind === "N") {
        const [id, task] = r.data.split(" ").map((x) => (x === "-" ? null : x));
        this.ended(id ?? null, task ?? null);
        continue;
      }
      if (r.kind === "T") {
        // A call too big to send whole: its name and small fields ("file_path=…").
        const [name, ...fields] = r.data.split("\x1f");
        const input = Object.fromEntries(fields.map((f) => { const i = f.indexOf("="); let v = f.slice(i + 1); try { v = JSON.parse(`"${v.replace(/\\$/, "")}"`); } catch {} return [f.slice(0, i), v]; }));
        if (name) this.step(`big${r.off}`, r.off, claudeStep(name, input) ?? { kind: "tool", line: `Used ${name}`, doing: "Working" });
        continue;
      }
      const l = parse(r.data);
      if (!l || typeof l !== "object") continue;
      if (this.kind === "codex") this.codex(l, r.off); else this.claude(l, r.off);
    }
  }

  claude(l, off) {
    if (l.isSidechain) return;
    // a /model, /effort or /fast run in place (SHEP-181): what it runs on from now, before its next turn says so
    const local = l.type === "user" && typeof l.message?.content === "string" ? l.message.content : l.type === "system" && l.subtype === "local_command" && typeof l.content === "string" ? l.content : null;
    if (local?.startsWith("<local-command-stdout>")) {
      const meta = claudeSwitch(local);
      if (meta) this.meta = { ...this.meta, ...meta, at: time(l.timestamp) };
    }
    if (l.type === "queue-operation") { this.queueOp(l, off); return; }
    if (l.type === "user" && l.origin?.kind === "task-notification") {
      // A helper or a background job finished (Claude Code tells the agent so): it's done.
      const c = l.message?.content;
      this.notified(typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text ?? "").join("\n") : "");
      return;
    }
    if (l.type === "user") {
      // After a message with images, Claude Code notes where each came from: the chat shows them.
      if (l.isMeta) {
        const c = l.message?.content;
        const texts = typeof c === "string" ? [c] : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text) : [];
        const last = this.items[this.items.length - 1];
        for (const t of texts) {
          const m = /^\[Image: source: (.+)\]$/.exec(String(t ?? "").trim());
          if (m && last?.kind === "user") (last.paths ??= []).push(m[1]);
        }
        return;
      }
      if (l.isCompactSummary || l.isVisibleInTranscriptOnly) return;
      if (Array.isArray(l.message?.content) && l.message.content.some((b) => b?.type === "tool_result")) { this.answers(l, off); return; }
      if (l.origin?.kind && l.origin.kind !== "human") return;
      const u = claudeUser(l.message?.content);
      if (u) this.user(`u${off}`, { ...u, at: time(l.timestamp) });
    } else if (l.type === "attachment" && l.attachment?.type === "queued_command") {
      // A message typed while the agent was busy, taken in mid-turn.
      const a = l.attachment;
      // Or a job's end, read by the agent mid-turn.
      if (a.commandMode === "task-notification") { this.notified(String(a.prompt ?? "")); return; }
      if (a.commandMode !== "prompt" || (a.origin?.kind && a.origin.kind !== "human")) return;
      const u = claudeUser(a.prompt);
      if (u) this.user(`u${off}`, { ...u, at: time(a.timestamp ?? l.timestamp) });
    } else if (l.type === "assistant") {
      if (l.isApiErrorMessage) {
        const err = (l.message?.content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join("\n");
        if (err) this.push({ kind: "error", id: `e${off}`, text: err });
        return;
      }
      const m = l.message ?? {};
      const id = String(m.id ?? l.uuid);
      if (m.model && m.model !== "<synthetic>") {
        const u = m.usage ?? {};
        const used = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
        this.meta = { ...this.meta, model: m.model, effort: l.perTurnEffort ?? this.meta.effort, speed: u.speed ?? this.meta.speed, used: used || this.meta.used, at: time(l.timestamp) };
      }
      for (const b of Array.isArray(m.content) ? m.content : []) {
        const told = narration(l, b);
        if (b?.type === "thinking" && !told && !this.open.size) this.doing = "Thinking";
        const said = b?.type === "text" ? this.agentText(b.text ?? "") : told ? this.agentText(b.thinking) : "";
        if (said) {
          // One reply can be written over several lines with the same id.
          const prev = this.replies.get(id);
          if (prev && this.items[this.items.length - 1] === prev) {
            prev.text += "\n\n" + said;
            // the newest words' suggestion, if they end with one
            delete prev.suggest;
            Object.assign(prev, this.takeSuggest());
          } else {
            const item = { kind: "agent", id: `a${off}`, text: said, at: time(l.timestamp), ...this.takeSuggest() };
            this.replies.set(id, item);
            if (this.replies.size > 20) this.replies.delete(this.replies.keys().next().value);
            this.push(item);
          }
        } else if (b?.type === "tool_use") {
          if (b.name === "AskUserQuestion") {
            const qs = Array.isArray(b.input?.questions) ? b.input.questions : [];
            const text = qs.map((q) => q?.question).filter(Boolean).join("\n\n");
            if (text) this.asked(String(b.id), { kind: "ask", id: `q${off}`, text });
            this.open.set(b.id, "Asking you something");
            this.doing = "Asking you something";
          } else {
            if (b.name === "Agent" || b.name === "Task") this.helpers.set(String(b.id), { desc: String(b.input?.description ?? "a helper"), done: false, at: time(l.timestamp) });
            if (b.name === "TaskStop" || b.name === "KillShell") {
              this.stops.set(String(b.id), String(b.input?.task_id ?? b.input?.shell_id ?? ""));
              if (this.stops.size > 20) this.stops.delete(this.stops.keys().next().value);
            }
            const st = claudeStep(String(b.name ?? ""), b.input ?? {});
            if (st) st.at = time(l.timestamp) || Date.now();
            this.step(String(b.id), off, st, b.name === "Agent" || b.name === "Task" ? String(b.id) : null);
            if (b.name === "Bash" && ARTIFACT.test(String(b.input?.command ?? ""))) this.push({ kind: "artifact", id: `art${off}`, at: time(l.timestamp) });
            if (b.name === "Bash") this.sent(String(b.input?.command ?? ""), off, time(l.timestamp));
          }
        }
      }
    }
  }

  codex(l, off) {
    const p = l.payload;
    if (!p || typeof p !== "object") return;
    if (l.type === "response_item") {
      if (p.type === "message" && p.role === "user") {
        const items = Array.isArray(p.content) ? p.content : [];
        const kinds = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
        const segments = items.map((it, i) => {
          if (it?.type !== "input_text" || typeof it.text !== "string") return "";
          if (Array.isArray(kinds) && kinds.length === items.length) {
            if (kinds[i] === "user.text") return it.text.trim();
            // Terminal answers are contextual user fragments, not user.text.
            // Admit only their exact, validated reply envelope; other injected
            // contexts (and malformed answered-question fragments) stay hidden.
            return kinds[i] === "user.answered_question" && questionReplies(it.text).length ? it.text.trim() : "";
          }
          return CODEX_INJECTED.test(it.text) ? "" : it.text.trim();
        }).filter(Boolean);
        // A terminal turn can contain ordinary words alongside several answer
        // fragments. Parse each independently instead of joining their envelopes.
        const parsed = segments.map(segment => ({ text: segment, replies: questionReplies(segment) }));
        const replies = parsed.flatMap(segment => segment.replies);
        for (const reply of replies) {
          const question = this.questions.get(reply.questionItemId) ?? this.items.findLast(item => item.async && item.questionItemId === reply.questionItemId);
          if (question && question.questions[0]?.text !== reply.question && questionFrame(question.questions[0]?.text) !== reply.question) continue;
          this.asyncReplies.set(reply.questionItemId, reply);
          if (this.asyncReplies.size > 128) this.asyncReplies.delete(this.asyncReplies.keys().next().value);
          if (question) { question.closed = "answered"; question.answer = reply.answer; }
        }
        const words = segments.join("\n\n");
        const ordinary = replies.length ? cleanUser(parsed.filter(segment => !segment.replies.length).map(segment => segment.text).join("\n\n")) : null;
        const u = replies.length ? { ...ordinary, text: parsed.map(segment => segment.replies.length
          ? segment.replies.map(reply => `${reply.question.split("\n").map(line => `> ${line}`).join("\n")}\n\n${reply.answer}`).join("\n\n")
          : cleanUser(segment.text)?.text ?? "").filter(Boolean).join("\n\n") } : words ? cleanUser(words) : null;
        if (u) this.user(`u${off}`, { ...u, at: time(l.timestamp) });
      } else if (p.type === "message" && p.role === "assistant") {
        const words = this.agentText((Array.isArray(p.content) ? p.content : []).filter((it) => it?.type === "output_text" && it.text?.trim()).map((it) => it.text.trim()).join("\n\n"));
        if (words) this.push({ kind: "agent", id: `a${off}`, text: words, at: time(l.timestamp), ...this.takeSuggest() });
      } else if ((p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") && p.name !== "wait" && p.name !== "sleep") {
        const cid = String(p.call_id ?? p.id ?? `c${off}`);
        // Async questions remain open while Codex works. Their immediate tool
        // receipt is not an answer, and they never use the numbered-screen picker.
        if (p.name === "request_user_input_async") {
          for (const item of asyncQuestions(p.arguments ?? p.input, p.call_id)) {
            if (this.items.some(previous => previous.async && previous.questionItemId === item.questionItemId)) continue;
            const reply = this.asyncReplies.get(item.questionItemId);
            if (reply && (reply.question === item.questions[0].text || reply.question === questionFrame(item.questions[0].text))) { item.closed = "answered"; item.answer = reply.answer; }
            this.asked(item.questionItemId, { ...item, at: time(l.timestamp) });
          }
          return;
        }
        // Codex's own questions (Plan mode): answered in its terminal, shown here as asked.
        if (p.name === "request_user_input") {
          let a = p.arguments;
          try { a = typeof a === "string" ? JSON.parse(a) : a; } catch {}
          const text = (Array.isArray(a?.questions) ? a.questions : []).map((q) => [q?.question, ...(Array.isArray(q?.options) ? q.options.map((o) => `- ${o?.label ?? o}`) : [])].filter(Boolean).join("\n")).join("\n\n");
          // its questions as they were asked, for the card that answers them on its screen (core/asks.js codexSteps)
          const questions = codexQuestions(a);
          if (text) this.asked(cid, { kind: "ask", id: `q${off}`, text, ...(questions.length ? { questions } : {}) });
          this.open.set(cid, "Asking you something");
          this.doing = "Asking you something";
          return;
        }
        const st = codexStep(String(p.name ?? "shell"), p.arguments ?? p.input ?? p.action);
        // Codex's helpers count as running until its turn ends (its log says no more).
        if (st?.spawn) this.helpers.set(cid, { desc: st.spawn, done: false, untilTurn: true });
        this.step(cid, off, st, st?.spawn ? cid : null);
        if (ARTIFACT.test(JSON.stringify(p.arguments ?? p.input ?? p.action ?? ""))) this.push({ kind: "artifact", id: `art${off}`, at: time(l.timestamp) });
        this.sent(codexCommand(p.arguments ?? p.input ?? p.action), off, time(l.timestamp));
      }
    } else if (p.type === "thread_settings_applied" && p.thread_settings) {
      // its settings as applied: at start, and on a /model or /fast in place (SHEP-181)
      const t = p.thread_settings;
      this.meta = { ...this.meta, model: t.model ?? this.meta.model, effort: t.reasoning_effort ?? this.meta.effort,
        ...(t.service_tier !== undefined ? { speed: ["fast", "priority"].includes(t.service_tier) ? "fast" : "standard" } : {}), at: time(l.timestamp) };
    } else if (l.type === "turn_context") {
      this.meta = { ...this.meta, model: p.model ?? this.meta.model, effort: p.effort ?? p.reasoning_effort ?? this.meta.effort, at: time(l.timestamp) };
    } else if (p.type === "token_count") {
      const i = p.info ?? {};
      const used = i.last_token_usage?.total_tokens;
      this.meta = { ...this.meta, used: used ?? this.meta.used, window: i.model_context_window ?? this.meta.window };
    } else if (p.type === "task_complete" || p.type === "turn_aborted") {
      for (const h of this.helpers.values()) if (h.untilTurn) h.done = true;
      this.open.clear();
      this.waits.clear();
      this.waiting = false;
      this.doing = null;
    }
  }
}

// Turns LOG's output into its header line and records.
export function records(stdout) {
  const lines = stdout.split("\n");
  const head = lines.shift() ?? "";
  const out = [];
  for (const line of lines) {
    const a = line.indexOf("\t");
    if (a < 1 || line[0] === "#") continue;
    const b = line.indexOf("\t", a + 1);
    if (b < 0) continue;
    out.push({ off: Number(line.slice(0, a)), kind: line.slice(a + 1, b), data: line.slice(b + 1) });
  }
  return { head: head.trim().split(" "), records: out };
}

// The native read transaction needs evidence of a complete LOG response,
// not the tolerant projection used for backwards-compatible web history.
// Byte offsets are from the producer; multiple records at one offset are
// intentional (tool output or queue notifications + a JSON record).
export function verifiedRecords(result, page, before = null, requireReceipt = false) {
  const fail = (message = "Cannot read the recorded conversation. Try again.") => { throw new Error(message); };
  if (String(result?.stdout).startsWith("lineage")) fail("Retained conversation unavailable.");
  if (result?.code !== 0 || typeof result.stdout !== "string" || requireReceipt&&result.stdout.length>8*1024*1024) fail();
  const lines = result.stdout.split("\n");
  if (lines.pop() !== "" || lines.pop() !== "#done") fail();
  let receipt = null;
  if (lines.at(-1)?.startsWith("#receipt\t")) {
    try { receipt = JSON.parse(lines.pop().slice(9)); } catch { fail(); }
  }
  if (requireReceipt && !receipt) fail();
  const head = lines.shift()?.split(" ") ?? [];
  const number = value => /^\d+$/.test(value ?? "") && Number.isSafeInteger(Number(value));
  if (head.length !== (page ? 6 : 5) || head[0] !== (page ? "P" : "T") ||
      !/^\d+:\d+$/.test(head[4]) || !head.slice(1,page ? 3 : 4).every(number) ||
      (page && (!["unknown","legacy","paginated"].includes(head[3]) || !number(head[5])))) fail();
  const start = Number(head[page ? 1 : 2]), end = Number(head[page ? 2 : 3]), size = Number(head[page ? 5 : 1]);
  if (start > end || end > size || (page && before !== null && end !== before)) fail();
  // The receipt can prove a complete prefix while the provider is still
  // writing its next record. The legacy wire must still cover its sample.
  if (before === null && (end !== size) !== (receipt?.incomplete === true))
    fail("Recorded conversation is incomplete. Try again.");
  if (receipt) {
    const safe = n => Number.isSafeInteger(n) && n >= 0;
    if (typeof receipt.path!=="string"||!receipt.path.startsWith("/")||![receipt.start,receipt.end,receipt.size].every(safe) || receipt.start > start ||
        receipt.end < end || receipt.size !== size || receipt.start > receipt.end || receipt.end > size ||
        receipt.end-receipt.start > RETAINED_BYTES || !Array.isArray(receipt.identity) || !receipt.identity.length ||
        receipt.identity.length > 128 || receipt.identity.at(-1)?.[1] !== head[4] ||
        !Array.isArray(receipt.spans) || receipt.spans.length > 512 ||
        !Array.isArray(receipt.observed) || receipt.observed.length !== receipt.identity.length ||
        receipt.ahead !== undefined && receipt.ahead !== true) fail();
    const paths=new Set();
    for(let i=0;i<receipt.identity.length;i++){
      const gen=receipt.identity[i],obs=receipt.observed[i],leaf=i===receipt.identity.length-1;
      if(!Array.isArray(gen)||gen.length!==4||typeof gen[0]!=="string"||!gen[0].startsWith("/")||paths.has(gen[0])||
          !/^\d+:\d+$/.test(gen[1])||(leaf?gen[2]!==null:!safe(gen[2]))||
          typeof gen[3]!=="string"||gen[3]&&!/^[0-9a-f]{64}$/.test(gen[3])||
          !Array.isArray(obs)||obs.length!==5||obs[0]!==gen[0]||obs[1]!==gen[1]||!safe(obs[2])||
          !/^\d+$/.test(obs[3])||!/^\d+$/.test(obs[4])||!leaf&&gen[2]>obs[2])fail();
      paths.add(gen[0]);
    }
    if(receipt.identity.reduce((n,g,i)=>n+(g[2]??receipt.observed[i][2]),0)!==size)fail();
    let last = receipt.start;
    for (const span of receipt.spans) {
      if (!Array.isArray(span) || span.length!==4 || span[0]!==last || !safe(span[1]) || span[1]<=last ||
          !/^[0-9a-f]{64}$/.test(span[2]) || !Number.isInteger(span[3]) || span[3]<1 || span[3]>128) fail();
      last=span[1];
    }
    if (last!==receipt.end || before===null && receipt.end!==end) fail();
  }
  let count = 0, prev = start;
  if (end > start) {
    const footer = lines.pop()?.split("\t") ?? [];
    if (footer.length !== 4 || footer[0] !== "#" || !footer.slice(1).every(number) ||
        Number(footer[1]) !== start || Number(footer[3]) !== lines.length) fail();
    count = lines.length;
  }
  if (lines.length !== count) fail();
  const out = [];
  for (const line of lines) {
    const match = /^(\d+)\t([JNRT])\t([\s\S]*)$/.exec(line);
    if (!match || !number(match[1])) fail();
    const off = Number(match[1]), kind = match[2], data = match[3];
    if (off < prev || off >= end) fail();
    if (kind === "J") {
      let record;
      try { record = JSON.parse(data); } catch { fail(); }
      if (!record || typeof record !== "object" || Array.isArray(record) || typeof record.type !== "string") fail();
    }
    out.push({off,kind,data}); prev = off;
  }
  return {head,records:out,receipt};
}

// A current Codex turn's exact, sole user prompt. An offset alone is not
// identity: after a rewind a different record can occupy the same position.
// Older logs without native turn/item provenance, a paged-away turn start,
// multiple prompts steered into one turn, and non-person messages are not
// candidates. The provider still presents the final rewind selection.
export function discardableTurn(recs, session) {
  if (!session) return null;
  let turn = null, closed = false, prompts = [], uncertain = false;
  for (const r of recs ?? []) {
    // A record too large for the display reader could contain another user
    // input. Don't infer sole-prompt identity from an incomplete turn.
    if (r.kind === "T") { if (turn) uncertain = true; continue; }
    if (r.kind !== "J") continue;
    const l = parse(r.data), p = l?.payload;
    if (!l && turn) { uncertain = true; continue; }
    if (l?.type === "event_msg" && p?.type === "task_started") {
      turn = p.turn_id; closed = false; prompts = []; uncertain = false;
    } else if (turn && l?.type === "event_msg" && ["task_complete", "turn_aborted"].includes(p?.type) && p.turn_id === turn) {
      closed = true;
    } else if (turn && l?.type === "response_item" && p?.type === "message" && p.role === "user") {
      const info = p.internal_chat_message_metadata_passthrough;
      if (info?.turn_id !== turn || !Array.isArray(info.content_item_kinds) || info.content_item_kinds.length !== p.content?.length) {
        uncertain = true; continue;
      }
      if (!info.content_item_kinds.some(k => String(k).startsWith("user."))) continue;
      const text = p.content.filter((c, i) => c.type === "input_text" && info.content_item_kinds[i] === "user.text").map(c => c.text).join("\n\n");
      const u = cleanUser(text);
      prompts.push({ id: `u${r.off}`, providerId: p.id, user: u });
    }
  }
  if (!turn || uncertain || prompts.length !== 1) return null;
  const { id, providerId, user } = prompts[0];
  if (!providerId || !user?.text || user.from || user.pilot || user.news?.length || user.text.startsWith("/")) return null;
  return { id, token: `${session}:${turn}:${providerId}`, closed };
}

// A tool's output from the line LOG's `results` sent back for it (possibly cut at 64 KB):
// its first few lines.
export function resultText(line, id) {
  let text = null;
  const l = parse(line);
  if (l) {
    const c = l.message?.content;
    if (Array.isArray(c)) {
      const b = c.find((x) => x?.type === "tool_result" && x.tool_use_id === id) ?? c.find((x) => x?.type === "tool_result");
      const v = b?.content;
      text = typeof v === "string" ? v : Array.isArray(v) ? v.map((x) => x?.text ?? "").join("\n") : null;
    }
    const o = l.payload?.output;
    if (text === null && o !== undefined) text = typeof o === "string" ? o : String(o?.output ?? o?.content ?? JSON.stringify(o));
  } else {
    // Cut short: take the first string after its content key, up to the cut.
    const m = /"(?:content|text|output)":"((?:[^"\\]|\\.)*)/.exec(line);
    if (m) { try { text = JSON.parse(`"${m[1].replace(/\\[^"]{0,5}$/, "")}"`); } catch { text = m[1]; } }
  }
  if (text === null) return null;
  const rows = String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n");
  const shown = rows.slice(0, 8).map((r) => (r.length > 160 ? r.slice(0, 159) + "…" : r));
  if (rows.length > 8) shown.push(`… ${rows.length - 8} more lines`);
  return shown.join("\n").trim() || "(no output)";
}

// The open row's summary: "Read 3 files, ran 2 commands".
export function summary(steps) {
  const n = {};
  for (const s of steps) n[s.kind] = (n[s.kind] ?? 0) + (s.count ?? 1);
  const say = (k, one, many) => n[k] ? (n[k] === 1 ? one : many.replace("#", n[k])) : null;
  const parts = [
    say("read", "read a file", "read # files"),
    say("edit", "edited a file", "edited # files"),
    say("run", "ran a command", "ran # commands"),
    say("search", "searched", "searched # times"),
    say("web", "looked on the web", "looked on the web # times"),
    say("agent", "asked a helper", "asked # helpers"),
    say("plan", "updated its plan", "updated its plan"),
    say("tool", "used a tool", "used # tools"),
  ].filter(Boolean);
  const s = parts.join(", ");
  return s ? s[0].toUpperCase() + s.slice(1) : "Worked";
}


// Exact raw receipts are private to a reader; only projected records reach
// presentation. Identity uses terminal/foreground generation plus the provider
// account, logical thread and actual writer, never path/offset alone.
export const logOwner = t => JSON.stringify([t?.address,t?.created_ms,t?.pid,t?.foreground?.pid,t?.foreground?.name]);
export const sameLogThread = (a,b) => !!a && !!b && [0,1,2,3,4,7,8].every(i=>a[i]===b[i]);

// Request a bounded snapshot, compare exact overlap, and retain only the
// affected suffix of the projection. Caller still owns the publication fence.
export async function recordedSample(log,state,{manual=false,replace=false,earlier=false,preserveHistory=false,want=200,keep=2000,coldPage=false}={}) {
  // Capture only immutable reader fields before yielding to transport. A
  // close/route change must not mix its new arrays into a late old sample.
  const {path,start,end,records,conv,historyMode,byteReceipt,sourceReceipt,reconcileNeeded,retainStart}=state;
  state={path,start,end,records,conv,historyMode,byteReceipt,sourceReceipt,reconcileNeeded,retainStart};
  const old = state.byteReceipt;
  const source = state.sourceReceipt ?? null;
  const page = replace || state.start===null || !old;
  const op = earlier ? "earlier" : page ? "page" : manual || state.reconcileNeeded ? "reconcile" : "tail";
  const options = {op,source,old:page&&!earlier?null:old,want,allowWindow:!page&&!earlier&&!preserveHistory,
    ...(coldPage&&op==="page"?{coldPage:true}:{}),
    ...(earlier?{before:state.start}:{}),
    ...(replace&&state.retainStart!=null?{retainStart:state.retainStart}:{})};
  const args=["receipt",state.path,JSON.stringify(options)];
  if(op==="tail"&&old.identity.length===1&&old.identity[0][0]===path&&old.end===old.size){
    const observation=old.observed[0],span=old.spans.at(-1)??[old.end,old.end,"",0];
    const unixTime=ns=>{
      const v=String(ns).padStart(10,"0"),iso=new Date(Number(v.slice(0,-9))*1000).toISOString();
      return iso.slice(0,10)+" "+iso.slice(11,19)+"."+v.slice(-9)+" +0000";
    };
    // POSIX hosts without GNU stat/readlink or a Linux PID generation use
    // the normal bounded receipt path automatically.
    if(span[1]-span[0]<=256*1024&&old.spans.length<=128&&(!source||/^\d+$/.test(source[1])&&/^\d+$/.test(source[8]))){
      const stamp=[observation[1],observation[2],unixTime(observation[3]),unixTime(observation[4])].join(" ");
      args.push("equal",stamp,String(span[0]),String(old.end),span[2],String(source?.[0]??""),String(source?.[1]??""),
        String(source?.[7]??""),String(source?.[8]??""),observation[1],JSON.stringify(old),String(span[3]));
    }
  }
  const response=await log(args);
  if (response?.code===0 && /^retire \d+:\d+\n#done\n$/.test(response.stdout)) {
    if (page || earlier) throw Error("Recording changed. Refresh recorded messages.");
    return {retire:response.stdout.split(" ")[1].split("\n")[0]};
  }
  if (String(response?.stdout).startsWith("partial")) {
    const error=Error("Recorded conversation could not be fully verified (changed, incomplete, or over the read budget). Try again.");
    error.reconcile=String(response.stdout).startsWith("partial reconcile");
    throw error;
  }
  const windowed=String(response?.stdout).startsWith("W ");
  if(windowed&&!options.allowWindow)throw Error("Unexpected history window replacement.");
  const decoded=verifiedRecords(windowed?{...response,stdout:"P "+response.stdout.slice(2)}:response,page||earlier||windowed,earlier?state.start:null,true);
  const {head,receipt}=decoded;
  const from=Number(head[page||earlier||windowed?1:2]);
  if (receipt.path!==state.path || source && (receipt.identity.at(-1)?.[0]!==state.path||receipt.identity.at(-1)?.[1]!==source[6])) throw Error("Recording changed during the read.");
  if(windowed&&(!old||receipt.start<=old.start||receipt.end<old.end||JSON.stringify(receipt.identity)!==JSON.stringify(old.identity)))throw Error("Recording changed during history window advance.");
  const rewritten=!page&&!earlier&&!windowed&&from<state.end;
  if (!page&&!earlier&&!windowed && (!old || from>state.end ||
      from<old.start&&(receipt.start!==from||old.start-from>256*1024) ||
      JSON.stringify(receipt.identity)!==JSON.stringify(old.identity))) throw Error("Recorded conversation changed during the read.");
  if (earlier && (!old || JSON.stringify(receipt.identity)!==JSON.stringify(old.identity))) throw Error("Earlier history changed.");
  let all=(page&&!earlier)||windowed?decoded.records:earlier?[...decoded.records,...state.records]:
    rewritten?[...state.records.filter(r=>r.off<from),...decoded.records]:
    decoded.records.length?[...state.records,...decoded.records]:state.records;
  // Drop whole verified chunks, never the middle of a record or hash range.
  // Explicitly loaded history uses a different cap and isn't discarded on an
  // ordinary small append.
  let retained=receipt;
  if ((manual||earlier)&&all.length>10000) throw Error("Retained message budget exceeded; recorded conversation is incomplete.");
  if (!manual && !state.reconcileNeeded && !earlier && !page && all.length>keep && all.length>state.records.length && all!==state.records) {
    const target=all[all.length-Math.floor(keep*.75)].off;
    const at=receipt.spans.findIndex(s=>s[0]<=target&&target<s[1]);
    if (at>0) {
      const start=receipt.spans[at][0];
      retained={...receipt,start,spans:receipt.spans.slice(at)};
      all=all.filter(r=>r.off>=start);
    }
  }
  if (all.length>10000) throw Error("Retained message budget exceeded; recorded conversation is incomplete.");
  // Exact record equality, not a reused offset or a file timestamp. Keep the
  // immutable array/Conversation on equal projection (including hidden events).
  const before=state.records;
  if(all!==before){
    let i=0,equal=all.length===before.length;
    for(let n=0;n<all.length;n++){
      const r=all[n];
      while(i<before.length&&before[i].off<r.off)i++;
      let j=i;
      while(j<before.length&&before[j].off===r.off){
        if(before[j].kind===r.kind&&before[j].data===r.data){all[n]=before[j];i=j+1;break;}
        j++;
      }
      equal&&=all[n]===before[n];
    }
    if(equal)all=before;
  }
  return {records:all,changed:all!==before||!state.conv,ahead:receipt.ahead===true,
    rewritten,windowed,from,byteReceipt:retained,start:retained.start,end:retained.end,
    logIdentity:head[4],historyMode:(page&&!earlier)||windowed?head[3]:state.historyMode,
    verifyFull:manual||op==="reconcile"||earlier||page||rewritten||windowed};
}

// Recheck the sampled bytes after cooperative reconstruction, not merely the
// file's mtime or inode. A later complete append is allowed: it was not part of
// this sample and the follower/trailing manual sample will read it separately.
export async function recordedCheck(log,state,sample,full=sample.verifyFull) {
  const result=await log(["receipt",state.path,JSON.stringify({op:"check",old:sample.byteReceipt,source:state.sourceReceipt??null,full})]);
  if (result?.code!==0 || !["#verified\n","#verified more\n"].includes(result.stdout)) throw Error("Recorded conversation changed during the read. Try again.");
  return result.stdout==="#verified more\n";
}

// An expanded tool row reads only offsets in the currently retained receipt.
// A rewritten result must first be reconciled; the old row cannot read bytes
// from a different tool call occupying the former offset.
export async function recordedOutput(log,state,offsets) {
  if(!state.byteReceipt||state.replacement||state.reconcileNeeded||state.logUnverified)
    throw Error("Recorded activity is not available.");
  const result=await log(["receipt",state.path,JSON.stringify({op:"results",old:state.byteReceipt,source:state.sourceReceipt??null,offsets})]);
  if(result?.code!==0||typeof result.stdout!=="string"||!result.stdout.endsWith("#done\n"))
    throw Error("Recorded activity is not available.");
  return result.stdout.slice(0,-6);
}
