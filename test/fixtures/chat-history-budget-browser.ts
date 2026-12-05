// Measure the existing task Chromium renderer. No live data or action APIs.
// Use the same browser, fixture, dimensions and repetitions for both revisions.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { writeFileSync } from 'node:fs'
const [cdp, base, output, repsArg = '4', filter = 'all', mode = 'measure'] = process.argv.slice(2)
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const browser = await chromium.connectOverCDP(cdp)
const page = browser.contexts().flatMap(c => c.pages()).find(p => new URL(p.url()).origin === base)
assert(page, 'Open the loopback fixture in the task browser first')
const results: any[] = []
const profile = mode === 'profile'
const cdpSession = profile ? await page.context().newCDPSession(page) : undefined
await cdpSession?.send('Performance.enable')
const metrics = async () => Object.fromEntries((await cdpSession?.send('Performance.getMetrics'))?.metrics.map(m => [m.name, m.value]) ?? [])
const stats = (xs: number[]) => {
  const a = [...xs].sort((a, b) => a - b)
  return { n: a.length, p50: a[Math.ceil(a.length * .5) - 1] ?? 0, p95: a[Math.ceil(a.length * .95) - 1] ?? 0, max: a.at(-1) ?? 0, total: a.reduce((sum, x) => sum + x, 0) }
}
try {
  for (const messages of [600, 60]) for (const tasks of [500, 50]) for (const width of [1280, 390]) {
    if (filter !== 'all' && filter !== `${messages}-${tasks}-${width}`) continue
    let shape: { rows: number; nodes: number; contained: number } | undefined
    const sums: Record<string, number[]> = { idleFrame: [], idleTimer: [], idleLong: [], frame: [], timer: [], long: [], dom: [], settled: [], tailAck: [], tailServer: [], progress: [], progressServer: [], cold: [] }
    for (let rep = 0; rep < Number(repsArg); rep++) {
      const reset = await page.request.post(base + '/fixture/control', { data: { kind: 'reset', messages, tasks } })
      assert(reset.ok()); const { expected } = await reset.json()
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
      const coldAt = performance.now()
      await page.goto(base+'/?place=fixture'); await page.locator('[data-chat="p:fixture"][data-msg="tail"]').waitFor()
      sums.cold.push(performance.now() - coldAt)
      await page.evaluate(() => document.fonts.ready.then(() => null)); await page.waitForTimeout(650)
      const before = await metrics()
      const result = await page.evaluate(async ({ expected, rep, profile }) => {
        const ids = () => [...document.querySelectorAll<HTMLElement>('[data-messages] [data-chat="p:fixture"][data-msg]')].map(n => n.dataset.msg)
        if (JSON.stringify(ids()) !== JSON.stringify(expected)) throw Error('Initial order mismatch: ' + ids().length + ' vs ' + expected.length)
        const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
        const tail = document.querySelector('[data-chat="p:fixture"][data-msg="tail"]')!
        const probe = async (work: () => Promise<void>) => {
          const frame: number[] = [], timer: number[] = [], long: number[] = []
          let last = performance.now(), frameId = 0, empty = 0
          const follow = (at: number) => { frame.push(at - last); last = at; if (!tail.isConnected || !tail.textContent) empty++; frameId = requestAnimationFrame(follow) }
          frameId = requestAnimationFrame(follow)
          let due = performance.now() + 16
          const clock = setInterval(() => { const at = performance.now(); timer.push(Math.max(0, at - due)); due = at + 16 }, 16)
          const ob = new PerformanceObserver(list => { for (const e of list.getEntries()) long.push(e.duration) })
          ob.observe({ entryTypes: ['longtask'] })
          try { await work(); await sleep(100) } finally { clearInterval(clock); cancelAnimationFrame(frameId); for (const e of ob.takeRecords()) long.push(e.duration); ob.disconnect() }
          return { frame, timer, long, empty }
        }
        const idle = await probe(() => sleep(1600))
        const dom: number[] = [], settled: number[] = [], tailAck: number[] = [], tailServer: number[] = [], progress: number[] = [], progressServer: number[] = [], wireToDom: number[] = []
        if (profile) performance.clearMeasures()
        const control = async (kind: string, n: number) => { const r = await fetch('/fixture/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, n }) }); if (!r.ok) throw Error('fixture control failed'); return (await r.json()).handlerMs as number }
        const busy = await probe(async () => {
          for (let n = 1; n <= 12; n++) {
            const seq = rep * 12 + n, at = performance.now()
            // Start observing concurrently with the POST. The actual first rAF
            // carrying the exact new text is the DOM observation, not an extra
            // frame after the HTTP acknowledgement. Keep that conservative
            // settled-frame measure and the server/ack durations separately.
            const delivery = control('stream', seq).then(ms => { tailServer.push(ms); tailAck.push(performance.now() - at) })
            const want = `Synthetic reply streaming ${seq}.`
            do {
              if (performance.now() - at > 5000) throw Error('Missing tail update ' + seq)
              await new Promise(requestAnimationFrame)
            } while (!tail.textContent?.includes(want))
            const observed = performance.now()
            dom.push(observed - at)
            if (profile) {
              const parse = performance.getEntriesByName('chat.parse').at(-1)
              if (parse && parse.startTime >= at) wireToDom.push(observed - parse.startTime)
            }
            await delivery
            await new Promise(requestAnimationFrame)
            settled.push(performance.now() - at)
            await sleep(80)
            if (n % 2 === 0) { const at = performance.now(); progressServer.push(await control('progress', n)); await new Promise(requestAnimationFrame); progress.push(performance.now() - at); await sleep(80) }
          }
        })
        if (JSON.stringify(ids()) !== JSON.stringify(expected)) throw Error('Final order mismatch')
        const stages = profile ? performance.getEntriesByType('measure').filter(e => e.name.startsWith('chat.')).map(e => ({ name: e.name, ms: e.duration })) : []
        return { idle, busy, dom, settled, tailAck, tailServer, progress, progressServer, wireToDom, stages, rows: ids().length, nodes: document.querySelectorAll('*').length, contained: document.querySelectorAll('[data-arrive][style*=content-visibility]').length }
      }, { expected, rep, profile })
      if (profile) {
        const after = await metrics()
        for (const k of ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration']) (sums[k] ??= []).push((after[k] - before[k]) * 1000)
        ;(sums.wireToDom ??= []).push(...result.wireToDom)
        for (const { name, ms } of result.stages) (sums[name] ??= []).push(ms)
      }
      assert.equal(result.idle.empty + result.busy.empty, 0)
      shape = { rows: result.rows, nodes: result.nodes, contained: result.contained }
      for (const [key, values] of Object.entries({ idleFrame: result.idle.frame, idleTimer: result.idle.timer, idleLong: result.idle.long, frame: result.busy.frame, timer: result.busy.timer, long: result.busy.long, dom: result.dom, settled: result.settled, tailAck: result.tailAck, tailServer: result.tailServer, progress: result.progress, progressServer: result.progressServer })) sums[key].push(...values)
      console.log(`${messages}+${tasks} @${width} trial ${rep+1}: ${JSON.stringify({ ...shape, long: stats(result.busy.long), frame: stats(result.busy.frame), dom: stats(result.dom) })}`)
    }
    results.push({ messages, tasks, width, ...shape, ...Object.fromEntries(Object.entries(sums).map(([k,v]) => [k,stats(v)])) })
    writeFileSync(output, JSON.stringify(results, null, 2))
  }
} finally { await browser.close() }
