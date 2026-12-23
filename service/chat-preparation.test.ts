import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as fences from '../core/chat-fences.js';
import * as flow from '../core/chat-flowchart.js';
import * as view from '../core/chat-view.js';
import * as find from '../core/chat-find.js';
import * as markdown from '../core/chat-find-markdown.js';
import * as preparation from '../core/chat-preparation.js';
import * as geometry from '../core/chat-layout.js';
import { dayLabel, dayOf } from '../mods/chat/days.js';
import { Conversation, pilotLine, records, verifiedRecords, recordedSample, recordedCheck } from '../core/chat-log.js';
import { requestHash } from '../core/asks.js';
import { element } from './fake-gpui';
import * as permissionLayout from '../mods/chat/permission-layout.js';
import * as permissionInteraction from '../mods/chat/permission-interaction.js';
import * as nativeRequests from '../mods/chat/native-requests.js';
import * as taskTimeline from '../mods/chat/task-timeline.js';
import { publishedDocument, documentBadge, planningActionLabel } from '../core/accept.js';

const source = readFileSync(new URL('../mods/chat/main.js', import.meta.url), 'utf8');
function method(name: string) {
  const match = new RegExp(`^  (?:async |\\*)?${name}\\(`, 'm').exec(source);
  if (!match) return '';
  return source.slice(match.index, source.indexOf('\n  }', match.index) + 4);
}
const names = ['rows', 'rowPlan', 'putMessageContent', 'layoutMessageContent', 'spaced', 'spacedPlan', 'foldOf', 'key', 'guess', 'guessBare', 'projectFind', 'findData', 'findMatches', 'findRow', 'findOccurrence', 'syncFind', 'findStep', 'refreshFindLink',
  'newsLines', 'newsPlan', 'resolveArts', 'resolveArtsPlan', 'timelineCards', 'timelinePlan', 'askTimelineCard',
  'assistant', 'workerTasks', 'follow_bottom', 'measurer', 'queueMeasurement', 'scheduleMeasurements', 'flushMeasurements', 'refocus', 'pull', 'historyTaskInputs', 'patchTaskNews', 'historyVisible', 'historyIdentity', 'historyCurrent', 'historyEvent', 'historyContext', 'historyStamp', 'historyPlan', 'prepareHistory', 'scheduleHistory', 'clearHistory', 'presentationAbsent', 'render',
  'askScope','copiedAskScope','decisionsReady','askDecisionCurrent','humanQuestionKey','submitHumanQuestion','retryPreparation','permissionContextCurrent', 'permissionBindingCurrent', 'currentPermissionRow', 'permissionPaint', 'permissionAppearance', 'permissionPresentation', 'noteHistoryPress', 'historyRowClick', 'questionRowClick', 'historyKeyCurrent', 'notePress',
  'row', 'bar', 'barLayout', 'edges', 'hitBar', 'act'];
export function historyHost(items: any[], sharedRead: (key: string) => any = () => null, zoom = () => 1, native: Record<string, any> = {}) {
  const jobs: any[] = [], stats = { items: 0, keys: 0, guesses: 0, layouts: 0, lookups: 0, notifies: 0 };
  const dependencies: any = { viewTrace:()=>({mark(){},finish(){}}), ...fences, ...flow, ...view, ...geometry, ...preparation, ...find, ...markdown, ...permissionLayout, ...permissionInteraction, ...taskTimeline, ...nativeRequests,
    publishedDocument, documentBadge, planningActionLabel, terminals:()=>[], permissionInner: permissionLayout.innerOf, typed: view.literal,
    // Pending/reply rows belong to "now". Keep calendar arithmetic real and the fixture clock fixed.
    Date: class extends Date { static now() { return 1795132800000; } },
    dayLabel: (at: number) => `Day ${Math.floor(at / 86400000)}`, dayOf: (at: number) => Math.floor(at / 86400000) * 86400000, pilotLine, records, verifiedRecords, recordedSample, recordedCheck, requestHash,
    askAt: () => 1772946000000, openCard: () => null, assistant: () => false,
    linkCtl: (id: string, label: string, fn: any) => ({id,label,fn}),
    KEY_HOLDER: "keyboard.holder", dialogHolds: () => false, keysElsewhere: () => false, liveHolder: (x: any) => x,
    inRender: (fn: any) => fn(), home: () => '/test-home', cardsOf: () => [], shared: sharedRead, zoomOf: zoom, unzoom: (n: any) => n == null ? n : n / zoom(), strips: { sig: () => '' },
    div: () => element('div'), h_flex: () => element('h_flex'), v_flex: () => element('v_flex'), svg: (path: string) => element(path), addonOn: () => true, ...native };
  const C = new Function(...Object.keys(dependencies), `
    const PAGE=200,KEEP=2000,ACT=22,ACT_GAP=2,BAND_IN=4,ACT_ROW=26,GAP=16,QUIET_IN={top:5,bottom:6},FOLD=20,FOLD_TALL=28,LINE_H=21,PEEK_W=420;
    ${source.slice(source.indexOf('const ICONS ='), source.indexOf('// A task\'s id as shown'))}
    const norm=s=>String(s??'').replace(/\\s+/g,' ').trim(),taskRef=x=>x.ref;
    ${source.slice(source.indexOf('const wrapLines ='), source.indexOf('const ICONS ='))}
    ${source.slice(source.indexOf('function parts(text)'), source.indexOf('\nlet bound'))}
    return class {${names.map(method).join('\n')}}`)(...Object.values(dependencies));
  const v: any = new C();
  const cx: any = { timer: { after: (_ms: number, fn: any) => { const job = { fn, cancel() { job.fn = null; } }; jobs.push(job); return job; } }, notify() { stats.notifies++; } };
  Object.assign(v, { conv: { items }, start: 0, end: 1, kind: 'codex', addr: 'fixture', path: 'fixture', width: 1000,
    opened: new Set(), unfolded: new Set(), pending: [], replied: [], askEnds: [], asks: [], wasks: [], sasks: [],
    screenBusy: new Set(), screenErr: new Map(), accepting: new Set(), myReacts: new Map(),
    heights: new Map(), measuredAt: new Map(), rowRevisions: new Map(), results: new Map(), views: {},
    t: { cwd: '/repo' }, phase: 'ready', paneMeasured: true, status: () => 'blocked', column: () => 1000, findQuery: () => '', pickKey: () => 'pane',
    resolveArts() { stats.lookups++; return new Map(); }, newsLines() { stats.lookups++; return { inline: new Map(), extra: [] }; },
    *resolveArtsPlan() { stats.lookups++; return new Map(); }, *newsPlan() { stats.lookups++; return { inline: new Map(), extra: [] }; },
    loadAskEnds() {}, workerTasks: () => new Map(), timelineCards: () => [], *timelinePlan() { return []; }, brief: () => null, pills: () => [], mentioned: () => [],
    needViews() {}, needPeeks() {}, loadArts() {}, fitThumbs: () => ({ h: 100 }), areaKey: () => 'pane' });
  for (const [name, counter] of [['key', 'keys'], ['guess', 'guesses'], ['layoutMessageContent', 'layouts']] as const) {
    const fn = v[name]; v[name] = function (...args: any[]) { stats[counter]++; return fn.apply(this, args); };
  }
  function request() {
    // The old render's complete preparation path is intentionally exercised for
    // a failing-before run, rather than testing only a new helper in isolation.
    if (v.prepareHistory) return v.prepareHistory({}, cx);
    const rows = v.rows(), index = new Map(), keys = rows.map((r: any) => { index.set(r.id, r); return v.key(r); });
    return { rows, index, keys, sizes: rows.map((r: any) => v.guess(r)) };
  }
  function one() { const job = jobs.shift(); if (job?.fn) job.fn(cx); }
  function drain(limit = 100000) { while (jobs.length && limit-- > 0) one(); expect(jobs).toHaveLength(0); }
  return { v, cx, jobs, stats, request, one, drain };
}

