// One background inspection at a time, independently of transcript following.
// A newer request replaces the trailing work; an obsolete generation may
// finish its IO but cannot publish into the current conversation.
export class BackgroundObservation {
  constructor() { this.key = null; this.generation = 0; this.pending = null; this.flight = null; this.closed = false; }
  invalidate() { this.generation++; this.key = null; this.pending = null; }
  dispose() { this.closed = true; this.invalidate(); }
  request(key, work) {
    if (this.closed) return Promise.resolve();
    if (key !== this.key) { this.key = key; this.generation++; }
    this.pending = { key, generation: this.generation, work };
    if (this.flight) return this.flight;
    // Defer starting until flight is assigned, including synchronous work.
    this.flight = Promise.resolve().then(async () => {
      while (!this.closed && this.pending) {
        const next = this.pending; this.pending = null;
        const current = () => !this.closed && this.key === next.key && this.generation === next.generation;
        await next.work(current);
      }
    }).finally(() => { this.flight = null; });
    return this.flight;
  }
}
