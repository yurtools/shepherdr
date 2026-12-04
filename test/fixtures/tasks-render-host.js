// Inert replacement for all herdr imports in the scratch Tasks benchmark.
// Only theme uses the real native runtime; all data and callbacks are fictional.
export * from "./inert-herdr.js";
import { theme as nativeTheme } from "herdr";
export const reads = {};
const measured = (k, fn) => (...args) => { reads[k] = (reads[k] ?? 0) + 1; return fn(...args); };
let hostSpaces, hostMachines, terms, shown, settings;
export const spaces = measured("spaces", () => hostSpaces);
export const machines = measured("machines", () => hostMachines);
export const terminals = measured("terminals", () => terms);
export const agents = measured("agents", () => shown);
export const panes = measured("panes", () => []);
export const shared = measured("shared", k => settings[k] ?? null);
export const layout = measured("layout", () => ({ id: "tasks-thread" }));
export const theme = measured("theme", nativeTheme);
export function fixture(count, mode, long, budget=false, busy=false) {
  hostSpaces = []; hostMachines = []; terms = []; shown = [];
  settings = { "tasks.group": ["status", "folded", "expanded", "pinned"].includes(mode) ? "status" : mode === "space" ? "space" : "you" };
  const text = long ? "long tool message " + "payload ".repeat(32000) + "needle-at-tail" : "Checking synthetic changes";
  const groups = Math.min(4, count), lists = [];
  for (let g = 0; g < groups; g++) {
    const machine = g ? `fixture-${g}` : null, slug = `list-${g}`, folder = `/fixture/${g}`, id = `space-${g}`;
    hostMachines.push({ name: machine, layout: "ready" });
    hostSpaces.push({ id, name: `Synthetic group ${g}`, machine, folder, active: g === 0 });
    const tasks = [];
    for (let i = g; i < count; i += groups) {
      const idNum = i + 1, address = [machine, `worker-${idNum}`].filter(Boolean).join("/");
      let state = mode.startsWith("archive") ? "done" : mode.startsWith("blocked") ? "running" : i % 6 === 0 ? "running" : i % 6 === 1 ? "ready" : i % 6 === 2 ? "queued" : "todo";
      if (mode === "resolved-status") state = "running";
      if (budget && !mode.startsWith("archive")) state = busy && i < 4 ? (i===1?"ready":"running") : i % 3 === 1 ? "done" : "todo";
      const task = { id: idNum, state, title: `Synthetic task ${idNum}`, space: id,
        progress: { text }, held: text, ...(state === "done" ? { ...(mode.startsWith("archive") || !budget || i % 2 ? {archived:10000-i} : {}), done_at: 10000 - i } : {}) };
      if (state === "running") {
        const status = mode.startsWith("blocked") || mode === "resolved-status" ? "blocked" : "working";
        terms.push({ address, state: "live", status, labels: { "herdr.task": `${slug}#${idNum}`, "herdr.task.space": id },
          program: { key: "codex" }, foreground: { name: "codex" }, report: mode === "resolved-status" ? {kind:"permission",msg:"approve Bash: synthetic check"} : mode.startsWith("blocked") ? { kind: "permission", msg: "approve Bash: " + text } : { progress: 25, msg: text },
          ...(mode === "resolved-status" ? {status_ms:1000,created_ms:1,pid:1} : {}) });
        shown.push({ address, status:mode === "resolved-status" ? "working" : status, focused: i === 0, ...(mode === "resolved-status" ? {since:2000} : {}) });
      }
      tasks.push(task);
    }
    lists.push({ machine, folder, slug, prefix: `F${g}`, name: `Synthetic group ${g}`, tasks });
  }
  if(mode === "resolved-status")settings["inbox.requests"]={phase:"ready",revision:2,rows:[],closed:[]};
  if (mode === "pinned") settings["tasks.pinned"] = lists.flatMap(l=>l.tasks.filter(t=>t.state!=="done" && t.id % 5 === 0).map(t=>`${l.machine??""}:${l.folder}#${t.id}`));
  return lists;
}
