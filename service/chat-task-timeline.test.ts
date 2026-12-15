import { expect, test } from 'bun:test';
import { historyHost } from './chat-preparation.test';
import { deferred } from './chat-flicker.test';
import { element } from './fake-gpui';
import { model, node } from '../test/fixtures/chat-presentation';

const at = 1772946000000;
const messages = (count = 160) => Array.from({ length: count }, (_, i) => ({
  id: `m${i}`, kind: i % 3 ? 'agent' : 'user', at: at + i * 1000,
  text: `Message ${i}\n${'A paragraph with [notes](/repo/notes.md).\n'.repeat(i % 5 ? 8 : 70)}`,
}));
const task = (ref: string, space: string, feature: string | null, id: number) => ({
  ref, space, feature, id, key: `repo#${id}`, folder: '/repo', title: `Task ${id}`, started: at + 2000,
  status: 'working', state: 'running', why: '', report: { text: 'Checking', left: 15, done: 20 },
  live: [{ address: `worker-${id}`, status: 'working', role: 'worker' }], subagents: [],
});
function fixture(role: string, pinned: boolean, native: Record<string, any> = {}, items = messages()) {
  const h = historyHost(items, () => null, () => 1, native);
  delete h.v.newsPlan; delete h.v.workerTasks;
  const feature = role === 'feature' ? 'feature-a' : null;
  const own = task('TEST-1', 'space-a', feature, 1);
  const other = task('TEST-2', 'space-b', 'feature-b', 2);
  h.v.role = role; h.v.feature = feature;
  h.v.t.labels = { 'herdr.role': role, 'herdr.space': 'space-a' };
  h.v.tasks = [own, other]; h.v.spaceTasks = role === 'worker' ? undefined : [own, other];
  let scrolls = 0, paints = 0, measureDraws = 0, focusCalls = 0;
  h.v.scroll = { scroll_to_bottom() { scrolls++; }, scroll_to_item() { scrolls++; } };
  Object.assign(h.v, { pinned, focused: pinned, pressMoved: !pinned, measureGen: 3, wasFocused: true, hadBox: true,
    box: { focus() { focusCalls++; } } });
  h.v.row = (_row: any, _theme: any, prefix: string) => { if (prefix.startsWith('m')) measureDraws++; else paints++; return element(); };
  const step = () => { h.request(); h.drain(); h.v.follow_bottom(h.v.rows()); };
  step();
  const plan = h.v.history.snapshot;
  h.v.range = { start: 20, end: 26 }; h.v.scrollTop = plan.geometry.sum(20) + 4;
  const render = () => {
    const p = h.v.history.snapshot, drawn = deferred(h, p)(h.v.range);
    h.v.measurer(p.rows, p.keys, {});
    h.v.refocus(true, true, h.cx);
    h.drain();
    return drawn;
  };
  const metrics = () => ({ ...h.stats, scrolls, paints, measureDraws, focusCalls, generation: h.v.measureGen });
  return { ...h, step, render, metrics, own, other, plan };
}

