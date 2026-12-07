// Drive the actual native button, dialog and exec adapter using the documented
// millisecond exec contract and the same in-memory owners as the web tests.
// No native process, owner helper, link, stop or settings write is performed.
import { beforeEach, expect, mock, test } from 'bun:test'
import { fakeHerdr } from '../../service/fake-herdr'
import { fakeGpuiKit, fakeGpuiBase, built, handler, byId } from '../../service/fake-gpui'
import { fakeOwners, fixtureScope } from '../fixtures/reboot-ui-owners'
import { CHECKPOINT, STOP_NOW } from '../../core/reboot-ui.js'

const SLOW_MS = 90
const DEADLINE_MS = 45_000
type Call = { argv: string[], on: string | null, timeout: number, kind: string, op: string, payload: any, delay: number }
let f: ReturnType<typeof fakeOwners>, calls: Call[], overlay: any, stored: Map<string, string>, closed: string[]
let timeoutBefore: (c: Call) => boolean
const timeoutError = (ms: number) => Error('hc.exec took more then ' + ms / 1000 + ' sec')
mock.module('gpui-kit', () => fakeGpuiKit())
mock.module('gpui-base', () => fakeGpuiBase())
mock.module('herdr', () => fakeHerdr({
  props: () => overlay.props,
  openOverlay: (p: any) => { overlay = { ...p, props: { ...p.props, overlay: 'fixture-overlay' } } },
  closeOverlay: (id: string) => closed.push(id),
  theme: () => new Proxy({}, { get: () => '#444444' }),
  settings: () => ({}),
  hc: (args: string[]) => f.io.hc(args),
  exec: async (command: string, args: string[], opts: { on: string | null, timeout: number }) => {
    const argv = [command, ...args]
    const kind = argv[2].match(/reboot-([a-z-]+)/)?.[1]
    if (!kind || command !== 'sh' || args[0] !== '-c') throw Error('Unexpected native exec')
    const payload = kind === 'inventory' ? null : JSON.parse(argv[4])
    const op = payload?.op ?? 'inventory'
    // Both the controller-open read and actual owner inventories/journal
    // calls take longer than the old native deadline. Scale only injected
    // timeout faults, not the regression's slow-helper wait.
    const delay = !calls.length || ['inventory', 'freeze', 'reconcile'].includes(op) ? SLOW_MS : 0
    const call = { argv, kind, op, payload, on: opts.on, timeout: opts.timeout, delay }
    calls.push(call)
    if (timeoutBefore(call)) throw timeoutError(opts.timeout)
    await Bun.sleep(Math.min(delay, opts.timeout))
    if (delay > opts.timeout) throw timeoutError(opts.timeout)
    try { return await f.io.invoke(argv, opts.on) }
    catch (e) {
      // The fake owner recorded an uncertain stop claim, but its reply
      // was lost. Model a transport timeout rather than an owner refusal.
      if (e instanceof Error && e.message === 'Lost stop reply') throw timeoutError(opts.timeout)
      throw e
    }
  },
}))
const { RebootDialog, rebootButton, readRecordedPreparation, CleanupDialog, cleanupButton, readCleanup } = await import('../../mods/spaces-chat/reboot.js')
beforeEach(() => {
  f = fakeOwners(); calls = []; overlay = null; stored = new Map(); closed = []; timeoutBefore = () => false
  ;(globalThis as any).localStorage = { getItem: (k: string) => stored.get(k), setItem: (k: string, v: string) => stored.set(k, v) }
})

const text = (el: any): string => typeof el === 'string' ? el : (el?.kids ?? []).map(text).join(' ')
const theme = new Proxy({}, { get: () => '#444444' })
function harness(scope = fixtureScope.slice(0, 1)) {
  const button = rebootButton('fixture-reboot', scope, theme, false, scope.length > 1)
  let work: Promise<void>, notifications = 0
  const cx = { notify: () => { notifications++ }, stop_propagation() {}, timer: { after() {} },
    spawn: (fn: any) => { work = fn(cx) } }
  handler(button, 'on_click')!({}, cx)
  expect(overlay).toMatchObject({ mod: 'spaces-chat', props: { view: 'reboot', scope } })
  const dialog: any = new RebootDialog()
  dialog.init(cx)
  const draw = () => { built.length = 0; return text(dialog.render(cx)) }
  const action = (label: string) => {
    draw()
    return built.find(e => e.calls.some(([n, a]: [string, any[]]) => n === 'accessibility_label' && a[0] === label))
  }
  const click = (label: string) => { const el = action(label); expect(el).toBeDefined(); const cb = handler(el, 'on_click'); expect(cb).toBeDefined(); cb!({}, cx) }
  const settle = async () => { await work!; expect(dialog.busy).toBe(false) }
  const choose = async (label: string) => { click(label); await settle() }
  return { dialog, draw, action, click, settle, choose, cx, notifications: () => notifications }
}

