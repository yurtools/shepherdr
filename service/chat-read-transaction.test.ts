import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Conversation, records, verifiedRecords, recordedSample, recordedCheck } from '../core/chat-log.js';
import { ownWords } from '../core/chat-view.js';
const source = readFileSync(new URL('../mods/chat/main.js', import.meta.url), 'utf8');
const method = (name: string) => {
  const match = new RegExp(`^  (?:async )?${name}\\(`, 'm').exec(source)!;
  return source.slice(match.index, source.indexOf('\n  }', match.index) + 4);
};
function host(clock = Date.now) {
  const C = new Function('Date', 'Conversation', 'records', 'verifiedRecords', 'ownWords', 'recordedSample','recordedCheck', `
    const PAGE=200,KEEP=2000,norm=s=>String(s??'').replace(/\\s+/g,' ').trim(),same=(a,b)=>norm(a)===norm(b);
    return class {${['pull', 'rebuild', 'commitConversation', 'historyRecords', 'settlePending'].filter(n => source.includes(' ' + n + '(')).map(method).join('\n')}}`)({now: clock}, Conversation, records, verifiedRecords, ownWords,recordedSample,recordedCheck);
  const v: any = new C(), stats = { sleeps: 0, notifies: 0 };
  const cx = { sleep: async () => { stats.sleeps++; }, notify() { stats.notifies++; } };
  Object.assign(v, { path: '/fixture', kind: 'codex', readEpoch: 0, start: null, end: 0, records: [], pending: [], replied: [], myReacts: new Map(), phase: 'finding' });
  return { v, cx, stats };
}
const record = (i: number, off=i) => `${off}\tJ\t${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: i % 2 ? 'assistant' : 'user', content: [{ type: i % 2 ? 'output_text' : 'input_text', text: `Text ${i}` }] } })}\n`;

// This suite controls the decode/reconstruction boundary, not disk I/O.
const wire = (mode:string, start:number,end:number,body:string,old?:any) => {
  const receipt={path:"/fixture",identity:[["/fixture","1:2",null,""]],observed:[["/fixture","1:2",end,"1","1"]],
    start:old?.start??start,end,size:end,spans:[...(old?.spans??[]),[start,end,"0".repeat(64),1]]};
  return {code:0,stdout:
  (mode==='P'?`P ${start} ${end} unknown 1:2 ${end}\n`:`T ${end} ${start} ${end} 1:2\n`)+
  body+`#\t${start}\t0\t${body.trimEnd().split('\n').length}\n#receipt\t${JSON.stringify(receipt)}\n#done\n`};
};

test('failed cold reconstruction leaves its cursor retryable instead of stuck Opening', async () => {
  const h = host(), rebuild = h.v.rebuild;
  const calls: string[][] = [];
  h.v.log = async (args: string[]) => { calls.push(args); return wire('P',0,99,record(1)); };
  h.v.rebuild = () => { throw Error('cold read interrupted'); };
  await expect(h.v.pull(h.cx)).rejects.toThrow('cold read interrupted');
  expect(h.v.start).toBeNull(); expect(h.v.end).toBe(0); expect(h.v.records).toEqual([]); expect(h.v.phase).toBe('finding');
  h.v.rebuild = rebuild; await h.v.pull(h.cx);
  expect(calls.map(c => JSON.parse(c[2]).op)).toEqual(['page', 'page']); expect(h.v.phase).toBe('ready'); expect(h.v.conv.items).toHaveLength(1);
});