for (const role of ['coordinator', 'feature', 'worker']) for (const pinned of [true, false]) {
  test(`${role} ${pinned ? 'pinned' : 'unpinned'}: worker-only snapshots retain the prepared list`, () => {
    const h = fixture(role, pinned), p = h.plan, start = h.metrics(), top = h.v.scrollTop, scroll = h.v.scroll;
    // A measured, already settled row. Equivalent input allocations and the
    // fields actually returned by herdr-task list are deliberately varied.
    const key = p.keys[20]; h.v.heights.set(key, 108); h.v.measuredAt.set(key, 1); p.measure(p.rows[20].id, key, 108, 1);
    let commits = 0, previous = p, validActions = 0;
    const oldPaint = deferred(h, p), action = h.v.historyEvent(p, () => validActions++);
    for (let n = 0; n < 5; n++) {
      const next = [h.own, h.other].map((t, i) => ({ ...t, report: { text: `Checking ${n}`, left: 14-n, done: 30+n },
        live: t.live.map(k => ({ ...k, status: n % 2 ? 'idle' : 'working' })), subagents: [{ address: `helper-${i}`, status: 'working' }] }));
      h.v.tasks = JSON.parse(JSON.stringify(next));
      if (role !== 'worker') h.v.spaceTasks = JSON.parse(JSON.stringify(next));
      h.step();
      const current = h.v.history.snapshot;
      commits += Number(current !== previous); previous = current;
      expect(h.render()).toHaveLength(6);
      expect(oldPaint(h.v.range)).toHaveLength(6);
      action();
    }
    const end = h.metrics();
    console.log('task-only metrics', JSON.stringify({ role, pinned, rows: p.rows.length, commits, keys: end.keys - start.keys,
      guesses: end.guesses - start.guesses, scrolls: end.scrolls - start.scrolls, paints: end.paints - start.paints,
      measureDraws: end.measureDraws-start.measureDraws, focusCalls: end.focusCalls-start.focusCalls,
      notifies: end.notifies - start.notifies, generations: end.generation-start.generation }));
    expect(h.v.history.snapshot === p).toBe(true);
    expect(h.v.history.snapshot.rows).toBe(p.rows); expect(h.v.history.snapshot.keys).toBe(p.keys);
    expect(h.v.history.snapshot.sizes).toBe(p.sizes);
    expect(end.keys).toBe(start.keys); expect(end.guesses).toBe(start.guesses);
    expect(end.scrolls).toBe(start.scrolls); expect(end.generation).toBe(start.generation);
    expect(h.v.scroll).toBe(scroll); expect(h.v.pinned).toBe(pinned); expect(h.v.focused).toBe(pinned);
    expect(validActions).toBe(5); expect(end.focusCalls).toBe(start.focusCalls);
    expect(h.v.historyCurrent(p)).toBe(true); expect(h.v.range).toEqual({ start: 20, end: 26 });
    expect(h.v.scrollTop).toBe(top); expect(p.sizes[20]).toBe(108);
  });
}

for (const role of ['coordinator', 'feature']) test(`${role}: a visible ready-row change does only local history work`, () => {
  const h = fixture(role, true);
  const ready = { ...h.own, status: 'ready', ready_at: at + 3000, summary: 'Ready for review' };
  h.v.spaceTasks = [ready, h.other]; h.step();
  const p = h.v.history.snapshot, row = p.rows.find((r: any) => r.kind === 'tasknews' && r.accept);
  expect(row).toBeDefined(); const before = h.metrics();
  h.v.spaceTasks = [{ ...ready, status: 'deferred' }, h.other]; h.step();
  const next = h.v.history.snapshot, after = h.metrics();
  console.log('visible task metrics', JSON.stringify({ role, rows: p.rows.length, keys: after.keys-before.keys,
    guesses: after.guesses-before.guesses, reusedRows: next.rows.filter((r: any, i: number) => r === p.rows[i]).length,
    scrolls: after.scrolls-before.scrolls, generations: after.generation-before.generation }));
  expect(next.index.get(row.id).accept).toBe(false);
  expect(next.rows.filter((r: any, i: number) => r === p.rows[i]).length).toBe(p.rows.length - 1);
  expect(after.keys - before.keys).toBeLessThanOrEqual(1);
  expect(after.scrolls).toBe(before.scrolls);
  expect(next.keys.filter((k: string, i: number) => k !== p.keys[i])).toHaveLength(1);
});

for (const role of ['coordinator', 'feature', 'worker']) test(`${role}: unrelated progress cannot starve real messages, edited stream text or tool activity`, () => {
  const h = fixture(role, false);
  const churn = (n: number) => {
    const raw = [h.own, { ...h.other, status: n % 2 ? 'ready' : 'needs', ready_at: at + 100000, report: { left: n } }];
    h.v.tasks = structuredClone(raw);
    if (role !== 'worker') h.v.spaceTasks = structuredClone(raw);
  };
  const original = h.plan, range = { ...h.v.range }, top = h.v.scrollTop;
  churn(1); h.step(); expect(h.v.history.snapshot === original).toBe(true);
  h.v.status = () => 'working';
  let stream = { id: 'stream', kind: 'agent', text: 'First stream text', at: at + 200000 };
  h.v.conv = { items: [...messages(), stream] }; h.request();
  for (let n = 0; n < 5; n++) { churn(n); h.request(); h.one(); }
  h.drain(); const first = h.v.history.snapshot;
  expect(first.index.get('stream').text).toBe(stream.text); expect(first.index.get('ab:stream')).toBeUndefined();
  const oldKey = first.keys[first.positions.get('stream')];
  stream = { ...stream, text: 'Other stream text' }; // same number of characters
  h.v.conv = { items: [...messages(), stream, { id: 'tool', kind: 'tools', at: at + 201000,
    steps: [{ id: 'call', line: 'Read synthetic notes', out: 10 }] }] };
  churn(6); h.step(); const second = h.v.history.snapshot;
  expect(second.index.get('stream').text).toBe(stream.text);
  expect(second.keys[second.positions.get('stream')]).not.toBe(oldKey);
  expect(second.index.get('tool').steps[0].line).toBe('Read synthetic notes');
  h.v.status = () => 'idle'; h.step(); const settled = h.v.history.snapshot;
  expect(settled.index.get('ab:stream')).toBeDefined();
  expect(settled.keys[settled.positions.get('m1')]).toBe(original.keys[original.positions.get('m1')]);
  expect(h.v.pinned).toBe(false); expect(h.v.range).toEqual(range); expect(h.v.scrollTop).toBe(top);
  expect(h.v.measureGen).toBe(3);
});

