// Eager native materialization only (herdr-app check --print-spec). Copy the
// Chat mod to scratch as chat.js, use this as main.js. No live Chat.init(),
// terminal, log, request, pointer event or second visible window.
import { View, div } from 'gpui-kit';
import { v_flex } from 'gpui-base';
import Chat from './chat.js';
import { Conversation } from './core/chat-log.js';

const palettes = {
  dark: { accent: '#f59e0b', background: '#18181b', foreground: '#f4f4f5', muted: '#d4d4d8',
    dim: '#a1a1aa', raised: '#27272a', surface: '#202024', border: '#3f3f46', hover: '#3f3f46', blocked: '#fb7185' },
  light: { accent: '#b45309', background: '#ffffff', foreground: '#18181b', muted: '#52525b',
    dim: '#71717a', raised: '#f4f4f5', surface: '#fafafa', border: '#d4d4d8', hover: '#e4e4e7', blocked: '#be123c' },
};

export default class Fixture extends View {
  init() {
    const conv = new Conversation('codex');
    conv.codex({ timestamp: '2026-11-21T10:25:00Z', type: 'response_item', payload: {
      type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'All sample checks passed.' }],
    } }, 100);
    const h = this.host = Object.create(Chat.prototype);
    Object.assign(h, { conv, kind: 'codex', start: 0, width: 640, column: () => 604, findQuery: () => '',
      status: () => 'idle', opened: new Set(), unfolded: new Set(), pending: [], replied: [], askEnds: [],
      *resolveArtsPlan() { return new Map(); }, *newsPlan() { return { inline: new Map(), extra: [] }; },
      loadAskEnds() {}, workerTasks: () => new Map(), *timelinePlan() { return []; },
      mentionsIn: text => text, pills: () => [{ emoji: '✅', you: true }], hoverBand: 'a100' });
    const plan = h.rowPlan();
    let step; do { step = plan.next(); } while (!step.done);
    this.rows = step.value.filter(r => r.blk === 'a100');
    if (this.rows.length !== 2 || this.rows[1].kind !== 'band') throw Error('Expected one bubble and its logical band');
  }
  render() {
    // The list can temporarily reserve more than the intrinsic short reply.
    // Match the virtual-list wrapper, but eagerly materialize the two rows.
    return v_flex().gap(12).children(Object.entries(palettes).map(([name, t]) =>
      div().id(`footer-${name}`).w(640).bg(t.background).text_color(t.foreground)
        .child(v_flex().child(name).children(this.rows.map(r =>
          div().relative().w_full().h(r.kind === 'band' ? r.h : 54)
            .when(!r.bar || r.kind === 'band', el => el.overflow_hidden())
            .child(this.host.row(r, t, `fixture-${name}-`)))))));
  }
}
