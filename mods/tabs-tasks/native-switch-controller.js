// Persistent native switch transaction owner. See the shared native-switch.js
// admission/identity contract. No header copy runs these structural calls.
import { executePaneViewSwitch } from "./pane-view-controller.js";
import { panes, terminals, spaces, machines, focused, shared, setShared, exec, hc } from "herdr";
import { chatPane, chatLabel } from "./core/spaces.js";
import { foregroundKind, remoteConnection } from "./core/remote-session.js";
import { switchState, authorizeSwitchViewport } from "./native-switch.js";
import { nativeGeometry, replacementPlan, replacementMatches } from "./native-switch-geometry.js";

import { viewTrace, diagnosticError } from "./view-diagnostics.js";
import { observeCore } from "./core/core-observation.js";
import { panePresentation } from "./pane-presentation.js";

const LABEL = "herdr.chat";
const { same, unique, fail, journal, active, location, selection, companionRows,
  stamp, agrees, ownerMatches, lifetime, ownerKeys, shape, featureStamp, position, slotStamp,
  extraStamp, extraOwner, featureFor, write, remove } = switchState;

async function app(command, args) {
  const result = await exec("herdr-app", ["do", command, JSON.stringify(args)]);
  let out;
  try { out = JSON.parse(result.stdout); } catch { fail("Herdr's command completion was not verified."); }
  // The host can report an error after applying a structural command. An
  // error-only response is not proof of refusal; retain the issued receipt.
  if (out?.error) fail(`Herdr's command completion was not verified: ${diagnosticError(out.error)}`);
  if (result.code !== 0 || !out || typeof out !== "object") fail("Herdr's command completion was not verified.");
  return out;
}
async function get(address, current) {
  const r = await observeCore(hc,["get", address, "--json"],current);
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

// Read only the tab geometry, not screen output or mod/terminal content.
// Implicit keep is not conditional in 0.1.20; detect a wrong sibling even
// in the same tab before changing ownership or removing the Chat.
export async function readNativeTabGeometry(space, tab, machine) {
  const local = id => String(id).split("/").pop();
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "doc.get", params: { name: "herdr-app" } }) + "\n";
  const result = await exec("sh", ["-c", 'printf "%s" "$1" | hc connect', "native-switch-layout", request],
    // Geometry is read-only. A loaded owner can take more than three seconds
    // to answer; keep a finite budget without replaying structural commands.
    { on: machine, timeout: 10000 });
  let doc;
  try { doc = JSON.parse(result.stdout).result?.value; } catch {}
  if (result.code !== 0 || !doc) fail("The keep destination layout could not be verified.");
  const root = unique(doc.spaces?.filter(s => s.id === local(space)) ?? [])?.tabs;
  const tabEntry = unique(root?.filter(t => t.id === local(tab)) ?? []);
  if (!tabEntry) fail("The keep destination layout could not be verified.");
  return nativeGeometry(tabEntry, machine);
}

