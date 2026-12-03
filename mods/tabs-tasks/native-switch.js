// Native Chat / Terminal switches are transactions owned by the persistent tab bar,
// NOT by a header which may disappear during a split. In Herdr 0.1.20 a keep/park
// reply is admission, not a mounted pane receipt. Never infer completion from it.
//
// Shared state is a small intent journal, not an atomic host transaction. A
// controller reload must not replay an admitted command. Pending/unknown
// structural operations can only be reconciled against their exact receipt.
import { randomUUID, createHash } from "crypto";
import { panes, terminals, spaces, machines, focused, shared, setShared, exec, hc } from "herdr";
import { chatPane, chatLabel } from "./core/spaces.js";
import { foregroundKind, remoteConnection } from "./core/remote-session.js";

const KEY = "workspace.native-switches";
const LABEL = "herdr.chat";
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
  const mode = extra?.mode ?? (p.mod === "chat" ? "chat" : "terminal");
  if (!modes.includes(mode) || (mode === "chat" ? p.mod !== "chat" : !p.terminal || p.mod)) return null;
  const t = extra ? extraOwner(extra, ts) : unique(ts.filter(t => t.state === "live" &&
    (mode === "chat" ? chatPane(t) === pane : t.address === p.terminal)));
  if (!t || (extra && (extra.tab !== p.tab || extra.terminal !== t.address))) return null;
  // A companion's owner may be parked or mounted, but its display shell is
  // never the owner. Bind the shell separately before any close.
  const shell = extra && mode === "terminal" ? unique(ts.filter(t => t.address === p.terminal && t.state === "live")) : null;
  if (extra && mode === "terminal" && (!shell || shell.address === t.address || !lifetime(stamp(shell)))) return null;
  let feature = null;
  try { if (!extra) feature = featureFor(t, s.id, features); } catch { return null; }
  const identity = stamp(t);
  if (!lifetime(identity)) return null;
  return { space: s.id, tab: p.tab, pane, mode, source: shape(p), owner: identity,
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
export function requestNativeSwitch(expected, mode, { key = false, observed = null } = {}) {
  if (!expected || !modes.includes(mode) || mode === expected.mode) return false;
  const live = switchSource(expected.pane);
  const old = journal()[expected.owner.address];
  if (!same(live, expected)) fail("That view changed. Click its current switch again.");
  const f = focused();
  if (!f || f.space !== expected.space || f.tab !== expected.tab || !f.pane ||
      (key && f.pane !== expected.pane)) fail("Select the original view and retry the switch.");
  if (Object.values(journal()).some(active)) {
    if (old && active(old)) return false; // repeated press on the in-flight owner
    fail("Another view switch is still being verified. Retry when it settles.");
  }
  if (old && same([old.owner.created, old.owner.pid], [expected.owner.created, expected.owner.pid])) {
    if (![old.pane, old.replacement].includes(expected.pane))
      fail("A switch of this agent is unresolved. Retry from one of its surviving views.");
    write({ ...old, phase: "queued", retry: true, attempt: randomUUID(), selection: selection(f) });
    return true;
  }
  // An obsolete record cannot authorize work on a new terminal lifetime.
  if (!old && Object.keys(journal()).length >= 16)
    fail("Too many unresolved switches. Reconcile one of the surviving views first.");
  write({ ...expected, modeTo: mode, nonce: randomUUID(), attempt: randomUUID(), phase: "queued",
    selection: selection(f), observed, placement: null, replacement: null, retirement: null });
  return true;
}

// Used by retained header callbacks and by the Chat's explicit Open Terminal
// action. The address must match the displayed owner, not the current focus.
export function requestPaneSwitch(pane, mode, terminal = null, observed = null) {
  const source = switchSource(pane);
  const fence = observed ? stamp(observed) : null;
  if (!source || (terminal && source.owner.address !== terminal) ||
      (fence && (!lifetime(fence) || !agrees(source.owner, fence))))
    fail("That agent view is no longer verified.");
  // A Chat has a full hc get, while the pane summary may omit foreground.
  // Carry its known identity into the controller, not a weakened summary.
  return requestNativeSwitch(source, mode, { observed: fence });
}

export function switchPending(pane) {
  return Object.values(journal()).some(r => active(r) && (r.pane === pane || r.replacement === pane));
}

class Refusal extends Error {}
async function app(command, args) {
  const result = await exec("herdr-app", ["do", command, JSON.stringify(args)]);
  let out;
  try { out = JSON.parse(result.stdout); } catch { fail("Herdr's command completion was not verified."); }
  if (out?.error && !out.pending && !out.pane) throw new Refusal("Herdr refused the view change.");
  if (out?.error) fail("Herdr's command completion was not verified.");
  if (result.code !== 0 || !out || typeof out !== "object") fail("Herdr's command completion was not verified.");
  return out;
}
async function get(address) {
  const r = await hc(["get", address, "--json"]);
  if (r.code !== 0) fail("The running agent could not be verified.");
  let t; try { t = JSON.parse(r.stdout); } catch { fail("The agent metadata was not verified."); }
  if (t?.address !== address || t.state !== "live") fail("The running agent changed.");
  return t;
}
async function label(address, value) {
  const r = await hc(["label", address, `${LABEL}=${value}`]);
  if (r.code !== 0) fail("The Chat link was not confirmed.");
}
async function ensureKeep(address) {
  const r = await hc(["keep", address]);
  if (r.code !== 0) fail("The parked agent's keep was not confirmed.");
}

// Read only the tab's leaf order, not screen output. The implicit keep
// target cannot be fenced atomically by 0.1.20; a wrong sibling in the SAME
// tab must also be detected, before changing ownership or removing the Chat.
export async function readNativeTabOrder(space, tab, machine) {
  const local = id => String(id).split("/").pop();
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "doc.get", params: { name: "herdr-app" } }) + "\n";
  const result = await exec("sh", ["-c", 'printf "%s" "$1" | hc connect', "native-switch-layout", request],
    { on: machine, timeout: 3000 });
  let doc;
  try { doc = JSON.parse(result.stdout).result?.value; } catch {}
  if (result.code !== 0 || !doc) fail("The keep destination layout could not be verified.");
  const root = unique(doc.spaces?.filter(s => s.id === local(space)) ?? [])?.tabs;
  const node = unique(root?.filter(t => t.id === local(tab)) ?? [])?.root;
  const stack = node ? [node] : [], ids = [];
  let nodes = 0;
  while (stack.length) {
    if (++nodes > 512) fail("The keep destination layout is too large to verify.");
    const n = stack.pop();
    if (Array.isArray(n.children) && n.children.length) {
      if (n.children.length + stack.length + nodes > 512) fail("The keep destination layout is too large to verify.");
      stack.push(...n.children.slice().reverse());
    }
    else if (typeof n.id === "string") ids.push(machine ? `${machine}/${n.id}` : n.id);
    else fail("The keep destination layout could not be verified.");
  }
  if (!ids.length || new Set(ids).size !== ids.length) fail("The keep destination layout could not be verified.");
  return ids;
}