test('a task-news refresh refuses the old Review click, not an unrelated reply press', () => {
  const h = fixture('feature', false);
  const ready = { ...h.own, status: 'ready', ready_at: at + 3000 };
  h.v.spaceTasks = [ready, h.other]; h.step();
  const p = h.v.history.snapshot, row = p.rows.find((r: any) => r.accept);
  const clicks: string[] = []; h.v.clickRow = (key: string) => clicks.push(key);
  h.v.spaceTasks = [{ ...ready, report: { text: 'Checks complete' } }, h.other];
  h.request(); h.v.historyRowClick(p, row.id, h.cx, p.sizes); expect(clicks).toEqual([row.id]); h.drain();
  h.v.spaceTasks = [{ ...ready, status: 'deferred' }, h.other];
  h.v.historyRowClick(p, row.id, h.cx, p.sizes);
  h.v.historyRowClick(p, 'm1', h.cx, p.sizes); expect(clicks).toEqual([row.id, 'm1']);
  h.step(); const next = h.v.history.snapshot;
  h.v.historyRowClick(p, 'm1', h.cx, p.sizes); expect(clicks).toHaveLength(2);
  h.v.historyRowClick(next, 'm1', h.cx, next.sizes); expect(clicks).toHaveLength(3);
});

test('a synthetic new news event changes ordering, and Find refreshes changed news text', () => {
  const h = fixture('coordinator', false);
  const ready = { ...h.own, status: 'ready', ready_at: at + 3000, summary: 'Initial result' };
  h.v.spaceTasks = [ready, h.other]; h.step(); const p = h.v.history.snapshot;
  expect(p.rows.some((r: any) => r.kind === 'tasknews' && r.what === 'ready')).toBe(true);
  const done = { ...ready, status: 'done', done_at: at + 5000 };
  h.v.spaceTasks = [done, h.other]; h.request(); expect(h.v.history.snapshot === p).toBe(true);
  h.drain(); let next = h.v.history.snapshot;
  expect(next.rows.filter((r: any) => r.kind === 'tasknews').map((r: any) => r.what)).toEqual(['started', 'ready', 'done']);
  expect(next.rows.filter((r: any) => r.kind === 'tasknews').map((r: any) => r.at)).toEqual([at + 2000, at + 3000, at + 5000]);
  h.v.findQuery = () => 'Updated result'; h.step(); expect(h.v.history.snapshot.findTotal).toBe(0);
  h.v.spaceTasks = [{ ...done, summary: 'Updated result' }, h.other]; h.step(); next = h.v.history.snapshot;
  expect(next.findTotal).toBe(1); expect(next.index.get(next.found[0].id).text).toBe('Updated result');
});

test('changes with no rendered news difference keep the same transaction and never force bottom scroll', () => {
  const h = fixture('coordinator', true), p = h.plan, before = h.metrics();
  // A task that is already started still has no ready line; an irrelevant
  // summary or transition of a task in another space has nothing to paint.
  h.v.spaceTasks = [{ ...h.own, status: 'needs', summary: 'Not ready' }, { ...h.other, status: 'ready', ready_at: at+10000 }];
  h.step(); expect(h.v.history.snapshot === p).toBe(true);
  expect(h.metrics().scrolls).toBe(before.scrolls); expect(h.metrics().keys).toBe(before.keys);
});

