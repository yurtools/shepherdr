// Real Model -> Compat -> built web app, with synthetic metadata only.
// No core client, worker/helper start, task service, permission or write action.
import "../preload.ts";
import { join } from "node:path";
import { Model } from "../../service/model.ts";
import { Compat } from "../../service/compat.ts";
import { Conversation } from "../../core/chat-log.js";

const [dist, portArg] = process.argv.slice(2);
const port = Number(portArg ?? 19605), now = Date.now() - 600_000;
const space = "demo", folder = "/fixture/project", slug = "demo";
const cases = [
  { title: "Retained shell · last report Working", status: "working", foreground: { name: "bash", argv: ["bash", "-i"] } },
  { title: "Retained shell · last report Blocked", status: "blocked", foreground: { name: "fish", argv: ["fish", "-i"] } },
  { title: "Live reviewer · Working", status: "working", foreground: { name: "codex", argv: ["codex"] } },
  { title: "Live reviewer · Blocked", status: "blocked", foreground: { name: "claude", argv: ["claude"] } },
  { title: "Helper foreground unavailable", status: "working", foreground: null },
];
const tasks = cases.map((c, i) => ({ id: i + 1, title: c.title, state: "running", started: now, space }));
const assistant = { address: "assistant", state: "live", labels: { "herdr.role": "coordinator", "herdr.coordinator.space": space }, cwd: folder, status: { state: "idle", app: "claude-code" }, foreground: { name: "claude" } };
const terms: any[] = [assistant];
for (const [i, c] of cases.entries()) {
  const w = `worker-${i + 1}`, h = `helper-${i + 1}`, key = `${slug}#${i + 1}`;
  terms.push({ address: w, state: "live", labels: { "herdr.role": "worker", "herdr.task": key, "herdr.task.space": space }, cwd: folder, pid: 10 + i, created_ms: now, status_ms: now, status: { state: "idle", app: "claude-code" }, foreground: { name: "claude" } });
  terms.push({ address: h, parent: w, state: "live", labels: { "herdr.role": "reviewer", "herdr.task": key, "herdr.agent": "codex" }, cwd: folder, pid: 20 + i, created_ms: now, status_ms: now, status: { state: c.status, app: "codex" }, foreground: c.foreground });
}
const terminals = new Map(terms.map(k => [k.address, k]));
const hub = { terminals, up: true, call: async () => { throw Error("Inert fixture; no core calls"); } };
const model: any = new Model(hub as any, { put() {} } as any);
model.taskSources.sync([]);
await model.taskSources.request(null,async()=>({ok:true,store:'["/fixture/tasks","1","2"]',data:{lists:[{slug,name:"Activity fixture",prefix:"DEMO",folder,machine:null,tasks}]},contentKey:"fixture"}));
model.doc = () => ({ spaces: [{ id: space, name: "Activity fixture", folder }] });
model.readGit = async () => {};
const compat: any = new Compat();
compat.terminalsOf = (addr: string) => terminals.get(addr);
compat.terminalsAll = () => terms;
compat.firstTask = () => null;
let snapshot: any;
model.onBuild = (b: any) => {
  snapshot = compat.snapshot({ host: "fixture", user: "You", machines: [{ name: "fixture", here: true, state: "connected" }],
    spaces: b.spaces, rows: b.rows, sections: b.sections, artifacts: [] });
};
model.build();
const conversation = new Conversation("codex");
conversation.codex({ timestamp: new Date(now).toISOString(), type: "response_item", payload: { type: "message", role: "assistant",
  content: [{ type: "output_text", text: "Synthetic worker is quiet. This screen does not control live agents." }] } }, 100);
Bun.serve({
  hostname: "127.0.0.1", port,
  async fetch(req, server) {
    const p = new URL(req.url).pathname;
    if (p === "/api/ws") return server.upgrade(req) ? undefined : new Response("upgrade failed", { status: 400 });
    if (p === "/fixture/state") return Response.json(snapshot.tasks.map((t: any) => ({ ref: t.ref, state: t.state, helper: t.subagents?.[0]?.status ?? null })));
    if (p.startsWith("/api/")) return new Response("Inert read-only fixture", { status: 404 });
    const file = Bun.file(join(dist, p === "/" ? "index.html" : p));
    return await file.exists() ? new Response(file) : new Response(Bun.file(join(dist, "index.html")));
  },
  websocket: {
    open(ws) { ws.send(JSON.stringify({ type: "snapshot", snapshot })); },
    message(ws, raw) {
      const m = JSON.parse(String(raw));
      if (m.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      if (m.type === "watch") for (const key of m.chats ?? []) {
        const addr = compat.addrOf(key), term = terminals.get(addr);
        const chat = compat.chat(key, { conv: conversation, machine: null, addr, start: 0, kind: "codex", historyKey: key }, term);
        ws.send(JSON.stringify({ type: "chat", chat }));
      }
    },
    close() {},
  },
});
console.log("Inert task activity fixture on 127.0.0.1:" + port);
