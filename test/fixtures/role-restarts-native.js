// Inert native materialization. Copy this beside restarts.js in a private
// scratch workspace-restarts mod. Never invokes the live owner helper.
import Restarts from './restarts.js';
export default class RestartFixture extends Restarts {
  init(_props, _cx) {
    this.owner = 'fixture-owner'; this.detail = null; this.busy = false; this.error = ''; this.closed = false;
    this.rows = [
      { operation: 'aaaaaaaaaaaa', phase: 'launching', title: 'Synthetic pending feature',
        message: 'The conversation is unverified. Inspect this attempt.', canRecover: false },
      { operation: 'bbbbbbbbbbbb', phase: 'stopped', title: 'Synthetic stopped feature',
        message: 'The previous process is verified stopped.', canRecover: true },
    ];
  }
  go() { throw Error('Inert fixture cannot contact the owner.'); }
}
