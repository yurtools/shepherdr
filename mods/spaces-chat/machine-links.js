// Native sidebar only. A reconnect is a local interactive hc login, not a
// remove/add, SSH probe, update, or retry loop. The core owns authentication.
import { RefreshLane } from "./core/pane-refresh.js";
import { observeCore } from "./core/core-observation.js";
import { boundedTerminalName } from "./core/terminal-name.js";

const LOGIN_LABEL = "shepherdr.machine-login";
const LINK_LABEL = "shepherdr.machine-link";
const linkKey = m => JSON.stringify([m.id ?? null, m.name]);
// Core names are unique among live terminals (32 chars, lower-case ASCII).
// Including the link identity guards against duplicate starts even after a mod
// reload. The full identity is also checked in labels before attaching.
function terminalName(m) {
  let hash = 2166136261;
  for (const c of linkKey(m)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return boundedTerminalName(`machine-login-${(hash >>> 0).toString(16)}`);
}

export function connectionStatus(machine, state, active, busy, feedback) {
  if (state === "connected" || state === null) return null;
  if (!machine) return { label: "Offline", reason: "This machine is not in the current core link list." };
  if (busy) return { label: "Checking…", reason: "Checking the existing link and login terminal.", action: "wait" };
  if (active) return { label: "Login pending", reason: "Continue in the login terminal. Ctrl+C cancels the attempt.", action: "continue", feedback };
  if (state === "connecting") return { label: "Connecting…", reason: "The core is connecting. Wait for it to finish." };
  if (state === "needs_login") return {
    label: "Needs login", reason: "The link needs SSH login again.", action: "login", feedback,
  };
  // Do not echo raw core diagnostics (they may contain host names or SSH output).
  if (state === "unreachable" && /^a different core answers there \(/.test(machine.why ?? "")) return {
    label: "Core changed", reason: "A different core answered. Review the link; it has not been replaced.", action: "refresh", feedback,
  };
  if (state === "incompatible") return { label: "Incompatible core", reason: "The core reports an incompatible link. Check the core versions.", action: "refresh", feedback };
  return { label: "Disconnected", reason: "The core is not connected. Check the machine and its connection; refresh checks status only.", action: "refresh", feedback };
}

export class MachineLinks {
  constructor(hc, showTerminal) {
    this.hc = hc;
    this.showTerminal = showTerminal;
    this.lane = new RefreshLane("local machine links");
    this.machines = [];
    this.read = false;
    this.active = new Map();
    this.busy = new Set();
    this.feedback = new Map();
  }

  status(machine, state) {
    const key = machine && linkKey(machine);
    return connectionStatus(machine, state, this.active.has(key), this.busy.has(key), this.feedback.get(key));
  }

  get pending() { return this.active.size > 0 || this.busy.size > 0; }

  async list(args, field, current = () => false) {
    const r = await observeCore(this.hc,args,current);
    if (r.code !== 0) throw Error("Core list unavailable");
    const rows = JSON.parse(r.stdout)?.[field];
    if (!Array.isArray(rows)) throw Error("Invalid core list");
    return rows;
  }

  // Keep the whole registry + login-terminal observation atomic. No login,
  // reconnect or launch here; those remain exclusively in act().
  refresh(changed = () => {}, manual = false) {
    const lane = this.lane, flight = this.reading;
    const task = lane.request(async ticket => {
      try {
        const machines = (await this.list(["machine", "ls", "--json"], "machines",()=>lane.current(ticket))).filter(m => !m?.temporary);
        if (machines.some(m => !m || typeof m.name !== "string" || !m.name ||
            typeof m.state !== "string" || m.id != null && typeof m.id !== "string" ||
            m.why != null && typeof m.why !== "string") ||
            new Set(machines.map(m => m.name)).size !== machines.length)
          throw Error("Invalid machine registry");
        const terms = await this.list(["ls", "--label", `${LOGIN_LABEL}=1`, "--json"], "terminals",()=>lane.current(ticket));
        if (terms.some(t => !t || typeof t.state !== "string" || typeof t.address !== "string" ||
            t.state === "live" && (typeof t.name !== "string" || !t.labels || typeof t.labels !== "object" || Array.isArray(t.labels))) ||
            new Set(terms.map(t => t.address)).size !== terms.length)
          throw Error("Invalid login terminal list");
        if (!lane.current(ticket)) return { ok: false, error: "Machine observation replaced." };
        const data = {
          machines: machines.map(({id,name,state,why}) => ({id,name,state,...(why == null ? {} : {why})})),
          terms: terms.map(({address,state,name,labels}) => ({address,state,name,labels:{
            [LOGIN_LABEL]:labels?.[LOGIN_LABEL], [LINK_LABEL]:labels?.[LINK_LABEL]
          }}))
        };
        return { ok: true, data, contentKey: JSON.stringify(data) };
      } catch { return { ok: false, error: "Could not read machine links and login status." }; }
    }, delta => {
      if (delta.content) this.applySnapshot(lane.good.data);
      if (delta.content || delta.status) changed();
    }, { manual });
    if (flight) return flight;
    this.reading = task.then(() => {
      if (lane.disposed || lane.phase !== "ready") return false;
      // An action may have added an active login since the last successful
      // equal observation. Reconcile that transient state without redrawing a
      // healthy equal list.
      if (this.auxKey !== this.auxState() && this.applySnapshot(lane.good.data)) changed();
      return true;
    }).finally(() => { this.reading = null; });
    return this.reading;
  }

  auxState() { return JSON.stringify([[...this.active], [...this.feedback]]); }

  applySnapshot({ machines, terms }) {
    const before = JSON.stringify([this.machines, [...this.active], [...this.feedback], this.read]);
    this.machines = machines;
    this.read = true;
    const next = new Map();
    for (const m of machines) {
      const key = linkKey(m);
      if (m.state === "connected") { this.feedback.delete(key); continue; }
      // Only our own locally launched PTY, never a remote or unrelated terminal.
      const term = terms.find(t => t.state === "live" && typeof t.address === "string" && !t.address.includes("/")
        && t.name === terminalName(m) && t.labels?.[LOGIN_LABEL] === "1" && t.labels?.[LINK_LABEL] === key);
      if (term) { next.set(key, term.address); this.feedback.delete(key); }
      else if (this.active.has(key)) this.feedback.set(key, "Login ended without reconnecting. Try again if login is still needed.");
    }
    this.active = next;
    const known = new Set(machines.map(linkKey));
    for (const key of this.feedback.keys()) if (!known.has(key)) this.feedback.delete(key);
    this.auxKey = this.auxState();
    return before !== JSON.stringify([this.machines, [...this.active], [...this.feedback], this.read]);
  }

  close() { this.lane.dispose(); }

  // An intent is captured from the row so Refresh never starts a login, and
  // Continue never silently starts a replacement if the old terminal ended.
  async act(machine, intent, changed = () => {}) {
    const key = linkKey(machine);
    if (this.busy.has(key)) return;
    this.busy.add(key);
    this.feedback.delete(key);
    changed();
    try {
      if (!await this.refresh(changed, intent === "refresh")) {
        this.feedback.set(key, "Could not check the link. Try again.");
        return;
      }
      const current = this.machines.find(m => linkKey(m) === key);
      if (!current || current.state === "connected" || intent === "refresh") return;
      let address = this.active.get(key);
      if (!address && intent === "login" && current.state === "needs_login") {
        try {
          // No shell interpolation, no --on, no --keep: use a local PTY with
          // the real CLI's prompts and natural process lifetime.
          const r = await this.hc(["run", "--bg", "--json", "--no-parent", "--name", terminalName(current),
            "--label", `${LOGIN_LABEL}=1`, "--label", `${LINK_LABEL}=${key}`, "--", "hc", "machine", "login", "--", current.name]);
          const candidate = r.code === 0 ? JSON.parse(r.stdout)?.address : null;
          if (typeof candidate === "string" && !candidate.includes("/")) address = candidate;
        } catch {}
        // Another click/view may have started it, or the launch response may
        // have been lost. Adopt only the exact labelled local terminal.
        if (!address) {
          if (await this.refresh(changed)) address = this.active.get(key);
        }
        if (!address) {
          this.feedback.set(key, "Could not open a login terminal. Retry, or run hc machine login in a local terminal.");
          return;
        }
        this.active.set(key, address);
      }
      if (address) this.showTerminal(address, current.name);
    } catch {
      this.feedback.set(key, "Could not show the login terminal. Continue or try again.");
    } finally {
      this.busy.delete(key);
      changed();
    }
  }
}