// Persistent controller. Its only polling is a bounded receipt observation
// while a switch is outstanding (same 3s observation window as Task detail).
// No polling or controller spawn from render. Never repeat a structural call
// with unknown completion, even after controller re-creation.
export async function executeNativeSwitch(initial, { sleep, workspaceCall: callWorkspace, tabGeometry = readNativeTabGeometry, alive = () => true, trace = null }) {
  const measure=(operation,work)=>trace?.measure?trace.measure(operation,work):work();
  const workspaceCall=(command,payload)=>measure(command,()=>callWorkspace(command,payload));
  // These read-only observations describe the same transaction phase. Wait
  // for every result even on failure: a still-running observation must never
  // patch a receipt after its controller has reported completion/failure.
  const together = async (...reads) => {
    const results = await Promise.allSettled(reads.map(read => read()));
    for (const result of results) if (result.status === "rejected") throw result.reason;
    return results.map(result => result.value);
  };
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
    if (old && r.settings) {
      const view = panePresentation(old);
      if (!same(view, r.presentation)) fail("The original Chat view changed before preparing its settings.");
      const voice = shared("chat.presentation.voice")?.[r.pane];
      if (shared("chat.calls")?.[r.pane] || voice?.busy && voice.source === view.source && voice.epoch === view.epoch && voice.key === view.key)
        fail("Stop the voice call or dictation before applying settings.");
    }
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
    const t = await measure('core-get',()=>get(r.owner.address,()=>{model();return true;}));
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
  const readGeometry = async (stage) => {
    const check = m => {
      if (stage === "mounted") safeRetire(m);
      else if (stage === "before") { source(m); checkSelection(m); }
      else destination(m);
    };
    check(model());
    const machine = r.owner.address.includes("/") ? r.owner.address.split("/")[0] : null;
    const layout = await measure('layout-read',()=>tabGeometry(r.space, r.tab, machine));
    const m = model(); check(m);
    // Zoom is screen-local, not a durable document field. The live pane and
    // tab inventories must agree, including after a restoration request.
    const zoomed = m.ps.filter(p => p.tab === r.tab && p.zoomed);
    if (zoomed.length !== Number(Boolean(m.tab.zoomed))) fail("The zoomed pane could not be verified.");
    const geometry = { ...layout, zoomed: zoomed[0]?.pane ?? null };
    const ids = geometry.leaves;
    const live = m.ps.filter(p => p.tab === r.tab).map(p => p.pane);
    if (!Array.isArray(ids) || ids.length !== live.length || ids.some(id => !live.includes(id)))
      fail("The keep destination layout changed.");
    if (stage === "before") {
      if (!ids.includes(r.pane) || Boolean(geometry.zoomed) !== Boolean(m.tab.zoomed))
        fail("The original pane or zoom changed.");
      patch({ geometry: replacementPlan(geometry, r.pane) });
    } else if (!replacementMatches(r.geometry, geometry, r.pane, r.replacement, stage === "retired"))
      fail("The replacement geometry changed. No other pane was changed by the controller.");
    trace?.mark(`geometry-${stage}`);
    return geometry;
  };
  // Existing P0 intents may have a keep-order receipt instead of a geometry
  // receipt. Reconcile only that admitted placement; never infer an atomic API.
  const verifyLegacyOrder = async () => {
    safeRetire(model());
    const machine = r.owner.address.includes("/") ? r.owner.address.split("/")[0] : null;
    const { leaves: ids } = await measure('layout-read',()=>tabGeometry(r.space, r.tab, machine));
    safeRetire(model());
    const expected = [...r.keepOrder];
    expected.splice(expected.indexOf(r.pane) + 1, 0, r.replacement);
    if (!same(ids, expected)) fail("The terminal was placed beside a different pane. Both views were left alone.");
  };
  const verifyPlacement = async () => {
    if (r.geometry) await readGeometry("mounted");
    else if (r.keepOrder) await verifyLegacyOrder();
  };
  const verifyShell = async (address, expected = null) => {
    const t = await measure('core-get',()=>get(address,()=>{model();return true;}));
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
    trace?.mark(`${stage}-dispatch`);
    const out = await measure(command,()=>app(command, args));
    trace?.mark(`${stage}-ack`);
    current();
    if (stage === "placement") {
      if (typeof out.pane !== "string" || !out.pane || existing.has(out.pane))
        fail("Herdr did not identify the replacement pane.");
      // 0.1.20's local mod split mutates the model before returning {pane};
      // unlike keep, it has no pending field. Preserve an explicit pending
      // value and never infer completion for a terminal or linked placement.
      const synchronous = command === 'pane.split' && args.mod === 'chat' &&
        !r.owner.address.includes('/') && !Object.hasOwn(out, 'pending');
      patch({ replacement: out.pane, placement: "ack", placementPending: typeof out.pending === "boolean" ? out.pending : synchronous ? false : null });
    } else patch({ [stage]: "ack" });
    return out;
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
        await measure('core-keep',()=>ensureKeep(r.owner.address));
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
    if (r.geometry) {
      const geometry = await readGeometry("retired");
      const wantZoom = r.geometry.zoomed ? r.replacement : null;
      if (geometry.zoomed !== wantZoom) {
        // Split clears zoom in 0.1.20. Restore only the verified selected
        // replacement, never a different user's selection/zoom. A lost
        // toggle receipt is observation-only on retry.
        const m = model();
        if (!wantZoom || geometry.zoomed || r.zoomIssued ||
            !same(selection(m.f), [r.space, r.tab, r.replacement]) || m.tab.zoomed)
          fail("The replacement zoom could not be restored safely.");
        patch({ zoomIssued: true });
        await measure('pane.zoom',()=>app("pane.zoom", { pane: r.replacement }));
        if ((await readGeometry("retired")).zoomed !== wantZoom) fail("The replacement zoom was not confirmed.");
      }
    }
    trace?.mark("structural-confirmed");
    authorizeSwitchViewport(r);
    if (r.settings && !r.retry && same(selection(model().f), [r.space, r.tab, r.replacement])) {
      return { settings: { pane: r.replacement, owner: r.observed, pick: r.settings, nonce: r.nonce, at: Date.now() } };
    }
    return true;
  };

  // Older controllers inferred rejection from an error-only reply. That is
  // also an unknown completion; migrating the receipt must not permit replay.
  if(r.placement==='rejected'||r.retirement==='rejected')patch({
    ...(r.placement==='rejected'?{placement:'issued'}:{}),
    ...(r.retirement==='rejected'?{retirement:'issued'}:{})
  });
  await verify();
  trace?.mark('owner-verified');
  let m = model();
  // Older local Terminal -> Chat receipts omitted split_mod's synchronous
  // completion. With no pre-existing Chat, this path can only have issued that
  // mod split. All the original owner/layout/Feature fences still apply below.
  const legacyModSplit = r.placementPending == null && !r.owner.address.includes('/') &&
    r.mode === 'terminal' && r.modeTo === 'chat' && !r.chat;
  // Only an explicit retry of a completed acknowledged placement can retire
  // an obsolete receipt. Lost or pending completions remain observation-only.
  // Startup does not replay a structural command.
  if (r.retry && r.placement === 'ack' && (r.placementPending === false || legacyModSplit) &&
      !r.retirement && r.replacement && !m.made && !r.extra && r.geometry) {
    const restoreChat = r.mode === 'terminal' && r.modeTo === 'chat' && !r.chat;
    const original = () => {
      const next = model(); checkSelection(next);
      if (!restoreChat) source(next);
      else if (next.owners.length !== 1 || next.owners[0].pane !== r.pane ||
          ![r.chat, r.replacement].includes(chatPane(next.t)))
        fail('The original Chat link changed. The obsolete receipt was preserved.');
      if (next.made || next.tab.panes !== 1 || next.ps.filter(p => p.tab === r.tab).length !== 1 ||
          next.old?.pane !== r.pane || !ownerMatches(r.owner, stamp(next.t), r.space, false))
        fail('The obsolete switch receipt cannot be retired safely.');
      return next;
    };
    const originalGeometry = async () => {
      original();
      const machine = r.owner.address.includes('/') ? r.owner.address.split('/')[0] : null;
      const geometry = await measure('layout-read',()=>tabGeometry(r.space, r.tab, machine));
      const currentModel = original(), zoomed = currentModel.ps.filter(p => p.tab === r.tab && p.zoomed);
      if (!same(geometry.leaves, [r.pane]) || zoomed.length !== Number(Boolean(currentModel.tab.zoomed)) ||
          !same(replacementPlan({...geometry, zoomed:zoomed[0]?.pane??null},r.pane),r.geometry))
        fail('The original layout changed. The obsolete receipt was preserved.');
    };
    await originalGeometry();
    let feature = null, slot = null;
    const desiredPosition = [r.replacement, r.tab, r.modeTo];
    const desiredSlot = row => ({ feature:row.id, space:row.space, folder:row.folder, pane:r.replacement, tab:r.tab });
    const checkBindings = row => {
      original();
      const currentSlot = shared('coordinator.slots')?.[`feature-${r.feature[0]}`] ?? null;
      if (!same(featureStamp(row),r.feature) ||
          r.slot && slotStamp(desiredSlot(row))[4] !== r.slot[4] ||
          !same(position(row),r.featurePosition) && !(restoreChat && same(position(row),desiredPosition)) ||
          !same(slotStamp(currentSlot),r.slot) && !(restoreChat && same(slotStamp(currentSlot),slotStamp(desiredSlot(row)))))
        fail('The Feature binding changed. The obsolete receipt was preserved.');
      return currentSlot;
    };
    if (r.feature) {
      feature = await workspaceCall('feature-get',{id:r.feature[0],space:r.space});
      slot = checkBindings(feature);
    }
    await verify(); const before = original();
    const partial = restoreChat && (chatPane(before.t) === r.replacement ||
      feature && (!same(position(feature),r.featurePosition) || !same(slotStamp(slot),r.slot)));
    if (partial) {
      // A completed local split can disappear after our label/catalog commit.
      // Reconcile only those exact operation-owned values, without replaying a
      // placement or retiring the still-live original. Every partial rollback
      // remains retryable if a supported API loses its readback.
      if (chatPane(before.t) === r.replacement) {
        await measure('core-label',()=>label(r.owner.address,chatLabel(r.chat)));
        const restored = await verify(); original();
        if (chatPane(restored) !== r.chat) fail('The original Chat link was not restored.');
      }
      if (feature) {
        feature = await workspaceCall('feature-get',{id:r.feature[0],space:r.space});
        slot = checkBindings(feature);
        if (!same(position(feature),r.featurePosition)) {
          const [pane,tab,view] = r.featurePosition;
          original();
          const restored = await workspaceCall('feature-update',{id:feature.id,space:r.space,pane,tab,view});
          original();
          if (!same(featureStamp(restored),r.feature) || !same(position(restored),r.featurePosition))
            fail('The original Feature position was not restored.');
        }
        feature = await workspaceCall('feature-get',{id:r.feature[0],space:r.space});
        slot = checkBindings(feature);
        if (!same(position(feature),r.featurePosition)) fail('The original Feature position changed.');
        if (!same(slotStamp(slot),r.slot)) {
          const slots = shared('coordinator.slots') ?? {}, next = {...slots}, key = `feature-${feature.id}`;
          if (!same(slotStamp(slots[key]??null),slotStamp(slot))) fail('The Feature slot changed.');
          if (r.slot) next[key] = {...slot,feature:r.slot[0],space:r.slot[1],pane:r.slot[2],tab:r.slot[3]};
          else delete next[key];
          setShared('coordinator.slots',next);
          if (!same(slotStamp(shared('coordinator.slots')?.[key]),r.slot)) fail('The original Feature slot was not restored.');
        }
      }
      await verify(); original(); await originalGeometry();
      trace?.mark('partial-bindings-reconciled');
      return { reconciled:true }; // A new deliberate press may start a new switch.
    }
    patch({placement:null,replacement:null,placementPending:null});
    trace?.mark('obsolete-receipt-retired');
    m=model();
  }

  if (r.retirement === "issued" || r.retirement === "ack") return done();
  checkSelection(m); source(m);
  if (!same(selection(m.f), r.selection)) fail("Selection changed before the switch started.");
  if (!r.placement) {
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
      let feature = null;
      const readFeature = async () => {
        if (!r.feature) return;
        feature = await workspaceCall("feature-get", { id: r.feature[0], space: r.space });
        if (!same(featureStamp(feature), r.feature)) fail("The Feature owner changed.");
        patch({ featurePosition: position(feature) });
      };
      // Independent owner/catalog observations belong to one preparation
      // phase. Geometry must remain LAST: a layout can change its axes or
      // weights during either read without changing its native leaf inventory.
      if (!r.extra && !r.shell) {
        let featureReady = false, ownerFirst = false;
        await together(async () => { await readFeature(); featureReady = true; },
          async () => { await verify(); ownerFirst = !featureReady; });
        // A slow catalog must not leave the earlier owner response as the
        // final full identity proof. Recheck in that ordering only.
        if (ownerFirst) await verify();
      } else {
        await readFeature();
        if (r.shell) await verifyShell(r.shell.address, r.shell);
        await verify();
      }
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
        await readGeometry("before");
        await mutate("terminal.keep", { terminal: r.owner.address, place: r.geometry.direction }, "placement");
      } else {
        if (r.extra && r.modeTo === "terminal" && m.owners.length) fail("The owner is no longer parked.");
        await readGeometry("before");
        if (!same(selection(model().f), r.selection)) fail("Selection changed before placement.");
        await mutate("pane.split", { direction: r.geometry.direction, pane: r.pane, ...(r.modeTo === "chat" ? {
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
  trace?.mark("replacement-mounted");
  await verifyPlacement();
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
        await measure('terminal.show',()=>app("terminal.show", { pane: r.replacement, terminal: r.owner.address }));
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
    await verifyPlacement();
    safeRetire(model());
    await mutate("pane.close", { pane: r.pane }, "retirement");
    return done();
  }

  // Validate slow Feature reads before the first ownership write. Changing
  // spaces while this read waits must leave both bindings untouched.
  let preparedFeature = null;
  if (r.feature) {
    preparedFeature = await workspaceCall("feature-get", { id:r.feature[0], space:r.space });
    safeRetire(model());
    if (!same(featureStamp(preparedFeature),r.feature)) fail("The Feature owner changed.");
    const desired = [r.replacement,r.tab,r.modeTo];
    if (!r.featurePosition) patch({featurePosition:position(preparedFeature)});
    if (!same(position(preparedFeature),r.featurePosition) && !same(position(preparedFeature),desired))
      fail("The Feature view changed.");
    const slot = shared("coordinator.slots")?.[`feature-${preparedFeature.id}`] ?? null;
    const next = {feature:preparedFeature.id,space:preparedFeature.space,folder:preparedFeature.folder,pane:r.replacement,tab:r.tab};
    if (!same(slotStamp(slot),r.slot) && !same(slotStamp(slot),slotStamp(next))) fail("The Feature slot changed.");
  }
  // The replacement really exists and owns the intended view. Only NOW change
  // the label and legacy Feature binding. Check each result, including readback.
  safeRetire(model());
  const want = r.modeTo === "chat" ? r.replacement : null;
  if (![r.chat, want].includes(chatPane(t))) fail("The agent's Chat link changed.");
  if (r.modeTo === "terminal" && t.keep !== true) fail("The replacement terminal's keep is not verified.");
  if (chatPane(t) !== want) {
    await measure('core-label',()=>label(r.owner.address, chatLabel(want)));
    t = await verify();
    if (chatPane(t) !== want) fail("The Chat link was not confirmed.");
    m = model(); safeRetire(m);
  }
  if (r.feature) {
    const row = await workspaceCall("feature-get", { id: r.feature[0], space: r.space });
    safeRetire(model());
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
  t = await verify(); m = model(); safeRetire(m);
  await verifyPlacement();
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
export function watchNativeSwitches(cx, onError, { workspaceCall, tabGeometry } = {}) {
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
    const trace=viewTrace("native-switch",{terminal:r.owner.address,created:r.owner.created,pid:r.owner.pid,mode:r.modeTo,attempt:r.attempt},Date.now,r.queuedAt??Date.now());
    trace.mark("admitted");
    cx.spawn(async cx => {
      try {
        const result = await (admission.presentation && !admission.settings ? executePaneViewSwitch : executeNativeSwitch)(admission, { sleep: ms => cx.sleep(ms), workspaceCall, tabGeometry, alive: () => alive, trace });
        trace.finish(result?.reconciled ? "reconciled" : "ready");
        if (alive) remove(admission);
        if (alive && result?.settings) setShared("chat.settings-restart", result.settings);
        if (alive && result?.reconciled)
          onError(new Error(r.presentation ? "The incomplete view change was reconciled. Use its current switch to continue." : "The incomplete switch was reconciled. The original Terminal is kept. Click Chat again to switch."));
      } catch (e) {
        trace.finish("error",e);
        const last = journal()[r.owner.address];
        if (alive && last?.nonce === r.nonce && last.attempt === r.attempt) {
          if (!last.placement && !last.replacement) remove(last);
          else write({ ...last, phase: "uncertain" });
          onError(e);
        }
      } finally { running = false; if (alive) cx.notify(); }
    });
  });
  return () => { alive = false; };
}