// Persistent controller. Its only polling is a bounded receipt observation
// while a switch is outstanding (same 3s observation window as Task detail).
// No polling or controller spawn from render. Never repeat a structural call
// with unknown completion, even after controller re-creation.
export async function executeNativeSwitch(initial, { sleep, workspaceCall, directionFor, tabOrder = readNativeTabOrder, alive = () => true }) {
  let r = initial, full = r.full ?? null, link = r.link ?? null;
  const current = () => {
    if (!alive() || journal()[r.owner.address]?.nonce !== r.nonce ||
        journal()[r.owner.address]?.attempt !== r.attempt ||
        journal()[r.owner.address]?.phase !== "running") fail("The switch controller changed.");
  };
  const patch = fields => { current(); r = { ...r, ...fields }; write(r); };
  const model = () => {
    current();
    const ps = panes(), ss = spaces(), ts = terminals(), s = unique(ss.filter(s => s.id === r.space)),
      tab = unique(s?.tabs.filter(t => t.id === r.tab) ?? []);
    const machine = r.owner.address.includes("/") ? r.owner.address.split("/")[0] : null;
    if (!s || !tab || (s.machine ?? null) !== machine || !machines().some(m => (m.name ?? null) === machine && m.layout === "ready"))
      fail("The original tab or its connection is unavailable.");
    const t = unique(ts.filter(t => t.address === r.owner.address && t.state === "live"));
    if (!t || !agrees(stamp(t), { ...r.owner, ...(full ?? {}),
      foreground: full?.foreground ?? r.owner.foreground ?? t.foreground?.pid ?? null,
      kind: full?.kind ?? r.owner.kind ?? t.foreground?.name ?? null }))
      fail("The agent's identity changed.");
    const old = unique(ps.filter(p => p.pane === r.pane)), made = r.replacement && unique(ps.filter(p => p.pane === r.replacement)),
      owners = ps.filter(p => p.terminal === t.address);
    if (old && !same(shape(old), r.source)) fail("The original pane changed.");
    if (made && (made.tab !== r.tab || made.pane === r.pane ||
        (r.modeTo === "chat" ? made.mod !== "chat" || made.terminal :
          r.extra ? !made.terminal || made.mod || made.terminal === t.address : made.terminal !== t.address || made.mod)))
      fail("Herdr placed the replacement at a different destination. Both views were left alone.");
    if (owners.length > 1) fail("The agent has ambiguous terminal panes.");
    if (r.feature && !same(featureStamp(featureFor(t, r.space, shared("workspace.features") ?? [])), r.feature))
      fail("The Feature owner changed.");
    if (r.extra) {
      const row = companionRows()[r.extra.id];
      const actual = row && extraStamp({ id:r.extra.id, ...row });
      const desired = r.replacement && { ...r.extra, pane:r.replacement, mode:r.modeTo };
      if (!actual || (!same(actual,r.extra) && !same(actual,desired)) || extraOwner(row,ts)?.address !== r.owner.address)
        fail("The companion binding changed.");
    }
    const f = focused();
    if ((old || made) && location(old ?? made, ss)?.id !== r.space) fail("The view moved to another space.");
    const chatOwners = pane => ts.filter(t => t.state === "live" && chatPane(t) === pane);
    if (!r.extra && ((r.mode === "chat" && chatOwners(r.pane).some(t => t.address !== r.owner.address)) ||
        (r.modeTo === "chat" && r.replacement && chatOwners(r.replacement).some(t => t.address !== r.owner.address))))
      fail("Another agent owns this Chat.");
    return { ps, tab, t, old, made, owners, f };
  };
  const checkSelection = m => {
    const f = m.f;
    if (!f || f.space !== r.space || f.tab !== r.tab ||
        ![r.pane, r.replacement, ...(!r.placement ? [r.selection?.[2]] : [])].includes(f.pane)) fail("Selection changed. Retry from the surviving view.");
  };
  const source = m => {
    if (!m.old) fail("The original view closed.");
    if (r.extra) {
      if (r.shell) {
        const k = unique(terminals().filter(t => t.address === r.shell.address && t.state === "live"));
        if (!k || !agrees(r.shell, stamp(k))) fail("The companion display shell changed.");
      }
    } else {
      if (r.mode === "terminal" && (m.owners.length !== 1 || m.owners[0].pane !== r.pane))
        fail("The original terminal is no longer in its pane.");
      const want = r.modeTo === "chat" ? r.replacement : null;
      if (chatPane(m.t) !== r.chat && (!m.made || chatPane(m.t) !== want))
        fail("The original Chat link changed.");
    }
  };
  const destination = m => {
    if (!m.made) fail("The exact replacement has not mounted.");
    if (!r.extra && r.modeTo === "chat" && chatPane(m.t) && ![r.chat, r.replacement].includes(chatPane(m.t)))
      fail("Another Chat owns this terminal.");
    if (r.modeTo === "terminal" && !r.extra && (m.owners.length !== 1 || m.owners[0].pane !== r.replacement))
      fail("The replacement does not own this terminal.");
  };
  const safeRetire = m => {
    source(m); destination(m); checkSelection(m);
    // Both independent native inventories must agree there is another leaf.
    const count = m.ps.filter(p => p.tab === r.tab).length;
    if (count < 2 || m.tab.panes !== count) fail("The original pane may be the last in its tab.");
  };
  const verify = async () => {
    model();
    if (r.owner.address.includes("/")) {
      const next = await remoteConnection(hc, r.owner.address);
      model();
      if (link && !same(link, next)) fail("The agent's connection changed.");
      if (!link) { link = next; patch({ link }); }
    }
    const t = await get(r.owner.address);
    model();
    const now = stamp(t);
    if (!foregroundKind(t) || !lifetime(now) || !agrees(r.owner, now) || (r.observed && !agrees(r.observed, now)) || (full && !same(full, now)))
      fail("The exact foreground agent changed or is unavailable.");
    if (!full) { full = now; patch({ full }); }
    if (link) {
      const after = await remoteConnection(hc, r.owner.address);
      model();
      if (!same(after, link)) fail("The agent's connection changed.");
    }
    return t;
  };
  const verifyOrder = async (after) => {
    const before = model();
    if (after) safeRetire(before); else { source(before); checkSelection(before); }
    const machine = r.owner.address.includes("/") ? r.owner.address.split("/")[0] : null;
    const ids = await tabOrder(r.space, r.tab, machine);
    const m = model();
    if (after) safeRetire(m); else { source(m); checkSelection(m); }
    const live = m.ps.filter(p => p.tab === r.tab).map(p => p.pane);
    if (!ids.includes(r.pane) || ids.length !== live.length || ids.some(id => !live.includes(id)))
      fail("The keep destination layout changed.");
    if (after) {
      const expected = [...r.keepOrder];
      expected.splice(expected.indexOf(r.pane) + 1, 0, r.replacement);
      if (!same(ids, expected)) fail("The terminal was placed beside a different pane. Both views were left alone.");
    } else patch({ keepOrder: ids });
  };
  const verifyShell = async (address, expected = null) => {
    const t = await get(address);
    model();
    const now = stamp(t);
    if (!lifetime(now) || (expected && !agrees(expected, now)) ||
        t.foreground?.pid !== t.pid || !/^(?:bash|sh|zsh|fish|dash|ksh|pwsh|nu)$/.test(t.foreground?.name ?? "") ||
        t.program?.agent || Object.keys(t.labels ?? {}).some(k => ownerKeys.includes(k)))
      fail("The display shell is no longer a verified placeholder.");
    return now;
  };
  const wait = async (condition, selected = true) => {
    for (let i = 0; i <= 30; i++) {
      const m = model();
      if (selected) checkSelection(m);
      if (condition(m)) return m;
      if (i < 30) await sleep(100);
    }
    fail("Herdr has not confirmed the view change. Retry to reconcile; no second placement was requested.");
  };
  const mutate = async (command, args, stage) => {
    // Final synchronous inventory check next to the dispatch. The host
    // still does not provide an atomic target/generation condition.
    const m = model();
    if (stage === "retirement") safeRetire(m);
    else {
      source(m); checkSelection(m);
      if (command === "terminal.keep" && (m.f.pane !== r.pane || m.owners.length))
        fail("The original Chat is not the keep destination.");
    }
    const existing = new Set(m.ps.map(p=>p.pane));
    patch({ [stage]: "issued" }); // durable BEFORE dispatch
    try {
      const out = await app(command, args);
      current();
      if (stage === "placement") {
        if (typeof out.pane !== "string" || !out.pane || existing.has(out.pane))
          fail("Herdr did not identify the replacement pane.");
        patch({ replacement: out.pane, placement: "ack" });
      } else patch({ [stage]: "ack" });
      return out;
    } catch (e) {
      if (e instanceof Refusal) patch({ [stage]: "rejected" });
      throw e;
    }
  };
  // Never turn a retry into a fresh placement if the original ack was lost.
  const done = async () => {
    const complete = m => !m.old && !!m.made && m.tab.panes === m.ps.filter(p=>p.tab===r.tab).length;
    const m = await wait(complete, false);
    destination(m);
    const t = await verify();
    const now = model();
    if (!complete(now)) fail("The original pane removal was not confirmed.");
    destination(now);
    if (!r.extra && r.modeTo === "chat" && now.owners.length) fail("The agent is no longer parked.");
    if (!r.extra && r.modeTo === "chat") {
      if (chatPane(t) !== r.replacement) fail("The parked agent's Chat link changed.");
      if (t.keep !== true) {
        // Host park turns core keep off. Only restore it for this verified
        // parked owner with its exact Chat still mounted.
        const now = model(); destination(now);
        if (now.old || now.owners.length) fail("The terminal is no longer parked.");
        await ensureKeep(r.owner.address);
        const kept = await verify();
        if (kept.keep !== true || chatPane(kept) !== r.replacement) fail("The parked agent's keep was not verified.");
      }
    } else if (!r.extra && (t.keep !== true || chatPane(t))) fail("The terminal ownership was not confirmed.");
    if (r.extra) {
      const x = companionRows()[r.extra.id];
      if (x?.pane !== r.replacement || x.mode !== r.modeTo || x.terminal !== r.owner.address)
        fail("The companion binding changed.");
      if (r.modeTo === "terminal") {
        const m = model();
        if (!r.display || m.made.terminal !== r.display.address || m.owners.length)
          fail("The companion display shell changed.");
        await verifyShell(r.display.address, r.display);
        const f = model().f;
        if (f?.pane !== r.replacement || f.shown !== r.owner.address)
          fail("The companion projection could not be confirmed.");
      }
    }
    return true;
  };

  await verify();
  let m = model();
  if (r.retirement === "issued" || r.retirement === "ack") return done();
  checkSelection(m); source(m);
  if (!same(selection(m.f), r.selection)) fail("Selection changed before the switch started.");
  if (!r.placement || r.placement === "rejected") {
    // On an ordinary Terminal -> Chat retry an existing, exactly labelled
    // Chat in the same tab is safe to reuse. Never claim an arbitrary mod.
    if (!r.extra && r.modeTo === "chat" && r.chat) {
      const existing = unique(m.ps.filter(p => p.pane === r.chat && p.mod === "chat" && p.tab === r.tab));
      if (!existing) fail("An existing Chat belongs to this agent elsewhere.");
      patch({ replacement: existing.pane, placement: "ack" });
    } else if (!r.extra && r.modeTo === "terminal" && m.owners.length) {
      if (m.owners[0].tab !== r.tab) fail("The terminal already belongs to another tab.");
      patch({ replacement: m.owners[0].pane, placement: "ack" });
    } else {
      if (r.extra && r.modeTo === "terminal" && m.owners.length)
        fail("Herdr cannot project a mounted terminal into a companion. Its Chat was kept.");
      let feature = null, dir = "right";
      if (r.feature) {
        feature = await workspaceCall("feature-get", { id: r.feature[0], space: r.space });
        if (!same(featureStamp(feature), r.feature)) fail("The Feature owner changed.");
        patch({ featurePosition: position(feature) });
      }
      if (r.shell) await verifyShell(r.shell.address, r.shell);
      if (r.extra && directionFor) dir = await directionFor(r.source);
      if (!r.extra && r.modeTo === "terminal") await verifyOrder(false);
      await verify();
      m = model(); source(m); checkSelection(m);
      if (!same(selection(m.f), r.selection)) fail("Selection changed before placement.");
      if (!r.extra && r.modeTo === "terminal") {
        if (m.owners.length) fail("The agent already has a terminal pane.");
        // This is the only implicit-target command. Focus the clicked source
        // only if selection is still exactly what the click observed.
        if (m.f.pane !== r.pane) {
          await app("pane.focus", { pane: r.pane });
          await verify();
          m = model(); source(m);
        }
        if (!same(selection(m.f), [r.space, r.tab, r.pane])) fail("The original Chat is not focused.");
        await mutate("terminal.keep", { terminal: r.owner.address, place: "right" }, "placement");
      } else {
        if (r.extra && r.modeTo === "terminal" && m.owners.length) fail("The owner is no longer parked.");
        await mutate("pane.split", { direction: dir, pane: r.pane, ...(r.modeTo === "chat" ? {
          mod: "chat", props: { terminal: r.owner.address,
            ...(r.extra ? { companion: r.extra.id } : {}),
            ...(feature ? { role: "feature", template: "feature", slot: `feature-${feature.id}`,
              feature: feature.id, space: feature.space, folder: feature.folder, settings: feature.settings, featureRecord: feature } : {}) }
        } : {}) }, "placement");
      }
    }
  }
  if (!r.replacement) fail("The placement receipt was lost. No second placement was requested.");
  await wait(m => !!m.made);
  if (r.keepOrder) await verifyOrder(true);
  let t = await verify();
  m = model(); safeRetire(m);

  if (r.extra) {
    // The owner must remain unchanged. A terminal companion necessarily uses
    // Herdr's ordinary display-shell split; do not close the Chat until actual
    // projection is confirmed. A mounted owner cannot be projected in 0.1.20.
    if (r.modeTo === "terminal") {
      if (m.owners.length || m.f.pane !== r.replacement) fail("The companion terminal is not the selected parked projection.");
      const shell = await verifyShell(m.made.terminal, r.display);
      m = model(); safeRetire(m);
      if (shell.address !== m.made.terminal) fail("The display shell changed.");
      if (!r.display) patch({ display: shell });
      await verify(); m = model(); safeRetire(m);
      if (m.f.pane !== r.replacement || m.owners.length) fail("The parked projection changed.");
      if (m.f.shown !== r.owner.address) {
        await app("terminal.show", { pane: r.replacement, terminal: r.owner.address });
        await wait(m => m.f.pane === r.replacement && m.f.shown === r.owner.address && !m.owners.length);
      }
    }
    await verify(); m = model(); safeRetire(m);
    if (r.modeTo === "terminal" && (m.f.pane !== r.replacement || m.f.shown !== r.owner.address || m.owners.length))
      fail("The terminal projection is not verified.");
    if (r.shell) {
      await verifyShell(r.shell.address, r.shell);
      await verify(); m = model(); safeRetire(m);
    }
    const rows = companionRows(), old = rows[r.extra.id];
    if (!old || ![r.pane, r.replacement].includes(old.pane) || old.terminal !== r.owner.address)
      fail("The companion binding changed.");
    const next = { ...old, pane: r.replacement, mode: r.modeTo, changing: null, pendingPane: r.pane };
    if (!same(old, next)) setShared("workspace.companions", { ...rows, [r.extra.id]: next });
    if (!same(companionRows()[r.extra.id], next)) fail("The companion binding was not confirmed.");
    safeRetire(model());
    await mutate("pane.close", { pane: r.pane }, "retirement");
    return done();
  }

  // The replacement really exists and owns the intended view. Only NOW change
  // the label and legacy Feature binding. Check each result, including readback.
  const want = r.modeTo === "chat" ? r.replacement : null;
  if (![r.chat, want].includes(chatPane(t))) fail("The agent's Chat link changed.");
  if (r.modeTo === "terminal" && t.keep !== true) fail("The replacement terminal's keep is not verified.");
  if (chatPane(t) !== want) {
    await label(r.owner.address, chatLabel(want));
    t = await verify();
    if (chatPane(t) !== want) fail("The Chat link was not confirmed.");
    m = model(); safeRetire(m);
  }
  if (r.feature) {
    const row = await workspaceCall("feature-get", { id: r.feature[0], space: r.space });
    if (!same(featureStamp(row), r.feature)) fail("The Feature owner changed.");
    const desired = [r.replacement, r.tab, r.modeTo];
    if (!r.featurePosition) patch({ featurePosition: position(row) });
    if (!same(position(row), r.featurePosition) && !same(position(row), desired)) fail("The Feature view changed.");
    const slotKey = `feature-${row.id}`;
    const beforeSlot = shared("coordinator.slots")?.[slotKey] ?? null;
    const next = { feature: row.id, space: row.space, folder: row.folder, pane: r.replacement, tab: r.tab };
    if (!same(slotStamp(beforeSlot), r.slot) && !same(slotStamp(beforeSlot), slotStamp(next))) fail("The Feature slot changed.");
    await verify(); safeRetire(model());
    if (!same(position(row), desired)) {
      const updated = await workspaceCall("feature-update", { id: row.id, space: r.space, pane: r.replacement, tab: r.tab, view: r.modeTo });
      if (!same(featureStamp(updated), r.feature) || !same(position(updated), desired)) fail("The Feature binding was not confirmed.");
    }
    const bound = await workspaceCall("feature-get", { id: row.id, space: r.space });
    if (!same(featureStamp(bound), r.feature) || !same(position(bound), desired)) fail("The Feature binding changed.");
    await verify(); safeRetire(model());
    const slots = shared("coordinator.slots") ?? {};
    if (!same(slots[slotKey] ?? null, beforeSlot) && !same(slots[slotKey], next)) fail("The Feature slot changed.");
    if (!same(slots[slotKey], next)) setShared("coordinator.slots", { ...slots, [slotKey]: next });
    if (!same(shared("coordinator.slots")?.[slotKey], next)) fail("The Feature slot was not confirmed.");
  }
  if (r.keepOrder) await verifyOrder(true);
  t = await verify(); m = model(); safeRetire(m);
  if (r.feature) {
    const slots = shared("coordinator.slots") ?? {}, slot = slots[`feature-${r.feature[0]}`];
    if (slot?.pane !== r.replacement || slot.tab !== r.tab || slot.space !== r.space)
      fail("The Feature slot changed.");
  }
  if (chatPane(t) !== want || (r.modeTo === "terminal" && t.keep !== true)) fail("The final ownership check changed.");
  if (r.modeTo === "chat") await mutate("terminal.park", { terminal: r.owner.address }, "retirement");
  else await mutate("pane.close", { pane: r.pane }, "retirement");
  return done();
}