for (const role of ['coordinator','feature','worker']) test(`${role}: log bookkeeping bytes alone do not rebuild displayed history`, async () => {
  const h=fixture(role,true), p=h.plan, conv=h.v.conv, before=h.metrics();
  h.v.records=[];h.v.readEpoch=1;h.v.path="/fixture";h.v.end=100;h.v.logIdentity="1:2";
  h.v.byteReceipt={path:h.v.path,identity:[[h.v.path,"1:2",null,""]],observed:[[h.v.path,"1:2",100,"1","1"]],
    start:0,end:100,size:100,spans:[[0,100,"0".repeat(64),1]]};h.step();
  const stable=h.v.history.snapshot, start=h.metrics();
  // Actual pull() path: the reader advanced through bytes that LOG omitted.
  for(let i=1;i<=3;i++){
    h.v.log=async()=>{
      const end=100+i*10,start=h.v.end,receipt={...h.v.byteReceipt,end,size:end,observed:[[h.v.path,"1:2",end,"1","1"]],spans:[...h.v.byteReceipt.spans,[start,end,"0".repeat(64),1]]};
      return {code:0,stdout:`T ${end} ${start} ${end} 1:2\n#\t${start}\t0\t0\n#receipt\t${JSON.stringify(receipt)}\n#done\n`};
    };
    await h.v.pull(h.cx);expect(h.v.end).toBe(100+i*10);expect(h.v.conv).toBe(conv);
    h.step();
  }
  const end=h.metrics();
  console.log('bookkeeping metrics',JSON.stringify({role, rows:p.rows.length,keys:end.keys-start.keys,guesses:end.guesses-start.guesses,scrolls:end.scrolls-start.scrolls}));
  expect(h.v.history.snapshot===stable).toBe(true);expect(end.keys).toBe(start.keys);expect(end.scrolls).toBe(start.scrolls);
  expect(h.v.measureGen).toBe(before.generation);
});


test('SHEP-107 replay: measured preparation under delayed task scheduling', () => {
  for(const delayed of [false,true]) {
    const h=fixture('coordinator',false); const original=h.plan;
    let clock=0,renderRequests=0,steps=0,commits=0,maxStep=0,totalStep=0;
    const start=h.metrics(); let last=h.v.history.snapshot;
    const req=()=>{renderRequests++;h.request()};
    const advance=()=>{const a=performance.now();h.one();const elapsed=performance.now()-a;maxStep=Math.max(maxStep,elapsed);totalStep+=elapsed;steps++;clock+=delayed?20:1;if(h.v.history.snapshot!==last){commits++;last=h.v.history.snapshot;}};
    for(let n=0;n<5;n++){clock+=8000;h.v.spaceTasks=[{...h.own,report:{done:n,left:4-n}},h.other];req();while(h.jobs.length)advance();}
    const quiet=h.metrics();const quietCommits=commits, quietSteps=steps;expect(h.v.history.snapshot).toBe(original);
    const eventAt=clock; h.v.conv={items:[...messages(),{kind:'agent',id:'new-reply',text:'First synthetic reply',at:at+200000}]};req();
    // While an actual plan is in flight, deliver a real stream edit, a tool update, and unrelated progress.
    advance();const streamAt=clock;h.v.conv={items:[...messages(),{kind:'agent',id:'new-reply',text:'Final synthetic reply',at:at+200000},{kind:'tools',id:'new-tool',at:at+201000,steps:[{id:'command',line:'Read synthetic fixture',out:4}]}]};
    h.v.spaceTasks=[{...h.own,report:{done:99}},h.other];req();
    let firstLatency=null,finalLatency=null;
    let guard=20000;
    while(h.jobs.length&&guard--){advance();const x=h.v.history.snapshot.index.get('new-reply');if(x&&firstLatency===null)firstLatency=clock-eventAt;if(x?.text==='Final synthetic reply'&&finalLatency===null)finalLatency=clock-streamAt;}
    expect(guard).toBeGreaterThan(0);expect(h.v.history.snapshot.index.get('new-reply').text).toBe('Final synthetic reply');expect(h.v.history.snapshot.index.get('new-tool')).toBeDefined();
    const oldKey=original.keys[original.positions.get('m1')];expect(h.v.history.snapshot.keys[h.v.history.snapshot.positions.get('m1')]).toBe(oldKey);
    const end=h.metrics();
    console.log('audit preparation',JSON.stringify({mode:delayed?'delayed':'idle',renderRequests,quietSteps,quietCommits,quietKeys:quiet.keys-start.keys,quietNotifies:quiet.notifies-start.notifies,steps,commits,newKeys:end.keys-quiet.keys,guesses:end.guesses-quiet.guesses,notifies:end.notifies-start.notifies,firstLatencyMs:firstLatency,finalLatencyMs:finalLatency,simClockMs:clock,stepCpuMs:+totalStep.toFixed(2),maxStepCpuMs:+maxStep.toFixed(2),preservedScroll:end.scrolls===start.scrolls}));
  }
});

