// Read-only refresh transaction. A lane owns one exact source, not a pane's
// selection, editing state or permission to mutate anything. See docs/pane-refresh.md.
export class RefreshLane {
  constructor(scope, { now = Date.now } = {}) {
    this.scope = scope;
    this.now = now;
    this.epoch = 0;
    this.contentRevision = 0;
    this.authorityRevision = 0;
    this.good = null;
    this.checkedAt = null;
    this.error = null;
    this.manual = false;
    this.flight = null;
    this.dirty = false;
    this.disposed = false;
  }

  get phase() {
    if (this.error) return this.good ? "stale" : "error";
    if (!this.good) return "pending";
    return this.manual ? "refreshing" : "ready";
  }

  get status() {
    return { phase: this.phase, error: this.error, manual: this.manual, hasGood: !!this.good };
  }

  // Revisions, not checkedAt, drive the UI. Authority-only changes may revoke
  // a retained handler without rebuilding presentation. onChange is synchronous.
  change(onChange, update) {
    const before = JSON.stringify(this.status);
    const content = this.contentRevision, authority = this.authorityRevision;
    update();
    const delta = { content: content !== this.contentRevision, status: before !== JSON.stringify(this.status),
      authority: authority !== this.authorityRevision };
    if (delta.content || delta.status || delta.authority) onChange(delta);
  }

  current(ticket) {
    return !this.disposed && this.flight === ticket && ticket.valid;
  }

  // Only the CURRENT reader may establish a newly observed exact identity.
  // Never retain another identity's good data, even if the next read fails.
  rebase(ticket, scope, onChange) {
    if (!this.current(ticket)) return false;
    if (this.scope !== scope) this.change(onChange, () => {
      this.scope = scope;
      this.epoch++;
      this.authorityRevision++;
      if (this.good) this.contentRevision++;
      this.good = null;
      this.checkedAt = null;
      this.error = null;
    });
    return true;
  }

  // An external observation (e.g. a disconnected link) invalidates the
  // current attempt. Its result must not repair a newer failure.
  unavailable(error, onChange) {
    if (this.disposed) return;
    this.change(onChange, () => {
      if (this.flight) this.flight.valid = false;
      this.dirty = false;
      this.manual = false;
      this.fail(error);
    });
  }

  fail(error) {
    if (!this.error) this.authorityRevision++;
    this.error = String(error || "Read failed");
  }

  // read(ticket) returns { ok:true, data, contentKey, authorityKey? } only
  // after validation, or { ok:false, error, partial? }. Throws are failures.
  // Keys are exact equality values chosen by the caller, not freshness clocks.
  // An overlapping request latches ONE trailing read; manual intent sticks.
  async request(read, onChange, { manual = false } = {}) {
    if (this.disposed) return;
    if (this.flight) {
      this.change(onChange, () => {
        this.dirty = true;
        this.manual ||= manual;
      });
      return;
    }
    const ticket = { valid: true };
    this.flight = ticket;
    let active = ticket;
    try {
      this.change(onChange, () => { this.manual = manual; });
      for (;;) {
        let result;
        try { result = await read(active); }
        catch (e) { result = { ok: false, error: e?.message ?? String(e) }; }
        if (this.disposed) return;
        this.change(onChange, () => {
          if (this.current(active)) {
            if (result?.ok !== true || result.partial || result.data === undefined || result.contentKey === undefined) {
              this.fail(result?.error || "Incomplete read");
            } else {
              const authorityKey = result.authorityKey ?? result.contentKey;
              const content = !this.good || this.good.contentKey !== result.contentKey;
              const authority = !this.good || this.good.authorityKey !== authorityKey;
              if (content) this.contentRevision++;
              if (authority || this.error) this.authorityRevision++;
              if (content || authority) this.good = { data: result.data, contentKey: result.contentKey, authorityKey };
              this.checkedAt = this.now();
              this.error = null;
            }
          }
          // No busy flicker between the leading and trailing read.
          if (!this.dirty) this.manual = false;
        });
        if (!this.dirty) return;
        this.dirty = false;
        active = this.flight = { valid: true };
      }
    } finally {
      // No late publication from a disposed lane.
      if (this.flight === active || this.disposed) {
        this.flight = null;
        this.dirty = false;
        this.manual = false;
      }
    }
  }

  // Captured by a rendered action only while verified. An equal recovery
  // after an error must NOT make an old action current again.
  authority() {
    return !this.disposed && this.phase === "ready" ? { lane: this, epoch: this.epoch, revision: this.authorityRevision } : null;
  }

  permits(token) {
    return !!token && !this.disposed && this.phase === "ready" && token.lane === this &&
      token.epoch === this.epoch && token.revision === this.authorityRevision;
  }

  dispose() {
    this.disposed = true;
    if (this.flight) this.flight.valid = false;
    this.dirty = false;
    this.manual = false;
    this.good = null;
    this.checkedAt = null;
    this.authorityRevision++;
  }
}