for (const scope of [fixtureScope.slice(0, 1), fixtureScope.slice(0, 3)]) {
  const linked = scope.length > 1
  test('slow native open, preview and owner journals: ' + (linked ? 'local + linked alias' : 'local only'), async () => {
    const h = harness(scope)
    expect(h.dialog.busy).toBe(true)
    expect(h.draw()).toContain('Reading saved preparation')
    expect(handler(byId('reboot-close'), 'on_click')).toBeUndefined()
    // A pending promise lets the caller render and handle events. Duplicate
    // activation and closing during the call cannot launch another action.
    await Bun.sleep(10)
    expect(h.dialog.busy).toBe(true)
    h.dialog.go({ op: 'open' }, h.cx); h.dialog.closeDialog()
    expect(closed).toEqual([])
    expect(calls).toHaveLength(1)
    await h.settle()
    console.log(`Native open (${linked ? 'local + linked' : 'local'}): exec timeout=${calls[0].timeout} ms, helper delay=${calls[0].delay} ms; ${h.dialog.error || 'opened successfully'}`)
    expect(h.dialog.error).toBe('')
    expect(h.dialog.view).toMatchObject({ state: null, revision: 0 })
    expect(h.notifications()).toBeGreaterThan(1)
    h.click('Prepare for reboot')
    expect(h.dialog.busy).toBe(true)
    expect(h.draw()).toContain('Checking owner receipts')
    expect(handler(h.action('Prepare for reboot'), 'on_click')).toBeUndefined()
    await h.settle()
    expect(h.dialog.view.state.mode).toBe(CHECKPOINT)
    expect(h.dialog.view.state.owners.map((o: any) => o.owner)).toEqual(linked ? ['core-local', 'core-peer'] : ['core-local'])
    expect(calls.filter(c => c.kind === 'inventory').map(c => c.on).sort()).toEqual(linked ? [null, 'peer'].sort() : [null])
    expect(h.draw()).toContain(linked ? '3 observed managed agent(s)' : '2 observed managed agent(s)')
    expect(f.calls.every(c => ['status', 'inventory'].includes(c.op))).toBe(true)
    await h.choose('Hold managed starts')
    await h.choose('Freeze exact target preview')
    await h.choose('Refresh verification')
    expect(h.dialog.view.state.ready).toBe(false)
    expect(h.dialog.view.state.phase).toBe('prepared')
    expect(calls.some(c => c.op === 'reconcile' && c.delay === SLOW_MS)).toBe(true)
    expect(h.draw()).toContain('Preparation asks each supported verified agent')
    expect(f.calls.some(c => ['confirm', 'stop', 'resume', 'rearm'].includes(c.op))).toBe(false)
    expect(calls.every(c => c.timeout === DEADLINE_MS)).toBe(true)
    expect(new Set(calls.map(c => c.on))).toEqual(new Set(linked ? [null, 'peer'] : [null]))
    console.log(`Preview and journals: ${calls.filter(c=>c.delay === SLOW_MS).length} slow calls; routes=${linked ? 'local, peer (alias deduplicated)' : 'local only'}; no stop or resume`)
    await readRecordedPreparation()
    expect(stored.get('reboot.recorded')).toBe('yes')
    expect(calls.at(-1)).toMatchObject({ kind:'ui-state', op:'get', on:null, timeout:DEADLINE_MS })
  })
}

test('a timed-out open clears loading, reports the error and permits only deliberate reopen', async () => {
  timeoutBefore = c => c.kind === 'ui-state' && c.op === 'get'
  const h = harness()
  await h.settle()
  expect(h.draw()).toContain(timeoutError(DEADLINE_MS).message)
  expect(h.dialog.view).toBeNull()
  expect(h.action('Prepare for reboot')).toBeUndefined()
  expect(calls).toHaveLength(1)
  expect(f.calls).toEqual([])
  timeoutBefore = () => false
  h.click('Reopen')
  expect(h.dialog.error).toBe('')
  expect(h.draw()).toContain('Reading saved preparation')
  await h.settle()
  expect(h.dialog.view.state).toBeNull()
  expect(calls.map(c => c.op)).toEqual(['get', 'get'])
  expect(h.action('Prepare for reboot')).toBeDefined()
  h.dialog.closeDialog()
  expect(closed).toEqual(['fixture-overlay'])
})

