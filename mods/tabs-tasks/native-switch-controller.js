// Persistent native switch transaction owner. See the shared native-switch.js
// admission/identity contract. No header copy runs these structural calls.
import { panes, terminals, spaces, machines, focused, shared, setShared, exec, hc } from "herdr";
import { chatPane, chatLabel } from "./core/spaces.js";
import { foregroundKind, remoteConnection } from "./core/remote-session.js";
import { switchState } from "./native-switch.js";

const LABEL = "herdr.chat";
const { same, unique, fail, journal, active, location, selection, companionRows,
  stamp, agrees, ownerMatches, lifetime, ownerKeys, shape, featureStamp, position, slotStamp,
  extraStamp, extraOwner, featureFor, write, remove } = switchState;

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
  const movingMount = () => !r.extra && ["issued", "ack"].includes(
    r.modeTo === "terminal" ? r.placement : r.retirement);
  const matchesOwner = (expected, actual, compare = agrees, retainedChat = false) =>
    r.extra ? compare(expected, actual) : ownerMatches(expected, actual, r.space, movingMount() || retainedChat, compare);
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
    if (!t || !matchesOwner(stamp(t), { ...r.owner, ...(full ?? {}),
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
    if (!foregroundKind(t) || !lifetime(now) || !matchesOwner(r.owner, now) ||
        (r.observed && !matchesOwner(r.observed, now, agrees, r.mode === "chat")) ||
        (full && !matchesOwner(full, now, same)))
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
    if (r.feature) {
      const row = await workspaceCall("feature-get", { id: r.feature[0], space: r.space });
      const slot = shared("coordinator.slots")?.[`feature-${r.feature[0]}`];
      if (!same(featureStamp(row), r.feature) || !same(position(row), [r.replacement, r.tab, r.modeTo]) ||
          slot?.feature !== row.id || slot.space !== r.space || slot.tab !== r.tab || slot.pane !== r.replacement)
        fail("The Feature binding changed.");
      const checked = model();
      if (!complete(checked)) fail("The original pane removal was not confirmed.");
      destination(checked);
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
