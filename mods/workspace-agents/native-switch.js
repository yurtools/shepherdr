// Shared admission/identity helper; only tabs-tasks loads the controller.
// Native Chat / Terminal switches are transactions owned by the persistent tab bar,
// NOT by a header which may disappear during a split. In Herdr 0.1.20 a keep/park
// reply is admission, not a mounted pane receipt. Never infer completion from it.
//
// Shared state is a small intent journal, not an atomic host transaction. A
// controller reload must not replay an admitted command. Pending/unknown
// structural operations can only be reconciled against their exact receipt.
import { randomUUID, createHash } from "crypto";
import { panes, terminals, spaces, focused, shared, setShared } from "herdr";
import { chatPane } from "./core/spaces.js";
import { panePresentation, paneMode } from "./pane-presentation.js";

const KEY = "workspace.native-switches";
const PRESENTATIONS = "workspace.pane-presentations";
const presentations = () => shared(PRESENTATIONS) ?? {};
function rememberPresentation(record) {
  const rows=Object.fromEntries(Object.entries(presentations()).filter(([pane])=>panes().some(p=>p.pane===pane)));
  if(!rows[record.pane]&&Object.keys(rows).length>=64)fail("Too many retained views. Close an unused pane first.");
  setShared(PRESENTATIONS,{...rows,[record.pane]:record});
  if(!same(presentations()[record.pane],record))fail("The retained view owner changed.");
}
// Shared JSON may be round-tripped with a different property order by the host.
function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" ||
      Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b,k) && same(a[k],b[k]));
}
const unique = rows => rows.length === 1 ? rows[0] : null;
const fail = message => { throw new Error(message); };
const journal = () => shared(KEY) ?? {};
const active = r => r.phase === "queued" || r.phase === "running";
const modes = ["chat", "terminal"];
const location = (p, ss) => unique(ss.filter(s => s.tabs.some(t => t.id === p?.tab)));
const selection = f => f && [f.space, f.tab, f.pane];
// A visible tab can have no keyboard-focused model pane. An explicit
// presentation click still has a target, unlike an implicit keep or a key.
function presentationSelection(f, ss) {
  if (f) return [f.space, f.tab, f.pane ?? null];
  const space = unique((ss ?? spaces()).filter(s => s.active));
  const tab = unique(space?.tabs.filter(t => t.active) ?? []);
  return tab ? [space.id, tab.id, null] : null;
}
const companionRows = () => shared("workspace.companions") ?? {};

// Only identity metadata; never store full argv, prompts, transcripts or env.
// Core does not always publish an account/session receipt for ordinary agents.
// Bind all available identity fields; absence is NOT a session attestation.
const resume = t => { try { return JSON.parse(t.labels?.["herdr.resume"] ?? "null"); } catch { return null; } };
const ownerKeys = ["herdr.role", "herdr.feature", "herdr.feature.start", "herdr.feature.binding",
  "herdr.task", "herdr.space", "herdr.task.space", "herdr.coordinator.space",
  "herdr.chat.slot", "herdr.chat.origin", "herdr.resume.remote", "herdr.session"];
const account = argv => (Array.isArray(argv) ? argv : []).find(a => typeof a === "string" &&
  (a.startsWith("CODEX_HOME=") || a.startsWith("CLAUDE_CONFIG_DIR="))) ?? null;
const textId = v => typeof v === "string" && v ? v : null;
const digest = v => textId(v) ? createHash("sha256").update(v).digest("hex") : null;
function stamp(t) {
  const r = resume(t);
  return { address: t.address, created: t.created_ms ?? null, pid: t.pid ?? null,
    foreground: t.foreground?.pid ?? null, kind: t.foreground?.name ?? null,
    account: digest(account(t.argv) ?? account(r?.argv) ?? textId(r?.home)),
    session: textId(t.report?.session_id) ?? textId(t.status?.session_id) ??
      textId(r?.session) ?? textId(t.labels?.["herdr.session"]),
    binding: ownerKeys.map(k => t.labels?.[k] ?? null) };
}
function agrees(expected, actual) {
  // The native list may omit foreground, unlike hc get. A known stamp must
  // never be weakened at a later check. No title/status/turn comparisons.
  return Object.keys(expected).every(k => (["foreground", "kind", "account", "session"].includes(k) && expected[k] == null) ||
    same(expected[k], actual[k]));
}
// herdr.space is the host's current terminal *mount* label, unlike the
// durable coordinator/task space and slot labels. App keep/park adds/removes
// it. Retain the existing journal field (including older uncertain receipts),
// but permit this one transition against the exact source/destination space.
// All other identity fields, including the durable space, remain fenced.
const mountIndex = ownerKeys.indexOf("herdr.space");
const inMountSpace = (identity, space) =>
  identity.binding[mountIndex] == null || identity.binding[mountIndex] === "" ||
  identity.binding[mountIndex] === String(space).split("/").pop();
