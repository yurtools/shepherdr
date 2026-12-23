import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as presentation from '../core/permission-presentation.js';
import * as asks from '../core/asks.js';
import * as nativeRequests from '../mods/chat/native-requests.js';
import { historyHost } from './chat-preparation.test';
import { model } from '../test/fixtures/chat-presentation';
import { columnEdges, innerOf, PERMISSION_GAP, PERMISSION_HEIGHT } from '../mods/chat/permission-layout.js';

const stripsSource = readFileSync(new URL('../mods/chat/strips.js', import.meta.url), 'utf8')
  .replace(/^import .*\n/gm, '').replace(/^export \{.*\n/gm, '').replace(/^export /gm, '');
const strips = new Function('innerOf', stripsSource + '\nreturn {sig,hit,innerOf};')(innerOf);

// Use the real card implementations. Only native input/keyboard handles and
// secret storage are inert; no Chat init, permission delivery or vault is run.
function cards() {
  const inputs: any[] = [], handlers: any[] = [], sent: any[] = [];
  const InputState = { new() {
    const box: any = { text: '', reads: 0, events: {}, value() { box.reads++; return box.text; },
      on(name: string, fn: any) { box.events[name] = fn; }, focus() {}, release() {}, set_masked() {},
      set_value(text: string) { box.text = text; }, change(text: string, cx: any) { box.text = text; box.events.change?.({}, cx); } };
    inputs.push(box); return box;
  } };
  const div = () => { let el: any; el = new Proxy({}, { get: (_t, key) => key === 'on_key_down' ? (fn: any) => { handlers.push(fn); return el; } : () => el }); return el; };
  const strip = (file: string) => readFileSync(new URL(`../mods/chat/${file}`, import.meta.url), 'utf8').replace(/^import .*\n/gm, '').replace(/^export /gm, '');
  // Even the real permission control factories can be used here: their only
  // delivery/dialog dependencies are inert counters, never a helper process.
  const approval = new Function('appHome', 'approvalCall', 'approvalDialog', 'toast', 'plainError', 'requestHash',
    strip('approval-cards.js') + '\nreturn {adviceControl,cancelAdviceControl,rememberedControls};')(
    () => '/synthetic', async (command: string) => { sent.push([command]); return {}; },
    (_command: string, ask: any) => sent.push(['dialog', ask.id]), () => {}, String, asks.requestHash);
  const deps: any = { ...asks, ...presentation, ...nativeRequests, InputState, div, ...approval };
  const { AskCards, headStrip } = new Function(...Object.keys(deps), strip('cards.js') + '\nreturn {AskCards,headStrip};')(...Object.values(deps));
  const secrets = { asksOf: () => [], levels: () => [{ scope: 'space', label: 'This space' }, { scope: 'machine', label: 'This machine' }],
    scopeKey: (level: any) => level.scope, keep: async () => {}, decline: async () => {} };
  const SecretCards = new Function('InputState', 'secrets', 'terminals', 'headStrip', 'green', strip('secret-card.js') + '\nreturn SecretCards;')(InputState, secrets, () => [], headStrip, () => '#000');
  const owner = () => new AskCards({ startPermission: (_ask:any,_action:string,cx:any,run:any) => cx.spawn(run), reply: (...a: any[]) => sent.push(a), toTerminal() {}, chatAbout() {} }, { focus() {} });
  return { owner, secret: new SecretCards(), inputs, handlers, sent };
}

const question = (id: string) => ({ id, at: 1772946000000, words: { kind: 'questions', questions: [
  { text: 'First choice', options: [{ name: 'First' }, { name: 'Second' }], multi: false },
  { text: 'Second choice', options: [{ name: 'Preview', preview: 'The preview' }], multi: false },
] }, req: {} });

function host(sharedRead: (key: string) => any = () => null, zoom = () => 1, native: Record<string, any> = {}) {
  const f = cards(), h = historyHost([{ kind: 'agent', id: 'text', text: 'A stable answer' }], sharedRead, zoom, native);
  const own = question('own'), worker = { ...question('worker'), ref: 'TASK-1' }, codex = question('codex');
  // The fixture has already verified its synthetic transcript and own-hook
  // sample. Separate request-transaction tests exercise real lane freshness.
  h.v.chatRead={phase:'ready'};
  h.v.askRead={phase:'ready',get scope(){return h.v.askScope();}};
  h.v.verifyAskDecision=async()=>{};
  Object.assign(h.v, { cards: f.owner(), workerCards: f.owner(), codexCards: f.owner(), secretCards: f.secret,
    asks: [own], wasks: [worker], codexCard: () => codex, cli: () => 'Codex', seenAt: () => 1772946000000, afterNews: (_ref: string, at: number) => at });
  delete h.v.timelinePlan;
  const pending: Promise<any>[] = []; h.cx.spawn = (fn: any) => { const p = fn(h.cx); pending.push(p); return p; };
  const rows = (id: string) => h.v.rows().filter((r: any) => r.blk === `card:${id}`).map((r: any) => r.s);
  const update = () => { h.request(); h.drain(); expect(h.v.error).toBeUndefined(); };
  update();
  return { ...h, f, rows, update, pending, own, worker, codex };
}

test('real own, worker and Codex cards refresh click, keyboard, Other and Submit state', () => {
  const h = host();
  for (const [name, ask] of [['cards', h.own], ['workerCards', h.worker], ['codexCards', h.codex]] as const) {
    const owner = h.v[name], first = h.rows(ask.id).find((s: any) => s.key === 'q0-0');
    first.fn(h.cx); h.update(); expect(h.rows(ask.id).find((s: any) => s.key === 'q1')).toBeDefined();
    owner.pressed(ask); owner.sink(name); h.f.handlers.at(-1)({ key: 'left' }, { ...h.cx, stop_propagation() {} }); h.update();
    expect(h.rows(ask.id).find((s: any) => s.key === 'q0-0').on).toBe(true);
    h.rows(ask.id).find((s: any) => s.key === 'q0-other').fn(h.cx); h.update();
    const box = h.rows(ask.id).find((s: any) => s.key === 'q0-box').state;
    box.change('An answer', h.cx); owner.go(ask, 1); h.update();
    h.rows(ask.id).find((s: any) => s.key === 'q1-0').fn(h.cx); owner.go(ask, 2); h.update();
    expect(h.rows(ask.id).find((s: any) => s.key === 'review0').answer).toBe('An answer');
    expect(h.rows(ask.id).find((s: any) => s.key === 'submit').ctls[0].disabled).toBe(false);
  }
  const before = h.f.inputs.reduce((n, b) => n + b.reads, 0), plan = h.v.history.snapshot;
  for (let n = 0; n < 20; n++) h.request();
  expect(h.v.history.snapshot).toBe(plan); expect(h.jobs).toHaveLength(0);
  expect(h.f.inputs.reduce((n, b) => n + b.reads, 0)).toBe(before);
});

test('long detail Show all and single-question Other readiness refresh without replacing the input', () => {
  const h = host(); h.v.asks = [{ id: 'permission', req: {}, words: { kind: 'permission', title: 'Read', detail: 'Line\n'.repeat(20) } }]; h.update();
  expect(h.rows('permission').find((s: any) => s.key === 'detail').clip).toBe(180);
  h.rows('permission').find((s: any) => s.key === 'head-actions').ctls.find((l: any) => l.label === 'Show all').fn(); h.update();
  expect(h.rows('permission').find((s: any) => s.key === 'detail').clip).toBeNull();
  const ask = question('single'); ask.words.questions = ask.words.questions.slice(0, 1); h.v.asks = [ask]; h.update();
  h.rows('single').find((s: any) => s.key === 'q0-other').fn(h.cx); h.update();
  const box = h.rows('single').find((s: any) => s.key === 'q0-box').state;
  expect(h.rows('single').find((s: any) => s.key === 'submit').ctls[0].disabled).toBe(true);
  box.change('Typed words', h.cx); const old = h.v.history.snapshot; h.request();
  expect(h.v.history.snapshot).toBe(old); expect(h.jobs).toHaveLength(0);
  expect(h.rows('single').find((s: any) => s.key === 'q0-box').state).toBe(box);
  expect(h.rows('single').find((s: any) => s.key === 'submit').ctls[0].disabled).toBe(false);
});

test('a native choice and Submit stay clickable through an unrelated conversation refresh', () => {
  const h = host(undefined, undefined, {strips}), ask = question('single');
  ask.words.questions.length = 1;
  bindQuestion(ask);
  Object.assign(ask, {sourceAddress:h.v.addr, sourceEpoch:h.v.readEpoch});
  h.v.asks = [ask]; h.v.cardW = new Map(); h.update();
  const inner = innerOf(columnEdges(h.v.width, h.v.column()));
  const painted = new Map([['authority', h.v.decisionRevision]]);
  const initial = h.v.history.snapshot, option = initial.rows.find((r:any) => r.ask === ask && r.s.key === 'q0-0');
  down(h, initial, inner.right - 3, 1, h.v.width, painted);
  h.v.conv = {items: [...h.v.conv.items, {kind:'agent', id:'append', text:'Another message'}]};
  h.update();
  const current = h.v.history.snapshot;
  expect(current).not.toBe(initial);
  h.v.historyRowClick(initial, option.id, h.cx, initial.sizes, painted);
  expect(h.rows(ask.id).find((s:any) => s.key === 'q0-0').on).toBe(true);
  const submit = actionRow(current, ask, 'Submit');
  expect(submit.s.ctls[0].disabled).toBe(false);
  h.request(); expect(h.jobs).toHaveLength(0);
  down(h, current, inner.right - 40, 1, h.v.width, painted);
  h.v.asks = [{...ask}]; h.update();
  h.v.historyRowClick(current, submit.id, h.cx, current.sizes, painted);
  expect(h.f.sent).toHaveLength(0);
  const fresh = h.v.history.snapshot;
  down(h, fresh, inner.right - 40, 1, h.v.width, painted);
  h.v.historyRowClick(fresh, submit.id, h.cx, fresh.sizes, painted);
  expect(h.f.sent).toHaveLength(1);
  expect(JSON.parse(h.f.sent[0][1]).hookSpecificOutput.decision.updatedInput.answers).toEqual({'First choice':'First'});
});

test('the final multi-select or custom answer has a visible route to review and submit', () => {
  for (const multi of [true, false]) {
    const h = host(), ask = h.own, owner = h.v.cards;
    ask.words.questions[1].multi = multi;
    ask.words.questions[1].options = [{name:'Standard'}, {name:'Alternate'}];
    bindQuestion(ask);
    owner.pick(ask, 0, 0); h.update();
    const review = () => h.rows(ask.id).find((s:any) => s.key === 'next1').ctls[0];
    expect(review().label).toBe('Review answers'); expect(review().disabled).toBe(true);
    if (multi) owner.pick(ask, 1, 0);
    else {
      owner.openOther(ask, 1, h.cx); h.update();
      h.rows(ask.id).find((s:any) => s.key === 'q1-box').state.change('Custom', h.cx);
    }
    expect(review().disabled).toBe(false);
    review().fn(); h.update();
    expect(h.rows(ask.id).find((s:any) => s.key === 'review1').answer).toBe(multi ? 'Standard' : 'Custom');
    owner.key(ask, {key:'enter'}, {...h.cx, stop_propagation() {}});
    expect(h.f.sent).toHaveLength(1);
  }
});

function bindQuestion(ask: ReturnType<typeof question>) {
  ask.req = {tool_name:'AskUserQuestion', tool_input:{questions:ask.words.questions.map(q => ({
    question:q.text, header:q.text, multiSelect:q.multi, options:q.options.map(o => ({label:o.name, description:o.name})),
  }))}};
}

test('a hook question shows Sending immediately, blocks duplicate Submit and preserves answers on failure', async () => {
  const deliveries: string[] = [], errors: string[] = [];
  const h = host(undefined, undefined, {answerAsk: async (_dir:any, _id:string, reply:string) => deliveries.push(reply),
    toast: ({body}:any) => errors.push(body), setShared: () => {}});
  const ask = question('single'); ask.words.questions.length = 1; bindQuestion(ask);
  Object.assign(ask, {sourceAddress:h.v.addr, sourceEpoch:h.v.readEpoch});
  h.v.asks = [ask]; h.v.wasks = [];
  const owner = h.v.cards;
  owner.host.retainDraft = true;
  owner.host.sending = (a:any) => h.v.questionAnswers?.has(h.v.humanQuestionKey(a));
  owner.host.reply = (a:any, text:string, cx:any) => h.v.submitHumanQuestion(a,text,'Answered',cx,false);
  h.v.readRequests = async () => {};
  let fail!: (error:Error) => void, attempts = 0;
  h.v.verifyAskDecision = () => ++attempts === 1 ? new Promise((_resolve, reject) => {fail = reject;}) : Promise.resolve({});
  h.update();
  const plan = h.v.history.snapshot, submit = actionRow(plan,ask,'Submit').s.ctls[0];
  owner.pick(ask,0,0);
  submit.fn(h.cx);
  expect(submit.label).toBe('Sending…'); expect(submit.disabled).toBe(true);
  submit.fn(h.cx); expect(attempts).toBe(1);
  h.request(); expect(h.v.history.snapshot).toBe(plan); expect(h.jobs).toHaveLength(0);
  fail(new Error('Request changed')); await Promise.all(h.pending);
  expect(errors).toEqual(['Request changed']); expect(deliveries).toHaveLength(0);
  expect(submit.label).toBe('Submit'); expect(submit.disabled).toBe(false);
  submit.fn(h.cx); await Promise.all(h.pending);
  expect(deliveries).toHaveLength(1);
  expect(JSON.parse(deliveries[0]).hookSpecificOutput.decision.updatedInput.answers).toEqual({'First choice':'First'});
});

test('real secret cards refresh box creation, readiness, scope, busy and error presentation', async () => {
  const h = host(), ask = { address: 'fixture', name: 'SYNTHETIC', why: 'Fixture only' }, owner = h.v.secretCards;
  h.v.sasks = [ask]; owner.prepare([ask], h.cx); h.drain(); h.update();
  const rows = () => h.rows('s:SYNTHETIC');
  const box = rows().find((s: any) => s.key === 'box').state;
  expect(rows().find((s: any) => s.key === 'actions').ctls[1].disabled).toBe(true);
  box.change('synthetic fixture', h.cx); h.update(); expect(rows().find((s: any) => s.key === 'actions').ctls[1].disabled).toBe(false);
  rows().find((s: any) => s.key === 'for').ctls[1].fn(); h.update(); expect(rows().find((s: any) => s.key === 'for').ctls[1].on).toBe(true);
  owner.save(ask, h.cx); h.update(); expect(rows().find((s: any) => s.key === 'actions').ctls[1].label).toBe('Saving…');
  await Promise.all(h.pending); h.update(); expect(rows().find((s: any) => s.key === 'actions').ctls[1].label).toBe('Save');
  owner.save(ask, h.cx); h.update(); expect(rows().find((s: any) => s.key === 'note').text).toBe('Paste the value first.');
});

test('cached own, worker and Codex keyboard sinks refuse keys after context invalidation', () => {
  const h = host();
  for (const [name, ask] of [['cards', h.own], ['workerCards', h.worker], ['codexCards', h.codex]] as const) {
    const owner = h.v[name], plan = h.v.history.snapshot; owner.pressed(ask);
    owner.sink(name, () => h.v.historyCurrent(plan)); const key = h.f.handlers.at(-1);
    h.v.path = 'other'; key({ key: 'right' }, { ...h.cx, stop_propagation() {} });
    expect(owner.state(ask).step).toBe(0); h.v.path = 'fixture';
  }
  const source = readFileSync(new URL('../mods/chat/main.js', import.meta.url), 'utf8');
  for (const name of ['cards', 'workerCards', 'codexCards']) expect(source).toContain(`this.${name}.sink(`);
});

test('retained permission strips visibly disable controls when their callback context is stale', () => {
  const h = host();
  const ask = { id: 'fixture.1.1', req: { tool_name: 'Read', tool_input: { file_path: 'synthetic.txt' } },
    words: { kind: 'permission', title: 'Read a synthetic file', detail: 'synthetic.txt' },
    approval: { state: 'person', attention: true, text: 'Waiting for your decision' },
    sourceAddress: 'fixture' };
  h.v.asks = [ask]; h.update();
  const plan = h.v.history.snapshot;
  const row = plan.rows.find((r: any) => r.blk === `card:${ask.id}` && r.s.key === 'actions');
  const visible = () => h.v.permissionPresentation?.(plan, row)?.s ?? row.s;
  expect(visible().ctls[0].disabled).not.toBe(true);
  h.v.asks = [{ ...ask, approval: { ...ask.approval, state: 'assistant', attention: false, text: 'Waiting for review' } }];
  h.request();
  expect(h.v.history.snapshot).toBe(plan);
  expect(h.v.historyCurrent(plan)).toBe(false);
  let calls = 0;
  h.v.historyEvent(plan, () => calls++)();
  expect(calls).toBe(0);
  // On accepted main this still paints Allow once as enabled, despite the
  // event above being rejected.
  expect(visible().ctls[0].disabled).toBe(true);
  const head = plan.index.get(`cs:card:${ask.id}:head`);
  expect(h.v.permissionPresentation(plan, head).s.updating).toBe(true);
  expect(h.v.permissionPresentation(plan, head).s.who).toBe(head.s.who);
  expect(visible().ctls[0].fn).toBeNull();
  h.drain();
  const fresh = h.v.history.snapshot;
  const updated = fresh.index.get(row.id);
  expect(h.v.permissionPresentation(fresh, updated).s.ctls[0].disabled).not.toBe(true);
});

function permission(id = 'fixture.1.1', extra: any = {}) {
  const req = {tool_name: 'Read', tool_input: {file_path: 'synthetic.txt'}, session_id: 'synthetic-session'};
  return {id, req, requestHash: asks.requestHash(req),
    words: {kind: 'permission', title: 'Read a synthetic file', detail: 'synthetic.txt'},
    approval: {state: 'person', attention: true, text: 'Waiting for your decision'},
    sourceAddress: 'fixture', ...extra};
}

const copiedTask = (feature: string|null=null) => ({id:1,key:'repo#1',ref:'TASK-1',folder:'/repo',space:'space',feature,title:'Task',live:[{address:'worker'}]});
const copiedTerminal = (task: any) => ({address:'worker',created_ms:1,pid:2,state:'live',cwd:'/repo',labels:{'herdr.task':task.key,'herdr.task.space':task.space,...(task.feature?{'herdr.feature':task.feature}:{})}});
function copiedRow(ask:any,terminal:any){return {id:ask.id,terminal:ask.terminal,requestHash:ask.requestHash,approval:ask.approval,owner:nativeRequests.requestOwner(terminal),receiptKey:'synthetic-receipt'};}
function bindCopied(h:any,ask:any,row:any,task:any){Object.assign(ask,{owner:row.owner,inboxIdentity:nativeRequests.requestIdentity(row),inboxRevision:1,receiptKey:row.receiptKey,copiedScope:h.v.copiedAskScope(),taskBinding:nativeRequests.copiedTaskBinding(task)});}
const inbox = (rows:any[]) => ({phase:'ready',revision:1,rows,closed:[]});

function actionRow(plan: any, ask: any, label: string) {
  const row = plan.rows.find((r: any) => r.ask === ask && r.s.ctls?.some((c: any) => c.label === label));
  if (!row) throw Error(`Synthetic control not found: ${label}`);
  return row;
}

function slot(h: any, row: any, label: string) {
  const inner = innerOf(columnEdges(h.v.width, h.v.column()));
  let x = inner.left;
  for (const c of row.s.ctls) {
    if (c.label === label) return {left: x, right: x + c.width, center: x + c.width / 2};
    x += c.width + PERMISSION_GAP;
  }
  throw Error('Missing synthetic slot');
}

function paint(h:any,plan:any) {
  const painted = new Map<any,any>([["authority",h.v.decisionRevision]]);
  for (const row of plan.rows.filter((r:any)=>r.permission)) {
    const presented=h.v.permissionPresentation(plan,row),live=!!h.v.currentPermissionRow(plan,row);
    painted.set(row.id,live);painted.set(row.blk,live);
    if (presented.s.ctls) painted.set(`${row.id}:actions`,presented.s.ctls.filter((c:any)=>!c.disabled&&c.fn).map((c:any)=>c.id));
  }
  return painted;
}

function down(h: any, plan: any, x: number, zoom = 1, width = h.v.width, painted = paint(h,plan)) {
  const e = {position: {x: 100 + x * zoom, y: 200}, local_position: {x: x * zoom, y: 10 * zoom},
    bounds: {width: width * zoom}};
  h.v.noteHistoryPress(plan,e,h.cx,painted);
  h.v.notePress(e); // the same down event bubbles to the pane
}

test('delegated operation stays quiet until a deliberate frame-bound intervention',async()=>{
  const h=host(),ask=permission();
  ask.approval=asks.permissionStatus(ask.req,{version:1,request_hash:ask.requestHash,state:'assistant',reviewer:'feature',delivery:'sent',expires:Date.now()/1000+300});
  h.v.asks=[ask];h.v.wasks=[];h.update();
  const plan=h.v.history.snapshot,rows=plan.rows.filter((r:any)=>r.ask===ask);
  expect(rows.every((r:any)=>r.s.quiet)).toBe(true);
  expect(rows.flatMap((r:any)=>r.s.ctls??[]).map((c:any)=>c.label)).toEqual(['Decide myself']);
  const row=actionRow(plan,ask,'Decide myself');
  down(h,plan,slot(h,row,'Decide myself').center);
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
  expect(h.f.sent).toEqual([]);h.update();
  const expanded=h.v.history.snapshot;
  expect(actionRow(expanded,ask,'Allow once')).toBeDefined();
  expect(expanded.rows.some((r:any)=>r.ask===ask&&r.s.text?.includes('first valid decision wins'))).toBe(true);
  expect(ask.approval.attention).toBe(false);
  ask.approval=asks.permissionStatus(ask.req,{version:1,request_hash:ask.requestHash,state:'person',reason:'assistant-asked'});
  h.v.asks=[{...ask}];h.update();
  expect(actionRow(h.v.history.snapshot,h.v.asks[0],'Deny')).toBeDefined();
  expect(h.v.asks[0].approval.attention).toBe(true);
  expect(h.f.sent).toEqual([]);
});

test('permission first click, without any width measurements, uses the painted slots at each layout and zoom', async () => {
  let zoom = 1;
  const h = host(() => null, () => zoom), ask = permission();
  h.v.asks = [ask]; h.v.wasks = [];
  for (const [width,column,z] of [[1000,964,1],[1480,760,1.7],[330,294,1.7],[260,240,0.85],[600,564,1]]) {
    h.v.width = width; h.v.column = () => column; zoom = z; h.v.measureGen = (h.v.measureGen ?? 0) + 1;
    h.v.cardW = new Map(); // no off-screen text size callbacks have run
    h.update();
    const plan = h.v.history.snapshot;
    for (const label of ['Allow once','Deny','Advice','Allow for this task','Create rule…','Delegate decision'] as const) {
      const row = actionRow(plan,ask,label), {center} = slot(h,row,label);
      expect(h.v.permissionPresentation(plan,row)).toBe(row);
      expect(plan.sizes[plan.positions.get(row.id)]).toBe(PERMISSION_HEIGHT);
      const before = h.f.sent.length;
      // The native list identifies the row independent of the scroll estimate.
      h.v.scrollTop = 5000;
      down(h,plan,center,z);
      h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
      await Promise.all(h.pending);
      expect(h.f.sent).toHaveLength(before+1);
      expect(h.v.cards.keyed).toBe(ask);
      if (label === 'Allow once' || label === 'Deny') {
        expect(h.f.sent.at(-1)[0]).toBe(ask);
        expect(JSON.parse(h.f.sent.at(-1)[1]).hookSpecificOutput.decision.behavior).toBe(label === 'Allow once' ? 'allow' : 'deny');
      } else expect(h.f.sent.at(-1)[0]).toBe({'Advice':'advice','Allow for this task':'grant','Create rule…':'dialog','Delegate decision':'review'}[label]);
      // One native press cannot invoke the callback twice.
      h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
      expect(h.f.sent).toHaveLength(before+1);
    }
  }
});

test('permission slots reject gaps, margins, absent or stale press coordinates, dragging and pending measurement', () => {
  const h=host(), ask=permission(); h.v.asks=[ask]; h.v.wasks=[]; h.update();
  const plan=h.v.history.snapshot, row=actionRow(plan,ask,'Allow once'), a=slot(h,row,'Allow once');
  const click=()=>h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
  h.v.paneMeasured=false;
  expect(h.v.permissionPresentation(plan,row).s.ctls.every((c:any)=>c.disabled)).toBe(true);
  down(h,plan,a.center);click();expect(h.f.sent).toHaveLength(0);
  h.v.paneMeasured=true;
  for(const x of [a.left-1,a.right+PERMISSION_GAP/2,h.v.width-5]){
    down(h,plan,x);click();expect(h.f.sent).toHaveLength(0);
  }
  h.v.noteHistoryPress(plan,{local_position:{y:10}});click();expect(h.f.sent).toHaveLength(0);
  const oldWidth=h.v.width;
  down(h,plan,a.center,1,h.v.width-100);click();expect(h.f.sent).toHaveLength(0);
  expect(h.v.width).toBe(oldWidth-100);
  h.v.width=oldWidth;
  down(h,plan,a.center);h.v.pressMoved=true;click();expect(h.f.sent).toHaveLength(0);
  h.v.pressMoved=false;down(h,plan,a.center);
  h.v.notePress({position:{x:0,y:0},local_position:{x:0,y:0}});click();expect(h.f.sent).toHaveLength(0);
  down(h,plan,a.center);click();expect(h.f.sent).toHaveLength(1);
  down(h,plan,a.right+PERMISSION_GAP-0.25);click();expect(h.f.sent).toHaveLength(1);
  down(h,plan,a.right+PERMISSION_GAP+0.25);click();expect(h.f.sent).toHaveLength(2);
  expect(JSON.parse(h.f.sent.at(-1)[1]).hookSpecificOutput.decision.behavior).toBe('deny');
  h.v.width=150;h.v.column=()=>240;h.update();
  expect(h.v.rows().some((r:any)=>r.s?.key==='permission-narrow')).toBe(true);
  expect(h.v.rows().some((r:any)=>r.s?.kind==='permission-controls')).toBe(false);
});

test('a disabled painted permission frame stays inert even if it becomes current before click delivery', () => {
  const h=host(),ask=permission();h.v.asks=[ask];h.v.wasks=[];h.update();
  const plan=h.v.history.snapshot,row=actionRow(plan,ask,'Allow once'), x=slot(h,row,'Allow once').center;
  h.v.paneMeasured=false;
  const disabled=paint(h,plan);
  expect(disabled.get(row.id)).toBe(false);
  h.v.paneMeasured=true; // same width; old paint is still on screen
  down(h,plan,x,1,h.v.width,disabled);
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
  expect(h.f.sent).toHaveLength(0);
  down(h,plan,x);
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
  expect(h.f.sent).toHaveLength(1);
  expect(h.v.historyKeyCurrent(plan,ask,h.v.cards,disabled)).toBe(false);
  expect(h.v.historyKeyCurrent(plan,ask,h.v.cards,paint(h,plan))).toBe(true);
});

test('long permission detail expands and folds on the first press of the visible link after scrolling', () => {
  const h=host(),ask=permission();
  ask.words.detail='Synthetic line\n'.repeat(40);
  h.v.asks=[ask];h.v.wasks=[];h.update();
  for (const [label,clip] of [['Show all',null],['Show less',180]] as const) {
    const plan=h.v.history.snapshot,row=actionRow(plan,ask,label);
    h.v.scrollTop=2500;
    down(h,plan,slot(h,row,label).center);
    h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
    expect(h.v.permissionPresentation(plan,row).s.ctls.every((c:any)=>c.disabled)).toBe(true);
    h.update();
    expect(h.rows(ask.id).find((s:any)=>s.key==='detail').clip).toBe(clip);
  }
  expect(h.f.sent).toHaveLength(0);
});

test('first permission click survives a source-only redraw but refuses changed context, replaced payload and a closed view', () => {
  const h=host(), ask=permission();h.v.asks=[ask];h.v.wasks=[];h.update();
  let plan=h.v.history.snapshot,row=actionRow(plan,ask,'Allow once');
  down(h,plan,slot(h,row,'Allow once').center);
  h.v.conv={items:[{kind:'agent',id:'new',text:'Another line'}]};h.request();h.drain();
  expect(h.v.history.snapshot).not.toBe(plan);
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent).toHaveLength(1);
  plan=h.v.history.snapshot;row=actionRow(plan,ask,'Allow once');
  down(h,plan,slot(h,row,'Allow once').center);
  h.v.width-=60;h.request();
  expect(h.v.permissionPresentation(plan,row).s.ctls[0].disabled).toBe(true);
  // Even when the width returns, the old context epoch was invalidated.
  h.v.width+=60;h.request();h.drain();
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent).toHaveLength(1);
  plan=h.v.history.snapshot;row=actionRow(plan,ask,'Allow once');
  down(h,plan,slot(h,row,'Allow once').center);
  h.v.asks=[{...ask}];h.request();h.drain();
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent).toHaveLength(1);
  const replacement=h.v.asks[0];plan=h.v.history.snapshot;row=actionRow(plan,replacement,'Allow once');
  down(h,plan,slot(h,row,'Allow once').center);
  replacement.req.tool_input.file_path='replacement.txt';
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent).toHaveLength(1);
  replacement.req.tool_input.file_path='synthetic.txt';
  down(h,plan,slot(h,row,'Allow once').center);h.v.path='another conversation';
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent).toHaveLength(1);
  h.v.path='fixture';h.update();plan=h.v.history.snapshot;row=actionRow(plan,replacement,'Allow once');
  down(h,plan,slot(h,row,'Allow once').center);h.v.clearHistory(true);
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent).toHaveLength(1);
});