// SHEP-107 v2 visibility schedule: same 519-row Assistant, first plan unit,
// state switch, four quiet progress events, latest event, reveal. The 1/20ms
// unit costs are injected (not JS/GPUI wall time); freeze Preparation.step's
// clock to compare the actual visit budgets across runs, not CPU contention.
for (const delay of [1,20]) for (const variant of ['off-tab','off-space','zoomed-away','layout-hidden','visible-unfocused','covered','split-companion','ambiguous-copy','ambiguous-hidden']) {
  test(`hidden preparation replay: ${variant}, ${delay}ms units`,()=>{
    // Keep work pending across the first real 4096-visit callback. A short
    // transcript can finish before exclusion and never exercise suspension.
    const history = () => messages(1600);
    const env=model();
    if(variant.startsWith('ambiguous'))Object.assign(env.other,{mod:'chat'});
    if(variant==='layout-hidden'){
      Object.assign(env.target,{mod:undefined,terminal:'inert-terminal'});
      node(env.tree,'panel-body').active='tasks';node(env.tree,'tasks').active='tasks-thread';node(env.tree,'tasks-thread-body').active='tasks-thread-chat';
    }
    const h=fixture('coordinator',false,env.native,history()), ready={...h.own,status:'ready',ready_at:at+3000,summary:'Synthetic ready'};
    h.v.draw=()=>h.request();
    if(variant==='layout-hidden'){
      // Actual top-level render binds the PanelHost, then the nested Chat
      // receives that identity (PanelHost.swap is separately exercised).
      const root=historyHost([],()=>null,()=>1,{...env.native,props:()=>({panel:true})});
      root.v.host={head:false};root.v.draw=()=>null;root.v.render(root.cx);
      h.v.inner=true;h.v.presentationMount=root.v.host.presentationMount??null;
    }
    h.v.render(h.cx);h.drain();
    if(variant==='split-companion')Object.assign(env.other,{mod:'chat'}); // added after exact bind
    h.v.spaceTasks=[ready,h.other];h.step();
    const old=h.v.history.snapshot,row=old.rows.find((r:any)=>r.kind==='tasknews'&&r.accept), start=h.metrics();
    const range={...h.v.range},top=h.v.scrollTop,scroll=h.v.scroll, draft={value:'Unsent draft',selection:[2,5]};h.v.draft=draft;
    const before=h.v.history.step.bind(h.v.history);let units=0;
    h.v.history.step=(limit:number)=>{units++;return before(limit,()=>0);};
    env.clearReads();
    let now=0,renderRequests=0,scheduled=0,visible=true,presentationNotifies=0,reviewClicks=0,hiddenCommits=0,commits=0,latestAt:number|null=null;
    const absent=['off-tab','off-space','zoomed-away','layout-hidden','ambiguous-hidden'].includes(variant), definite=absent&&variant!=='ambiguous-hidden';
    const request=()=>{if(visible){renderRequests++;h.v.render(h.cx)}};
    const advance=()=>{const p=h.v.history.snapshot;h.one();now+=delay;scheduled++;
      if(h.v.history.snapshot!==p){commits++;if(!visible)hiddenCommits++;}
      if(visible&&latestAt===null&&h.v.history.snapshot?.index.get('reply')?.text==='Latest update hidden or visible')latestAt=now;
    };
    const drain=()=>{let left=10000;while(h.jobs.length&&left--)advance();expect(left).toBeGreaterThan(0);};
    h.v.clickRow=()=>reviewClicks++;
    h.v.conv={items:[...history(),{id:'reply',kind:'agent',at:at+200000,text:'First update'}]};request();advance();
    expect(h.v.history.busy).toBe(true); // The exclusion must interrupt actual pending work.
    visible=!absent;env.hide(variant==='ambiguous-hidden'?'off-tab':variant);if(variant==='layout-hidden')node(env.tree,'tasks-thread-body').active='tasks-thread-pr';
    h.v.spaceTasks=[{...ready,status:'deferred'},h.other];
    h.v.conv={items:[...history(),{id:'reply',kind:'agent',at:at+200000,text:'Second update'}]};
    h.v.historyRowClick(old,row.id,h.cx,old.sizes);expect(reviewClicks).toBe(0);
    const beforeHideUnits=units, beforeHideNotifies=h.metrics().notifies;
    presentationNotifies++;request();drain();
    const hiddenUnits=units-beforeHideUnits, hiddenPrepNotifies=h.metrics().notifies-beforeHideNotifies;
    const quietBefore=units;
    for(let i=0;i<4;i++){now+=1000;h.v.spaceTasks=[{...ready,status:'deferred',report:{done:i}},h.other];presentationNotifies++;request();drain();}
    const quietUnits=units-quietBefore,eventAt=now;
    h.v.conv={items:[...history(),{id:'reply',kind:'agent',at:at+200000,text:'Latest update hidden or visible'}]};presentationNotifies++;request();drain();
    const beforeReveal=h.v.history.snapshot.index.get('reply')?.text??null, beforeCommits=commits;
    now+=1000;const reveal=now;visible=true;env.reveal();if(variant==='layout-hidden')node(env.tree,'tasks-thread-body').active='tasks-thread-chat';request();drain();const p=h.v.history.snapshot;
    const report={variant,stepMs:delay,modelDurationMs:now,renderRequests,scheduled,units,hiddenUnits:absent?hiddenUnits:0,hiddenCommits,hiddenPrepNotifies:absent?hiddenPrepNotifies:0,
      prepNotifies:h.metrics().notifies-start.notifies,independentDataNotifies:presentationNotifies,quietUnits,beforeReveal,
      visibleEventLatencyMs:absent?null:(latestAt??now)-eventAt,catchUpAfterRevealMs:now-reveal,revealCommits:commits-beforeCommits,staleReviewCalls:reviewClicks,
      visibilityReads:env.visibilityReads(),preservedViewport:h.v.scroll===scroll&&h.v.scrollTop===top,retainedDraft:h.v.draft===draft};
    console.log('visibility replay',JSON.stringify(report));
    expect(p.index.get('reply').text).toBe('Latest update hidden or visible');expect(p.index.get(row.id).accept).toBe(false);
    expect(h.v.range).toEqual(range);expect(h.v.scrollTop).toBe(top);expect(h.v.scroll).toBe(scroll);expect(h.v.draft).toBe(draft);
    expect(p.keys[p.positions.get('m1')]).toBe(old.keys[old.positions.get('m1')]);expect(quietUnits).toBe(0);
    if(definite){expect(hiddenUnits).toBe(0);expect(hiddenCommits).toBe(0);expect(hiddenPrepNotifies).toBe(1);expect(beforeReveal).toBeNull();expect(commits-beforeCommits).toBe(1);}
    else if(absent){expect(hiddenUnits).toBeGreaterThan(0);expect(hiddenCommits).toBe(2);expect(commits-beforeCommits).toBe(1);}
    else {expect(beforeReveal).toBe('Latest update hidden or visible');expect(now-reveal).toBe(0);expect(latestAt).not.toBeNull();}
    if(variant.startsWith('ambiguous'))expect(h.v.presentationMount).toBeNull();
    if(!absent)expect(env.visibilityReads().panes).toBe(0); // no redundant full pane samples for an active unzoomed tab
    if(definite&&variant!=='layout-hidden')expect(env.visibilityReads().panes).toBe(1); // only the exclusion boundary
  });
}


