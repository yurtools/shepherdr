// Extra views of existing agents. Ownership remains in the original terminal/chat tab:
// no relabel, park, restart or kill is part of opening/closing a companion.
import { shared, setShared, exec, run, focused, hc } from "herdr";
import { panes, terminals, spaces } from "./live.js";
import { chatPane, chatLabel, runningFeatureAssistant } from "./core/spaces.js";
import { startRole } from './role-launch.js';
import { readShepherdr, shepherdrFor } from './coordinator.js';
import { nativeFeatureRef, queueNativeFeature, REMOTE_FEATURES_GATED } from "./native-feature-routing.js";
import { panePresentation } from "./pane-presentation.js";
import { projectFolder } from './project-folder.js';
import { requestNativeSwitch, switchSource, switchPending } from "./native-switch.js";
const KEY = "workspace.companions";
export const companionRecords = () => shared(KEY) ?? {};
export function companionPane(id) { return companionRecords()[id]?.pane ?? null; }
export function companionFor(pane) {
  const entry = Object.entries(companionRecords()).find(([, r]) => r.pane === pane);
  return entry ? { id: entry[0], ...entry[1] } : null;
}
export function boundAgent(record, all = terminals()) {
  if (!record) return null;
  if(record.featureKey){
    const b=record.featureBinding;return all.find(k=>k.state==='live'&&k.address===record.terminal&&k.labels?.['herdr.feature.start']===b?.request&&k.labels?.['herdr.resume.remote']===b?.owner&&k.labels?.['herdr.feature']===b?.id&&k.labels?.['herdr.coordinator.space']===b?.space)??null;
  }
  return all.find(k => k.state === "live" && (k.address === record.terminal ||
    (record.slot && k.labels?.["herdr.chat.slot"] === record.slot) ||
    (record.origin && k.labels?.["herdr.chat.origin"] === record.origin))) ?? null;
}
export function companionAgent(id, terminal) {
  const records = companionRecords(), record = records[id];
  if (!record || record.featureKey || record.terminal === terminal || panePresentation(panes().find(p=>p.pane===record.pane))?.key) return;
  setShared(KEY, { ...records, [id]: { ...record, terminal } });
  if (record.mode === "terminal" && !panePresentation(panes().find(p=>p.pane===record.pane))?.key) run("terminal.show", { pane: record.pane, terminal });
}
export function closeCompanion(pane) {
  if (switchPending(pane)) return;
  const native=companionFor(pane);
  if(native?.featureKey){queueNativeFeature({type:'companion-close',scope:native.scope,id:native.featureBinding.id,request:native.featureBinding.request,companion:native.id,pane,tab:native.tab,terminal:native.terminal});return;}
  const records = { ...companionRecords() };
  for (const [id, r] of Object.entries(records)) if (r.pane === pane) delete records[id];
  setShared(KEY, records);
  run("pane.close", { pane });
}
// Nest perpendicular to the current parent, then collapse the old leaf. Splitting along the
// parent's axis would flatten the tree and shrink this pane on every Chat/Terminal switch.
export function replacementDirection(node, pane) {
  for (const child of node?.children ?? []) {
    if (child.id === pane) return node.type === "column" ? "right" : "down";
    const found = replacementDirection(child, pane);
    if (found) return found;
  }
  return null;
}
export async function directionFor(pane) {
  try {
    const machine = pane.pane.includes("/") ? pane.pane.split("/")[0] : null;
    const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "doc.get", params: { name: "herdr-app" } }) + "\n";
    const r = await exec("sh", ["-c", 'printf "%s" "$1" | hc connect', "workspace-layout", request], { on: machine, timeout: 3000 });
    const doc = JSON.parse(r.stdout).result?.value;
    const tab = doc?.spaces?.flatMap(s => s.tabs ?? []).find(t => t.id === String(pane.tab).split("/").pop());
    return replacementDirection(tab?.root, String(pane.pane).split("/").pop()) ?? "down";
  } catch { return "down"; }
}
// Only agents belonging to this space, including task workers labelled for the space.
// Program labels come from Herdr, so two accounts running the same CLI stay distinguishable.
export function besideChoices(pane, { includeSelf = false, spaceId = null } = {}) {
  const ps = panes(), at = ps.find(p => p.pane === pane);
  const space = spaces().find(s => spaceId ? s.id === spaceId : s.tabs.some(t => t.id === at?.tab));
  if (!space) return [];
  const tabs = new Set(space.tabs.map(t => t.id)), own = ps.filter(p => tabs.has(p.tab));
  const here = new Set(own.filter(p => p.terminal).map(p => p.terminal));
  const primary = new Map(own.filter(p => p.mod === "chat").map(p => [p.pane, p]));
  const record = companionFor(pane), self = boundAgent(record)?.address ??
    at?.terminal ?? terminals().find(k => chatPane(k) === pane)?.address;
  const all = terminals();
  const rows = all.filter(k => k.state === "live" && (k.program?.agent || ["codex", "claude", "claude-code"].includes(k.agent ?? k.report?.app)) && (includeSelf || k.address !== self))
    .filter(k => here.has(k.address) || primary.has(chatPane(k)) ||
      [k.labels?.["herdr.space"], k.labels?.["herdr.coordinator.space"], k.labels?.["herdr.task.space"]].includes(String(space.id).split("/").pop()) &&
      (k.address.includes("/") ? k.address.split("/")[0] : null) === (space.machine ?? null))
    .map(k => {
      const p = ps.find(p => p.terminal === k.address) ?? ps.find(p => p.pane === chatPane(k));
      const tab = space.tabs.find(t => t.id === p?.tab);
      const assistant = k.labels?.["herdr.role"] === "coordinator";
      return { id: k.address, terminal: k.address, pane: p?.pane, tab: p?.tab, label: assistant ? "Assistant" : tab?.name || k.program?.name || k.agent || k.address,
        detail: [shared("workspace.chat-targets")?.[p?.pane]?.account ?? k.program?.name ?? k.agent, k.address, k.cwd].filter(Boolean).join(" · "),
        origin: k.labels?.["herdr.chat.origin"] || k.address };
    });
  // An Assistant that hasn't received its first message can also be placed beside a regular agent.
  for (const [slot, s] of Object.entries(shared("coordinator.slots") ?? {})) {
    const saved=s.feature&&(shared("workspace.features")??[]).find(r=>r.id===s.feature&&r.space===space.id);
    if (s.space !== space.id || (!includeSelf && (s.pane === pane || slot === record?.slot)) || !ps.some(p => p.pane === s.pane) || all.some(k => k.state === "live" && k.labels?.["herdr.chat.slot"] === slot && (!saved || runningFeatureAssistant(k,saved)))) continue;
    rows.unshift({ id: `slot:${slot}`, pane: s.pane, tab: s.tab, label: s.feature ? 'Feature Assistant' : "Assistant", detail: saved&&(saved.session||saved.started)?"Recorded conversation · read-only":"Starts when opened", slot, space: s.space, folder: s.folder, feature: s.feature });
  }
  return rows;
}
async function app(command, args) {
  const r = await exec("herdr-app", ["do", command, JSON.stringify(args)]);
  const out = JSON.parse(r.stdout || "{}");
  if (r.code !== 0 || out.error) throw new Error(out.error || r.stderr || "The pane didn't open.");
  return out;
}
export async function openBeside(pane, choice) {
  const at = panes().find(p => p.pane === pane);
  if (!at) throw new Error("The destination pane has closed.");
  const savedSlot=choice.slot&&shared('coordinator.slots')?.[choice.slot];
  if(savedSlot?.feature){
    const {workspaceCall}=await import('./workspace-store.js');
    const saved=await workspaceCall('feature-get',{id:savedSlot.feature,space:savedSlot.space});
    if(!saved||saved.id!==savedSlot.feature||saved.space!==savedSlot.space||saved.creation||saved.misplaced)throw new Error('The Feature is no longer available.');
    if(saved.session||saved.started){
      if(savedSlot.pane!==choice.pane||savedSlot.tab!==choice.tab||!spaces().some(s=>s.id===saved.space&&s.tabs.some(t=>t.id===at.tab)))
        throw new Error('The original Feature or destination pane changed.');
      const {openFeatureView}=await import('./features.js');
      return openFeatureView(saved,{beside:pane});
    }
  }
  let terminal = choice.terminal ?? boundAgent({ slot: choice.slot })?.address;
  const source=choice.pane??panes().find(p=>p.terminal===terminal||p.pane===chatPane(terminals().find(k=>k.address===terminal)))?.pane;
  const native=nativeFeatureRef(source,terminal);
  if(native){queueNativeFeature({...native,type:'beside',destination:pane});return;}
  if (terminals().some(k=>k.address===terminal&&k.labels?.['herdr.role']==='feature'&&
      (terminal?.includes('/')||k.labels?.['herdr.feature.start'])))throw new Error(REMOTE_FEATURES_GATED);
  // Selecting an agent already beside this pane focuses it instead of adding a duplicate.
  const visible = panes().find(p => p.tab === at.tab && ((terminal && p.terminal === terminal) ||
    (terminal && chatPane(terminals().find(k => k.address === terminal)) === p.pane) ||
    (terminal && (companionFor(p.pane)?.terminal === terminal || boundAgent(companionFor(p.pane))?.address === terminal)) ||
    (choice.slot && companionFor(p.pane)?.slot === choice.slot)));
  if (visible) { run("pane.focus", { pane: visible.pane }); return visible.pane; }
  const id = `view-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  if (!terminal && choice.slot) {
    const slot = shared('coordinator.slots')?.[choice.slot];
    const space = spaces().find(s => s.id === slot?.space);
    if (!space) throw new Error('The Assistant’s space is no longer open.');
    if(space.machine&&slot.feature)throw new Error('Linked Feature Assistants are not enabled yet.');
    const record = slot.feature && (shared('workspace.features') ?? []).find(r => r.id === slot.feature);
    if(record?.creation)throw new Error(REMOTE_FEATURES_GATED);
    if (slot.feature && !record) throw new Error('The feature is no longer available.');
    const role = record ? 'feature' : 'coordinator';
    let kept; try { kept = JSON.parse(localStorage.getItem(`choice:${choice.slot}`) ?? 'null'); } catch {}
    terminal = await startRole({ slot: choice.slot, space, folder: record?.folder ?? await projectFolder(space), role, template: record ? 'feature' : 'assistant',
      settings: kept ?? record?.settings ?? (record ? undefined : shepherdrFor(await readShepherdr(), space.id).coordinator), featureRecord: record || null });
    // The lazy original Chat adopts this slot; its ownership stays there, not in the extra view.
    await hc(['label', terminal, `herdr.chat=${chatLabel(slot.pane)}`, `herdr.coordinator.tab=${String(slot.tab).split('/').pop()}`]);
  }
  if (!terminal) throw new Error('That agent is no longer available.');
  const out = await app("pane.split", { pane, direction: "right" });
  if (!out.pane) throw new Error("Herdr didn't return the new pane.");
  const records = Object.fromEntries(Object.entries(companionRecords()).filter(([, r]) => panes().some(p => p.pane === r.pane)));
  setShared(KEY, { ...records, [id]: { pane: out.pane, tab: at.tab, terminal, origin: choice.origin ?? null, label: choice.label, slot: choice.slot ?? null, mode: "terminal" } });
  await app('terminal.show', { pane: out.pane, terminal });
  run("pane.focus", { pane: out.pane });
  return out.pane;
}

// Both primary and extra views post to the same persistent controller. A
// retained companion callback must still name the exact displayed record.
export function requestCompanionMode(record, mode, source = switchSource(record?.pane), key = false) {
  if (record?.featureKey) {
    queueNativeFeature({type:'companion-swap',scope:record.scope,id:record.featureBinding.id,request:record.featureBinding.request,companion:record.id,pane:record.pane,tab:record.tab,terminal:record.terminal,mode});
    return;
  }
  if (!source?.extra || source.extra.id !== record?.id || source.extra.mode !== record.mode ||
      source.extra.terminal !== record.terminal) throw new Error("That companion view changed.");
  return requestNativeSwitch(source, mode, { key });
}