test('painting many strips reads each permission once while the next click rechecks the live pane', () => {
  const h=host(),first=permission('fixture.1.1',{sourceEpoch:1}),second=permission('fixture.2.2',{sourceEpoch:1});
  let presentation={supported:true,active:true,token:'current-pane'},reads=0,checks=0,journal=0;
  h.v.presentationState=()=>{reads++;return presentation;};
  h.v.presentationVerified=(p:any=h.v.presentationState())=>p.active&&p.token===h.v.presentationRead;
  h.v.presentationBlocked=(p:any=h.v.presentationState())=>!p.active;
  Object.assign(h.v,{presentationRead:presentation.token,presentationRequests:presentation.token,asks:[first,second],wasks:[],readEpoch:1});
  first.words.detail='First synthetic line\n'.repeat(20);second.words.detail='Second synthetic line\n'.repeat(20);
  h.v.cards.host.presentation=()=>{journal++;return null;};
  h.update();const plan=h.v.history.snapshot;
  const check=h.v.permissionBindingCurrent.bind(h.v);h.v.permissionBindingCurrent=(...args:any[])=>{checks++;return check(...args);};
  const strips=plan.rows.filter((r:any)=>r.permission);
  expect(strips.length).toBeGreaterThan(8);
  reads=checks=journal=0;
  const snapshot=h.v.presentationState(),context=h.v.historyContext(snapshot);
  const paint=h.v.permissionPaint(plan,h.v.permissionContextCurrent(plan,snapshot,context),snapshot);
  expect(strips.every((row:any)=>paint(row).live)).toBe(true);
  expect([reads,checks,journal]).toEqual([1,2,2]);
  const action=actionRow(plan,first,'Allow once');
  down(h,plan,slot(h,action,'Allow once').center);
  // The host switches after the paint and press. Cached paint eligibility
  // must not authorize any click or keyboard action in the changed pane.
  presentation={supported:true,active:false,token:'other-pane'};
  h.v.historyRowClick(plan,action.id,h.cx,plan.sizes);
  expect(h.f.sent).toHaveLength(0);
  expect(h.v.currentPermissionRow(plan,action)).toBeNull();
});

