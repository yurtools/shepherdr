// A task's worktree for the web app's side panel (2.1's Files, Diff and Pull request), read only: git and gh on the
// task's machine through herdr-core, with the shared core's rules (core/worktree.js: the fork point, the changed
// files, gh's checks), as the window's Changes and Pull request read them. The task's record names the folder; a
// page names only a view and a path inside it.
import type { Hub } from "./hub.ts";
import { validWorktree, record } from "../web/shared/worktree-read.ts";
import * as W from "../core/worktree.js";
import type { Diff, DiffFile, FileText, Patch, PullRequest, TreeFiles } from "../web/shared/types.ts";

const { READ, against, changedFiles, PR_FIELDS, prOf, VIEW_WORDS, LIST_DIR, dirEntries, MARK_ARGS, markOf, PER_FOLDER } = W as any;
import { HOME } from "./paths.ts";

export type Where = { folder: string; machine: string | null; base?: string | null; start?: string | null; branch?: string | null; pr?: { number: number; repo?: string } | null };

const MAX_FILES = 5000, MAX_TEXT = 400_000;
const STATUS: Record<string, DiffFile["status"]> = { A: "added", M: "modified", D: "deleted", U: "modified" };

/** A path inside the worktree: relative, no way out of it. */
function inside(path: unknown) {
  const p = String(path ?? "");
  if (!p || p.length > 4096 || p.startsWith("/") || p.split("/").some((x) => x === ".." || x === "") || p.includes("\0")) throw new Error("Not a file of this task.");
  return p;
}