function ownerMatches(expected, actual, space, mountChange, compare = agrees) {
  if (!inMountSpace(expected, space) || !inMountSpace(actual, space)) return false;
  if (!mountChange) return compare(expected, actual);
  const withoutMount = t => ({ ...t, binding: t.binding.map((v,i) => i === mountIndex ? null : v) });
  return compare(withoutMount(expected), withoutMount(actual));
}
const positive = n => Number.isInteger(n) && n > 0;
const lifetime = t => t && positive(t.created) && positive(t.pid);
const shape = p => p && { pane: p.pane, tab: p.tab, terminal: p.terminal ?? null, mod: p.mod ?? null };
const featureStamp = r => r && [r.id, r.space, r.created ?? null, r.terminal ?? null,
  r.kind ?? null, r.session ?? null, digest(r.home), r.settings?.profile ?? null, r.creation ?? null, r.status ?? null];
const position = r => r && [r.pane ?? null, r.tab ?? null, r.view ?? null];
const slotStamp = s => s ? [s.feature ?? null, s.space ?? null, s.pane ?? null, s.tab ?? null, digest(s.folder)] : null;

function extraAt(pane, records) {
  const row = unique(Object.entries(records).filter(([, r]) => r.pane === pane));
  return row && { id: row[0], ...row[1] };
}
function extraStamp(extra) {
  return extra && { id: extra.id, pane: extra.pane, tab: extra.tab, mode: extra.mode,
    terminal: extra.terminal, origin: extra.origin ?? null, slot: extra.slot ?? null };
}
function extraOwner(extra, ts) {
  return unique(ts.filter(t => t.state === "live" && (t.address === extra.terminal ||
    (extra.slot && t.labels?.["herdr.chat.slot"] === extra.slot) ||
    (extra.origin && t.labels?.["herdr.chat.origin"] === extra.origin))));
}
function featureFor(t, space, records) {
  if (t.labels?.["herdr.role"] !== "feature") return null;
  const r = unique(records.filter(r => r.id === t.labels["herdr.feature"] && r.space === space));
  if (!r || r.creation || r.misplaced || t.labels?.["herdr.feature.start"] ||
      (r.terminal && r.terminal !== t.address) ||
      (t.labels?.["herdr.coordinator.space"] ?? t.labels?.["herdr.space"]) !== space)
    fail("The exact local Feature owner is unavailable.");
  return r;
}

// The caller can capture this from a render's single snapshot, then compare
// against raw live lists at click time. No mutation, no asynchronous work.
export function switchSource(pane, ps = panes(), ts = terminals(), ss = spaces(), records = companionRows(),
  features = shared("workspace.features") ?? []) {
  const p = unique(ps.filter(p => p.pane === pane)), s = location(p, ss);
  if (!p || !s) return null;
  if (Object.values(records).filter(r => r.pane === pane).length > 1) return null;
  const extra = extraAt(pane, records);
  if (extra?.featureKey) return null; // owner-native Feature gate owns these
  const presentation = panePresentation(p);
  if (p.presentation?.version === 1 && !presentation) return null;
  const baseMode = extra?.mode ?? (p.mod === "chat" ? "chat" : "terminal");
  const mode = presentation ? paneMode(p) : baseMode;
  if (!modes.includes(mode) || (baseMode === "chat" ? p.mod !== "chat" : !p.terminal || p.mod)) return null;
  if (presentation && (!presentation.source || (presentation.key &&
      (p.mod === "chat" ? presentation.terminal == null || presentation.mod != null : presentation.mod !== "chat" || presentation.terminal != null)))) return null;
  const t = extra ? extraOwner(extra, ts) : unique(ts.filter(t => t.state === "live" &&
    (baseMode === "chat" ? chatPane(t) === pane : t.address === p.terminal)));
  if (!t || (extra && (extra.tab !== p.tab || extra.terminal !== t.address))) return null;
  if (presentation?.key && p.mod === "chat" && presentation.terminal !== t.address) return null;
  // A companion's owner may be parked or mounted, but its display shell is
  // never the owner. Bind the shell separately before any close.
  const shell = extra && baseMode === "terminal" ? unique(ts.filter(t => t.address === p.terminal && t.state === "live")) : null;
  if (extra && baseMode === "terminal" && (!shell || shell.address === t.address || !lifetime(stamp(shell)))) return null;
  let feature = null;
  try { if (!extra) feature = featureFor(t, s.id, features); } catch { return null; }
  const identity = stamp(t);
  if (!lifetime(identity) || (!extra && !inMountSpace(identity, s.id))) return null;
  if(presentation?.key){
    const known=presentations()[pane];
    if(!known||known.key!==presentation.key||known.source!==presentation.source||known.tab!==p.tab||!agrees(known.owner,identity))return null;
  }
  // Parking removes the mount label; a Feature needs its durable space label
  // to remain an exact Feature owner on either side of that operation.
  if (feature && (t.labels?.["herdr.coordinator.space"] !== s.id ||
      shared("workspace.feature.placements")?.[feature.id])) return null;
  return { space: s.id, tab: p.tab, pane, mode, source: shape(p), owner: identity,
    ...(presentation ? { presentation: { ...presentation }, baseMode, presentationOwner: presentation.key ? presentations()[pane].verified ?? null : null } : {}),
    chat: chatPane(t), extra: extraStamp(extra),
    shell: shell && stamp(shell), feature: featureStamp(feature),
    slot: feature ? slotStamp(shared("coordinator.slots")?.[`feature-${feature.id}`]) : null };
}

