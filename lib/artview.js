// The artifact viewer (the person's decision): a chat card, Ctrl+K and a task's proof open an
// artifact here; the Artifacts sidebar shows one in place instead (mods/artifacts). The image
// viewer's shell: mods/chat-image's toolbar (props.artifact, its artifact-bar.js) over the
// artifact's own mod, on a backdrop in the theme's colors. From a chat (its card, or Ctrl+K over
// the shown chat pane) it covers that chat pane only, exactly like an opened image; with no
// pane to cover, the whole window. From a dialog (the Accept card's Proof) it opens as a modal
// of a fitting size over that dialog instead (artifact.modal), and closing it returns there.
// Shared: the source is lib/artview.js; bin/sync-shared copies it into each mod in lib/COPIES.
// Edit lib/artview.js, never a mod's copy, then run bin/sync-shared.

import { exec, appHome, openOverlay, theme, shared, setShared, panes, focused, settings, spaces } from "herdr";
import { toast, plainError } from "./ui.js";

const CLI = () => `${appHome()}/mods/artifacts/bin/herdr-artifact`;

// The artifact helper (herdr-artifact, --json); a failure throws its own words.
export async function artifactCli(machine, args) {
  const r = await exec(CLI(), [...(machine ? ["--on", machine] : []), ...args, "--json"]);
  let out = null;
  try { out = JSON.parse(r.stdout.trim().split("\n").pop() || "null"); } catch {}
  if (r.code !== 0 || !out || out.error) throw new Error(out?.error || r.stderr?.trim() || "");
  return out;
}

// The latest version's mod name, from any version's (art-<id>--v<n>).
export const baseMod = (mod) => String(mod).replace(/--v\d+$/, "");

// The viewer's layout: the toolbar over the artifact's own mod, on the backdrop.
export function viewerLayout(artifact) {
  return {
    type: "column", background: `${theme().background}f2`, children: [
      { type: "block", size: { px: 48 }, content: { mod: "chat-image", props: { artifact } } },
      { type: "column", padding: [8, 24], children: [
        { type: "block", radius: 8, background: "background", border: { width: 1, color: "border" }, content: { mod: artifact.mod } }] }],
  };
}

// The modal's size: up to 900×700, and always 40 px clear of the window's edges (the viewport is
// in pixels at this zoom; an overlay's size is at zoom 1).
const MODAL = { width: 900, height: 700 };
function modalSize() {
  let v = null;
  try { v = globalThis.window?.viewport_size?.(); } catch {}
  const zoom = Number(settings()?.zoom) || 1;
  const room = (px, max) => (px > 0 ? Math.max(320, Math.min(max, Math.round(px / zoom) - 80)) : max);
  return { width: room(v?.width, MODAL.width), height: room(v?.height, MODAL.height) };
}

// An artifact opened from a dialog: a modal over it, its toolbar (title, version, X) over the
// artifact's own mod, which scrolls inside. Esc, the X or a click beside it closes it, back to
// the dialog as it was.
function showModal(artifact) {
  openOverlay({ kind: "dialog", ...modalSize(), layout: {
    type: "column", background: "popover", divider: { width: 1, color: "border" }, children: [
      { type: "block", size: { px: 48 }, content: { mod: "chat-image", props: { artifact } } },
      { type: "block", background: "background", content: { mod: artifact.mod } }] } });
}

// Select only a durable owner. Fetches may finish after the person switched spaces.
export async function selectArtifactOwner(artifact) {
  const owner = artifact.space;
  const available = () => spaces().some((s) => s.id === owner && (s.machine ?? null) === (artifact.machine ?? null));
  if (!owner || !available()) throw new Error("The artifact's owning space is unavailable or was not recorded.");
  if (!spaces().some((s) => s.id === owner && s.active)) {
    const r = await exec("herdr-app", ["do", "space.select", "--id", owner]);
    if (r.code !== 0 || !available() || !spaces().some((s) => s.id === owner && s.active)) throw new Error("The artifact's owning space is unavailable.");
  }
}

// Shows an artifact whose mod is already in this app: over artifact.area ({ x, y, width, height }
// in the window: a chat pane, as the image viewer opens) when it has one, else the whole window;
// a modal when artifact.modal. The area and modal stay in the toolbar's props, so stepping
// versions reopens it in the same place.
export async function showViewer(artifact, current = null) {
  if (current) { if (!current()) return; }
  else await selectArtifactOwner(artifact);
  if (artifact.modal) return showModal(artifact);
  const a = artifact.area;
  const at = a ? { x: Math.round(a.x), y: Math.round(a.y) } : { x: 0, y: 0 };
  const size = a ? { width: Math.round(a.width), height: Math.round(a.height) } : { width: 1, height: 1 };
  openOverlay({ kind: "popup", frame: "none", ...size, at, layout: viewerLayout(artifact) });
}