test('worker permission buttons match the exact listed terminal, payload, current status and task, including before redraw', () => {
  const ask=permission('worker.1.1',{terminal:'worker',ref:'TASK-1',sourceAddress:undefined});
  const task=copiedTask(),terminal=copiedTerminal(task);
  let listed:any=copiedRow(ask,terminal);
  const h=host(key=>key===nativeRequests.INBOX_REQUESTS?inbox(listed?[listed]:[]):null,()=>1,{terminals:()=>[terminal]});
  h.v.asks=[];h.v.wasks=[ask];h.v.shownAsks=new Map([[ask.id,ask]]);h.v.answeredAsks=new Set();
  h.v.workerTasks=()=>new Map([['worker',task]]); bindCopied(h,ask,listed,task);
  h.update();
  let plan=h.v.history.snapshot,row=actionRow(plan,ask,'Deny');
  const press=()=>down(h,plan,slot(h,row,'Deny').center);
  const click=()=>h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
  expect(h.v.permissionPresentation(plan,row)).toBe(row);
  press();click();expect(h.f.sent).toHaveLength(1);
  const same=listed;
  for(const changed of [{...same,terminal:'different'},{...same,requestHash:'different'},null]){
    press();listed=changed;click();expect(h.f.sent).toHaveLength(1);
    expect(h.v.permissionPresentation(plan,row).s.ctls.every((c:any)=>c.disabled)).toBe(true);listed=same;
  }
  press();
  const next={...ask.approval,state:'assistant',text:'Waiting for review'};
  listed={...same,approval:next};ask.approval=next; // the cached worker object is modified in place
  click();expect(h.f.sent).toHaveLength(1);
  expect(h.v.permissionPresentation(plan,row).s.ctls.every((c:any)=>c.disabled)).toBe(true);
  h.update();plan=h.v.history.snapshot;row=actionRow(plan,ask,'Deny');
  press();click();expect(h.f.sent).toHaveLength(2);
  press();h.v.answeredAsks.add(ask.id);click();expect(h.f.sent).toHaveLength(2);
  h.v.answeredAsks.clear();press();h.v.shownAsks.set(ask.id,{...ask});click();expect(h.f.sent).toHaveLength(2);
  h.v.shownAsks.set(ask.id,ask);press();h.v.workerTasks=()=>new Map([['worker',{...task,folder:'/different-task-folder'}]]);click();expect(h.f.sent).toHaveLength(2);
  h.v.workerTasks=()=>new Map([['worker',{...task,ref:'TASK-2'}]]);expect(h.v.permissionPresentation(plan,row).s.ctls[0].disabled).toBe(true);
});