function write(record) {
  const all = journal();
  setShared(KEY, { ...all, [record.owner.address]: record });
  if (!same(journal()[record.owner.address], record)) fail("The switch journal changed. Retry from the original view.");
}
function remove(record) {
  const all = journal();
  if (all[record.owner.address]?.nonce !== record.nonce || all[record.owner.address]?.attempt !== record.attempt) return;
  const next = { ...all }; delete next[record.owner.address]; setShared(KEY, next);
}

// One admission globally (keep has an implicit focused destination); one
// unresolved transaction per terminal lifetime. Clicking either surviving view
// retries observation of the ORIGINAL transaction, never a second split/keep.
export function requestNativeSwitch(expected, mode, { key = false, observed = null, settings = null } = {}) {
  if (!expected || !modes.includes(mode) || mode === expected.mode && !settings) return false;
  const live = switchSource(expected.pane);
  const old = journal()[expected.owner.address];
  if (!same(live, expected)) fail("That view changed. Click its current switch again.");
  if (settings && (mode !== "chat" || expected.mode !== "chat" || expected.baseMode !== "terminal" ||
      !expected.presentation?.visible || expected.extra || expected.owner.address.includes("/") ||
      !lifetime(observed) || !positive(observed.foreground) || !agrees(expected.owner, observed))) fail("The original Terminal could not be verified.");
  const retry = old && same([old.owner.created, old.owner.pid], [expected.owner.created, expected.owner.pid]);
  if (settings && retry) fail("A view switch is unresolved. Use the Terminal switch to check it first.");
  const pointer = !settings && !key && !!expected.presentation && (!retry || !!old.presentation);
  const f = focused();
  const selected = pointer ? presentationSelection(f) : selection(f);
  if (!selected || selected[0] !== expected.space || selected[1] !== expected.tab ||
      (!pointer && !selected[2]) || (key && selected[2] !== expected.pane))
    fail("Select the original view and retry the switch.");
  if (Object.values(journal()).some(active)) {
    if (old && active(old)) return false; // repeated press on the in-flight owner
    fail("Another view switch is still being verified. Retry when it settles.");
  }
  if (retry) {
    if (old.presentation) {
      // A lost reply is reconciled by its exact native receipt. Never issue a
      // second create or apply a new intent over an uncertain one.
      write({ ...old, phase: "queued", retry: true, attempt: randomUUID(), queuedAt: Date.now(), selection: selected, pointer });
      return true;
    }
    if (![old.pane, old.replacement].includes(expected.pane))
      fail("A switch of this agent is unresolved. Retry from one of its surviving views.");
    write({ ...old, phase: "queued", retry: true, attempt: randomUUID(), queuedAt: Date.now(), selection: selected });
    return true;
  }
  // An obsolete record cannot authorize work on a new terminal lifetime.
  if (!old && Object.keys(journal()).length >= 16)
    fail("Too many unresolved switches. Reconcile one of the surviving views first.");
  write({ ...expected, ...(settings ? { mode: "terminal", settings } : {}), modeTo: mode, nonce: randomUUID(), attempt: randomUUID(), phase: "queued", queuedAt: Date.now(),
    selection: selected, ...(pointer ? { pointer } : {}), observed, placement: null, replacement: null, retirement: null });
  return true;
}

