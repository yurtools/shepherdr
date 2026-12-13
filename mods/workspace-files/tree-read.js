// Read-only Files wire protocol. A successful empty listing has an explicit
// end marker; neither a missing body nor a failed exec is an empty directory.
import { appHome, exec, readTextFile, window } from "herdr";
import { utf8Bytes } from "./core/documents.js";

export const PER_FOLDER = 500, TOTAL = 5000;
const OUTPUT_LIMIT = 8 * 1024 * 1024; // herdr.exec's existing output ceiling
const END = "end";
// For the root only, also observe whether its physical ancestors have a
// .git marker. Git reports the same "not a repository" diagnostic for an
// empty/corrupt .git directory as for a genuine non-repository.
export const DIRECTORY_SCRIPT = [
  'test -d "$1" && test -r "$1" && test -x "$1" || exit 1',
  'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; kind=f; if [ -d "$p" ]; then kind=d; if [ ! -L "$p" ] && { [ -e "$p/.git" ] || [ -L "$p/.git" ]; }; then kind=r; fi; fi; printf "%s\\0%s\\0" "$kind" "$name" || exit 1; n=$((n+1)); [ "$n" -gt 500 ] && break; done',
  'test -d "$1" && test -r "$1" && test -x "$1" || exit 1',
  'if [ "$2" = git ]; then (if ! command -v git >/dev/null 2>&1; then printf "git\\0missing\\0"; exit; fi; if [ -n "$GIT_DIR" ] || [ -n "$GIT_WORK_TREE" ]; then printf "git\\0unknown\\0"; exit; fi; if ! cd -P "$1" >/dev/null 2>&1; then printf "git\\0unknown\\0"; exit; fi; while :; do if [ ! -r . ] || [ ! -x . ]; then printf "git\\0unknown\\0"; break; fi; if [ -e .git ] || [ -L .git ]; then printf "git\\0present\\0"; break; fi; if [ "$PWD" = / ]; then printf "git\\0absent\\0"; break; fi; if ! cd -P .. >/dev/null 2>&1; then printf "git\\0unknown\\0"; break; fi; done) || exit 1; fi',
  'printf "end\\0"',
].join('\n');

const complete = (r, label) => {
  if (r?.code !== 0 || typeof r.stdout !== "string" || typeof r.stderr !== "string" || r.stderr.trim())
    throw Error(`${label} could not be read.`);
  if (utf8Bytes(r.stdout) >= OUTPUT_LIMIT || r.stdout.includes("\uFFFD"))
    throw Error(`${label} output is incomplete or invalid.`);
  return r.stdout;
};
const GIT_HINTS = ["present", "absent", "unknown", "missing"];

function checkedEntries(entries, windows) {
  if (!Array.isArray(entries) || entries.length > PER_FOLDER + 1) throw Error("Incomplete folder listing.");
  const names = new Set();
  for (const row of entries) {
    if (!row || typeof row.name !== "string" || typeof row.dir !== "boolean" || !row.name ||
      [".", "..", ".git"].includes(row.name) || /[\/\0]/.test(row.name) || (windows && row.name.includes("\\")) ||
      (row.repository !== undefined && (row.repository !== true || !row.dir)) || names.has(row.name)) throw Error("Invalid folder listing.");
    names.add(row.name);
  }
  return entries;
}

export function parseDirectory(r, windows = false, checkGit = false) {
  const stdout = complete(r, "Folder");
  if (windows) {
    let value;
    try { value = JSON.parse(stdout); } catch { throw Error("Incomplete folder listing."); }
    if (value?.complete !== true) throw Error("Incomplete folder listing.");
    const entries = checkedEntries(value.entries, true);
    if (checkGit && !GIT_HINTS.includes(value.gitHint)) throw Error("Incomplete Git context.");
    return checkGit ? { entries, gitHint: value.gitHint } : entries;
  }
  const fields = stdout.split("\0");
  if (fields.pop() !== "" || fields.pop() !== END) throw Error("Incomplete folder listing.");
  let gitHint;
  if (checkGit) {
    gitHint = fields.pop();
    if (fields.pop() !== "git" || !GIT_HINTS.includes(gitHint)) throw Error("Incomplete Git context.");
  }
  if (fields.length % 2) throw Error("Incomplete folder listing.");
  const entries = [];
  for (let i = 0; i < fields.length; i += 2) {
    const kind = fields[i];
    if (kind !== "d" && kind !== "f" && kind !== "r") throw Error("Invalid folder listing.");
    entries.push({ name: fields[i + 1], dir: kind !== "f", ...(kind === "r" && { repository: true }) });
  }
  checkedEntries(entries, false);
  return checkGit ? { entries, gitHint } : entries;
}