test('a same-terminal session change keeps its old permission unavailable even in newly prepared rows', () => {
  const h=host(), ask=permission('fixture.1.1',{sourceEpoch:1});
  Object.assign(h.v,{asks:[ask],wasks:[],readEpoch:1});h.update();
  let plan=h.v.history.snapshot,row=actionRow(plan,ask,'Allow once');
  expect(h.v.permissionPresentation(plan,row)).toBe(row);
  down(h,plan,slot(h,row,'Allow once').center);
  h.v.readEpoch++;h.v.path='replacement';h.update();
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent).toHaveLength(0);
  plan=h.v.history.snapshot;row=actionRow(plan,ask,'Allow once');
  expect(h.v.permissionPresentation(plan,row).s.ctls.every((c:any)=>c.disabled)).toBe(true);
  const current={...ask,sourceEpoch:2};h.v.asks=[current];h.update();
  plan=h.v.history.snapshot;row=actionRow(plan,current,'Allow once');
  down(h,plan,slot(h,row,'Allow once').center);
  h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent[0][0]).toBe(current);
});

test('refreshing an unchanged permission retains keyboard focus, but a replacement never inherits it', () => {
  const h=host(), ask=permission();h.v.asks=[ask];h.v.wasks=[];h.update();
  const owner=h.v.cards, oldPlan=h.v.history.snapshot;owner.pressed(ask,oldPlan);
  const refreshed={...ask,approval:{...ask.approval,state:'assistant',text:'Waiting for review'}};
  h.v.asks=[refreshed];owner.refreshPermissionFocus(h.v.asks);h.request();
  expect(owner.keyed).toBe(refreshed);
  expect(h.v.historyKeyCurrent(oldPlan,refreshed,owner)).toBe(false);
  h.drain();expect(h.v.historyKeyCurrent(h.v.history.snapshot,refreshed,owner)).toBe(true);
  h.v.feature='different-feature';h.update();
  expect(h.v.historyKeyCurrent(h.v.history.snapshot,refreshed,owner)).toBe(false);
  h.v.feature=undefined;h.update();
  expect(h.v.historyKeyCurrent(h.v.history.snapshot,refreshed,owner)).toBe(false);
  owner.pressed(refreshed,h.v.history.snapshot);
  const req={...ask.req,tool_input:{file_path:'other.txt'}};
  const replaced={...refreshed,req,requestHash:asks.requestHash(req)};
  h.v.asks=[replaced];owner.refreshPermissionFocus(h.v.asks);h.update();
  expect(owner.keyed).toBeNull();
  expect(h.v.historyKeyCurrent(h.v.history.snapshot,refreshed,owner)).toBe(false);
});