test('a queued preparation retry survives exclusion; an unchanged failure does not spin',()=>{
  const env=model(),h=historyHost(messages(),()=>null,()=>1,env.native);
  h.v.draw=()=>h.request();h.v.render(h.cx);h.drain();const old=h.v.history.snapshot,original=h.v.rowPlan;
  h.v.rowPlan=function*(){yield;throw Error('synthetic preparation failure');};
  h.v.conv={items:[...messages(),{kind:'agent',id:'latest',text:'New reply'}]};h.request();h.drain();
  expect(h.v.preparationError.error).toBe('synthetic preparation failure');expect(h.v.history.snapshot).toBe(old);
  h.request();expect(h.jobs).toHaveLength(0); // same failure is not a retry loop
  h.v.rowPlan=original;h.v.retryPreparation(h.cx);expect(h.jobs.length).toBeGreaterThan(0);
  env.hide('off-tab');h.drain();expect(h.v.history.snapshot).toBe(old);expect(h.v.preparationError.error).toBe('synthetic preparation failure');
  env.reveal();h.v.render(h.cx);h.drain();expect(h.v.preparationError).toBeNull();
  expect(h.v.history.snapshot.index.get('latest').text).toBe('New reply');
  const plan=h.v.history.snapshot;h.v.render(h.cx);expect(h.jobs).toHaveLength(0);expect(h.v.history.snapshot).toBe(plan);
});