export async function directory(path, on, checkGit = false) {
  const windowsDirectory = async () => {
    // Force UTF-8, fail on enumeration errors and serialize an array even
    // for zero/one entry. Links retain directory attributes when dangling.
    const script = `
      [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);
      & { param($p, $checkGit)
        $ErrorActionPreference = 'Stop';
        if (-not (Test-Path -LiteralPath $p -PathType Container)) { throw 'Folder unavailable' };
        $entries = @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object {
          $link = $_.Attributes -band [IO.FileAttributes]::ReparsePoint;
          $row = @{ name=$_.Name; dir=($_.PSIsContainer -and (-not $link -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) };
          if ($row.dir -and -not $link -and (Test-Path -LiteralPath (Join-Path $_.FullName '.git') -ErrorAction SilentlyContinue)) { $row.repository=$true };
          $row
        });
        if (-not (Test-Path -LiteralPath $p -PathType Container)) { throw 'Folder unavailable' };
        $hint='unknown';
        if ($checkGit -eq 'git' -and -not (Get-Command git -CommandType Application -ErrorAction SilentlyContinue)) { $hint='missing' }
        elseif ($checkGit -eq 'git' -and -not $env:GIT_DIR -and -not $env:GIT_WORK_TREE) {
          try {
            $d=Get-Item -LiteralPath $p -Force -ErrorAction Stop;
            while ($d) {
              if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { break };
              try {
                Get-Item -LiteralPath (Join-Path $d.FullName '.git') -Force -ErrorAction Stop | Out-Null;
                $hint='present'; break
              } catch [System.Management.Automation.ItemNotFoundException] {};
              $d=$d.Parent;
              if (-not $d) { $hint='absent' }
            }
          } catch {}
        };
        @{ complete=$true; entries=$entries; gitHint=$hint } | ConvertTo-Json -Compress -Depth 4
      }`;
    let r;
    try { r = await exec("powershell", ["-NoProfile", "-Command", script + " '" + path.replace(/['‘’‚‛]/g, "$&$&") + "' " + (checkGit ? "'git'" : "''")], { on }); }
    catch { throw Error("Folder is unavailable."); }
    return parseDirectory(r, true, checkGit);
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  let r;
  try { r = await exec("sh", ["-c", DIRECTORY_SCRIPT, "files", path, checkGit ? "git" : ""], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw Error("Folder is unavailable.");
  }
  return parseDirectory(r, false, checkGit);
}

export function folderSnapshot(entries, remaining) {
  const size = Math.min(PER_FOLDER, remaining);
  const rows = entries.slice(0, size).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { rows, limited: entries.length > size };
}

export function gitTop(r) {
  // Only Git's explicit "not a repository" diagnostic is a candidate
  // for verified absence; readMarks also requires an absent .git marker.
  // Missing Git, unsafe/unreadable repo, transport errors and other nonzero
  // results are failures, not a clean working tree.
  if (r?.code === 128 && r.stdout === "" && (
    /^fatal: not a git repository \(or any of the parent directories\): \.git\s*$/.test(r.stderr ?? "") ||
    /^fatal: not a git repository \(or any parent up to mount point [^\r\n]+\)\r?\nStopping at filesystem boundary \(GIT_DISCOVERY_ACROSS_FILESYSTEM not set\)\.\s*$/.test(r.stderr ?? "")))
    return null;
  const stdout = complete(r, "Git repository");
  const top = stdout.replace(/\n$/, "").replace(/^(?=[A-Za-z]:|\\\\)([\s\S]*)\r$/, "$1");
  if (!top || top === stdout || !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(top) || top.includes("\0"))
    throw Error("Invalid Git repository path.");
  return top;
}

// Git -z emits paths verbatim, relative to its top-level directory. Keep
// trailing whitespace and newlines in filenames; do not coerce malformed
// statuses or incomplete records into a fresh empty mark map.
export function gitMarks(r, top) {
  const stdout = complete(r, "Git status");
  const marks = Object.create(null);
  if (!stdout) return marks;
  const records = stdout.split("\0");
  if (records.pop() !== "") throw Error("Incomplete Git status.");
  if (records.length > TOTAL) throw Error("Git marks exceed the verified list limit.");
  for (const entry of records) {
    const xy = entry.slice(0, 2), path = entry.slice(3);
    if (xy === "??" && entry[2] === " " && path.endsWith("/") && path.slice(0, -1).split("/").every(p => p && p !== "." && p !== "..")) continue;
    if (entry[2] !== " " || (xy !== "??" && (!/^[ MADTU]{2}$/.test(xy) || xy === "  ")) ||
      !path || path.split("/").some(p => !p || p === "." || p === ".."))
      throw Error("Invalid Git status.");
    const key = `${top}/${path}`;
    if (Object.hasOwn(marks, key)) throw Error("Invalid Git status.");
    marks[key] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
  }
  return marks;
}

export const FILE_GIT_LABELS = Object.freeze({
  modified: "Modified", staged: "Staged for commit", untracked: "Untracked", conflict: "Merge conflict",
  ahead: "Committed locally · waiting to push", pushed: "Matches the last known upstream",
  different: "Upstream has different content", tracked: "Tracked · no upstream comparison",
});

let explorerSource;
export async function explorerGit(folder, on, groups) {
  const request = JSON.stringify({ command: "explorer", folder, groups });
  if (utf8Bytes(request) > 60000) throw Error("Git paths exceed the Files request limit.");
  explorerSource ??= await readTextFile(`${appHome()}/mods/workspace-changes/repositories.py`);
  const output = await exec("python3", ["-c", explorerSource, request], { on, timeout: 15000 });
  const result = JSON.parse(complete(output, "File Git details"));
  if (!Array.isArray(result?.repos) || result.repos.length > groups.length) throw Error("Invalid file Git details.");
  const requested = new Map(groups.map(({ path, files }) => [path, new Set(files)]));
  const branches = Object.create(null), files = Object.create(null);
  for (const repo of result.repos) {
    const allowed = requested.get(repo?.path);
    if (!allowed || typeof repo.branch !== "string" || !repo.branch || /[\r\n\0]/.test(repo.branch) ||
      typeof repo.detached !== "boolean" || !Number.isSafeInteger(repo.behind) || repo.behind < 0 ||
      !Array.isArray(repo.files) || repo.files.length > allowed.size)
      throw Error("Invalid repository details.");
    requested.delete(repo.path);
    branches[repo.path] = { branch: repo.branch, detached: repo.detached, behind: repo.behind };
    for (const row of repo.files) {
      if (!allowed.delete(row?.path) || !Object.hasOwn(FILE_GIT_LABELS, row.state) || Object.hasOwn(files, row.path))
        throw Error("Invalid file Git status.");
      files[row.path] = { repo: repo.path, state: row.state };
    }
  }
  return { branches, files };
}

export async function readMarks(context, current, gitHint, publishHead = async () => {}) {
  const { cwd, on } = context;
  if (gitHint === "missing") {
    await publishHead(null);
    return Object.create(null);
  }
  const git = async args => {
    try {
      const result = await exec("git", args, { cwd, on });
      if (result.code === 127 && /git.*(?:not found|not recognized)/i.test(result.stderr ?? "")) return null;
      return result;
    } catch (e) {
      if (/cannot start (?:.*[\\/])?git(?:\.exe)?: (?:program not found|no such file)/i.test(String(e))) return null;
      throw Error("Git is unavailable.");
    }
  };
  const discovered = await git(["rev-parse", "--show-toplevel"]);
  if (!current()) throw Error("File read was replaced.");
  if (!discovered) {
    await publishHead(null);
    return Object.create(null);
  }
  const top = gitTop(discovered);
  if (top === null) {
    if (gitHint !== "absent") throw Error("Git repository could not be verified.");
    await publishHead(null);
    return Object.create(null);
  }
  const symbolic = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!current()) throw Error("File read was replaced.");
  const detached = symbolic?.code === 1 && !symbolic.stdout && !symbolic.stderr;
  const head = detached ? await git(["rev-parse", "--short", "HEAD"]) : symbolic;
  const branch = complete(head, "Git branch").trimEnd();
  if (!current() || !branch || /[\r\n\0]/.test(branch)) throw Error("Git branch could not be verified.");
  await publishHead({ top, branch, detached });
  if (!current()) throw Error("File read was replaced.");
  // Writes nothing under .git (index lock, fsmonitor cookie): that would
  // trigger the folder watch again.
  const r = await git(["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
  return gitMarks(r, top.replace(/\/$/, ""));
}