export async function worktree(hub: Hub, w: Where, what: string, path?: string): Promise<unknown> {
  const sh = (argv: string[], cwd = w.folder) => hub.call<{ code: number; stdout: string; stderr: string }>("machine.exec", { argv, cwd, ...(w.machine ? { on: w.machine } : {}), timeout: 60 }, 70_000)
    .then((r) => {
      if (!Number.isInteger(r.code) || typeof r.stdout !== "string" || typeof r.stderr !== "string") throw new Error("Incomplete read.");
      const bytes = Buffer.from(r.stdout, "base64");
      return { code: r.code, stdout: bytes.toString("utf8"), bytes, stderr: Buffer.from(r.stderr, "base64").toString("utf8") };
    });
  const git = (args: string[]) => sh(["git", ...READ, ...args]);

  if (what === "pr") {
    // as the window's Pull request (mods/task-pr ask()): { pr }, or { why } there's none, or { error }
    if (!w.pr?.number && !w.branch) return { why: VIEW_WORDS.noBranch };
    const r = w.pr?.number && w.pr.repo ? await sh(["gh", "pr", "view", String(w.pr.number), "--repo", w.pr.repo, "--json", PR_FIELDS])
      : await sh(["gh", "pr", "view", w.branch!, "--json", PR_FIELDS]).catch(() => null);
    if (!r) return { error: "GitHub did not answer." };
    const err = (r.stderr || r.stdout).trim();
    if (r.code !== 0) {
      if (!w.pr && r.code === 1 && !r.stdout.trim() && /^no pull requests? found(?: for branch[^\n]*)?\.?$/i.test(err)) return { why: VIEW_WORDS.noPr };
      return { error: err.split("\n")[0] || "GitHub didn't answer." };
    }
    let raw;
    try { raw = JSON.parse(r.stdout); } catch { return { error: "GitHub returned incomplete data." }; }
    if (!record(raw) || typeof raw.headRefName!=="string" || typeof raw.baseRefName!=="string" || !["OPEN", "MERGED", "CLOSED"].includes(raw.state) || typeof raw.isDraft !== "boolean" ||
        ![raw.additions, raw.deletions, raw.changedFiles].every(n => Number.isSafeInteger(n) && n >= 0) ||
        !Array.isArray(raw.statusCheckRollup) || !raw.statusCheckRollup.every((c: any) => record(c) &&
          (c.__typename === "StatusContext" ? typeof c.context === "string" && ["SUCCESS","PENDING","EXPECTED","ERROR","FAILURE"].includes(c.state) :
            c.__typename === "CheckRun" && typeof c.name === "string" && ["COMPLETED","IN_PROGRESS","QUEUED","WAITING","REQUESTED","PENDING"].includes(c.status) &&
            (c.status!=="COMPLETED" || typeof c.conclusion==="string" && !!c.conclusion)))) return { error: "GitHub returned incomplete data." };
    const match = typeof raw.url==="string" && /^https:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(raw.url);
    if (!match || Number(match[3])!==raw.number ||
        (w.pr?.number && (raw.number!==w.pr.number || w.pr.repo && ![match[2].toLowerCase(),(match[1]+"/"+match[2]).toLowerCase()].includes(w.pr.repo.toLowerCase()))) ||
        (!w.pr?.number && raw.headRefName!==w.branch)) return {error:"GitHub returned another pull request."};
    const p = prOf(raw);
    const pr: PullRequest = { number: p.number, title: p.title, state: p.state, url: p.url, head: p.head, base: p.base, add: p.add, del: p.del, files: p.files,
      checks: p.checks.map((c: any) => ({ name: c.name, state: c.state, ...(c.url ? { url: c.url } : {}), ...(c.workflow ? { workflow: c.workflow } : {}) })) };
    return validWorktree("pr", { pr }) ? { pr } : { error: "GitHub returned incomplete data." };
  }
  if (what === "dir") {
    // one folder of the task's (the window's Files lists them one at a time, as you open them)
    const p = path ? inside(path) : "";
    const r = await sh(["sh", "-c", '[ -r "$1" ] && [ -x "$1" ] || exit 1; ' + LIST_DIR, "files", p ? `${w.folder}/${p}` : w.folder], "/").catch(() => null);
    if (!r || r.code !== 0) return { error: VIEW_WORDS.folderGone };
    const fields = r.stdout.split("\0");
    if (fields.pop() !== "" || fields.length % 2 || fields.some((v, i) => i % 2 === 0 ? !["d", "f"].includes(v) : !v || v.includes("/"))) return { error: "Directory output is incomplete." };
    const all = dirEntries(r.stdout);
    // where it is, as the window's bar says it: home as ~, another machine's as machine:folder
    const root = w.machine ? `${w.machine}:${w.folder}` : w.folder === HOME ? "~" : w.folder.startsWith(HOME + "/") ? `~${w.folder.slice(HOME.length)}` : w.folder;
    return { root, entries: all.slice(0, PER_FOLDER), ...(all.length > PER_FOLDER ? { limited: true } : {}) };
  }
  if (what === "marks") {
    // the letter beside each changed file in Files, by its path inside the task's folder
    const top = await sh(["git", "rev-parse", "--show-prefix"]).catch(() => null);
    if (!top || top.code !== 0) return top?.code === 128 && /not a git repository/i.test(top.stderr) ? { marks: {} } : { error: "Cannot read repository marks." };
    const prefix = top.stdout.trim();
    const st = await sh(["git", ...MARK_ARGS]);
    const marks: Record<string, string> = Object.create(null);
    if (st.code !== 0 || (st.stdout && !st.stdout.endsWith("\0")) || st.stdout.split("\0").filter(Boolean).some(e => e.length < 4 || !/^[ MADRCU?!][ MADRCU?!] /.test(e))) return { error: "Cannot read repository marks." };
    for (const e of st.stdout.split("\0").filter(Boolean).slice(0, 5000)) {
      const p = e.slice(3);
      if (p.startsWith(prefix)) marks[p.slice(prefix.length)] = markOf(e.slice(0, 2));
    }
    return { marks };
  }
  if (what === "files") {
    const r = await git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
    if (r.code !== 0) return { error: "This task's folder can't be read." };
    const all = r.stdout.split("\0").filter(Boolean).sort();
    const out: TreeFiles = { files: all.slice(0, MAX_FILES), ...(all.length > MAX_FILES ? { more: true } : {}) };
    return out;
  }
  if (what === "file") {
    const p = inside(path);
    const r = await sh(["sh", "-c", 'f="$1"; [ -f "$f" ] || exit 3; wc -c < "$f" && head -c "$2" "$f"', "file", p, String(MAX_TEXT)]).catch(() => null);
    if (!r || r.code !== 0) return { error: VIEW_WORDS.fileGone };
    const nl = r.stdout.indexOf("\n");
    const size = Number(r.stdout.slice(0, nl).trim()), text = r.stdout.slice(nl + 1);
    if (nl < 0 || !/^\d+$/.test(r.stdout.slice(0, nl).trim()) || !Number.isSafeInteger(size) ||
        r.bytes.length - nl - 1 !== Math.min(size, MAX_TEXT)) return { error: "File output is incomplete." };
    const out: FileText = text.includes("\0") ? { path: p, size, binary: true } : { path: p, size, text, ...(size > MAX_TEXT ? { tooBig: true } : {}) };
    return out;
  }
  // as the window's Changes: not a git folder, or gone (a finished task's worktree is removed), said plainly
  const top = await sh(["git", "rev-parse", "--show-toplevel"]).catch(() => null);
  if (top?.code !== 0) return { error: top && (await sh(["test", "-d", w.folder]).catch(() => null))?.code === 0 ? VIEW_WORDS.notGit : VIEW_WORDS.folderGone };
  const checkedGit = async (args:string[]) => {
    const r = await git(args);
    if (r.code!==0 && !(args[0]==="merge-base" && (r.code===1 || /not a valid object name/i.test(r.stderr))) &&
        !(args[0]==="cat-file" && /not a valid object|could not get object info|bad object/i.test(r.stderr)))
      throw new Error("Cannot verify the repository base.");
    return r;
  };
  const vs = await against(checkedGit, { base: w.base ?? null, start: w.start ?? null });
  if (!vs) return { error: VIEW_WORDS.noCommits };
  if (what === "diff") {
    const [names, nums, fresh] = await Promise.all([
      git(["diff", vs.rev, "--name-status", "-z", "--no-renames"]),
      git(["diff", vs.rev, "--numstat", "-z", "--no-renames"]),
      git(["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    if ([names, nums, fresh].some((r) => r.code !== 0 || (r.stdout && !r.stdout.endsWith("\0")))) return { error: "This task's changes can't be read." };
    const ns = names.stdout ? names.stdout.slice(0, -1).split("\0") : [];
    if (ns.length % 2 || ns.some((v, i) => i % 2 === 0 ? !/^[AMDTUXB]$/.test(v) : !v) ||
        nums.stdout.split("\0").filter(Boolean).some(v => !/^(?:\d+|-)\t(?:\d+|-)\t[\s\S]+$/.test(v))) return { error: "Changes output is incomplete." };
    const statsPaths = nums.stdout.split("\0").filter(Boolean).map(v => v.split("\t").slice(2).join("\t"));
    const namePaths = ns.filter((_,i)=>i%2===1);
    if (new Set(namePaths).size!==namePaths.length || new Set(statsPaths).size!==statsPaths.length ||
        statsPaths.length!==namePaths.length || (() => { const paths=new Set(statsPaths); return namePaths.some(p=>!paths.has(p)); })()) return {error:"Changes output is incomplete."};
    const files: DiffFile[] = changedFiles(names.stdout, nums.stdout, fresh.stdout).slice(0, 1000)
      .map((f: any) => ({ path: f.path, status: STATUS[f.status] ?? "modified", add: f.add, del: f.del, ...(f.binary ? { binary: true } : {}) }));
    const out: Diff = { base: vs.label ?? "its last commit", against: vs.label ?? null, files, add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0) };
    return out;
  }
  if (what === "patch") {
    const p = inside(path);
    let r = await git(["diff", vs.rev, "--no-ext-diff", "--no-textconv", "--no-color", "--", p]);
    // a file new to git: all of it is added
    if (r.code !== 0) return { error: VIEW_WORDS.cantDiff };
    if (!r.stdout) {
      const tracked = await git(["ls-files","--error-unmatch","--",p]);
      if (tracked.code===0) return {path:p,text:""};
      if (tracked.code!==1 || !/did not match any file/i.test(tracked.stderr)) return {error:VIEW_WORDS.cantDiff};
      // --no-index exits 1 for an actual difference. A missing unchanged
      // path or a failed command is not a successful empty patch.
      r = await git(["diff", "--no-index", "--no-color", "--", "/dev/null", p]);
      if (r.code !== 0 && !(r.code === 1 && r.stdout && !r.stderr)) return { error: VIEW_WORDS.cantDiff };
    }
    const text = r.stdout;
    const out: Patch = { path: p, text: text.slice(0, MAX_TEXT), ...(text.length > MAX_TEXT ? { tooBig: true } : {}), ...(/^Binary files/m.test(text) ? { binary: true } : {}) };
    return out;
  }
  throw new Error("Ask for dir, marks, files, file, diff, patch or pr.");
}

// Scope the complete observation to the exact folder/repository and link
// as seen around it. A path string alone does not identify a replaced root.
const SOURCE = `
import json, os, subprocess, sys
folder = os.path.realpath(sys.argv[1])
what, path = sys.argv[2:]
def identity(path):
    s = os.stat(path)
    return [os.path.realpath(path), str(s.st_dev), str(s.st_ino)]
root = identity(folder)
if not os.path.isdir(folder):
    raise OSError("Not a folder")
repo = None
selected = identity(os.path.join(folder, path)) if path and what in ("dir", "file") else None
if what not in ("dir", "file"):
    r = subprocess.run(["git", "--no-optional-locks", "-C", folder, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], capture_output=True, text=True)
    if r.returncode == 0:
        top, common = r.stdout.splitlines()
        repo = [identity(top), identity(common)]
    elif "not a git repository" not in r.stderr:
        raise OSError("Repository could not be verified")
print(json.dumps([root, repo, selected]))
`;

async function sourceOf(hub: Hub, w: Where, what: string,path?:string) {
  let link: unknown = null;
  if (w.machine) {
    const r = await hub.call<{machines:any[]}>("machine.list",{});
    const found = r.machines.filter(m=>m.name===w.machine && m.state==="connected" && m.id);
    if (found.length!==1) throw new Error("Machine is not available.");
    link = [found[0].id,found[0].session??null];
  }
  if (what==="pr") return JSON.stringify([link,w.machine,w.folder,w.branch,w.pr]);
  const r = await hub.call<{code:number;stdout:string;stderr:string}>("machine.exec",{
    argv:["python3","-c",SOURCE,w.folder,what,path?inside(path):""],...(w.machine ? {on:w.machine}:{}),timeout:20
  },25_000);
  if (r.code!==0 || typeof r.stdout!=="string") throw new Error("Folder or repository could not be verified.");
  const payload = JSON.parse(Buffer.from(r.stdout,"base64").toString());
  const identity = (x:any) => Array.isArray(x) && x.length===3 && x.every(i=>typeof i==="string");
  if (!Array.isArray(payload) || payload.length!==3 || !identity(payload[0]) || !(payload[2]===null || identity(payload[2])) || !(payload[1]===null || Array.isArray(payload[1]) && payload[1].length===2 && payload[1].every(identity))) throw new Error("Incomplete folder identity.");
  return JSON.stringify([link,payload]);
}

export async function checkedWorktree(hub: Hub, w: Where, what: string, path?: string, expectedCore?: string | null) {
  const epoch = hub.connectionEpoch;
  let source: string | undefined;
  try {
    source = await sourceOf(hub,w,what,path);
    if (w.machine && expectedCore !== undefined && JSON.parse(source)[0]?.[0] !== expectedCore) return {error:"Machine source changed.",readSource:source,sourceVerified:true};
    const data = await worktree(hub,w,what,path);
    const after = await sourceOf(hub,w,what,path);
    if (after!==source || epoch!==hub.connectionEpoch) return {error:"Folder or machine changed during the read.",readSource:after,sourceVerified:true};
    if (!validWorktree(what,data,path)) return {error:record(data) && typeof data.error==="string" ? data.error : "Incomplete read.",readSource:source,sourceVerified:true};
    return {...data as Record<string,unknown>,readSource:source};
  } catch {
    return {error:"Folder or machine could not be verified."};
  }
}
