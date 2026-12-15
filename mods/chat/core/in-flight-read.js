// Ephemeral sharing of identical observational work. Completed values are
// never cached; each caller keeps its own publication/lifetime check.
export class InFlightReads {
  constructor(limit = 16) { this.limit = limit; this.flights = new Map(); this.closed = false; }
  async read(key, work, { current = () => true } = {}) {
    if (this.closed || !current()) return null;
    let flight = this.flights.get(key);
    if (!flight) {
      // An oversized key set does not accumulate retained promises. The
      // uncommon extra scope simply performs its original independent read.
      flight = Promise.resolve().then(work);
      if (this.flights.size < this.limit) {
        this.flights.set(key, flight);
        const clear = () => { if (this.flights.get(key) === flight) this.flights.delete(key); };
        flight.then(clear, clear);
      }
    }
    const result = await flight;
    return !this.closed && current() ? result : null;
  }
  dispose() { this.closed = true; this.flights.clear(); }
}