test('remote permission information and rule actions stay disabled, and keyboard Escape cannot answer a replaced card', () => {
  const h=host(), ask=permission('remote.1.1',{machine:'remote',sourceAddress:'remote/fixture'});
  Object.assign(h.v,{addr:'remote/fixture',machine:'remote',asks:[ask],wasks:[]});h.update();
  let plan=h.v.history.snapshot;
  for(const label of ['Advice','Allow for this task','Create rule…','Delegate decision']){
    const row=actionRow(plan,ask,label), c=row.s.ctls.find((c:any)=>c.label===label);
    expect(c.disabled).toBe(true);down(h,plan,slot(h,row,label).center);
    h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);expect(h.f.sent).toHaveLength(0);
  }
  const owner=h.v.cards;owner.pressed(ask,plan);
  owner.sink('permission',(keyed:any)=>h.v.historyKeyCurrent(plan,keyed,owner));
  const key=h.f.handlers.at(-1);
  expect(h.v.historyKeyCurrent(plan,ask,owner)).toBe(true);
  h.v.asks=[{...ask}];h.update();plan=h.v.history.snapshot;
  key({key:'escape'},{...h.cx,stop_propagation(){}});
  expect(h.f.sent).toHaveLength(0);
  const fresh=h.v.asks[0];owner.pressed(fresh,plan);
  key({key:'escape'},{...h.cx,stop_propagation(){}});
  expect(h.f.sent).toHaveLength(1);expect(h.f.sent[0][0]).toBe(fresh);
});

