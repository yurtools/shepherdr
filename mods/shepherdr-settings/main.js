import { agentRegistrySection, agentRegistryDialog } from "./agent-registry-section.js";
import { roleProfileSection, roleProfileDialog } from "./role-profile-section.js";
import { migrateRoleProfiles, profileNameKey, roleProfileId, selectedRoleProfile } from "./core/role-profiles.js";
import { randomUUID } from "crypto";
import {initFolderEditor,resetFolderEditor,projectFolderEditor} from './project-folder-editor.js';
import {projectFolder} from './project-folder.js';
import {initSpaceInstructions,resetSpaceInstructions,flushSpaceInstructions,spaceInstructionButton,spaceInstructionEditor} from './space-instructions.js';
import { keepKeys, dropKeys } from "./keyholder.js";
import { approvalsInit, approvalsSection, approvalsFlush } from "./approval-section.js";
import { toolingSection } from "./tooling-section.js";
// Settings: Shepherdr's settings window (the sidebar foot's Shepherdr; lib/ui.js openSettings). How
// Assistants, workers and reviewers run, how tasks are reviewed, merged and queued, Autopilot,
// Notify, Secrets, Machines and the Window's switches; Herdr's own settings are the sidebar foot's
// other button, Settings. Props: { space?: that space's own settings, section? }.
// Two levels (docs/settings.md): Everywhere, the default, and a space's own. Each page a space can
// set its own of starts with the level switch ("Applies to: Everywhere ⌄", a picker of every space
// by machine); "Space settings…" in a space's sidebar menu opens the window on that space. In a
// space each row says "Inherited from Everywhere" or "Set for this space · Reset"; on Everywhere, a
// row some spaces set their own of says so in one dim line that lists them. Pages that are one for
// every space (Machines, Window, Web) say so. Machine-only settings are rows under Machines; values
// a machine set for everything before (the old machine scope) still apply and show there, with Reset.
// Most settings save at once; Project folder uses an explicit Save folder action.
// Writes ~/.config/shepherdr/settings.json (coordinator.js documents the shape;
// herdr-task reads it too). Other machines get their share pushed (pushRemotes) for their
// herdr-task. Agents use the chat's own model button (settings.js and agent.js from lib/).
// The window draws its own frame (frame: "none"), most of Herdr's height, at most 900.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, TextareaState, Textarea, InputState, Input } from "gpui-base";
import { props, theme, machines, home, exec, readTextFile, writeTextFile, closeOverlay, openOverlay, shared, setShared } from "herdr";
import { spaces, inRender } from "./live.js";
import { SHEPHERDR_FILE, SHEPHERDR_DEFAULTS, LOCAL_MACHINE, shepherdrFor, shepherdrLayers, machineOfSpace } from "./coordinator.js";
import * as models from "./settings.js";
import { catalogCall } from "./agent.js";
import { layoutSection } from "./layout.js";
import { manifest } from "./addons.js";
import { note } from "./usage.js";
import { over } from "./over.js";
import { secretsInit, secretsSection } from "./secrets-section.js";
import { baseInit, baseRow } from "./base-branch.js";
import { branchInit, branchRow } from "./branch-names.js";
import { storageInit, storageSection } from "./storage-section.js";
import { feedbackInit, feedbackRow, feedbackRepoRow } from "./feedback-repo.js";
import { autopilotInit, autopilotSection, autopilotFlush } from "./autopilot-section.js";
import { spaceName } from "./core/spaces.js";
import { NOTIFY, NOTIFY_DEFAULT, notifyMachine, notifyMachineOwn, notifyOf, notifyOwn, notifyEverywhere,
  setNotifyEverywhere, setNotifyMachine, setNotify } from "./notify.js";
import { machinesSection } from "./machines-section.js";
import { TEXT, RADIUS, H, button, link, toggleSwitch, segmented, menuRow } from "./ui.js";
import { webSection } from "./web-section.js";
import { closeTelegram, openTelegram, telegramSection } from "./telegram-section.js";
import { PUSH, pushBody } from "./core/settings-mirror.js";
import { dirs } from "./dirs.js";
// Every page's, row's and button's words, and the rows' choices: core/settings.js, shared with the web app.
// herdr-task's merge policy (MERGE): "ask" waits for the person's Accept (which merges), the others merge without it.
// NOTES: what a task's agent is told to do first and last (tasks.start_notes / finish_notes): herdr-task puts them
// into its starting prompt; Herdr runs nothing itself.
import { SECTIONS, ROLES, NOTES, MERGE, MUST_FIX, ROUNDS, ARCHIVE, ONOFF, ABOUT, BACKUP, REACTIONS, upgradeReactions, NOTIFY_ABOUT, TITLE, SPACE_TITLE,
  EVERYWHERE, CHANGED_HERE, RESET, EDIT_INSTRUCTIONS, COMMON_INSTRUCTIONS, USE_OTHER_CLI, LOADING_AGENTS, SAVED, sameAs as sameAsWords,
  spacesOwn, otherCliWords, notifyMachineAbout, machineLabel, TASK_ROWS, plannerRows, LEVEL } from "./core/settings.js";