// Single owner which survives source header disposal. Do not auto-run
// requests left by a previous window/controller; wait for explicit retry.
export function watchNativeSwitches(cx, onError, { workspaceCall, directionFor, tabOrder } = {}) {
  let alive = true, running = false;
  for (const r of Object.values(journal())) {
    if (r.phase === "queued" && !r.retry) remove(r);
    else if (active(r)) write({ ...r, phase: "uncertain" });
  }
  cx.timer.every(150, cx => {
    if (!alive || running) return;
    const r = unique(Object.values(journal()).filter(r => r.phase === "queued"));
    if (!r) return;
    const admission = { ...r, phase: "running" };
    try { write(admission); } catch (e) { onError(e); return; }
    running = true;
    cx.spawn(async cx => {
      try {
        await executeNativeSwitch(admission, { sleep: ms => cx.sleep(ms), workspaceCall, directionFor, tabOrder, alive: () => alive });
        if (alive) remove(admission);
      } catch (e) {
        const last = journal()[r.owner.address];
        if (alive && last?.nonce === r.nonce && last.attempt === r.attempt) {
          if ((!last.placement || last.placement === "rejected") && !last.replacement) remove(last);
          else write({ ...last, phase: "uncertain" });
          onError(e);
        }
      } finally { running = false; if (alive) cx.notify(); }
    });
  });
  return () => { alive = false; };
}