test('the first native press paints pending feedback in the retained rows, locks duplicates and preserves focus',async()=>{
  const h=host(), ask=permission();h.v.asks=[ask];h.v.wasks=[];
  let entries:any={},now=1000,release!:()=>void,dispatches=0;
  const journal=presentation.permissionJournal(()=>entries,(v:any)=>{entries=v;},()=>now);
  const key=presentation.permissionKey(ask.id,ask.requestHash)!;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const owner=h.v.cards, copied=h.v.workerCards;
  for(const o of [owner,copied])o.host.presentation=()=>journal.get(key);
  owner.host.reply=(a:any,_text:string,cx:any)=>{
    const attempt=journal.begin(key,'allow',a.approval);if(!attempt)return;
    dispatches++;cx.notify();cx.spawn(async(cx:any)=>{await hold;journal.finish(attempt,'delivered');cx.notify();});
  };
  h.update();const plan=h.v.history.snapshot,row=actionRow(plan,ask,'Allow once'),center=slot(h,row,'Allow once').center;
  const feedback=plan.rows.find((r:any)=>r.ask===ask&&r.s.key==='permission-feedback-decision');
  const beforeSize=plan.sizes[plan.positions.get(feedback.id)];
  const start=performance.now();down(h,plan,center);h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);
  expect(h.v.permissionPresentation(plan,feedback).s.text).toBe('Sending Allow once…');
  expect(performance.now()-start).toBeLessThan(100);
  expect(plan.sizes[plan.positions.get(feedback.id)]).toBe(beforeSize);
  expect(h.v.permissionPresentation(plan,row).s.ctls.find((c:any)=>c.label==='Allow once').disabled).toBe(true);
  for(let i=0;i<10;i++){down(h,plan,center);h.v.historyRowClick(plan,row.id,h.cx,plan.sizes);}
  expect(dispatches).toBe(1);expect(owner.keyed).toBe(ask);
  expect(copied.host.presentation(ask).decision.phase).toBe('sending');
  // Advice is a separate lane; an independent request cannot overwrite this card.
  expect(journal.begin(presentation.permissionKey('other',ask.requestHash),'advice',ask.approval)).not.toBeNull();
  release();await Promise.all(h.pending);
  expect(h.v.permissionPresentation(plan,feedback).s.text).toBe('Decision recorded: Allow once; checking request…');
  expect(owner.keyed).toBe(ask);expect(h.v.asks).toEqual([ask]);
  journal.reconcile(journal.observation(key),{state:'closed'});
  expect(h.v.permissionPresentation(plan,feedback).s.text).toBe('Request no longer waiting.');
});