// Opens a: { id, title, version, latest?, machine, modal? }: its mod made in this app first (pulled
// from its machine), that version when it's older than the latest. area: the chat pane to cover
// (null: the whole window); modal: a fitting modal instead (from a dialog); show: what shows it
// once pulled (default the viewer).
// A list-row guard is optional: only these read-backed panes fence a retained
// click and a late pull. Other explicit viewer openings keep their owner routing.
export async function openViewer(a, area = null, show = showViewer, guard = null) {
  const machine = a.machine ?? null;
  const origin = spaces().find((s) => s.active)?.id;
  try {
    if (guard && !guard.current()) return;
    // show reads durable ownership even for old task proofs; never the active terminal.
    const record = await artifactCli(machine, ["show", a.id]);
    if (guard && !guard.current()) return;
    if (guard && !guard.matches(record)) throw new Error("The artifact changed. Refresh the list and open it again.");
    const space = record.space && (machine && !record.space.startsWith(`${machine}/`) ? `${machine}/${record.space}` : record.space);
    const older = a.version && a.version < (a.latest ?? record.version);
    const out = await artifactCli(null, ["pull", a.id, ...(machine ? ["--from", machine] : []), ...(older || guard ? ["--version", String(a.version)] : [])]);
    if (guard) {
      if (!guard.current()) return;
      const expected = machine ? `art-${machine.replace(/[^A-Za-z0-9_-]+/g, "-")}-${a.id}` : `art-${a.id}`;
      if (out.mod !== expected && out.mod !== `${expected}--v${a.version}`) throw new Error("The fetched viewer does not match the artifact.");
      // show can recover a durable owner from task records, independently
      // of the raw artifact index. Recheck it as well as the list source.
      const after = await artifactCli(machine, ["show", a.id]);
      if (!guard.current()) return;
      const verified = guard.matches(after) && after.space === record.space && await guard.verify();
      if (!guard.current()) return;
      if (!verified) throw new Error("The artifact changed. Refresh the list and open it again.");
    }
    const view = { mod: out.mod, base: baseMod(out.mod), id: a.id, title: record.title, version: older ? a.version : record.version, latest: record.version, machine, space, ...(a.modal ? { modal: true } : {}) };
    // Coordinates captured from another space (or before a switch) don't describe the owner.
    if (area && origin === space && spaces().find((s) => s.active)?.id === origin) view.area = area;
    // The user may deliberately open an All-folders artifact in its owning
    // space. After that one selection, never re-select it on a later switch.
    if (guard && !guard.current()) return;
    await selectArtifactOwner(view);
    const current = guard ? () => (origin !== space || guard.current()) &&
      spaces().some(s => s.id === space && s.active && (s.machine ?? null) === machine) : null;
    if (current && !current()) return;
    await show(view, current);
  } catch (e) {
    toast({ title: "Artifact didn't open", body: plainError(e), level: "error" });
  }
}

// Where each chat is in the window, and whether it has the keyboard (shared "chat.areas": { [key]:
// { area: { x, y, width, height } | null, focus, at } }; key: its pane, or "thread" for the task's
// chat inside the Tasks panel), so Ctrl+K opens an artifact over the chat it was pressed in, as a
// card there would. A chat notes its area from the pointer (a move or press on it, the event's
// bounds), only when it changed, and forgets it on a resize (null) until the pointer is back; it
// notes its box getting or losing the keyboard (focus, at: when).
const AREAS = "chat.areas";
const KEYS = ["x", "y", "width", "height"];
const same = (a, b) => (a && b ? KEYS.every((k) => Math.abs(a[k] - b[k]) < 1) : a === b);

export function noteChatArea(key, patch) {
  const all = shared(AREAS) ?? {}, was = all[key] ?? {};
  if (!key) return;
  const live = panes().filter((p) => p.mod === "chat").map((p) => p.pane);
  if (key !== "thread" && !live.includes(key)) return;
  const now = { area: was.area ?? null, focus: was.focus ?? false, at: was.at ?? 0, ...patch };
  if (now.area) now.area = Object.fromEntries(KEYS.map((k) => [k, Math.round(now.area[k])]));
  if (same(now.area ?? null, was.area ?? null) && now.focus === (was.focus ?? false) && now.at === (was.at ?? 0)) return;
  const next = Object.fromEntries(Object.entries(all).filter(([k]) => k === "thread" || live.includes(k)));
  next[key] = now;
  setShared(AREAS, next);
}

// The chat an artifact opens over from Ctrl+K (opened at `since`): the focused pane when it's a
// chat (the zoomed pane only, when one is), or the task's chat in the Tasks panel when the
// keyboard was there instead (its box let go of it as Ctrl+K opened, after the pane's did). null
// when the keyboard was in no chat, or its place isn't known yet.
export function chatArea(since = Date.now()) {
  const all = shared(AREAS) ?? {}, f = focused();
  const tab = panes().filter((p) => p.tab === f?.tab);
  const shown = tab.some((p) => p.zoomed) ? tab.filter((p) => p.zoomed) : tab;
  const pane = shown.some((p) => p.pane === f?.pane && p.mod === "chat") ? all[f.pane] : null;
  const th = all.thread;
  const thread = th && (th.focus || th.at >= since - 1500) ? th : null;
  const pick = [pane, thread].filter((x) => x?.area).sort((a, b) => (b.focus - a.focus) || (b.at - a.at))[0];
  return pick?.area ?? null;
}