const I = (name) => `mods/shepherdr-settings/${name}.svg`;
// A page's title, and a Tasks row's (by its key, section.field).
const page = (id) => SECTIONS.find((s) => s.id === id).title;
const rowTitle = (key) => TASK_ROWS.find(([s, f]) => `${s}.${f}` === key)[2];
// Pages that moved: older openers still name them.
const MOVED = { layout: "window", instructions: "agents", automations: "tasks" };
const TEMPLATES = () => `${home()}/.config/herdr-core/templates`;
const tilde = (p) => (p && p.startsWith(home() + "/") ? "~" + p.slice(home().length) : p ?? "");
const machineKeys = () => [LOCAL_MACHINE, ...machines().filter((m) => m.name && !m.temporary).map((m) => m.name)];
const spaceById = (id) => spaces().find((s) => s.id === id);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// A short choice's options, with a value set before that isn't one of them kept in its place.
const withValue = (opts, v, words) => (opts.some(([k]) => k === v) ? opts : [...opts, [v, words(v)]].sort((a, b) => a[0] - b[0]));
const daysWord = (d) => plural(d, "day", "days");
const roundsWord = (n) => plural(n, "round", "rounds");
export default class ShepherdrSettings extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if(p.registryOnly===true){
      this.registryOnly=true;this.registryMachine=null;this.scope=null;this.section="agents";this.roleScopeBusy=false;
      this.managerPage=p.page==='profiles'?'profiles':'agents';this.cfg={};this.kept={};this.profileStoreReady=false;
      this.handle=cx.focus_handle();this.handle.focus();
      this.approvalKeyHolder=`dialog:agents:${p.overlay??"agents"}`;keepKeys(this.approvalKeyHolder);cx.timer.every(1500,()=>keepKeys(this.approvalKeyHolder));
      this.refreshRoleChoices(cx,true);
      cx.spawn(async cx=>{await this.load();this.profileStoreReady=true;cx.notify();});
      let event=shared('settings.role-profiles.changed');
      cx.timer.every(2000,cx=>{
        const next=shared('settings.role-profiles.changed');
        if(next===event||!this.profileStoreReady||this.roleProfileBusy||this.roleProfileEdit)return;
        event=next;
        cx.spawn(async cx=>{await this.load();cx.notify();});
      });
      return;
    }
    // null: Everywhere; else the space whose own settings these are.
    // A linked space may disappear from the layout between the click and
    // dialog initialization. Never turn its settings into Everywhere.
    this.scope = typeof p.space === "string" && (spaceById(p.space) || p.space.includes("/")) ? p.space : null;
    const want = MOVED[p.section] ?? p.section;
    this.section = this.shows(want) ? want : "agents";
    // Usage insights (lib/usage.js): Settings opened, and each page shown.
    note("view", { view: "settings", section: this.section, ...(this.scope ? { space: this.scope } : {}) });
    this.listOpen = null; // the row whose "N spaces set their own" list is open
    // The level switch's picker: open or not, and its Find box (shown once there are many spaces).
    this.levelOpen = false;
    this.levelFind = InputState.new({ placeholder: LEVEL.find });
    this.levelFind.on("change", (_e, cx) => cx.notify());
    this.profileFind = InputState.new({ placeholder: "Find a profile by name" });
    this.profileFind.on("change", (_e, cx) => cx.notify());
    this.kept = {}; // machine -> true: it keeps its own settings file, so pushes skip it
    this.cfg = {};
    this.raw = null;
    this.data = null; // the agents on offer (settings.js loadChoices)
    this.roles = {}; // role -> { sel, data, saved }: the model buttons' state for this scope
    this.roleCatalog = null;
    this.roleScopeBusy = true;
    this.scopeRevision = 0;
    this.folders = {}; // space id -> its task folder (repo root)
    this.tooling = {};
    initFolderEditor(this,cx);
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.approvalKeyHolder=`dialog:shepherdr-settings:${p.overlay??"settings"}`;keepKeys(this.approvalKeyHolder);cx.timer.every(1500,()=>keepKeys(this.approvalKeyHolder));
    // Secrets: its boxes and list (secrets-section.js); a space's settings add for that space.
    this.sec = secretsInit(cx);
    this.secFor();
    // Tasks > Base branch, a space's (base-branch.js).
    this.bb = baseInit(this);
    // Tasks > Branch names, Everywhere's or a space's (branch-names.js).
    this.bn = branchInit(this);
    this.storage = storageInit(this);
    this.fr = feedbackInit(this);
    // Autopilot: one setting for every space, kept by herdr-task (autopilot-section.js).
    this.ap = autopilotInit(this, cx);
    approvalsInit(this, cx);
    // The add-ons Window's switches offer (lib/addons.json, layout.js).
    this.addons = null;
    cx.spawn(async (cx) => { this.addons = await manifest(); cx.notify(); });
    // The two notes' text boxes: saved a moment after typing stops, on leaving the box, and on
    // close; "Saved" shows dim for a moment after.
    initSpaceInstructions(this,cx);
    this.notes = {};
    for (const n of NOTES) {
      // No built-in placeholder: it draws in the text's color. noteRow() draws the example, dim.
      const note = (this.notes[n.id] = { box: TextareaState.new({ placeholder: "" }), saved: "", gen: 0, savedAt: 0 });
      note.box.set_auto_grow(3, 10);
      note.box.on("change", (_e, cx) => {
        const gen = ++note.gen;
        cx.notify(); // the example shows only while the box is empty
        cx.timer.after(500, (cx) => { if (gen === note.gen) this.saveNotes(cx); });
      });
      note.box.on("focus", (_e, cx) => { this.noteFocus = n.id; cx.notify(); });
      note.box.on("blur", (_e, cx) => { this.noteFocus = null; this.saveNotes(cx); });
    }
    cx.spawn(async (cx) => {
      const defaultFile = `${home()}/.config/herdr-core/tooling/shepherdr/${COMMON_INSTRUCTIONS.defaultsFile}`;
      const [, common] = await Promise.all([this.load(), readTextFile(defaultFile).catch(() => null)]);
      this.defaultCommonInstructions = common?.trim() ?? "";
      if (this.scopeRevision === 0) {
        this.resetNotes(); resetSpaceInstructions(this);
        this.roleScopeBusy = false;
        this.refreshRoleChoices(cx);
        if (this.scope) await this.folderOf(this.scope);
      }
      cx.notify();
      await this.pushRemotes();
      cx.notify();
    });
    // Invalidate old machine choices on disconnect and retry on reconnect.
    this.profileEvent = shared('settings.role-profiles.changed');
    cx.timer.every(2000, cx => {
      this.refreshRoleChoices(cx);
      this.refreshBackupStatus(cx);
      const event=shared('settings.role-profiles.changed');
      if(event===this.profileEvent||this.roleScopeBusy||this.profileSelectionBusy)return;
      this.profileEvent=event;
      cx.spawn(async cx=>{await this.load();this.resetRoles();cx.notify();});
    });
    if (this.section === "telegram") openTelegram(this, cx);
  }

  // Whether a page shows in this scope.
  shows(id, scope = this.scope) {
    const s = SECTIONS.find((x) => x.id === id);
    if (!s) return false;
    if (!scope) return true;
    return s.space === "local" ? !spaceById(scope)?.machine && !scope.includes("/") : Boolean(s.space);
  }

  async load() {
    this.raw = await readTextFile(SHEPHERDR_FILE()).catch(() => null);
    try { this.cfg = this.raw ? JSON.parse(this.raw) : {}; } catch { this.cfg = {}; }
    // SHEP-42's assistant.reactions read as agents.reactions: the next change writes it there
    upgradeReactions(this.cfg);
  }

  // Changes the file as an agent would: read, change, write only if nobody changed it meanwhile.
  change(edit, cx) {
    cx.spawn(async (cx) => { await this.apply(edit); cx.notify(); });
  }

  // Other machines' herdr-task read their own ~/.config/shepherdr/settings.json: each gets Everywhere, its
  // machine's and its spaces' (by their ids there), marked so it knows which machine it is.
  // A file there without the mark is that machine's own (its own Herdr window): left alone.
  // Unreachable machines are skipped; the next change or opening catches them up.
  // One push at a time: changes made meanwhile go out in one more push after it.
  pushRemotes() {
    if (this.pushing) { this.pushAgain = true; return this.pushing; }
    this.pushing = Promise.all(machineKeys().filter((m) => m !== LOCAL_MACHINE).map(async (m) => {
      const r = await exec('sh',['-c',PUSH,'sh',pushBody(this.cfg,m)],{on:m}).catch(() => null);
      if (r?.code === 0) this.kept[m] = r.stdout.trim() === "own";
    })).finally(() => {
      this.pushing = null;
      if (this.pushAgain) { this.pushAgain = false; this.pushRemotes(); }
    });
    return this.pushing;
  }

  async apply(edit) {
    for (let i = 0; i < 3; i++) {
      await this.load();
      const next = JSON.parse(JSON.stringify(this.cfg));
      next.version = 1;
      edit(next);
      try {
        await writeTextFile(SHEPHERDR_FILE(), JSON.stringify(next, null, 2) + "\n", this.raw);
        if(JSON.stringify(next.roleProfiles)!==JSON.stringify(this.cfg.roleProfiles))
          setShared('settings.role-profiles.changed',randomUUID());
        this.cfg = next;
        this.pushRemotes();
        return true;
      } catch {}
    }
    return false;
  }

  // The object a scope writes to: everywhere, or the space's entry (with its folder, name and
  // machine).
  target(next, scope = this.scope) {
    if (!scope) return (next.everywhere ??= {});
    const s = spaceById(scope);
    next.spaces ??= {};
    const own = (next.spaces[scope] ??= {});
    own.folder = this.folders[scope] ?? s?.folder ?? own.folder;
    own.name = s?.name ?? own.name;
    if (s?.machine) own.machine = s.machine;
    return own;
  }

  // The object a scope holds now, if any (for Reset).
  layerOf(cfg, scope = this.scope) {
    return scope ? cfg.spaces?.[scope] : cfg.everywhere;
  }

  drop(own, key, field) {
    if (!own) return;
    if (!field) delete own[key];
    else if (own[key] && typeof own[key] === "object") { delete own[key][field]; if (!Object.keys(own[key]).length) delete own[key]; }
  }

  // As Shepherdr's: setting what this scope would inherit anyway unsets it, so it follows again.
  // Autopilot's Everywhere is always written: what it inherits is this machine's from before, and
  // another machine's may differ.
  set(key, field, value, cx) {
    const scope = this.scope;
    const follows = !(key === "autopilot" && !this.scope) && JSON.stringify(value) === JSON.stringify(this.inherited(key, field).value);
    this.change((next) => {
      if (follows) return this.drop(this.layerOf(next, scope), key, field);
      const tg = this.target(next, scope);
      if (field) tg[key] = { ...(tg[key] ?? {}), [field]: value };
      else tg[key] = value;
    }, cx);
  }

  // Reset: this scope's own value goes, and what it inherits applies again.
  reset(key, field, cx) {
    const scope = this.scope;
    cx.spawn(async (cx) => {
      await this.apply((next) => this.drop(this.layerOf(next, scope), key, field));
      if (!field && this.scope === scope) this.resetRoles();
      cx.notify();
    });
  }

  valueIn(obj, key, field) {
    const o = obj?.[key];
    if (!field) return o ?? undefined;
    return o && typeof o === "object" && o[field] != null ? o[field] : undefined;
  }

  // Where a scope's value comes from, most specific first, ending with the default:
  // [{ level, key, value }] (value undefined: that layer sets none). A space reads its own, then
  // its machine's (only values set before machine scope went), then Everywhere's.
  chain(key, field, scope = this.scope) {
    const out = shepherdrLayers(this.cfg, scope).map((l) => ({ level: l.level, key: l.key, value: this.valueIn(l.obj, key, field) }));
    // Autopilot's default: what Everywhere had before Settings kept it (autopilot-section.js)
    const dflt = key === "autopilot" ? this.ap?.base?.[field] ?? null : field ? SHEPHERDR_DEFAULTS[key]?.[field] ?? null : null;
    out.push({ level: "default", key: null, value: dflt });
    return out;
  }

  // What a setting would be without this scope's own value.
  inherited(key, field) {
    return this.chain(key, field).slice(1).find((x) => x.value !== undefined);
  }

  // "Same as everywhere", or the machine a value set before still comes from.
  sameAs(level, key) {
    return sameAsWords(level, key);
  }

  scopeName(scope = this.scope) {
    if (!scope) return EVERYWHERE;
    // As the sidebar calls it (core/spaces.js): never "~".
    const s = spaceById(scope);
    return s ? spaceName(s, { home: home(), named: Boolean(s.named) }) : this.cfg.spaces?.[scope]?.name ?? "This space";
  }

  // The spaces that set their own value for a setting: [{ id, name }].
  ownSpaces(key, field) {
    return Object.entries(this.cfg.spaces ?? {}).filter(([, v]) => this.valueIn(v, key, field) !== undefined)
      .map(([id, v]) => ({ id, name: spaceById(id) ? this.scopeName(id) : v?.name ?? id }));
  }

  // A row's scope facts (scopeLine() draws them): in a space, whether it's changed there; on
  // Everywhere, which spaces use their own.
  scoped(key, field, reset = null) {
    const id = `${key}-${field ?? "all"}`;
    if (!this.scope) return { id, others: this.ownSpaces(key, field) };
    const inh = this.inherited(key, field);
    return { id, mine: this.valueIn(this.layerOf(this.cfg), key, field) !== undefined, from: this.sameAs(inh.level, inh.key),
      reset: reset ?? ((cx) => this.reset(key, field, cx)) };
  }

  // Into a space's own settings (null: Everywhere's). A page the space doesn't have goes to Agents.
  pickScope(id, cx) {
    const saving = Promise.all([this.flushNotes(), flushSpaceInstructions(this), autopilotFlush(this), approvalsFlush(this)]);
    this.promptScope=undefined;this.promptOpen=null;
    this.profileSelectOpen=false;this.profileSelectionError=null;
    this.backupOpen = false;
    this.scope = id;
    this.tooling = {};
    const revision = ++this.scopeRevision;
    this.roleScopeBusy = true;
    this.roleCatalog = this.data = null;
    this.roles = {};
    resetFolderEditor(this,cx);
    this.listOpen = null;
    this.levelOpen = false;
    if (!this.shows(this.section)) this.section = "agents";
    if (this.section === "telegram") openTelegram(this, cx);
    this.secFor();
    this.handle.focus();
    cx.spawn(async (cx) => {
      await saving;
      if (revision !== this.scopeRevision) return;
      if (id) await this.folderOf(id);
      if (revision !== this.scopeRevision) return;
      await this.load();
      if (revision !== this.scopeRevision) return;
      this.resetNotes(); resetSpaceInstructions(this);
      this.roleScopeBusy = false;
      this.refreshRoleChoices(cx);
      cx.notify();
    });
  }

  // Secrets' Add is for the space whose settings these are, else Everywhere.
  secFor() {
    this.sec.scope = this.scope ? { scope: "space", machine: null, space: this.scope } : { scope: "everywhere", machine: null, space: null };
  }

  // A space's task folder (its repo root), on its own machine.
  async folderOf(id) {
    const s = spaceById(id);
    if (!s || this.folders[id]) return;
    const folder=await projectFolder(s);
    const r = await exec("git", ["-C", folder || home(), "rev-parse", "--show-toplevel"], { on: s.machine ?? null }).catch(() => null);
    this.folders[id] = r?.code === 0 ? r.stdout.trim() : folder;
  }

  // The CLI a worker runs here, and the other one (an unset Reviewer and Backup use it).
  otherCli() {
    let worker;
    try { worker=shepherdrFor(this.cfg, this.scope).worker?.agent; } catch {}
    return worker === "codex" ? "claude" : "codex";
  }

  // Everywhere's editor uses this computer. A space uses its own machine,
  // even if the remote layout disappears while the settings dialog is open.
  roleChoiceTarget() {
    const scope = this.scope;
    const machine = this.registryOnly ? this.registryMachine : spaceById(scope)?.machine ?? (scope?.includes("/") ? machineOfSpace(scope) : null);
    const layout = machine ? machines().find(m => m.name === machine)?.layout ?? "unavailable" : "ready";
    return { machine, layout, key: JSON.stringify(this.registryOnly?[scope,machine,layout,this.managerPage]:[scope,machine,layout]) };
  }

  refreshRoleChoices(cx, force = false) {
    if (this.roleScopeBusy) return;
    const target = this.roleChoiceTarget();
    if (!force && this.roleCatalog?.key === target.key) return;
    // A new scope or connection state must not inherit another machine's
    // agents, account homes, or outstanding popup replies.
    this.data = null;
    this.roles = {};
    const request = this.roleCatalog = { ...target, status: target.layout === "ready" ? "loading" : target.layout };
    cx.notify();
    if (target.layout !== "ready") return;
    cx.spawn(async cx => {
      let data,terminalRows=[],terminalError=null;
      try {
        if(this.registryOnly&&this.managerPage==='agents')data={catalog:await catalogCall("profile-list",null,target.machine)};
        else {
          data = await models.loadChoices(target.machine);
          if(this.registryOnly && this.managerPage==='profiles') data.flatCatalog=await catalogCall("profile-list",null,target.machine).catch(()=>null);
        }
      }
      catch { data = null; }
      if (this.roleCatalog !== request || this.roleChoiceTarget().key !== target.key) return;
      this.data = data;
      if(this.registryOnly){this.terminalAgents=terminalRows;this.terminalError=terminalError;}
      request.status = data ? "ready" : "error";
      if(!this.registryOnly)this.resetRoles();
      cx.notify();
    });
  }

  roleChoicesStatus() {
    switch (this.roleCatalog?.status) {
      case "unavailable": return "Machine offline";
      case "error": return "Could not check agents on this machine";
      case "ready": return models.choiceIssue(this.data, null);
      default: return LOADING_AGENTS;
    }
  }

  // The model buttons start from what applies in this scope. An unset role shows what runs: the
  // CLI's own defaults, and for the Reviewer the other CLI's (its button says "Other CLI").
  resetRoles() {
    this.roles = {};
    if (roleProfileId(this.cfg, this.scope) !== null) return;
    const eff = shepherdrFor(this.cfg, this.scope);
    for (const r of ROLES) {
      let sel = eff[r.id] ?? (r.id === "feature" ? eff.coordinator : null);
      const unset = !sel;
      if (!sel && r.id === "reviewer" && this.data?.menus?.[this.otherCli()]) {
        const o = this.otherCli();
        sel = { agent: o, model: this.data.menus[o].models[0]?.id ?? null, effort: null, fast: false, perm: this.data.permDefault?.[o] ?? null };
      }
      sel ??= this.data?.defaults ?? null;
      this.roles[r.id] = { sel: sel ? { ...sel } : null, data: this.data, saved: JSON.stringify(sel), unset };
    }
  }

  // A model button's choice changed (it changes coord.sel itself): write it to this scope.
  saveRoles(cx) {
    if (this.roleCatalog?.status !== "ready" || this.roleChoiceTarget().key !== this.roleCatalog.key) return;
    for (const r of ROLES) {
      const c = this.roles[r.id];
      if (!c?.sel) continue;
      const now = JSON.stringify(c.sel);
      if (now === c.saved) continue;
      c.saved = now;
      c.unset = false;
      this.set(r.id, null, { ...c.sel }, cx);
    }
  }

  // The notes' boxes show what applies in this scope.
  resetNotes() {
    const k = shepherdrFor(this.cfg, this.scope, false).tasks;
    for (const n of NOTES) {
      const note = this.notes[n.id];
      note.saved = k[`${n.id}_notes`] ?? "";
      note.box.set_value(note.saved);
    }
  }

  // Writes the notes changed since they were saved to `scope` (taken when called). Resolves with
  // the notes it wrote, when the last write is in the file.
  flushNotes(scope = this.scope) {
    const changed = NOTES.filter((n) => this.notes[n.id].box.value() !== this.notes[n.id].saved);
    if (!changed.length) return (this.writing ?? Promise.resolve()).then(() => []);
    const values = Object.fromEntries(changed.map((n) => [`${n.id}_notes`, (this.notes[n.id].saved = this.notes[n.id].box.value())]));
    this.writing = this.apply((next) => { const tg = this.target(next, scope); tg.tasks = { ...(tg.tasks ?? {}), ...values }; });
    return this.writing.then((ok) => (ok ? changed.map((n) => n.id) : []));
  }

  // Saves the notes, then "Saved" beside each one written, for two seconds.
  saveNotes(cx) {
    cx.spawn(async (cx) => {
      const ids = await this.flushNotes();
      const at = Date.now();
      for (const id of ids) this.notes[id].savedAt = at;
      cx.notify();
      if (ids.length) cx.timer.after(2100, (cx) => cx.notify());
    });
  }

  resetNote(id, cx) {
    cx.spawn(async (cx) => {
      await this.apply((next) => this.drop(this.layerOf(next), "tasks", `${id}_notes`));
      this.resetNotes();
      cx.notify();
    });
  }

  // Escape, a click beside the window, and Herdr's own close: a note typed a moment ago is
  // still saved.
  async close() {
    if(this.registryOnly){dropKeys(this.approvalKeyHolder);closeOverlay(props().overlay);return;}
    // Keep the settings view alive until an explicit folder save has published
    // its roots and refreshed task metadata.
    if(this.folderWrites?.size)await Promise.allSettled([...this.folderWrites]);
    dropKeys(this.approvalKeyHolder);
    const saving = Promise.all([this.flushNotes(), flushSpaceInstructions(this), autopilotFlush(this), approvalsFlush(this)]);
    this.sec?.value.set_value("");
    closeTelegram(this);
    closeOverlay(props().overlay);
    return saving;
  }

  // A text file in an editor over this window (mods/coordinator's instructions view); this
  // window and the layout stay as they are.
  edit(f) {
    openOverlay({ mod: "coordinator", kind: "dialog", width: 760, height: 0.8, props: { view: "instructions", file: f.file, role: f.id, title: f.title } });
  }

  // Pieces --------------------------------------------------------------------

  title(t, text) {
    return div().pb(6).text_size(TEXT.title).font_semibold().text_color(t.foreground).child(text);
  }

  // A small dim heading over a group of rows, in sentence case.
  heading(t, text) {
    return div().pt(22).pb(2).text_size(TEXT.label).font_medium().text_color(t.dim).child(text);
  }

  // One setting: its name and one line on the left, the control on the right, the scope line
  // (scoped(), or `under` as given) under the words, and `below` (a text box) under all of it.
  row(t, title, about, control, sc = null, below = null, under = null) {
    const line = under ?? (sc ? this.scopeLine(t, sc) : null);
    return v_flex().w_full().gap(10).py(12).border_b(1).border_color(t.border)
      .child(h_flex().w_full().gap(16).items_center()
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(TEXT.body).font_medium().text_color(t.foreground).child(title))
          .when(Boolean(about), (el) => el.child(typeof about === "string"
            ? div().text_size(TEXT.label).line_height("17px").text_color(t.dim).child(about) : about))
          .when(Boolean(line), (el) => el.child(line)))
        .when(Boolean(control), (el) => el.child(div().flex_none().child(control))))
      .when(Boolean(below), (el) => el.child(below));
  }

  // In a space: "Set for this space · Reset" or "Inherited from Everywhere". On Everywhere: "2
  // spaces set their own", which opens the list of them (each opens its settings).
  scopeLine(t, sc) {
    const line = h_flex().gap(6).items_center().text_size(TEXT.label);
    if (this.scope) {
      return sc.mine
        ? line.child(div().text_color(t.muted).child(CHANGED_HERE)).child(div().text_color(t.dim).child("·"))
          .child(div().child(link(`reset-${sc.id}`, RESET, (_e, cx) => sc.reset(cx))))
        : line.child(div().text_color(t.dim).child(sc.from));
    }
    if (!sc.others?.length) return null;
    const open = this.listOpen === sc.id;
    const n = sc.others.length;
    return v_flex().gap(4)
      .child(line.child(link(`own-${sc.id}`, spacesOwn(n),
        () => { this.listOpen = open ? null : sc.id; })))
      .when(open, (el) => el.child(h_flex().flex_wrap().gap(12).children(sc.others.map((o) => spaceById(o.id)
        ? link(`own-${sc.id}-${o.id}`, o.name, (_e, cx) => this.pickScope(o.id, cx))
        : div().text_size(TEXT.label).text_color(t.dim).child(o.name)))));
  }

  stepper(t, id, value, onMinus, onPlus) {
    const b = (k, label, f) => div().id(`${id}-${k}`).w(H.sm).h_full().flex().items_center().justify_center().cursor_pointer()
      .text_size(TEXT.body).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(f).child(label);
    return h_flex().h(H.sm).items_center().rounded(RADIUS.control).border_1().border_color(t.input).bg(t.background).overflow_hidden()
      .child(b("minus", "−", onMinus))
      .child(div().min_w(48).px(6).text_size(TEXT.label).text_color(t.foreground).flex().justify_center().whitespace_nowrap().child(String(value)))
      .child(b("plus", "+", onPlus));
  }

  // Sections -------------------------------------------------------------

  // Notify (notify.js), as Shepherdr's: what reaches you from a space's Assistant. A space's own
  // is set in its settings or its sidebar menu.
  notify(t) {
    const sc = this.scope;
    const st = shared("notify") ?? {};
    const value = sc ? notifyOf(sc) : notifyEverywhere();
    const pick = (v) => (sc ? setNotify(sc, v) : setNotifyEverywhere(v));
    const mk = sc ? machineOfSpace(sc) : null;
    const facts = sc
      ? { id: "notify", mine: notifyOwn(sc), from: this.sameAs(notifyMachineOwn(mk) ? "machine" : "everywhere", mk),
          reset: (cx) => { setNotify(sc, null); cx.notify(); } }
      : { id: "notify", others: Object.entries(st.spaces ?? {}).filter(([, v]) => NOTIFY.includes(v))
          .map(([id]) => ({ id, name: spaceById(id)?.name ?? id })) };
    // Machines that set their own before machine scope went: still applied, shown with Reset.
    const ownMachines = sc ? [] : Object.entries(st.machines ?? {}).filter(([, v]) => NOTIFY.includes(v));
    return v_flex()
      .child(this.title(t, page("notify")))
      .child(this.row(t, page("notify"), NOTIFY_ABOUT,
        segmented("notify", NOTIFY.map((v) => [v, v]), value, (v) => pick(v)), facts))
      .children(ownMachines.map(([key, v]) => this.row(t, machineLabel(key), notifyMachineAbout(v),
        button(`notify-reset-${key}`, RESET, { kind: "plain", onClick: () => setNotifyMachine(key, null) }))));
  }

  agents(t, cx) {
    const configured = roleProfileId(this.cfg, this.scope) !== null;
    if (!configured) this.saveRoles(cx);
    return v_flex()
      .child(this.title(t, page("agents")))
      .child(this.commonInstructionRow(t))
      .child(this.profileSelector(t))
      .when(!configured && (this.roleCatalog?.status === "error" || (this.roleCatalog?.status === "ready" && !Object.keys(this.data?.menus ?? {}).length)),
        el => el.child(button("role-agents-retry", "Check agents again", { kind: "plain", onClick: (_e, cx) => this.refreshRoleChoices(cx, true) })))
      .children(ROLES.map((r) => this.roleRow(t, r, cx, configured)))
      .child(approvalsSection(this, t, cx, configured))
      .child(this.backupRow(t))
      .child(this.reactionsRow(t))
      .child(feedbackRow(this, t))
      .children([feedbackRepoRow(this, t)].filter(Boolean));
  }

  commonInstructionRow(t) {
    const item = COMMON_INSTRUCTIONS;
    return v_flex().w_full()
      .child(this.row(t, item.title, this.scope ? item.space : item.everywhere, spaceInstructionButton(this, item, t)))
      .when(this.promptOpen === item.id, el => el.child(spaceInstructionEditor(this, item, t)));
  }

  migrateProfiles(cx) {
    const currentSpaces=spaces();
    this.changeProfileSelection(next=>migrateRoleProfiles(next,currentSpaces,()=>`role-${randomUUID()}`),cx);
  }

  changeProfileSelection(edit,cx) {
    if(this.profileSelectionBusy)return;
    this.profileSelectionBusy=true;this.profileSelectionError=null;
    cx.notify();
    cx.spawn(async cx=>{
      try {
        if(!await this.apply(edit))throw new Error('Settings changed while saving. Try again.');
        this.profileSelectOpen=false;
        this.resetRoles();
      } catch(e) { this.profileSelectionError=String(e?.message??e); }
      finally {this.profileSelectionBusy=false;cx.notify();}
    });
  }

  profileSelector(t) {
    const scope=this.scope, id=roleProfileId(this.cfg,scope);
    const profiles = Object.entries(this.cfg.roleProfiles ?? {}).filter(([, row]) => typeof row?.name === 'string')
      .sort(([, a], [, b]) => a.name.localeCompare(b.name));
    const query = this.profileSelectOpen ? profileNameKey(this.profileFind.value()) : '';
    const shown = query ? profiles.filter(([, row]) => profileNameKey(row.name).includes(query)) : profiles;
    let selected=null;
    try { selected=selectedRoleProfile(this.cfg,scope); } catch {}
    const disabled=this.roleScopeBusy||!!this.profileSelectionBusy;
    const manage=()=>openOverlay({mod:'shepherdr-settings',kind:'dialog',frame:'none',width:850,height:0.86,props:{registryOnly:true,page:'profiles'}});
    const choose=(nextId,cx)=>{
      const currentSpaces=scope?[]:spaces();
      this.changeProfileSelection(next=>{
        if(nextId)selectedRoleProfile({roleProfiles:next.roleProfiles,everywhere:{roleProfile:nextId}},null);
        if(!scope&&nextId)migrateRoleProfiles(next,currentSpaces,()=>`role-${randomUUID()}`);
        const layer=this.target(next,scope);
        if(nextId)layer.roleProfile=nextId;
        else delete layer.roleProfile;
      },cx);
    };
    const follows=scope&&!this.cfg.spaces?.[scope]?.roleProfile;
    const label=selected ? `${selected.name}${follows?' · Shepherdr default':''}` : id ? 'Unavailable profile' : 'Choose a profile';
    const toggle = (_e, cx) => {
      this.profileSelectOpen = !this.profileSelectOpen;
      if (this.profileSelectOpen) {
        this.profileFind.set_value('');
        this.profileFind.focus();
      }
      cx.notify();
    };
    return v_flex().w_full().gap(4)
      .child(this.row(t,scope?'Agent Profile':'Default Agent Profile',scope?'Applies to agent roles in this space.':'Applies to spaces that follow the default.',
        h_flex().gap(8).flex_wrap()
          .when(profiles.length>0, el=>el.child(button('role-profile-selector',label,{disabled,onClick:toggle})))
          .when(!this.cfg.everywhere?.roleProfile,el=>el.child(button('role-profile-migrate','Convert current settings',{disabled,onClick:(_e,cx)=>this.migrateProfiles(cx)})))
          .child(button('role-profile-manager','Manage profiles…',{disabled,onClick:manage}))))
      .when(this.profileSelectOpen, el => el.child(v_flex().gap(4).p(6).rounded(RADIUS.card).border_1().border_color(t.input)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).child(Input.new(this.profileFind).w_full()))
          .child(div().flex_none().text_size(TEXT.label).text_color(t.muted)
            .child(query ? `${shown.length} of ${profiles.length}` : `${profiles.length} ${profiles.length === 1 ? 'profile' : 'profiles'}`)))
        .when(!query && !!scope && !!this.cfg.everywhere?.roleProfile, menu => menu.child(menuRow('role-profile-default', 'Use Shepherdr default',
          { check: !!follows, disabled, onClick: (_e, cx) => choose(null, cx) })))
        .when(!shown.length, menu => menu.child(div().p(8).text_size(TEXT.label).text_color(t.muted).child('No matching profiles')))
        .when(!!shown.length, menu => menu.child(div().relative()
          .child(v_flex().id('role-profile-options').max_h(240).overflow_y_scroll().gap(3).pr(9)
            .children(shown.map(([pid, row]) => menuRow(`role-profile-use-${pid}`, row.name,
              { check: pid === id && !follows, disabled, onClick: (_e, cx) => choose(pid, cx) }))))
          .child(Scrollbar.vertical('role-profile-options').absolute().inset_0())))))
      .when(!!this.profileSelectionError,el=>el.child(div().text_size(TEXT.label).text_color(t.dim).child(this.profileSelectionError)));
  }

  // A role: its model button and, on Everywhere, "Edit instructions" (the same for every space).
  // An unset Reviewer's button says what runs: "Other CLI (Codex)".
  roleRow(t, r, cx, configured = false) {
    const c = this.roles[r.id];
    const label = r.id === "reviewer" && c?.unset && this.data?.menus?.[this.otherCli()] ? otherCliWords(this.otherCli()) : undefined;
    const control = h_flex().gap(8).items_center().flex_wrap()
      .when(!configured,el=>el.child(c?.sel && this.data ? models.modelButton(t, c, { label }, cx) : div().text_size(TEXT.label).text_color(t.dim).child(this.roleChoicesStatus() ?? LOADING_AGENTS)))
      .when(!this.scope && r.id === "reviewer" && c && !c.unset,
        (el) => el.child(button("reviewer-other", USE_OTHER_CLI, { kind: "plain", onClick: (_e, cx) => this.reset("reviewer", null, cx) })))
      .when(!this.scope, (el) => el.child(button(`edit-${r.id}`, EDIT_INSTRUCTIONS,
        { onClick: () => this.edit({ id: r.id, title: r.told, file: `${TEMPLATES()}/${r.file}` }) })));
    return v_flex().w_full().child(this.row(t, r.title, r.about, control.when(Boolean(this.scope),el=>el.child(spaceInstructionButton(this,r,t))), configured?null:this.scoped(r.id, null)))
      .when(Boolean(this.scope)&&this.promptOpen===r.id,el=>el.child(spaceInstructionEditor(this,r,t)));
  }

  // Reactions, for every agent (herdr-task's reactions.py): Assistants, task workers,
  // automation runs and agent tabs react to some of your messages with an emoji; off, none does.
  reactionsRow(t) {
    const on = shepherdrFor(this.cfg, this.scope, false).agents.reactions !== false;
    return this.row(t, REACTIONS.title, REACTIONS.about,
      toggleSwitch("reactions", on, (next, _e, cx) => this.set("agents", "reactions", next, cx)), this.scoped("agents", "reactions"));
  }

  backupPick() { return this.chain("backup", null).find(x => x.value !== undefined)?.value ?? {}; }

  refreshBackupStatus(cx) {
    const scope = this.scope, pick = this.backupPick();
    if (!scope || !pick.arm || this.roleScopeBusy || this.section !== "agents") return;
    const target = this.roleChoiceTarget();
    if (target.layout !== "ready" || this.backupStatusRead) return;
    this.backupStatusRead = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("herdr-task", ["backup-status", "--space", scope.split("/").at(-1)], { on: target.machine, timeout: 4000 });
        if (r.code !== 0 || this.scope !== scope || this.roleChoiceTarget().key !== target.key) return;
        const { used } = JSON.parse(r.stdout);
        if (used !== null && typeof used !== "string") return;
        if (this.backupStatus?.scope !== scope || this.backupStatus?.used !== used) {
          this.backupStatus = { scope, used }; cx.notify();
        }
      } catch {} finally { this.backupStatusRead = false; }
    });
  }

  backupRow(t) {
    const pick = this.backupPick(), registry = this.cfg.roleProfiles ?? {};
    const consumed = !!pick.arm && this.backupStatus?.scope === this.scope && this.backupStatus.used === pick.arm;
    const selected = !consumed && pick.arm ? registry[pick.roleProfile] : null;
    const label = selected?.name ?? (pick.roleProfile && !consumed ? "Unavailable profile" : "Off");
    const worker = selected?.roles?.worker ?? selected?.roles?.coordinator;
    const problem = consumed ? "Backup was used. Choose a profile to enable it again."
      : worker ? models.choiceIssue(this.data, worker) : "";
    const profiles = Object.entries(registry).filter(([, p]) => typeof p?.name === "string")
      .sort(([, a], [, b]) => a.name.localeCompare(b.name));
    const choose = (id, cx) => {
      this.backupOpen = false;
      const scope = this.scope;
      this.changeProfileSelection(next => {
        if (id) {
          const profile = selectedRoleProfile({ roleProfiles: next.roleProfiles, everywhere: { roleProfile: id } }, null);
          if (!(profile.roles.worker ?? profile.roles.coordinator)?.profile) throw Error("Set a registered Worker account in this Agent Profile.");
        }
        this.target(next, scope).backup = id ? { roleProfile: id, arm: randomUUID() } : {};
      }, cx);
    };
    const about = "An Agent Profile supplies the Worker account and model for one takeover.";
    return v_flex().w_full()
      .child(this.row(t, BACKUP.title, problem ? v_flex().gap(2)
        .child(div().text_size(TEXT.label).text_color(t.dim).child(about))
        .child(div().text_size(TEXT.label).text_color(t.dim).child(problem)) : about,
        button("backup-picker", `${label} ⌄`, { disabled: this.roleScopeBusy || this.profileSelectionBusy, onClick: (_e, cx) => {
          this.backupOpen = !this.backupOpen; this.refreshBackupStatus(cx); cx.notify();
        } }),
        this.scoped("backup", null)))
      .when(Boolean(this.backupOpen), el => el.child(div().relative().mb(6).rounded(RADIUS.card).border_1().border_color(t.input)
        .child(v_flex().id("backup-options").max_h(260).overflow_y_scroll().p(5).pr(10).gap(3)
          .child(menuRow("backup-off", "Off", { check: !selected, onClick: (_e, cx) => choose(null, cx) }))
          .children(profiles.map(([id, profile]) => {
            const role = profile.roles?.worker ?? profile.roles?.coordinator;
            return menuRow(`backup-profile-${id}`, profile.name, { check: !!selected && id === pick.roleProfile,
              hint: role?.profile ? role.model || null : "Set a Worker account", disabled: this.roleScopeBusy || !role?.profile,
              onClick: (_e, cx) => choose(id, cx) });
          })))
        .child(Scrollbar.vertical("backup-options").absolute().inset_0())));
  }

  tasks(t) {
    const k = shepherdrFor(this.cfg, this.scope).tasks;
    const step = (field, d, lo, hi) => (_e, cx) => this.set("tasks", field, Math.max(lo, Math.min(hi, (k[field] ?? 0) + d)), cx);
    const rounds = Math.max(0, parseInt(k.review_rounds, 10) || 0);
    // Archive Done after, in days ("off" and 0: never).
    const days = Math.max(0, parseInt(k.archive_after, 10) || 0);
    const autoOn = shepherdrFor(this.cfg, this.scope).automations.enabled !== false;
    const base = baseRow(this, t);
    const branch = branchRow(this, t);
    return v_flex()
      .child(this.title(t, page("tasks")))
      .child(this.row(t, rowTitle("tasks.merge"), ABOUT["tasks.merge"],
        segmented("merge", MERGE, k.merge, (v, _e, cx) => this.set("tasks", "merge", v, cx)), this.scoped("tasks", "merge")))
      .child(this.row(t, rowTitle("tasks.review_rounds"), ABOUT["tasks.review_rounds"],
        segmented("rounds", withValue(ROUNDS, rounds, roundsWord), rounds, (v, _e, cx) => this.set("tasks", "review_rounds", v, cx)),
        this.scoped("tasks", "review_rounds")))
      .when(rounds > 0, (el) => el.child(this.row(t, rowTitle("tasks.must_fix"), ABOUT["tasks.must_fix"],
        segmented("mustfix", MUST_FIX, k.must_fix, (v, _e, cx) => this.set("tasks", "must_fix", v, cx)), this.scoped("tasks", "must_fix"))))
      .child(this.row(t, rowTitle("tasks.plan_review_rounds"), ABOUT["tasks.plan_review_rounds"],
        segmented("worker-plan-review", ROUNDS, k.plan_review_rounds, (v, _e, cx) => this.set("tasks", "plan_review_rounds", v, cx)),
        this.scoped("tasks", "plan_review_rounds")))
      // As Shepherdr's task agents: one artifact of real proof the Accept card links to. Only a
      // line in each brief's Settings block (herdr-task's Proof line); a task may turn it off.
      .child(this.row(t, rowTitle("tasks.proof"), ABOUT["tasks.proof"],
        toggleSwitch("proof", k.proof !== false, (next, _e, cx) => this.set("tasks", "proof", next, cx)), this.scoped("tasks", "proof")))
      .child(this.row(t, rowTitle("tasks.max_running"), ABOUT["tasks.max_running"],
        this.stepper(t, "running", k.max_running, step("max_running", -1, 1, 10), step("max_running", 1, 1, 10)),
        this.scoped("tasks", "max_running")))
      // Done tasks archive themselves after this many days (herdr-task's tick): out of every list
      // and count, still kept. 0 is Off.
      .child(this.row(t, rowTitle("tasks.archive_after"), ABOUT["tasks.archive_after"],
        segmented("archive", withValue(ARCHIVE, days, daysWord), days, (v, _e, cx) => this.set("tasks", "archive_after", v, cx)),
        this.scoped("tasks", "archive_after")))
      // Per repo (a space's scope is its repo): off, its tasks work in the folder itself, as in a
      // folder without git, and the Assistant queues tasks that touch the same files.
      .child(this.row(t, rowTitle("tasks.worktrees"), ABOUT["tasks.worktrees"],
        toggleSwitch("worktrees", k.worktrees !== false, (next, _e, cx) => this.set("tasks", "worktrees", next, cx)),
        this.scoped("tasks", "worktrees")))
      .when(Boolean(base), (el) => el.child(base))
      .when(Boolean(branch), (el) => el.child(branch))
      .child(this.row(t, rowTitle("automations.enabled"), ABOUT["automations.enabled"],
        toggleSwitch("auto", autoOn, (next, _e, cx) => this.set("automations", "enabled", next, cx)),
        this.scoped("automations", "enabled")))
      .children(NOTES.map((n) => this.noteRow(t, n)));
  }

  planner(t) {
    const { planning } = shepherdrFor(this.cfg, this.scope);
    const rows = plannerRows(planning).map(([section, field, label, choices]) => {
      const id = `${section}-${field}`;
      const value = planning[field];
      const pick = (next, _e, cx) => this.set(section, field, next, cx);
      const control = field === "require_plan"
        ? div().id(id).size(18).flex_none().flex().items_center().justify_center().border_1().rounded(4)
          .border_color(value ? t.accent : t.input).bg(value ? t.accent : t.background)
          .text_size(TEXT.label).text_color(t.accent_foreground).cursor_pointer()
          .on_click((e, cx) => { cx.stop_propagation(); pick(!value, e, cx); })
          .child(value ? "✓" : "")
        : choices === ONOFF ? toggleSwitch(id, value, pick) : segmented(id, choices, value, pick);
      return this.row(t, label, ABOUT[`${section}.${field}`], control, this.scoped(section, field));
    });
    return v_flex().child(this.title(t, page("planner"))).children(rows);
  }

  // A note: its title and what it's for, then the text box under them, as wide as the page.
  noteRow(t, n) {
    const note = this.notes[n.id];
    const sc = this.scoped("tasks", `${n.id}_notes`, (cx) => this.resetNote(n.id, cx));
    const saved = Date.now() - note.savedAt < 2000;
    const box = div().relative().w_full()
      .child(Textarea.new(note.box).w_full().px(10).py(8).rounded(RADIUS.control).border(1)
        .border_color(this.noteFocus === n.id ? t.accent : t.input).bg(t.background)
        .text_size(TEXT.body).line_height("19px").text_color(t.foreground))
      .when(!note.box.value(), (el) => el.child(div().absolute().top(9).left(11).right(11)
        .text_size(TEXT.body).line_height("19px").text_color(t.dim).child(n.example)));
    return this.row(t, n.title, n.about, saved ? div().text_size(TEXT.label).text_color(t.dim).child(SAVED) : null, sc, box);
  }

  // The level switch, at the top of a page a space can set its own of: "Applies to" and a picker
  // (Everywhere, then every space by machine), and under it what that level means (a space's
  // machine and folder). A page that is one for every space says so instead.
  levelBar(t) {
    if (!SECTIONS.find((s) => s.id === this.section)?.space) {
      return div().pb(14).text_size(TEXT.label).line_height("17px").text_color(t.dim).child(LEVEL.global);
    }
    const sp = this.scope ? spaceById(this.scope) : null;
    const where = machineLabel(machineOfSpace(this.scope ?? ""));
    const folder = sp ? tilde(this.folders[this.scope] ?? sp.folder) : "";
    const picker = h_flex().id("level-pick").h(H.lg).max_w(280).pl(10).pr(8).gap(8).items_center().rounded(RADIUS.control)
      .border_1().border_color(this.levelOpen ? t.accent : t.input).bg(t.background).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.levelOpen = !this.levelOpen;
        if (this.levelOpen) { this.levelFind.set_value(""); if (this.levelSpaces().length > 8) this.levelFind.focus(); }
        cx.notify();
      })
      .child(svg(I(this.scope ? "hash" : "globe")).size(14).flex_none().text_color(this.scope ? t.accent : t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.body).font_medium().text_color(t.foreground).child(this.scopeName()))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none().text_color(t.dim));
    return v_flex().relative().w_full().mb(18).px(12).py(10).gap(6).rounded(RADIUS.card).bg(t.raised)
      .child(h_flex().gap(10).items_center()
        .child(div().flex_none().text_size(TEXT.label).text_color(t.muted).child(LEVEL.label))
        .child(picker))
      .child(div().text_size(TEXT.label).line_height("17px").text_color(t.dim)
        .child(this.scope ? LEVEL.space(where) : LEVEL.everywhere))
      .when(Boolean(folder), (el) => el.child(div().truncate().font_family("JetBrains Mono").text_size(TEXT.id).text_color(t.dim).child(folder)));
  }

  // Every space the picker offers, by machine (this computer's first): [{ id, name, machine }].
  levelSpaces() {
    return spaces().map((s) => ({ id: s.id, name: this.scopeName(s.id), machine: machineOfSpace(s.id) }))
      .sort((a, b) => (a.machine === LOCAL_MACHINE ? -1 : b.machine === LOCAL_MACHINE ? 1 : a.machine.localeCompare(b.machine)));
  }

  // The level switch's menu: Everywhere, then the spaces under their machine's name (a Find box
  // over them once there are many); each says how many settings it sets its own of.
  levelMenu(t) {
    const all = this.levelSpaces();
    const q = this.levelFind.value().trim().toLowerCase();
    const shown = q ? all.filter((s) => s.name.toLowerCase().includes(q)) : all;
    const own = (id) => {
      const l = this.cfg.spaces?.[id] ?? {};
      return ROLES.filter(({ id }) => l[id] != null).length
        + ["tasks", "planning", "automations", "backup", "autopilot", "agents"].reduce((n, k) => n + Object.keys(l[k] ?? {}).length, 0);
    };
    const pick = (id) => (_e, cx) => this.pickScope(id, cx);
    const machinesHere = [...new Set(shown.map((s) => s.machine))];
    return v_flex().id("level-menu").absolute().top(46).left(12).w(300).max_h(340).overflow_y_scroll().p(5).gap(1)
      .rounded(RADIUS.card).bg(t.popover).border_1().border_color(t.border).shadow_md()
      .on_click((_e, cx) => cx.stop_propagation())
      .when(all.length > 8, (el) => el.child(div().mb(4).h(H.lg).px(9).flex().items_center().rounded(RADIUS.control)
        .border_1().border_color(t.input).bg(t.background)
        .child(Input.new(this.levelFind).w_full().text_size(TEXT.body).text_color(t.foreground))))
      .child(menuRow("level-all", EVERYWHERE, { icon: I("globe"), check: !this.scope, onClick: pick(null) }))
      .children(machinesHere.flatMap((m) => [
        div().px(8).pt(8).pb(3).text_size(TEXT.id).font_medium().text_color(t.dim).child(machineLabel(m)),
        ...shown.filter((s) => s.machine === m).map((s) => {
          const n = own(s.id);
          return menuRow(`level-${s.id}`, s.name, { icon: I("hash"), hint: n ? `${n} own` : null, check: this.scope === s.id, onClick: pick(s.id) });
        }),
      ]))
      .when(!shown.length, (el) => el.child(div().px(8).py(8).text_size(TEXT.label).text_color(t.dim).child(LEVEL.none)));
  }

  // One copy of Herdr's live lists for the whole render (live.js): past ~50 ms Herdr stops it.
  render(cx) {
    return inRender(() => this.draw(cx));
  }

  drawAgentsManager(t,cx,navRow) {
    const profiles=this.managerPage==='profiles';
    const busy=!!(this.registryBusy||this.roleProfileBusy);
    const modal=!!(this.registryEdit||this.roleProfileEdit);
    const switchPage=(page,cx)=>{
      if(busy||modal||page===this.managerPage)return;
      this.managerPage=page;
      this.refreshRoleChoices(cx,true);
    };
    return div().id('agents-manager').relative().size_full().rounded(12).bg(t.popover).border_1().border_color(t.border).track_focus(this.handle)
      .on_key_down((e,cx)=>{
        if(e.key!=='escape')return;
        cx.stop_propagation();
        if(busy)return;
        if(this.registryEdit){this.registryEdit=null;this.registryError=null;cx.notify();}
        else if(modal){this.roleProfileEdit=null;this.roleProfileError=null;cx.notify();}
        else this.close();
      })
      .child(h_flex().size_full()
        .child(v_flex().flex_none().w(175).h_full().p(10).gap(2).border_r(1).border_color(t.border)
          .child(div().px(10).pt(6).pb(12).text_size(TEXT.title).font_semibold().text_color(t.foreground).child('Agents'))
          .child(navRow('registry-agents','Agents',I('bot'),!profiles,(_e,cx)=>switchPage('agents',cx)))
          .child(navRow('registry-profiles','Profiles',I('list-checks'),profiles,(_e,cx)=>switchPage('profiles',cx))))
        .child(v_flex().flex_1().min_w(0).h_full().p(18).gap(8)
          .child(h_flex().items_center().child(div().flex_1().font_semibold().text_size(19).child(profiles?'Agent Profiles':'Registered Agents'))
            .child(button('agents-close','Close',{disabled:busy,onClick:()=>this.close()})))
          .child(h_flex().gap(5).flex_wrap().children([{name:null},...machines().filter(m=>m.name&&!m.temporary)].map(m=>
            button('agents-owner-'+(m.name??'local'),m.name??'This computer',{kind:this.registryMachine===m.name?'primary':'secondary',disabled:busy||modal,onClick:(_e,cx)=>{
              this.registryMachine=m.name;this.registryError=null;this.refreshRoleChoices(cx,true);
            }}))))
          .child(div().id('agents-scroll').flex_1().min_h(0).overflow_y_scrollbar()
            .child(profiles?(this.profileStoreReady?roleProfileSection(this,t,cx):div().child('Loading profiles…')):agentRegistrySection(this,t,cx)))))
      .child(profiles?roleProfileDialog(this,t,cx):div())
      .child(agentRegistryDialog(this,t,cx));
  }

  draw(cx) {
    const t = theme();
    const navRow = (id, title, icon, on, onClick) => h_flex().id(`sh-s-${id}`).h(30).gap(10).px(10).flex_none()
      .items_center().rounded(RADIUS.card).bg(on ? t.raised : "#00000000")
      .when(!on, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)))
      .on_click(onClick)
      .child(svg(icon).size(15).text_color(on ? t.accent : t.dim))
      .child(div().flex_1().text_size(TEXT.body).text_color(on ? t.foreground : t.muted).child(title));
    if(this.registryOnly)return this.drawAgentsManager(t,cx,navRow);
    const nav = v_flex().flex_none().w(190).h_full().p(10).gap(2).border_r(1).border_color(t.border)
      .child(div().px(10).pt(6).pb(12).text_size(TEXT.title).font_semibold().text_color(t.foreground)
        .child(this.scope ? SPACE_TITLE : TITLE))
      .children(SECTIONS.filter((s) => this.shows(s.id)).map((s) => navRow(s.id, s.title, I(s.icon), s.id === this.section, (_e, cx) => {
        if (s.id !== this.section) {
          if (s.id === "telegram") openTelegram(this, cx);
          else if (this.section === "telegram") closeTelegram(this);
        }
        this.section = s.id;
        note("view", { view: "settings", section: s.id });
        this.listOpen = null;
        this.levelOpen = false;
        this.handle.focus();
        cx.notify();
      })));
    const sectionBody = this.section === "agents" ? this.agents(t, cx)
      : this.section === "tasks" ? this.tasks(t)
      : this.section === "planner" ? this.planner(t)
      : this.section === "storage" ? storageSection(this, t, page("storage"))
      : this.section === "tooling" ? toolingSection(this, t)
      : this.section === "secrets" ? secretsSection(this, t)
      : this.section === "window" ? layoutSection(this, t)
      : this.section === "web" ? webSection(this, t)
      : this.section === "telegram" ? telegramSection(this, t)
      : this.section === "notify" ? this.notify(t)
      : this.section === "autopilot" ? autopilotSection(this, t, cx)
      : machinesSection(this, t, cx);
    const body=v_flex().w_full().child(projectFolderEditor(this,t)).child(sectionBody);
    const card = h_flex().id("shepherdr-settings").track_focus(this.handle).w_full().h_full().max_h(900).min_h(0).items_start()
      .rounded(12).border_1().border_color(t.border).bg(t.popover).shadow_lg().overflow_hidden()
      // A click inside stays inside: only one beside the window closes it.
      .on_click((_e, cx) => { cx.stop_propagation(); if (this.levelOpen) { this.levelOpen = false; cx.notify(); } })
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.levelOpen) { this.levelOpen = false; cx.stop_propagation(); cx.notify(); }
        else if (this.sec?.open) { this.sec.open = false; cx.stop_propagation(); cx.notify(); }
        else this.close();
      })
      .child(nav)
      .child(div().relative().flex_1().min_w(0).h_full()
        .child(div().id("sh-body").size_full().overflow_y_scroll()
          .child(div().px(28).py(22)
            .child(over(this.levelBar(t), [body], this.levelOpen && SECTIONS.find((sc) => sc.id === this.section)?.space ? this.levelMenu(t) : null))))
        .child(Scrollbar.vertical("sh-body").absolute().inset_0()));
    return div().id("sh-root").size_full().flex().items_center().justify_center().on_click(() => this.close()).child(card);
  }
}