test('tail failure preserves the previous immutable Conversation and retries the same offset', async () => {
  const h = host(); h.v.log = async () => (wire('P',0,99,record(1))); await h.v.pull(h.cx);
  const conv = h.v.conv, previous = h.v.records, rebuild = h.v.rebuild, calls: string[][] = [];
  h.v.log = async (args: string[]) => { calls.push(args); return wire('T',99,199,record(2,99),h.v.byteReceipt); };
  h.v.rebuild = () => { throw Error('tail failure'); };
  await expect(h.v.pull(h.cx)).rejects.toThrow('tail failure');
  expect(h.v.end).toBe(99); expect(h.v.records).toBe(previous); expect(h.v.conv).toBe(conv); expect(conv.items).toHaveLength(1);
  h.v.rebuild = rebuild; await h.v.pull(h.cx);
  expect(calls.map(c => JSON.parse(c[2]).old.end)).toEqual([99,99]); expect(h.v.conv).not.toBe(conv); expect(h.v.conv.items).toHaveLength(2); expect(conv.items).toHaveLength(1);
});

test('native verified append replays the new suffix rather than the retained prefix', async () => {
  const h = host();
  const original = records(wire('P',0,999,Array.from({length: 1600}, (_, i) => record(i)).join('')).stdout).records;
  h.v.records = original;
  h.v.conv = new Conversation('codex'); h.v.conv.feed(original);
  const published = h.v.conv, before = structuredClone(published.items);
  const added = records(wire('P',999,1099,record(1601,999)).stdout).records;
  const next = await h.v.rebuild([...original,...added], h.cx);
  const expected = new Conversation('codex'); expected.feed([...original,...added]);
  expect(next.conv.items).toEqual(expected.items);
  expect(published.items).toEqual(before);
  expect(h.stats.sleeps).toBe(0);
  console.log(`Native 1600-record prefix + 1-record append: ${h.stats.sleeps} reconstruction yields`);
});

test('cold replay amortizes native wakeups for cheap records without losing the iteration cap', async () => {
  const h = host(() => 0);
  const raw = records(wire('P',0,999,Array.from({length: 1627}, (_, i) => record(i)).join('')).stdout).records;
  const next = await h.v.rebuild(raw, h.cx);
  const expected = new Conversation('codex'); expected.feed(raw);
  expect(next.conv.items).toEqual(expected.items);
  // At a frozen clock the old 64-record cap needed 25 wakeups for this page.
  // The finite new cap still bounds synchronous work before returning to GPUI.
  expect(h.stats.sleeps).toBe(6);
});

test('time target and presentation fence also apply while copying own-message IDs', async () => {
  for (const mode of ['records', 'own']) {
    let now = 0;
    const h = host(() => ++now);
    const raw = records(wire('P',0,999,Array.from({length: 18}, (_, i) => record(i)).join('')).stdout).records;
    let presentation = 'active';
    h.v.presentationState = () => ({token: presentation});
    h.v.presentationCurrent = (token: string) => token === presentation;
    if (mode === 'own') h.v.own = new Set(Array.from({length: 18}, (_, i) => `own-${i}`));
    const recs = mode === 'records' ? raw : [];
    const next = await h.v.rebuild(recs, h.cx);
    expect(next).not.toBeNull(); expect(h.stats.sleeps).toBeGreaterThan(0);
    h.stats.sleeps = 0;
    h.cx.sleep = async () => { h.stats.sleeps++; presentation = 'retired'; };
    expect(await h.v.rebuild(recs, h.cx)).toBeNull();
    expect(h.stats.sleeps).toBe(1);
  }
});

test('native rewrite, dropped prefix and earlier history reconstruct the exact supplied records', async () => {
  for (const mode of ['rewrite','drop','earlier']) {
    const h = host();
    const original = records(wire('P',0,999,Array.from({length: 520}, (_, i) => record(i)).join('')).stdout).records;
    h.v.records = original; h.v.conv = new Conversation('codex'); h.v.conv.feed(original);
    const replacement = records(wire('P',0,999,record(99,original[8].off)).stdout).records[0];
    const recs = mode === 'rewrite' ? original.map((r: any,i: number)=>i===8?replacement:r)
      : mode === 'drop' ? original.slice(8) : [replacement,...original];
    const before = structuredClone(h.v.conv.items), next = await h.v.rebuild(recs,h.cx);
    const expected = new Conversation('codex'); expected.feed(recs);
    expect(next.conv.items).toEqual(expected.items);
    expect(h.v.conv.items).toEqual(before);
    expect(h.stats.sleeps).toBeGreaterThan(0);
  }
});

