// SHEP-134: actual browser interaction against the built app and only inert
// artifact-table-web.ts routes. No live replies, notes, permissions or agents.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { describe } from '../../core/markup.js'

const [cdp, base, shots] = process.argv.slice(2)
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const browser = await chromium.connectOverCDP(cdp)
try {
  const page = browser.contexts().flatMap(c => c.pages()).find(p => new URL(p.url()).origin === base)
  assert(page, 'Open the loopback artifact fixture in the task browser first')
  const actions = async () => await (await page.request.get(base + '/fixture/actions')).json() as any[]
  const dialog = page.getByRole('dialog', { name: 'Synthetic artifact · 1000 rows' })
  const table = dialog.locator('[data-block="results"]')
  const draft = dialog.locator('[data-block="draft"]')
  const next = table.getByRole('button', { name: 'Next table page' })
  const previous = table.getByRole('button', { name: 'Previous table page' })
  const rowText = (r: number, c: number, v: number) => `Cell-${r}-${c}${v === 2 ? '-v2' : ''}`
  const all = (v: number) => Array.from({ length: 1000 }, (_, r) => Array.from({ length: 8 }, (_, c) => rowText(r, c, v)))
  const assertPage = async (start: number, v: number) => {
    await table.getByText(`Rows ${start + 1}–${start + 40} of 1000`, { exact: true }).waitFor()
    const values = await table.locator('tbody td').allTextContents()
    assert.deepEqual(values, all(v).slice(start, start + 40).flat())
    assert.equal(await table.locator('thead th').count(), 8)
    assert.equal(await table.getAttribute('data-block'), 'results')
    return values
  }
  const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }) }
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    const name = width === 390 ? 'phone' : 'desktop'
    const from = (await actions()).length
    await page.setViewportSize({ width, height })
    await page.goto(base + '/?place=alpha&artifact=fixture-ui&v=2')
    await dialog.waitFor()
    await assertPage(0, 2)
    await shot(name + '-first')
    assert.equal(await previous.isDisabled(), true)
    // The scroller holds horizontal table overflow, not the version bar or
    // pager. On the phone the eighth column remains reachable.
    if (width === 390) {
      const reach = await table.locator('table').evaluate(el => {
        const scroller = el.parentElement!
        const outside = document.documentElement.scrollWidth <= innerWidth
        scroller.scrollLeft = scroller.scrollWidth
        const final = el.querySelector('tbody tr:first-child td:last-child')!.getBoundingClientRect()
        const rect = scroller.getBoundingClientRect()
        const inside = final.right <= rect.right + 1 && final.left >= rect.left - 1
        scroller.scrollLeft = 0
        return { outside, inside }
      })
      assert(reach.outside && reach.inside)
    }
    // Real keyboard activation and pointer clicks. Every last-page value is
    // read back, not only the first or last row label.
    const seen = await assertPage(0, 2)
    await next.focus(); await next.press('Enter')
    seen.push(...await assertPage(40, 2))
    for (let start = 80; start < 1000; start += 40) {
      await next.click()
      seen.push(...await assertPage(start, 2))
    }
    assert.deepEqual(seen, all(2).flat())
    assert.equal(await next.isDisabled(), true)
    await shot(name + '-last')
    // Copy through the existing clipboard helper, with no extra browser
    // permissions. Paste back into the fictional textarea, or inspect the
    // existing manual-copy fallback when the browser refuses clipboard APIs.
    await table.getByRole('button', { name: 'Copy all rows' }).click()
    const expected = [Array.from({ length: 8 }, (_, c) => 'Column ' + c), ...all(2)].map(r => r.join('\t')).join('\n')
    const note = draft.getByRole('textbox', { name: 'Note' })
    const copied = table.getByRole('button', { name: 'Copied all rows' })
    const manual = page.locator('textarea[readonly]').filter({ visible: true })
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Copied all rows') ||
      [...document.querySelectorAll('textarea[readonly]')].some(a => a.getClientRects().length))
    let copyProof = 'clipboard-paste'
    if (await copied.count()) {
      await note.focus()
      await page.keyboard.press('Control+v')
      assert.equal(await note.inputValue(), expected)
    } else {
      assert.equal(await manual.first().inputValue(), expected)
      await page.keyboard.press('Escape')
      copyProof = 'manual-copy-fallback'
    }
    await note.fill('Synthetic draft ' + name)
    await draft.getByRole('checkbox', { name: 'OK' }).check()
    const choice = dialog.locator('[data-block="pick"]')
    await choice.getByRole('button', { name: 'Yes', exact: true }).click()
    await choice.getByText('Yes · Sent', { exact: true }).waitFor()
    await table.getByRole('button', { name: 'First table page' }).click()
    await assertPage(0, 2)
    await next.click(); await assertPage(40, 2)
    assert.equal(await note.inputValue(), 'Synthetic draft ' + name)
    assert.equal(await draft.getByRole('checkbox', { name: 'OK' }).isChecked(), true)
    await choice.getByText('Yes · Sent', { exact: true }).waitFor()
    // Preserve the existing coordinate markup target and exact shown version.
    const cell = table.getByRole('cell', { name: rowText(40, 0, 2), exact: true })
    await cell.scrollIntoViewIfNeeded()
    await dialog.getByRole('button', { name: 'Mark up' }).click()
    const overlay = dialog.locator('.cursor-crosshair.touch-none')
    await overlay.waitFor()
    const box = await cell.boundingBox(), panel = await overlay.boundingBox()
    assert(box && panel)
    const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2)
    await page.mouse.click(x, y)
    await overlay.getByText('A note on the marked spot.', { exact: true }).waitFor()
    await overlay.getByPlaceholder('What should change?').fill('Synthetic note ' + name)
    await overlay.getByRole('button', { name: 'Send', exact: true }).click()
    await overlay.getByText('Sent to Fixture agent.', { exact: false }).waitFor()
    const actual = (await actions()).at(-1)
    assert.deepEqual(actual, { type: 'artifact-note', place: 'alpha', artifact: 'fixture-ui', machine: null, v: 2,
      note: 'Synthetic note ' + name, target: describe({ x: x - panel.x, y: y - panel.y, w: 0, h: 0 }, panel) })
    await dialog.getByRole('button', { name: 'Done', exact: true }).click()
    await assertPage(40, 2)
    await draft.getByRole('button', { name: 'Send', exact: true }).click()
    await draft.getByRole('button', { name: 'Sent' }).waitFor()
    // Explicit version stepping reloads the correct original recipe, not page
    // data or sent/form state inherited from the later version.
    await dialog.getByRole('button', { name: 'v1', exact: true }).click()
    await table.getByRole('cell', { name: rowText(0, 0, 1), exact: true }).waitFor()
    await assertPage(0, 1)
    assert.equal(await note.inputValue(), '')
    assert.equal(await draft.getByRole('checkbox', { name: 'OK' }).isChecked(), false)
    await table.getByRole('button', { name: 'Last table page' }).click()
    await assertPage(960, 1)
    await choice.getByRole('button', { name: 'No', exact: true }).click()
    await choice.getByText('No · Sent', { exact: true }).waitFor()
    await dialog.getByText('Nested table fixture', { exact: true }).click()
    const nested = dialog.locator('[data-block="nested-table"]')
    const fits = await nested.evaluate(section => {
      const box = section.getBoundingClientRect()
      return [...section.querySelectorAll('button')].every(button => {
        const b = button.getBoundingClientRect()
        return b.left >= box.left - 1 && b.right <= box.right + 1
      })
    })
    assert(fits, 'All nested-card page controls remain inside their column')
    await nested.getByRole('button', { name: 'Last table page' }).click()
    await nested.getByText('Rows 41–41 of 41', { exact: true }).waitFor()
    await assertPage(960, 1)
    const receipts = (await actions()).slice(from)
    assert.deepEqual(receipts.filter(a => a.type === 'artifact-send'), [
      { type: 'artifact-send', place: 'alpha', artifact: 'fixture-ui', machine: null, v: 2, text: 'Fixture choice?: Yes' },
      { type: 'artifact-send', place: 'alpha', artifact: 'fixture-ui', machine: null, v: 2, text: 'Send\nNote: Synthetic draft ' + name + '\nOK: yes' },
      { type: 'artifact-send', place: 'alpha', artifact: 'fixture-ui', machine: null, v: 1, text: 'Fixture choice?: No' },
    ])
    assert.equal(receipts.length, 4)
    console.log(JSON.stringify({ viewport: [width, height], cells: seen.length, copy: copyProof,
      markup: 'exact synthetic target/version', replies: 3, versions: [2, 1], draft: 'retained within version, reset on version switch',
      actions: receipts.length, liveActions: 0 }))
  }
} finally { await browser.close() }