const large = () => Array.from({ length: 1200 }, (_, i) => ({ kind: i % 3 ? 'agent' : 'user', id: `m${i}`,
  text: `Reply ${i}\n` + 'A complete line of history.\n'.repeat(i % 5 ? 8 : 70), at: 1772946000000 + i * 1000 }));

export function complexHistory() {
  const at = 1772946000000;
  const h = historyHost([
    { kind: 'user', id: 'user', text: 'Hello\nPROJECT-1', replyTo: 'An earlier reply', paths: ['/repo/user.png'], at },
    { kind: 'agent', id: 'media', text: '**Before:** ![chart](/repo/chart.png)\n\nA [clip](./demo.mp4).\n\n```js\nconst value = 1;\n```', at: at + 1000 },
    { kind: 'agent', id: 'long', text: 'A long answer with all its words.\n'.repeat(80), at: at + 2000 },
    { kind: 'news', id: 'news', ref: 'PROJECT-1', event: 'ready', text: 'Ready to read', at: at + 3000 },
    { kind: 'sent', id: 'sent', to: 'other', text: 'Sent words', at: at + 4000 },
    { kind: 'artifact', id: 'art', at: at + 5000 },
    { kind: 'tools', id: 'tools', steps: [{ id: 'call', line: 'Read a file', out: 10 }], at: at + 6000 },
    { kind: 'ask', id: 'question', text: 'Pick an answer', at: at + 7000 },
  ]);
  for (const name of ['resolveArts', 'resolveArtsPlan', 'newsLines', 'newsPlan', 'timelineCards', 'timelinePlan']) delete h.v[name];
  Object.assign(h.v, {
    assistant: () => 'space', cli: () => 'Codex', codexCard: () => null, afterNews: (_ref: string, time: number) => time,
    secretCards: { items: () => [] }, cards: { strips: () => [{ key: 'question', kind: 'title', text: 'Pick an answer' }] },
    asks: [{ id: 'question', words: { kind: 'questions' } }],
    arts: [{ id: 'published', title: 'A chart', version: 1, versions: [{ publisher: 'fixture', v: 1, at: at + 5000 }] }],
    spaceTasks: [{ ref: 'PROJECT-1', id: 1, title: 'A task', space: 'space', status: 'ready', started: at - 1000, ready_at: at + 3000 }],
    sender: () => 'Assistant', names: () => ({}), peekOf: () => ({ paths: ['/repo/preview.png'], text: 'A preview' }),
    mentioned: () => [{ id: 1, ref: 'PROJECT-1', title: 'A task' }], pills: () => [{ emoji: 'yes', you: true }],
    pending: [{ id: 'pending', text: 'A pending message', files: ['notes.txt'], waiting: true }], replied: [{ id: 'answer', text: 'A written answer' }],
    note: { id: 'notice', text: 'A notice' },
  });
  return h;
}

test('real media, artifact/news joins, cards, pending and action bands match the baseline golden snapshot', () => {
  const h = complexHistory(); h.request(); h.drain(); expect(h.v.error).toBeUndefined(); const plan = h.v.history.snapshot;
  const actual = JSON.parse(JSON.stringify({ rows: plan.rows, keys: plan.keys, sizes: plan.sizes }));
  expect(actual).toEqual(JSON.parse(readFileSync(new URL('./fixtures/chat-preparation.json', import.meta.url), 'utf8')));
});