test('a permission text reply that loses the submission race retains its card focus and reports refusal',()=>{
 const h=host(),ask=permission();h.v.asks=[ask];h.v.wasks=[];h.update();
 const cards=h.v.cards;cards.pressed(ask,h.v.history.snapshot);cards.host.reply=()=>false;
 expect(cards.replyWith(ask,'Synthetic note',h.cx)).toBe(false);
 expect(cards.keyed).toBe(ask);expect(h.v.asks).toEqual([ask]);
});

for (const role of ['coordinator','feature','worker']) test(`${role}: worker progress keeps permission information, secret input and keyed focus in the same timeline`, () => {
  const copied = role !== 'worker', feature = role === 'feature' ? 'feature-a' : null;
  const ask = copied ? permission('worker.1.1',{terminal:'worker',ref:'TASK-1',sourceAddress:undefined}) : permission();
  const task = {...copiedTask(feature),status:'working',started:1772946000000,live:[{address:'worker',status:'working'}],report:{text:'Working',left:10}};
  const terminal=copiedTerminal(task),listed=copiedRow(ask,terminal);
  const h=host(key=>key===nativeRequests.INBOX_REQUESTS&&copied?inbox([listed]):null,()=>1,{terminals:()=>[terminal]});
  const unrelated = {...task,id:2,key:'repo#2',ref:'TASK-2',space:'other',live:[{address:'other-worker',status:'working'}]};
  delete h.v.workerTasks; delete h.v.newsPlan;
  h.v.role = role; h.v.feature = feature; h.v.t.labels = {'herdr.role':role,'herdr.space':'space'};
  h.v.tasks = [task,unrelated]; h.v.spaceTasks = copied ? [task,unrelated] : undefined;
  h.v.asks = copied ? [] : [ask]; h.v.wasks = copied ? [ask] : [];
  h.v.shownAsks = new Map([[ask.id,ask]]); h.v.answeredAsks = new Set(); h.v.codexCard = () => null;
  if(copied)bindCopied(h,ask,listed,task);
  const secret = {address:'fixture',name:'SYNTHETIC',why:'Fixture only'};
  h.v.sasks = [secret]; h.v.secretCards.prepare([secret],h.cx); h.drain(); h.update();
  const p = h.v.history.snapshot, owner = copied ? h.v.workerCards : h.v.cards;
  const row = actionRow(p,ask,'Deny'), secretRow = p.index.get('cs:card:s:SYNTHETIC:box');
  expect(secretRow.s.state).toBeDefined();
  expect(p.rows.some((r:any)=>r.ask===ask&&r.s.key==='information-note')).toBe(true);
  owner.pressed(ask,p);
  const keyedFrame = owner.keyedFrame, input = secretRow.s.state;
  for(let i=0;i<4;i++) {
    const next = [task,unrelated].map(t=>({...t,report:{text:'Work update',left:9-i},live:t.live.map(a=>({...a,status:i%2?'idle':'working'}))}));
    h.v.tasks = structuredClone(next); if(copied)h.v.spaceTasks = structuredClone(next);
    h.update();
    expect(h.v.history.snapshot===p).toBe(true);
    expect(h.v.permissionPresentation(p,row)).toBe(row);
    expect(h.v.historyKeyCurrent(p,ask,owner)).toBe(true);
    expect(owner.keyedFrame).toBe(keyedFrame);
    expect(p.index.get(secretRow.id).s.state).toBe(input);
  }
  // A changed approval does need a new presentation; old controls cannot act.
  const nextApproval = {...ask.approval,state:'assistant',text:'Waiting for review'};
  ask.approval = nextApproval; listed.approval = nextApproval;
  if(!copied)h.v.asks = [{...ask}];
  h.request(); expect(h.v.history.snapshot===p).toBe(true);
  expect(h.v.permissionPresentation(p,row).s.ctls.every((c:any)=>c.disabled)).toBe(true);
  h.drain(); expect(h.v.history.snapshot!==p).toBe(true);
  const next = h.v.history.snapshot;
  expect(next.rows.some((r:any)=>r.s?.text==='Waiting for review')).toBe(true);
  expect(next.index.get(secretRow.id).s.state).toBe(input);
});