test('settling own words in a native append leaves the published user messages immutable', async () => {
  for (const from of ['other','',undefined]) {
    const h = host();
    const raw = records(wire('P',0,999,record(0)).stdout).records;
    h.v.records = raw; h.v.conv = new Conversation('codex'); h.v.conv.feed(raw);
    h.v.conv.items[0].from = from; h.v.own = new Set([h.v.conv.items[0].id]);
    const published = h.v.conv, before = structuredClone(published.items);
    const added = records(wire('P',999,1099,record(1,999)).stdout).records;
    const next = await h.v.rebuild([...raw,...added],h.cx);
    h.v.commitConversation(next,{});
    expect(h.v.conv.items[0].from).toBeUndefined();
    expect(published.items).toEqual(before);
  }
});

test('real cold/fresh rebuild yields and an obsolete read cannot publish after reset or close', async () => {
  for (const action of ['reset', 'close', 'replace']) {
    const h = host(); h.v.log = async () => (wire('P',0,999,Array.from({ length: 520 }, (_, i) => record(i)).join('')));
    h.cx.sleep = async () => { h.stats.sleeps++; if (action === 'reset') h.v.readEpoch++; else if (action === 'close') h.v.historyClosed = true; else h.v.path = 'other'; };
    await h.v.pull(h.cx);
    expect(h.stats.sleeps).toBeGreaterThan(0); expect(h.v.conv).toBeUndefined(); expect(h.v.end).toBe(0); expect(h.v.start).toBeNull();
  }
  const h = host(); h.v.log = async () => (wire('P',0,999,Array.from({ length: 520 }, (_, i) => record(i)).join('')));
  await h.v.pull(h.cx); const first = structuredClone(h.v.conv.items), sleeps = h.stats.sleeps;
  expect(sleeps).toBeGreaterThan(0);
  const fresh = await h.v.rebuild(h.v.records, h.cx); expect(fresh.conv.items).toEqual(first); expect(h.stats.sleeps).toBe(sleeps);
});

test('new sends, delivery flags and written answers survive every asynchronous reconstruction yield', async () => {
  const h = host();
  h.v.log = async () => (wire('P',0,999,Array.from({ length: 520 }, (_, i) => record(i)).join('')));
  h.v.pending = [{ id: 'already-sent', text: 'Text 2', sent: 'Text 2', at: 0, delivered: true }];
  let added = false;
  h.cx.sleep = async () => {
    if (!added) {
      added = true; h.v.pending.push({ id: 'new-send', text: 'New words', sent: 'New words', at: 1 });
      h.v.replied = [{ id: 'new-answer', text: 'A written answer', at: 1 }];
    }
    h.v.pending.find((p: any) => p.id === 'new-send').delivered = true;
  };
  await h.v.pull(h.cx);
  expect(h.v.pending).toEqual([{ id: 'new-send', text: 'New words', sent: 'New words', at: 1, delivered: true }]);
  expect(h.v.replied).toEqual([{ id: 'new-answer', text: 'A written answer', at: 1 }]);
  // Also change references after reconstruction returns but before pull's commit.
  const rebuild = h.v.rebuild.bind(h.v);
  h.v.rebuild = async (...args: any[]) => {
    const candidate = await rebuild(...args);
    h.v.pending = [...h.v.pending, { id: 'last-send', text: 'Last words', sent: 'Last words', at: 2 }];
    h.v.replied = [...h.v.replied, { id: 'last-answer', text: 'Last answer', at: 2 }];
    return candidate;
  };
  h.v.log = async () => (wire('T',999,1099,record(521,999),h.v.byteReceipt));
  await h.v.pull(h.cx);
  expect(h.v.pending.map((p: any) => p.id)).toEqual(['new-send', 'last-send']);
  expect(h.v.replied.map((p: any) => p.id)).toEqual(['new-answer', 'last-answer']);
});