test('lost controller receipt after a linked stop permits inspection, never a duplicate stop', async () => {
  const h = harness(fixtureScope.slice(0, 3))
  await h.settle()
  await h.choose('Stop now · best effort')
  expect(h.dialog.view.state.mode).toBe(STOP_NOW)
  await h.choose('Hold managed starts')
  await h.choose('Freeze exact target preview')
  expect(h.action('Stop Feature Assistant t1 · best effort')).toBeUndefined()
  await h.choose('Confirm 3 verified targets · best effort')
  expect(f.calls.filter(c => c.op === 'stop')).toHaveLength(0)
  // Stop is applied in fake memory, but the final controller write times
  // out before returning. Its durable pending marker is still present.
  timeoutBefore = c => c.kind === 'ui-state' && c.op === 'put' && !c.payload.value?.pending
  h.click('Stop Feature Assistant t1 · best effort')
  h.dialog.go({ op:'stop' }, h.cx) // double activation during pending work
  await h.settle()
  expect(h.dialog.view).toBeNull()
  expect(h.draw()).toContain(timeoutError(DEADLINE_MS).message)
  expect(f.stored().pending).toMatchObject({ op:'stop', owner:'core-peer', target:'c'.repeat(64) })
  expect(f.calls.filter(c => c.op === 'stop')).toEqual([{ op:'stop', owner:'core-peer', target:'c'.repeat(64) }])
  const after = f.calls.length
  timeoutBefore = () => false
  await h.choose('Reopen')
  expect(h.draw()).toContain('Never replay it')
  expect(h.action('Stop Feature Assistant t1 · best effort')).toBeUndefined()
  expect(h.dialog.view.state.ready).toBe(false)
  expect(f.calls).toHaveLength(after) // open reads ONLY the saved controller
  await h.choose('Inspect unknown action')
  expect(f.calls.slice(after).length).toBeGreaterThan(0)
  expect(f.calls.slice(after).every(c => c.op === 'status')).toBe(true)
  expect(h.dialog.view.state.pending.op).toBe('stop')
  expect(h.dialog.view.state.plan.invalidated).toBe(true)
  expect(h.action('Stop Feature Assistant t1 · best effort')).toBeUndefined()
  expect(f.calls.filter(c => c.op === 'stop')).toHaveLength(1)
  expect(calls.every(c => c.timeout === DEADLINE_MS)).toBe(true)
  console.log('Lost final receipt: 1 fake linked stop; reopen read controller; inspection used status only; stop still unavailable')
})

test('lost owner stop reply invalidates confirmation and exposes the uncertain claim on refresh', async () => {
  const h = harness()
  await h.settle()
  await h.choose('Stop now · best effort')
  await h.choose('Hold managed starts')
  await h.choose('Freeze exact target preview')
  await h.choose('Confirm 2 verified targets · best effort')
  f.loseStop()
  await h.choose('Stop Assistant t1 · best effort')
  expect(h.draw()).toContain('Action refused or outcome unknown: ' + timeoutError(DEADLINE_MS).message)
  expect(h.dialog.view.state.plan.invalidated).toBe(true)
  expect(h.dialog.view.state.confirmation).toBeNull()
  expect(h.action('Stop Task Worker t2 · best effort')).toBeUndefined()
  const after = f.calls.length
  await h.choose('Refresh verification')
  expect(f.calls.slice(after).every(c => ['status', 'reconcile'].includes(c.op))).toBe(true)
  expect(h.dialog.view.state.details['core-local'].admission.claim).toMatchObject({ kind:'reboot-stop', phase:'uncertain' })
  expect(h.dialog.view.state.ready).toBe(false)
  expect(h.action('Stop Assistant t1 · best effort')).toBeUndefined()
  expect(h.action('Stop Task Worker t2 · best effort')).toBeUndefined()
  expect(f.calls.filter(c => c.op === 'stop')).toHaveLength(1)
  expect(calls.every(c => c.timeout === DEADLINE_MS)).toBe(true)
  console.log('Lost owner reply: confirmation invalidated; refresh used status/reconcile; 1 fake local stop, unresolved claim retained')
})

test('native cleanup heading states, exact confirmation, Cancel and duplicate activation', async () => {
  const scope=fixtureScope.slice(0,1)
  const heading=(view:any,collapsed=false)=>cleanupButton('fixture-cleanup',scope,theme,view,collapsed,true)
  const ctx={stop_propagation(){},notify(){},timer:{after(){}},spawn:(fn:any)=>{work=fn(ctx)}}
  let work:Promise<void>
  const clean=await readCleanup(scope)
  const disabled=heading(clean,true)
  expect(disabled.calls).toContainEqual(['accessibility_label',['Release reboot hold for Spaces · No reboot hold or disarms']])
  expect(handler(disabled,'on_key_down')).toBeUndefined()
  handler(disabled,'on_click')!({},ctx)
  expect(overlay).toBeNull()
  const o=f.state['core-local']
  o.last={operation:'released-demo'};o.revision++
  o.lanes.scheduler=null
  const released=await readCleanup(scope)
  const active=heading(released,true)
  expect(handler(active,'on_key_down')).toBeDefined()
  handler(active,'on_click')!({},ctx)
  expect(overlay.props).toMatchObject({view:'reboot-cleanup',scope})
  let dialog:any=new CleanupDialog()
  dialog.init(ctx);await work!
  expect(text(dialog.render(ctx))).toContain('Released preparation released-demo · Restore scheduler')
  dialog.closeDialog()
  expect(o.lanes.scheduler).toBeNull()
  expect(f.calls.filter(c=>c.op==='cleanup')).toHaveLength(0)
  dialog=new CleanupDialog();dialog.init(ctx);await work!
  built.length=0;dialog.render(ctx)
  const confirm=byId('cleanup-confirm')
  handler(confirm,'on_click')!({},ctx)
  dialog.go(true,ctx)
  await work!
  expect(dialog.error).toBe('')
  expect(f.calls.filter(c=>c.op==='cleanup')).toHaveLength(1)
  expect(text(dialog.render(ctx))).toContain('No hold or disarms')
  expect(handler(heading(await readCleanup(scope)),'on_key_down')).toBeUndefined()
})