// Used by retained header callbacks and by the Chat's explicit Open Terminal
// action. The address must match the displayed owner, not the current focus.
export function requestPaneSwitch(pane, mode, terminal = null, observed = null, settings = null) {
  const source = switchSource(pane);
  const fence = observed ? stamp(observed) : null;
  if (!source || (terminal && source.owner.address !== terminal) ||
      (fence && (!lifetime(fence) || !(source.extra ? agrees(source.owner, fence) :
        ownerMatches(source.owner, fence, source.space, source.mode === "chat")))))
    fail("That agent view is no longer verified.");
  // A Chat has a full hc get, while the pane summary may omit foreground.
  // Carry its known identity into the controller, not a weakened summary.
  return requestNativeSwitch(source, mode, { observed: fence, settings });
}

export function switchPending(pane) {
  return Object.values(journal()).some(r => active(r) && (r.pane === pane || r.replacement === pane));
}

// Controller-only helpers. Keep host IO and the completion loop in the
// persistent mod, so a recreated pane header does not load that machinery.
export const switchState = { same, unique, fail, journal, active, location, selection, presentationSelection,
  companionRows, stamp, agrees, ownerMatches, lifetime, ownerKeys, shape, featureStamp, position,
  slotStamp, extraStamp, extraOwner, featureFor, write, remove, presentations, rememberPresentation };

// Small, data-only viewport handoff for a verified native round trip. It is
// not a draft store, a retained entity, or evidence for any agent action.
const VIEW_KEY = "workspace.native-switch-views";
const viewKey = (address, companion) => JSON.stringify([address, companion ?? null]);
const viewRows = () => shared(VIEW_KEY) ?? {};
const viewOwner = (record, owner, compare = same) => record.companion
  ? compare(record.owner, owner) : ownerMatches(record.owner, owner, record.space, true, compare);
export const switchViewportScope = (log, timeline) => log && timeline ? digest(JSON.stringify([log, timeline])) : null;
export function retiringChatSwitch(pane, address, companion, terminal) {
  const r = journal()[address];
  if (!r?.full || r.phase !== "running" || r.mode !== "chat" || r.modeTo !== "terminal" ||
      !["issued", "ack"].includes(r.retirement) || r.pane !== pane || !r.replacement ||
      (r.extra?.id ?? null) !== (companion ?? null)) return null;
  if (terminal && !viewOwner({ owner: r.full, space: r.space, companion }, stamp(terminal))) return null;
  return r;
}
export function rememberSwitchViewport(pane, terminal, companion, scope, pinned, anchor) {
  if (!terminal || !scope || typeof pinned !== "boolean" ||
      (!pinned && (typeof anchor !== "string" || anchor.length > 256))) return false;
  const r = retiringChatSwitch(pane, terminal.address, companion, terminal);
  if (!r) return false;
  const record = { owner: r.full, space: r.space, tab: r.tab, terminalPane: r.replacement,
    companion: companion ?? null, scope, pinned, anchor: pinned ? null : anchor, chatPane: null };
  const key = viewKey(terminal.address, companion), rows = { ...viewRows() };
  delete rows[key]; rows[key] = record;
  setShared(VIEW_KEY, Object.fromEntries(Object.entries(rows).slice(-16)));
  return true;
}
export function authorizeSwitchViewport(r) {
  if (r.modeTo !== "chat" || !r.full) return;
  const key = viewKey(r.owner.address, r.extra?.id), rows = viewRows(), record = rows[key];
  if (!record || record.terminalPane !== r.pane || record.space !== r.space || record.tab !== r.tab ||
      !viewOwner(record, r.full)) return;
  const next = { ...record, chatPane: r.replacement };
  if (!same(record, next)) setShared(VIEW_KEY, { ...rows, [key]: next });
}
export function switchViewportCandidate(address, companion) {
  return !!address && !!viewRows()[viewKey(address, companion)];
}
export function switchViewportReady(pane, address, companion) {
  return !!pane && viewRows()[viewKey(address, companion)]?.chatPane === pane;
}
export function takeSwitchViewport(pane, terminal, companion, scope) {
  const key = viewKey(terminal?.address, companion), rows = viewRows(), record = rows[key];
  if (!pane || record?.chatPane !== pane) return null;
  const source = switchSource(pane);
  if (!source || source.mode !== "chat" || source.space !== record.space || source.tab !== record.tab ||
      source.owner.address !== terminal.address || (source.extra?.id ?? null) !== record.companion ||
      !viewOwner(record, stamp(terminal)) || !viewOwner({ ...record, owner: source.owner }, record.owner, agrees)) return null;
  // The exact replacement owns this one receipt. Never restore an anchor
  // from a rewritten/replaced source. Consume even if its row isn't loaded.
  const next = { ...rows }; delete next[key]; setShared(VIEW_KEY, next);
  return record.scope === scope ? { pinned: record.pinned, anchor: record.anchor } : null;
}