// Count the real row renderer's controls, not just the number of logical
// band rows. Previously the bubble painted a second hover layer beyond its
// own height, and only the band's layer had the always-visible feature flag.
// These layers separate whenever an intrinsic Markdown height and the list's
// reserved height disagree. The band is also the only row with a click target.
function descendants(el: any): any[] {
  return typeof el === 'object' && el?.kids ? [el, ...el.kids.flatMap(descendants)] : [];
}
function actionLabels(el: any) {
  return descendants(el).flatMap(e => e.calls.filter(([name]: any) => name === 'accessibility_label').map(([,args]: any) => args[0]));
}
function paint(h: ReturnType<typeof historyHost>, row: any) {
  h.v.hoverBand = row.blk;
  h.v.rowBare = (r: any) => element(`content:${r.id}`);
  return h.v.row(row, {}, 'fixture-');
}
const bandRows = (rows: any[]) => rows.filter(r => r.kind === 'band');
const stamp = '2026-11-21T10:25:00Z';
const logRecord = (off: number, payload: any) => ({ off, kind: 'J', data: JSON.stringify({ timestamp: stamp, type: 'response_item', payload }) });
const replyRecord = (off: number, text: string) => logRecord(off, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const conversation = (recs: any[], kind = 'codex') => { const c = new Conversation(kind); c.feed(recs); return c; };

test('one reply paints one footer even when the virtual row and intrinsic content heights differ', () => {
  const text = 'All sample checks passed.';
  const conv = conversation([replyRecord(100, text)]);
  const h = historyHost(conv.items); h.v.conv = conv; h.request(); h.drain();
  const p = h.v.history.snapshot, body = p.index.get('a100'), band = p.index.get('ab:a100');
  expect(bandRows(p.rows)).toHaveLength(1);
  // A conservative list estimate of 54 px and a shorter (36 px) bubble.
  // Before the fix, its negative-bottom layer was at 40 px, whereas the
  // actual band's hover layer was at 58 px (both had the same clock).
  p.measure(body.id, p.keys[p.positions.get(body.id)], 54, 1);
  expect(p.geometry.sum(p.positions.get(band.id)) - p.geometry.sum(p.positions.get(body.id))).toBe(54);
  const content = paint(h, body), footer = paint(h, band);
  expect({ content: actionLabels(content), footer: actionLabels(footer).sort() }).toEqual({
    content: [], footer: ['Create feature from this reply', 'copy', 'fork', 'react', 'reply'],
  });
  expect(body.bar).toBeUndefined();
  const layout = h.v.barLayout(band.bar).parts;
  expect(layout.filter((p: any) => p.what === 'time')).toHaveLength(1);
  expect(layout.find((p: any) => p.what === 'feature').hover).toBe(false);
  expect(band.bar).toMatchObject({ of: 'a100', target: text, text, at: Date.parse(stamp) });
  // Hovering the bubble or band uses its block id, even while its measured
  // height changes. The real band's hover layer reveals the controls, while
  // feature and reaction pills remain in the non-hover layer.
  const opacity = (el: any) => el.kids[1].calls.find(([name]: any) => name === 'opacity')[1][0];
  h.v.hoverBand = body.blk; expect(opacity(h.v.row(band, {}))).toBe(1);
  h.v.hoverBand = null; expect(opacity(h.v.row(band, {}))).toBe(0);
  h.v.keepIcons = band.blk; expect(opacity(h.v.row(band, {}))).toBe(1);
});

test.each([
  ['dark', { dim: '#a1a1aa', foreground: '#f4f4f5', accent: '#f59e0b', hover: '#3f3f46' }],
  ['light', { dim: '#71717a', foreground: '#18181b', accent: '#b45309', hover: '#e4e4e7' }],
] as const)('the %s create-feature flag is a neutral action, not a selected state', (_name, t) => {
  const conv = conversation([replyRecord(100, 'All sample checks passed.')]);
  const h = historyHost(conv.items); h.v.conv = conv;
  h.v.pills = () => [{ emoji: '✅', you: true }, { emoji: '🎉', agent: true }];
  h.request(); h.drain(); const [band] = bandRows(h.v.history.snapshot.rows);
  const label = 'Create feature from this reply';
  const call = (el: any, name: string) => el.calls.find(([n]: any) => n === name)?.[1][0];
  const control = (els: any[], name: string) => els.find(el => call(el, 'accessibility_label') === name);
  const render = () => descendants(h.v.row(band, t));
  let els = render();
  const flag = control(els, label);
  expect(call(flag, 'text_color')).toBe(t.dim);
  expect(flag.kids[0].kind).toBe('mods/chat/flag.svg');
  // SHEP-25: the accessible label describes the action, without hover tooltips.
  expect(call(flag, 'tooltip')).toBeUndefined();
  expect(call(flag, 'selected')).toBeUndefined();
  expect(call(flag, 'pressed')).toBeUndefined();
  for (const name of [label, 'copy', 'fork', 'reply', 'react']) {
    const icon = control(els, name);
    expect(call(icon, 'id')).toBe(`${band.bar.id}:${name === label ? 'feature' : name}`);
    expect(call(icon, 'text_color')).toBe(t.dim);
    for (const state of ['hover', 'focus', 'active']) {
      const style = element('style'); call(icon, state)(style);
      expect(call(style, 'bg')).toBe(t.hover);
      expect(call(style, 'text_color')).toBe(t.foreground);
      if (state === 'active') expect(call(style, 'opacity')).toBe(0.8);
    }
    // Virtual rows remain handler-free: the real hit test routes the action.
    expect(icon.calls.some(([n]: any) => n.startsWith('on_'))).toBe(false);
  }
  h.v.copied = band.bar.id; els = render();
  expect(call(control(els, label), 'text_color')).toBe(t.dim);
  const copy = control(els, 'copy');
  expect(call(copy, 'text_color')).toBe(t.foreground);
  expect(copy.kids[0].kind).toBe('mods/chat/check.svg');
  const selected = els.find(el => call(el, 'border_color') === t.accent);
  expect(call(selected, 'bg')).toBe(t.accent + '26');
  expect(descendants(selected).some(el => el.kids.includes('✅'))).toBe(true);
});

test('same words and clock in separate log records keep distinct bands and action targets', () => {
  const text = 'Repeated status.';
  const conv = conversation([replyRecord(100, text), replyRecord(200, text), replyRecord(300, 'Next status.')]);
  const h = historyHost(conv.items); h.v.conv = conv; h.v.pills = (id: string) => id === 'a200' ? [{ emoji: '✅', you: true }] : [];
  h.request(); h.drain(); const p = h.v.history.snapshot, bands = bandRows(p.rows);
  expect(bands.map(r => r.bar.of)).toEqual(['a100', 'a200', 'a300']);
  expect(new Set(p.rows.map((r: any) => r.id)).size).toBe(p.rows.length);
  expect(bands[0].bar.pills).toEqual([]); expect(bands[1].bar.pills).toEqual([{ emoji: '✅', you: true }]);
  const calls: any[] = [];
  h.v.copy = (text: string, id: string) => calls.push(['copy', text, id]);
  h.v.openReactions = (bar: any) => calls.push(['react', bar.of, bar.target]);
  h.v.featureFrom = (bar: any) => calls.push(['feature', bar.of, bar.target]);
  h.v.fork = () => calls.push(['fork']); h.v.toggleReaction = (...args: any[]) => calls.push(['pill', ...args.slice(0, 3)]);
  h.v.box = { focus() {} }; h.v.saveSoon = () => {};
  const press = (row: any, what: string) => {
    const part = h.v.barLayout(row.bar).parts.find((p: any) => p.what === what);
    h.v.press = { x: part.x + part.w / 2, at: 1795132800000 };
    expect(h.v.hitBar(p.index.get(row.bar.of))).toBeNull();
    expect(h.v.hitBar(row)).toBe(what); h.v.act(row.bar, what, h.cx);
  };
  for (const row of bands) {
    expect(actionLabels(paint(h, row))).toHaveLength(5);
    expect(actionLabels(paint(h, p.index.get(row.bar.of)))).toEqual([]);
    for (const what of ['copy', 'react', 'feature', 'fork', 'reply']) press(row, what);
    expect(h.v.quote.text).toBe(row.bar.text);
  }
  press(bands[1], 'pill:✅');
  expect(calls).toContainEqual(['copy', text, 'b:a100']); expect(calls).toContainEqual(['copy', text, 'b:a200']);
  expect(calls).toContainEqual(['react', 'a200', text]); expect(calls).toContainEqual(['feature', 'a300', 'Next status.']);
  expect(calls).toContainEqual(['pill', 'a200', text, '✅']); expect(calls.filter(c => c[0] === 'fork')).toHaveLength(3);
});

test('a person’s prompt and its attachment own one right-side footer; an unsent prompt has none', () => {
  const at = Date.parse(stamp), text = 'Please check this picture.';
  const h = historyHost([{ kind: 'user', id: 'u100', text, paths: ['/repo/sample.png'], images: 1, at },
    { kind: 'user', id: 'u200', text: '/status', at }]);
  h.v.pending = [{ id: 'pending', text: 'Not yet delivered.', waiting: true }];
  h.request(); h.drain(); const p = h.v.history.snapshot, bands = bandRows(p.rows);
  expect(bands.map(r => r.bar.of)).toEqual(['u100', 'u200']);
  expect(bands[0].bar).toMatchObject({ side: 'user', target: text, at });
  expect(actionLabels(paint(h, bands[0])).sort()).toEqual(['copy', 'react', 'reply', 'rewind']);
  expect(actionLabels(paint(h, bands[1])).sort()).toEqual(['copy', 'react', 'reply']);
  expect(actionLabels(paint(h, p.index.get('i:u100')))).toEqual([]);
  expect(actionLabels(paint(h, p.index.get('pending')))).toEqual([]);
  const parts = h.v.barLayout(bands[0].bar).parts;
  expect(parts[0].what).toBe('time');
  const rewind = parts.find((part: any) => part.what === 'rewind');
  h.v.press = { x: rewind.x + rewind.w / 2, at: 1795132800000 };
  expect(h.v.hitBar(bands[0])).toBe('rewind');
  const targets: any[] = []; h.v.rewind = (bar: any) => targets.push(bar.of);
  h.v.act(bands[0].bar, 'rewind', h.cx); expect(targets).toEqual(['u100']);
});

test('hidden tags, collapsed content, media and task activity do not acquire orphan footers', () => {
  const long = 'Long sample.\n'.repeat(100), media = '![sample](/repo/sample.png)', code = '```js\nconst sample = 1;\n```';
  const conv = conversation([replyRecord(100, '<hc no-reply/>'), replyRecord(200, '  \n '), replyRecord(300, '<hc suggest="next"/>'),
    replyRecord(400, long), logRecord(500, { type: 'function_call', name: 'exec_command', call_id: 'fixture', arguments: '{"cmd":"pwd"}' }),
    logRecord(600, { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<herdr-news task="DEMO-1" event="started">DEMO-1 started</herdr-news>' }] }),
    replyRecord(700, media), replyRecord(800, code)]);
  const h = historyHost(conv.items); h.v.conv = conv;
  h.v.newsPlan = function* () { return { inline: new Map(conv.items.filter(x => x.kind === 'news').map(x => [x.id, { kind: 'tasknews', id: x.id, text: 'Task started' }])), extra: [] }; };
  function check() {
    h.request(); h.drain(); const p = h.v.history.snapshot;
    expect(bandRows(p.rows).map(r => [r.bar.of, r.bar.text])).toEqual([['a400', long.trim()], ['a700', media], ['a800', code]]);
    expect(p.rows.filter((r: any) => r.kind !== 'band' && r.bar)).toEqual([]);
    expect(p.rows.some((r: any) => r.kind === 'tools')).toBe(true);
    expect(p.rows.some((r: any) => r.kind === 'tasknews')).toBe(true);
    expect(p.rows.some((r: any) => r.kind === 'imgs' && r.blk === 'a700')).toBe(true);
    expect(p.rows.some((r: any) => r.kind === 'code' && r.blk === 'a800')).toBe(true);
    return p;
  }
  expect(check().index.get('fold:a400').open).toBe(false);
  h.v.unfolded.add('a400'); h.v.historyRevision = 1;
  expect(check().index.get('fold:a400').open).toBe(true);
});

test('Claude same-message stream fragments and earlier-page rehydration keep a single final footer', () => {
  const fragment = (off: number, id: string, text: string) => ({ off, kind: 'J', data: JSON.stringify({ type: 'assistant', timestamp: stamp, message: { id, content: [{ type: 'text', text }] } }) });
  const earlier = fragment(50, 'earlier', 'Earlier reply.'), first = fragment(100, 'stream', 'First fragment.'), second = fragment(200, 'stream', 'Second fragment.');
  const h = historyHost([]); h.v.kind = 'claude'; h.v.start = 100; h.v.status = () => 'working';
  function publish(records: any[]) { h.v.conv = conversation(records, 'claude'); h.request(); h.drain(); return h.v.history.snapshot; }
  expect(bandRows(publish([first]).rows)).toHaveLength(0);
  expect(bandRows(publish([first, second]).rows)).toHaveLength(0);
  h.v.status = () => 'idle'; const settled = publish([first, second]);
  expect(bandRows(settled.rows).map(r => [r.id, r.bar.text])).toEqual([['ab:a100', 'First fragment.\n\nSecond fragment.']]);
  h.v.start = 0; const restored = publish([earlier, first, second]);
  expect(bandRows(restored.rows).map(r => r.id)).toEqual(['ab:a50', 'ab:a100']);
  expect(restored.index.get('ab:a100').bar).toEqual(settled.index.get('ab:a100').bar);
  expect(restored.rows.filter((r: any) => r.kind !== 'band' && r.bar)).toEqual([]);
});

test('cold native render queues the full preparation path without walking history', () => {
  const h = historyHost(large());
  h.request();
  expect(h.stats.keys).toBe(0); expect(h.stats.guesses).toBe(0); expect(h.stats.lookups).toBe(0);
  h.drain(); expect(h.v.rows().length).toBeGreaterThan(1200);
});

test('unchanged and hover render reuse all prepared rows, keys, estimates and indexes', () => {
  const h = historyHost(large()); h.request(); h.drain();
  const before = { ...h.stats }, rows = h.v.rows();
  for (let n = 0; n < 50; n++) { h.v.hoverBand = `m${n}`; h.request(); }
  expect(h.stats).toEqual(before); expect(h.v.rows()).toBe(rows); expect(h.jobs).toHaveLength(0);
});

test('native history prepares user and assistant diagrams independently, retaining exact source and ordinary code',()=>{
  const at=1772946000000;
  const fence=(s:string,closed=true)=>'```mermaid\n'+s+(closed?'\n```':'');
  const first='flowchart TD\n  A([Start]) --> B{Ready?}\n  B -->|Yes| C[Done]\n  C --> '+Array.from({length:12},(_,i)=>`V${i}[Step ${i}]`).join(' --> ')+'  ';
  const second='graph LR; '+Array.from({length:13},(_,i)=>`H${i}[Step ${i}]`).join(' --> ');
  const incomplete='graph TD\nX --> Y';
  const items=[
    {kind:'agent',id:'agent',at,text:'Two diagrams:\n'+fence(first)+'\n'+fence(second)+'\n```js\nconst x = 42;\n```'},
    {kind:'user',id:'user',at:at+1,text:fence(second)},
    {kind:'agent',id:'stream',at:at+2,text:fence(incomplete,false)},
  ];
  const h=historyHost(items);h.v.unfolded.add('agent');h.request();h.drain();
  expect(h.v.error).toBeUndefined();
  const rows=h.v.rows(), diagramRows=rows.filter((r:any)=>r.kind==='diagram');
  expect(diagramRows.map((r:any)=>[r.blk,r.side,r.code])).toEqual([['agent','agent',first],['agent','agent',second],['user','user',second]]);
  expect(rows.find((r:any)=>r.kind==='code'&&r.lang==='js').code).toBe('const x = 42;');
  expect(rows.find((r:any)=>r.blk==='stream'&&r.kind==='code')).toMatchObject({code:incomplete,error:flow.FLOW_WORDS.incomplete});
  const user=diagramRows[2], head=rows.find((r:any)=>r.blk==='user'&&r.kind==='codehead');
  expect(head.code).toBe(second);
  // A source/preview switch is a new history presentation, not a mutation of
  // an older painted row or a new layout job for the same source.
  h.v.diagramSources=new Set([head.id]);h.v.historyRevision=1;h.request();h.drain();
  const shown=h.v.rows().find((r:any)=>r.id===user.id);
  expect(shown).toMatchObject({kind:'code',code:second,display:second});
  expect(shown.result).toBe(user.result);
  expect(user.kind).toBe('diagram');
  h.v.diagramSources.clear();h.v.historyRevision++;h.v.width=320;h.v.column=()=>284;h.request();h.drain();
  const resized=h.v.rows().find((r:any)=>r.id===user.id);
  expect(resized.kind).toBe('diagram');
  expect(resized.drawing).toBe(user.drawing);
  expect(h.v.guess(resized)).toBeLessThan(h.v.guess(user)+100);
  expect(flow.fitFlowchart(resized.drawing,214).width).toBeLessThanOrEqual(214);
  const earlier=h.v.rows().find((r:any)=>r.blk==='stream'&&r.kind==='code');
  h.v.conv={items:items.map(x=>x.id==='stream'?{...x,text:fence(incomplete)}:x)};h.request();h.drain();
  const completed=h.v.rows().find((r:any)=>r.id===earlier.id);
  expect(completed.kind).toBe('diagram');
  expect(completed.drawing.nodes.map((n:any)=>n.label)).toEqual(['X','Y']);
  h.v.clearHistory(true);
  expect(h.v.history).toBeNull();
  expect(h.jobs.every((j:any)=>!j.fn)).toBe(true);
});

test('native history bounds preview work in a message with many diagrams and keeps the rest copyable',()=>{
  const text=Array.from({length:13},(_,i)=>'\n```mermaid\n'+`graph TD; A${i} --> B${i}`+'\n```\n').join('');
  const h=historyHost([{kind:'agent',id:'many',at:1772946000000,text}]);
  h.v.unfolded.add('many');h.request();h.drain();
  expect(h.v.rows().filter((r:any)=>r.kind==='diagram')).toHaveLength(12);
  expect(h.v.rows().find((r:any)=>r.kind==='code'&&r.error)).toMatchObject({code:'graph TD; A12 --> B12',error:flow.FLOW_WORDS.many});
});

test('every callback bounds all stages, and continuous fresh sources cannot starve a commit', () => {
  const h = historyHost(large()); h.request();
  let callbacks = 0, maxKeys = 0, maxGuesses = 0;
  while (!h.v.history.snapshot && callbacks++ < 5000) {
    const keys = h.stats.keys, guesses = h.stats.guesses;
    // Rebuild the Conversation and every item, as an actual reload does.
    h.v.conv = { items: large() }; h.v.end++; h.request(); h.one();
    maxKeys = Math.max(maxKeys, h.stats.keys - keys); maxGuesses = Math.max(maxGuesses, h.stats.guesses - guesses);
    expect(h.jobs.length).toBeLessThanOrEqual(1);
  }
  expect(h.v.history.snapshot).not.toBeNull(); expect(maxKeys).toBeLessThanOrEqual(4096); expect(maxGuesses).toBeLessThanOrEqual(4096);
  h.drain(); expect(h.v.rows().find((r: any) => r.id === 'm0')).toBeDefined();
});

test('cheap long history preparation does not require hundreds of host scheduling transitions', () => {
  const h = historyHost(Array.from({length:1600},(_,i)=>({id:`fast-${i}`,kind:'agent',text:`Synthetic reply ${i}`,at:1772946000000+i})));
  h.request();let callbacks=0;
  while(h.jobs.length&&callbacks<2000){h.one();callbacks++;}
  expect(h.v.history.snapshot).not.toBeNull();
  expect(h.v.history.snapshot.rows.some((r:any)=>r.id==='fast-1599')).toBe(true);
  console.log(`Native 1600-message history preparation scheduling callbacks: ${callbacks}`);
  expect(callbacks).toBeLessThanOrEqual(160);
});

test('presentation changes retain painted rows but invalidate actions and work before the next draw', () => {
  for (const mutate of [(v: any) => v.width--, (v: any) => v.findQuery = () => 'Reply',
    (v: any) => v.tasks = [{ ref: 'NEW-1', title: 'New task' }], (v: any) => v.reach = {}, (v: any) => v.path = 'other',
    (v: any) => { v.unfolded.add('m0'); v.historyRevision++; }]) {
    const h = historyHost(large()); h.v.historyRevision = 0; h.request(); h.drain();
    const plan=h.v.history.snapshot;
    h.v.conv = { items: large() }; h.request(); mutate(h.v); h.one();
    expect(h.v.historyCurrent(plan)).toBe(false);
    if(h.v.path==='other')expect(h.v.rows()).toEqual([]);
    else expect(h.v.rows()).toBe(plan.rows);
    h.drain(); expect(h.v.rows().length).toBeGreaterThan(1200);
  }
});

test('streamed text, pending flags, status and removals update a coherent snapshot', () => {
  const h = historyHost(large()); h.request(); h.drain();
  const before = h.v.rows(), oldKey = h.v.history.snapshot.keys[h.v.history.snapshot.positions.get('m1')];
  const items = large(); items[1].text = 'Changed text with [picture](/repo/a.png)';
  h.v.conv = { items }; h.v.end++; h.request();
  expect(h.v.rows()).toBe(before); h.drain();
  const plan = h.v.history.snapshot; expect(plan.rows[plan.positions.get('m1')].text).toBe(items[1].text);
  expect(plan.keys[plan.positions.get('m1')]).not.toBe(oldKey);
  h.v.pending = [{ id: 'pending', text: 'Queued words', waiting: true }]; h.request(); h.drain();
  h.v.pending[0].failed = 'Delivery failed'; h.v.historySourceRevision = 1; h.request(); h.drain();
  expect(h.v.history.snapshot.index.get('pending').failed).toBe('Delivery failed');
  h.v.conv = { items: items.slice(0, 10) }; h.v.end++; h.request(); h.drain();
  expect(h.v.history.snapshot.index.has('m100')).toBe(false);
  h.v.conv = { items }; h.v.end++; h.request(); h.drain();
  expect(h.v.history.snapshot.index.has('m100')).toBe(true);
  expect(h.v.history.snapshot.keys[h.v.history.snapshot.positions.get('m1')]).toBe(plan.keys[plan.positions.get('m1')]);
});

test('append, status and reveal reuse prepared message content while publishing current rows and actions', () => {
  const items = large();
  const h = historyHost(items);
  h.v.status = () => 'idle';
  const prepare = () => { h.request(); h.drain(); return h.v.history.snapshot; };
  const first = prepare();
  const old = first.index.get('m1'), measuredKey = first.keys[first.positions.get('m1')];
  const previousLayouts = h.stats.layouts, previousKeys = h.stats.keys;
  h.v.heights.set(measuredKey, 83);
  first.measure('m1', measuredKey, 83, Date.now());
  const next = { kind: 'agent', id: 'newest', text: 'New words', at: items.at(-1)!.at + 1000 };
  h.v.conv = { items: [...items, next] };
  const appended = prepare();
  expect(h.stats.layouts - previousLayouts).toBe(1);
  expect(h.stats.keys - previousKeys).toBeLessThan(20);
  expect(appended.index.get('m1')).toBe(old);
  expect(appended.geometry.values[appended.positions.get('m1')]).toBe(83);
  expect(appended.index.get('newest').text).toBe('New words');
  expect(appended.index.has('ab:newest')).toBe(true);
  expect(first.index.has('newest')).toBe(false);

  const beforeStatus = h.stats.layouts;
  h.v.status = () => 'working';
  const working = prepare();
  expect(h.stats.layouts).toBe(beforeStatus);
  expect(working.index.has('ab:newest')).toBe(false);
  expect(working.index.get('m1')).toBe(old);
  const band = working.index.get('ab:m1');
  const bandKey = working.keys[working.positions.get(band.id)];
  h.v.pills = (id: string) => id === 'm1' ? [{ emoji: 'yes', you: true }] : [];
  h.v.historySourceRevision = 1;
  const reacted = prepare();
  expect(reacted.index.get(band.id).bar.pills).toEqual([{ emoji: 'yes', you: true }]);
  expect(reacted.keys[reacted.positions.get(band.id)]).toBe(bandKey);
  expect(band.bar.pills).toEqual([]);

  h.v.history.suspend();
  h.v.conv = { items: [...items, { ...next, text: 'New words recorded while hidden' }] };
  const revealed = prepare();
  expect(h.stats.layouts).toBe(beforeStatus + 1);
  expect(revealed.index.get('newest').text).toBe('New words recorded while hidden');
  expect(revealed.index.get('m1')).toBe(old);
  h.v.messageLayouts = null;
  h.v.history.suspend();
  const cold = prepare();
  expect(revealed.rows).toEqual(cold.rows);
  expect(revealed.keys).toEqual(cold.keys);
  expect(revealed.sizes).toEqual(cold.sizes);
});

test('preparation errors retry the same source and reset/close cancel every stale callback', () => {
  const h = historyHost(large()); const original = h.v.rowPlan;
  h.v.rowPlan = function* () { yield; throw Error('deterministic row failure'); };
  h.request(); h.drain(); expect(h.v.preparationError.error).toBe('deterministic row failure'); expect(h.v.rows()).toEqual([]);
  h.v.rowPlan = original; h.request(); expect(h.jobs).toHaveLength(0); h.v.retryPreparation(h.cx); h.drain(); expect(h.v.rows().length).toBeGreaterThan(1200);
  h.v.conv = { items: large() }; h.request(); const old = h.jobs[0].fn;
  h.v.clearHistory(); old(h.cx); expect(h.v.rows()).toEqual([]);
  h.request(); h.v.clearHistory(true); h.drain(); expect(h.v.rows()).toEqual([]); expect(h.v.history).toBeNull();
});

test('complete row, key, height and index parity survives fresh item rebuilds and measurement updates', () => {
  const h = historyHost(large()); h.request(); h.drain(); const first = h.v.history.snapshot;
  const initial = { rows: structuredClone(first.rows), keys: [...first.keys], sizes: [...first.sizes] };
  h.v.conv = { items: large() }; h.v.end++; h.request(); h.drain(); const rebuilt = h.v.history.snapshot;
  expect(rebuilt.rows).toEqual(initial.rows); expect(rebuilt.keys).toEqual(initial.keys); expect(rebuilt.sizes).toEqual(initial.sizes);
  for (let i = 0; i < rebuilt.rows.length; i++) {
    expect(rebuilt.index.get(rebuilt.rows[i].id)).toBe(rebuilt.rows[i]);
    expect(rebuilt.positions.get(rebuilt.rows[i].id)).toBe(i);
    expect(rebuilt.geometry.sum(i)).toBe(initial.sizes.slice(0, i).reduce((a: number, b: number) => a + b, 0));
  }
  const row = rebuilt.rows[10], key = rebuilt.keys[10], total = rebuilt.total, old = rebuilt.sizes[10];
  rebuilt.measure(row.id, 'obsolete-key', 900, Date.now()); expect(rebuilt.total).toBe(total);
  rebuilt.measure(row.id, key, 900, Date.now()); expect(rebuilt.total).toBe(total - old + 900); expect(rebuilt.sizes[10]).toBe(900);
  expect(rebuilt.geometry.at(rebuilt.geometry.sum(10))).toBe(10);
});

test('host-shaped fresh shared values keep identical work and invalidate real screen/name changes', () => {
  const values: any = { 'chat.screens': { fixture: [{ id: 'screen', state: 'closed', how: 'Answered' }] }, 'spaces-chat': { machines: { local: { name: 'This machine' } } } };
  const h = historyHost(large(), key => structuredClone(values[key]));
  h.request();
  while (h.jobs.length) { h.request(); h.one(); }
  const plan = h.v.history.snapshot; expect(plan).not.toBeNull();
  for (let n = 0; n < 20; n++) h.request();
  expect(h.v.history.snapshot).toBe(plan); expect(h.jobs).toHaveLength(0);
  values['chat.screens'].unrelated = [{ id: 'another screen' }]; h.request(); expect(h.v.history.snapshot).toBe(plan);
  values['chat.screens'].fixture[0].how = 'Declined'; h.request(); expect(h.v.rows()).toBe(plan.rows); expect(h.v.historyCurrent(plan)).toBe(false); h.drain();
  const renamed=h.v.history.snapshot;
  values['spaces-chat'].machines.local.name = 'Renamed'; h.request(); expect(h.v.rows()).toBe(renamed.rows); expect(h.v.historyCurrent(renamed)).toBe(false); h.drain();
});

test('same worker request and payload with changed review policy invalidates cached strips', () => {
  const h = historyHost(large());
  const ask = { id: 'request', requestHash: 'payload', approval: { attention: true, reason: 'Waiting for review', review: 'pending' } };
  h.v.wasks = [ask]; h.request(); h.drain();
  const plan = h.v.history.snapshot;
  ask.approval = { attention: false, reason: 'Review in progress', review: 'running' }; h.request();
  expect(h.v.history.snapshot).toBe(plan); expect(h.v.historyCurrent(plan)).toBe(false); h.drain(); expect(h.v.history.snapshot).not.toBe(plan);
  const reviewed=h.v.history.snapshot;
  ask.approval.reason = 'A new review result'; h.request(); expect(h.v.rows()).toBe(reviewed.rows); expect(h.v.historyCurrent(reviewed)).toBe(false); h.drain();
  const stable = h.v.history.snapshot; h.v.wasks = [{ ...ask, approval: { ...ask.approval } }]; h.request();
  expect(h.v.history.snapshot).toBe(stable); expect(h.jobs).toHaveLength(0);
});

test('old native event callbacks cannot act before redraw, after supersession, reset or close', () => {
  const h = historyHost(large()); h.request(); h.drain();
  const plan = h.v.history.snapshot; let calls = 0;
  const click = h.v.historyEvent(plan, () => calls++); click(); expect(calls).toBe(1);
  h.v.path = 'another context'; click(); expect(calls).toBe(1);
  h.request(); h.drain(); click(); expect(calls).toBe(1);
  h.v.clearHistory(); click(); expect(calls).toBe(1);
  h.request(); h.drain(); const final = h.v.historyEvent(h.v.history.snapshot, () => calls++);
  h.v.clearHistory(true); final(); expect(calls).toBe(1);
  // Test the actual integration uses the guard, rather than only its helper.
  expect(source).toContain('.on_item_click((key,cx) => this.historyRowClick(prepared,key,cx,sizes,paintedPermissions))'); expect(source).toContain('.on_item_secondary_click(event(');
  expect(source).toContain('checked.set(m.prepared, this.historyCurrent(m.prepared))');
});


test('Find uses prepared match counts and indexed match selection on every repaint',()=>{
 const h=historyHost(large());h.v.findQuery=()=> 'Reply';h.request();h.drain();
 const p=h.v.history.snapshot;expect(p.findTotal).toBe(p.found.reduce((n:number,m:any)=>n+m.n,0));
 let offset=0;for(const match of p.found){h.v.findIdx=offset;expect(h.v.findRow(p.found)).toBe(match);offset+=match.n;}
 h.v.findIdx=p.findTotal+10;expect(h.v.findRow(p.found)).toBe(p.found.at(-1));
});

test('Find prepares literal occurrences, opens hidden source, keeps Copy and selects another hit after earlier pages',()=>{
  const at=1772946000000;
  const code=['const hit = 1;',...Array.from({length:40},(_,i)=>`// code line ${i}`),'const HIT = 2;'].join('\n');
  const diagram='graph LR\nA[Review hit] --> B[Publish]  ';
  const items=[{kind:'user',id:'u',text:'hit and HIT [a+b]',at},{kind:'agent',id:'a',text:'**hi**t `HIT`',at:at+1},
    {kind:'agent',id:'c',text:'```js\n'+code+'\n```',at:at+2},{kind:'agent',id:'d',text:'```mermaid\n'+diagram+'\n```',at:at+3}];
  const h=historyHost(items);h.v.findQuery=()=> 'hit';h.v.findIdx=0;h.request();h.drain();
  let p=h.v.history.snapshot;expect(p.findTotal).toBe(7);
  expect(p.found.filter((m:any)=>m.id.startsWith('c:'))).toHaveLength(2);
  expect(p.rows.find((r:any)=>r.id==='c:h0').code).toBe(code);
  expect(p.rows.find((r:any)=>r.id==='d:h0')).toMatchObject({source:true,findSource:true,code:diagram});
  h.v.syncFind(p);for(let i=0;i<5;i++)h.v.findStep(1,p.rows,h.cx);
  const selected=h.v.findSelected;expect(selected.text.slice(selected.start,selected.end)).toBe('HIT');expect(selected.id).toContain('c:c0');
  h.v.conv={items:[{kind:'agent',id:'previous',text:'hit HIT',at:at-1000},...items]};h.request();h.drain();
  p=h.v.history.snapshot;h.v.syncFind(p);expect(p.findTotal).toBe(9);expect(h.v.findSelected).toEqual(selected);expect(h.v.findIdx).toBe(7);
  h.v.width=320;h.v.column=()=>284;h.request();h.drain();p=h.v.history.snapshot;h.v.syncFind(p);
  expect(h.v.findSelected.text.slice(h.v.findSelected.start,h.v.findSelected.end)).toBe('HIT');expect(h.v.findSelected.ordinal).toBe(selected.ordinal);
  h.v.findQuery=()=> '[a+b]';expect(h.v.findMatches(p.rows)).toEqual([]);h.request();h.drain();expect(h.v.history.snapshot.findTotal).toBe(1);
  h.v.findQuery=()=> 'unavailable';h.request();h.drain();expect(h.v.history.snapshot.findTotal).toBe(0);
  h.v.findQuery=()=> '';h.request();h.drain();p=h.v.history.snapshot;expect(p.rows.find((r:any)=>r.id==='d:c0').kind).toBe('diagram');expect(p.findTotal).toBe(0);
  expect(items[0].text).toBe('hit and HIT [a+b]');
});

test('Find bounds occurrence storage and uses separate virtual rows for a long Markdown reply',()=>{
  const at=1772946000000, long='first hit\n\n'+('A paragraph of retained text.\n\n'.repeat(80))+'**last hit**';
  const h=historyHost([{kind:'agent',id:'long',text:long,at}]);h.v.findQuery=()=> 'hit';h.v.findIdx=0;h.request();h.drain();
  let p=h.v.history.snapshot;expect(p.findTotal).toBe(2);expect(p.found[0].index).toBeLessThan(p.found[1].index);
  expect(p.rows.find((r:any)=>r.kind==='band').bar.target).toBe(long);
  h.v.conv={items:[{kind:'agent',id:'many',text:'x '.repeat(find.FIND_LIMITS.matches+100),at}]};h.v.findQuery=()=> 'x';h.request();h.drain();
  p=h.v.history.snapshot;expect(p.findTotal).toBe(find.FIND_LIMITS.matches);expect(p.findLimited).toBe(true);
});


test('native rich Markdown and a file name keep their source and precise match context',()=>{
  const at=1772946000000,table='| Key | Value |\n|---|---|\n| needle | |';
  const h=historyHost([{kind:'agent',id:'table',text:table,at},{kind:'user',id:'image',text:'Picture',paths:['/synthetic/needle.png'],images:1,at:at+1}]);
  h.v.findQuery=()=> 'needle';h.request();h.drain();const p=h.v.history.snapshot;
  expect(p.findTotal).toBe(2);const rich=p.rows.find((r:any)=>r.id==='table');
  expect(rich.text).toBe(table);expect(rich.find.contextOnly).toBe(true);expect(rich.find.projection).toBeUndefined();
  expect(p.rows.find((r:any)=>r.kind==='imgs').find).toMatchObject({imageNames:true,hits:[{text:'needle.png',start:0,end:6}]});
});


test('Find keeps ordinary fenced source from a person on the person’s side',()=>{
  const raw='My literal source:\n\n```js\nconst needle = 1;\n```';
  const h=historyHost([{kind:'user',id:'person',text:raw,at:1772946000000}]);h.v.findQuery=()=> 'needle';h.request();h.drain();
  const p=h.v.history.snapshot;expect(p.findTotal).toBe(1);
  expect(p.rows.find((r:any)=>r.kind==='codehead')).toMatchObject({side:'user',code:'const needle = 1;'});
  expect(p.rows.find((r:any)=>r.kind==='code')).toMatchObject({side:'user',code:'const needle = 1;'});
  expect(p.rows.find((r:any)=>r.kind==='band').bar.target).toBe(raw);
});
