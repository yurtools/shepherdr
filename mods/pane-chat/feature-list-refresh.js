// Observational owner list for the native Feature sidebar. The existing
// tabs-tasks watcher still owns lifecycle, capture and name reconciliation.
// This reader never calls those routes, including when Refresh is pressed.
import { appHome, shared, setShared, spaces } from "herdr";
import { randomUUID } from "crypto";
import { RefreshLane } from "./core/pane-refresh.js";
import { workspaceCall } from "./workspace-store.js";

const RECORDS = "workspace.features";
const STATUS = "workspace.features.refresh";
const REQUEST = "workspace.feature.listreq";
const text = value => typeof value === "string" && value.length > 0;
// Legacy rows already supported by featureActivity/openFeature may omit
// status (active) or a creation timestamp; do not synthesize fields or
// withhold the owner's existing startup/reconciliation path for them.
export function validFeatureList(out) {
  const rows = out?.features;
  return Array.isArray(rows) && rows.every(row => row && text(row.id) && text(row.space) &&
    text(row.name) && (row.status == null || row.status === "active" || row.status === "completed") &&
    (row.created == null || Number.isFinite(row.created) && row.created >= 0) &&
    (row.settings == null || typeof row.settings === "object" && !Array.isArray(row.settings)) &&
    (row.argv == null || Array.isArray(row.argv) && row.argv.every(a => typeof a === "string")) &&
    ["folder","session","home","terminal","tab","pane","creation","kind","view"].every(k => row[k] == null || typeof row[k] === "string")) && new Set(rows.map(row => row.id)).size === rows.length;
}

export class FeatureListReader {
  constructor() {
    this.lane = new RefreshLane(appHome());
    this.owner = randomUUID();
    this.publish();
  }
  publish() {
    const status = { ...this.lane.status, authority: this.owner + ":" + this.lane.authorityRevision };
    if (JSON.stringify(shared(STATUS)) !== JSON.stringify(status)) setShared(STATUS, status);
  }
  owns() { return shared(STATUS)?.authority?.startsWith(this.owner + ":") === true; }
  close() {
    const hasGood = !!this.lane.good, owns = this.owns();
    this.lane.dispose();
    if (owns) setShared(STATUS, { phase: hasGood ? "stale" : "error", hasGood, manual: false,
      error: "The Feature record reader is unavailable.", authority: this.owner + ":" + this.lane.authorityRevision });
  }
  read(manual = false) {
    if (this.lane.disposed || !this.owns()) return Promise.resolve(null);
    const lane = this.lane, flight = this.flight;
    const changed = delta => {
      if (!this.owns()) return;
      if (delta.content && JSON.stringify(shared(RECORDS)) !== JSON.stringify(lane.good?.data ?? []))
        setShared(RECORDS, lane.good?.data ?? []);
      if (delta.status || delta.authority) this.publish();
    };
    const task = lane.request(async ticket => {
      const scope = appHome();
      if (!lane.rebase(ticket, scope, changed)) return { ok: false, error: "Feature observation replaced." };
      let out;
      try { out = await workspaceCall("features"); }
      catch { /* validate below, including a scope change during a failed read */ }
      if (!lane.current(ticket) || !this.owns()) return { ok: false, error: "Feature observation replaced." };
      if (appHome() !== scope) {
        lane.rebase(ticket, appHome(), changed);
        return { ok: false, error: "The Feature store changed." };
      }
      if (!out) return { ok: false, error: "Could not read Feature owner records." };
      if (!validFeatureList(out)) return { ok: false, error: "Invalid Feature owner records." };
      return { ok: true, data: out.features, contentKey: JSON.stringify(out.features) };
    }, changed, { manual });
    if (flight) return flight; // request() has already latched one trailing read
    this.flight = task.then(() => !lane.disposed && this.owns() && lane.phase === "ready" ? lane.good?.data : null).finally(() => { this.flight = null; });
    return this.flight;
  }
}
export const featureListStatus = () => shared(STATUS) ?? { phase: "pending", manual: false, hasGood: false };
export const featureListRequest = () => shared(REQUEST);
export function requestFeatureList(manual = true) {
  setShared(REQUEST, { nonce: randomUUID(), at: Date.now(), manual });
}
export function selectedFeatureSpace(space) {
  return !!space && spaces().some(s => s.active && s.id === space.id && (s.machine ?? null) === (space.machine ?? null));
}
export function featureRowCurrent(row, authority) {
  const status = featureListStatus();
  return status.phase === "ready" && status.authority === authority && !!authority &&
    !row.creation && !row.misplaced && !row.space.includes("/") &&
    selectedFeatureSpace({ id: row.space }) &&
    (shared(RECORDS) ?? []).some(r => JSON.stringify(r) === JSON.stringify(row));
}
// Read the canonical record at dispatch, never trust a retained builder's
// status toggle or a same-ID replacement. Existing lifecycle actions remain
// in their original owner and keep their own checks.
export async function verifyFeatureRow(row, authority) {
  const verify = () => {
    if (!featureRowCurrent(row, authority))
      throw new Error("The Feature list changed. Refresh and try again.");
  };
  verify();
  const current = await workspaceCall("feature-get", { id: row.id, space: row.space });
  verify();
  if (JSON.stringify(current) !== JSON.stringify(row))
    throw new Error("The Feature record changed. Refresh and try again.");
  return current;
}