test('stale frame and press never revive after equal read recovery; a newly drawn frame can act',()=>{
  const h=host(),ask=permission();h.v.asks=[ask];h.v.wasks=[];h.v.decisionRevision=1;h.update();
  const p=h.v.history.snapshot,row=actionRow(p,ask,'Allow once'),x=slot(h,row,'Allow once').center;
  const old=paint(h,p);down(h,p,x,1,h.v.width,old);
  h.v.chatRead.phase='stale';h.v.decisionRevision++;
  expect(h.v.permissionPresentation(p,row).s.ctls.every((c:any)=>c.disabled)).toBe(true);
  h.v.chatRead.phase='ready';h.v.decisionRevision++;
  h.v.historyRowClick(p,row.id,h.cx,p.sizes);expect(h.f.sent).toHaveLength(0);
  down(h,p,x,1,h.v.width,old);h.v.historyRowClick(p,row.id,h.cx,p.sizes);expect(h.f.sent).toHaveLength(0);
  expect(h.v.history.snapshot).toBe(p);
  down(h,p,x);h.v.historyRowClick(p,row.id,h.cx,p.sizes);expect(h.f.sent).toHaveLength(1);
  h.v.askRead.phase='stale';h.v.decisionRevision++;
  expect(h.v.permissionPresentation(p,row).s.ctls.every((c:any)=>c.disabled)).toBe(true);
});


test('suspension retires a painted permission context; even identical recovery needs a new press',()=>{
  const env=model(),h=host(()=>null,()=>1,env.native),ask=permission();h.v.asks=[ask];h.v.wasks=[];h.update();
  h.v.draw=()=>h.request();h.v.render(h.cx);h.drain();
  const old=h.v.history.snapshot,row=actionRow(old,ask,'Allow once'),x=slot(h,row,'Allow once').center;
  const painted=paint(h,old);down(h,old,x,1,h.v.width,painted);
  // New source-only append creates an in-flight plan. The actual request is
  // identical and current: suspension itself, not a made-up approval change,
  // must fence the old pressed frame through reveal.
  h.v.conv={items:[...h.v.conv.items,{id:'new',kind:'agent',text:'Synthetic reply'}]};h.request();
  env.hide('off-tab');h.drain();expect(h.v.history.snapshot).toBe(old);
  expect(h.v.permissionPresentation(old,row).s.ctls[0].disabled).toBe(true);
  h.v.historyRowClick(old,row.id,h.cx,old.sizes,painted);expect(h.f.sent).toHaveLength(0);
  env.reveal();h.v.render(h.cx);h.drain();const fresh=h.v.history.snapshot;
  expect(fresh).not.toBe(old);expect(h.v.permissionContextCurrent(old)).toBe(false);
  // Delayed down/up from the pre-hide description cannot revive its context.
  down(h,old,x,1,h.v.width,painted);h.v.historyRowClick(old,row.id,h.cx,old.sizes,painted);expect(h.f.sent).toHaveLength(0);
  const current=actionRow(fresh,ask,'Allow once');down(h,fresh,slot(h,current,'Allow once').center);
  h.v.historyRowClick(fresh,current.id,h.cx,fresh.sizes);expect(h.f.sent).toHaveLength(1);
});
