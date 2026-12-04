// The large-history probe is deliberately separate from timing. Exercise the
// exact DOM nodes in the task browser, not a simulated scroll or selection.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { join } from 'node:path'
const [cdp, base, shots] = process.argv.slice(2)
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const browser = await chromium.connectOverCDP(cdp)
const page = browser.contexts().flatMap(c => c.pages()).find(p => new URL(p.url()).origin === base)
assert(page)
const control = async (data: object) => { const r = await page.request.post(base + '/fixture/control', { data }); assert(r.ok()) }
const row = '[data-chat="p:fixture"][data-msg="m51"]'
const tail = '[data-chat="p:fixture"][data-msg="tail"]'
const state = () => page.evaluate(() => {
  const p = (window as any).historyProbe
  const text = p.row.querySelector('[data-text]')
  const box = document.querySelector<HTMLTextAreaElement>('textarea[data-chat="p:fixture"]')!
  return { top: p.scroll.scrollTop, relative: p.row.getBoundingClientRect().top - p.scroll.getBoundingClientRect().top, retained: p.row.isConnected && p.text === text, selection: getSelection()?.toString(), focused: document.activeElement === box, draft: box.value, start: box.selectionStart, end: box.selectionEnd, rows: p.scroll.querySelectorAll('[data-msg][data-chat="p:fixture"]').length }
})
try {
  for (const width of [1280, 390]) {
    await control({ kind: 'reset', messages: 600, tasks: 500 })
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
    await page.goto(base + '/?place=fixture'); await page.locator(row).waitFor({ state: 'attached' }); await page.waitForTimeout(650)
    const jump = await page.evaluate(sel => {
      const row = document.querySelector<HTMLElement>(sel)!
      let scroll = row.parentElement!
      while (!/auto|scroll/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement!
      const outer = row.closest<HTMLElement>('[data-arrive]')!
      const skipped = outer.style.contentVisibility === 'auto'
      row.dispatchEvent(new Event('chat-jump', { bubbles: true }))
      const revealed = outer.style.contentVisibility !== 'auto'
      scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 120
      const text = row.querySelector('[data-text]')!
      getSelection()!.selectAllChildren(text)
      ;(window as any).historyProbe = { row, scroll, text }
      return { skipped, revealed }
    }, row)
    assert(jump.skipped && jump.revealed, 'Far quote/alert jump must release that measured row')
    await page.waitForTimeout(250)
    const before = await state(); assert(before.selection?.includes('Keep this text selected.'))
    assert.equal(await page.locator('[data-arrive][style*=content-visibility]').count(), 0, 'Selection must expose the complete DOM')
    await control({ kind: 'stream', n: 42 }); await page.locator(tail).filter({ hasText: 'Synthetic reply streaming 42.' }).waitFor({ state: 'attached' })
    await control({ kind: 'progress', n: 42 }); await page.waitForTimeout(200)
    const after = await state(); assert.equal(after.selection, before.selection); assert(after.retained); assert(Math.abs(after.relative - before.relative) < 2); assert.equal(after.rows, before.rows)
    if (shots) await page.screenshot({ path: join(shots, `history-${width}-selected.png`) })
    await page.keyboard.press('Control+c')
    await page.evaluate(() => { const input = document.createElement('textarea'); input.id = 'fixture-history-copy'; input.style.cssText = 'position:fixed;top:0;left:0;z-index:1000'; document.body.append(input); input.focus() })
    await page.keyboard.press('Control+v')
    assert.equal((await page.locator('#fixture-history-copy').inputValue()).replace(/\r\n/g, '\n').trim(), after.selection?.trim())
    await page.locator('#fixture-history-copy').evaluate(el => el.remove())
    await page.evaluate(() => getSelection()?.removeAllRanges()); await page.waitForTimeout(400)
    assert(await page.locator('[data-arrive][style*=content-visibility]').count() > 0, 'Skipping must resume after selection clears')
    const box = page.locator('textarea[data-chat="p:fixture"]'); await box.fill('Unsent local fixture draft'); await box.focus(); await box.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(2, 7))
    await page.waitForTimeout(200); const draft = await state()
    await control({ kind: 'earlier', n: 1 }); await page.locator('[data-chat="p:fixture"][data-msg="earlier"]').waitFor({ state: 'attached' }); await page.waitForTimeout(200)
    const earlier = await state(); assert(earlier.retained); assert(Math.abs(earlier.relative - draft.relative) < 2); assert.equal(earlier.rows, draft.rows + 1); assert(earlier.focused); assert.equal(earlier.draft, draft.draft); assert.equal(earlier.start, 2); assert.equal(earlier.end, 7)
    await control({ kind: 'reply', n: 1 }); await page.locator('[data-chat="p:fixture"][data-msg="reply"]').waitFor({ state: 'attached' }); await page.waitForTimeout(200)
    const replied = await state(); assert(replied.retained && replied.focused); assert.equal(replied.draft, draft.draft); assert.equal(replied.start, 2); assert.equal(replied.end, 7); assert(Math.abs(replied.relative - earlier.relative) < 2)
    assert(await page.getByRole('button', { name: /new repl.*Latest/i }).count())
    if (shots) await page.screenshot({ path: join(shots, `history-${width}-draft.png`) })
    const dimensions = () => page.locator('[data-messages]').evaluate(el => ({ width: el.clientWidth, height: el.getBoundingClientRect().height }))
    const oldSize = await dimensions()
    await page.setViewportSize({ width: width === 1280 ? 1200 : 430, height: width === 390 ? 844 : 800 })
    await page.waitForTimeout(650)
    const resized = await dimensions(), resizedState = await state()
    assert.notEqual(resized.width, oldSize.width, 'Exercise a real history width change')
    assert(resizedState.retained && resizedState.focused); assert.equal(resizedState.draft, draft.draft)
    assert(resizedState.relative >= -10 && resizedState.relative < 650, 'Keep the reading location visible through resize')
    assert(await page.locator('[data-arrive][style*=content-visibility]').count() > 0)
    await page.keyboard.press('Control+f'); await page.getByRole('searchbox', { name: 'Find in chat' }).waitFor(); await page.waitForTimeout(300)
    assert.equal(await page.locator('[data-arrive][style*=content-visibility]').count(), 0)
    const fullyLaidOut = await dimensions()
    assert(Math.abs(resized.height - fullyLaidOut.height) < 2, `Measured height after resize differs from complete layout: ${resized.height} vs ${fullyLaidOut.height}`)
    await page.keyboard.press('Escape'); await page.waitForTimeout(500)
    assert(await page.locator('[data-arrive][style*=content-visibility]').count() > 0)
    assert.equal(await box.inputValue(), draft.draft)
    await control({ kind: 'media', n: 1 })
    const attached = page.locator('[data-chat="p:fixture"][data-msg="media"]')
    await attached.waitFor({ state: 'attached' })
    assert.equal(await attached.locator('[data-thumbs] button').count(), 2)
    assert.equal(await attached.evaluate(el => (el.closest('[data-arrive]') as HTMLElement).style.contentVisibility), '')
    const album = page.locator('[data-thumbs]').filter({ has: page.locator('[data-find-row="album:f0"]') })
    assert.equal(await album.locator('button').count(), 2)
    assert.equal(await album.evaluate(el => (el.closest('[data-arrive]') as HTMLElement).style.contentVisibility), '')
    const photo = page.getByRole('button', { name: 'Open one.png', exact: true })
    await photo.click(); const viewer = page.getByRole('dialog', { name: 'one.png', exact: true }); await viewer.waitFor()
    await page.waitForFunction(() => { const im = document.querySelector<HTMLImageElement>('[role=dialog][aria-label="one.png"] img[alt="one.png"]'); return !!im?.complete && im.naturalWidth === 64 })
    await control({ kind: 'progress', n: 43 }); await viewer.waitFor(); await viewer.getByRole('button', { name: 'Close' }).click()
    await attached.locator('[data-quote]').click(); await page.waitForFunction(() => { const p = (window as any).historyProbe; const at = p.row.getBoundingClientRect().top - p.scroll.getBoundingClientRect().top; return at > -100 && at < 650 })
    const quoted = await state(); assert(quoted.relative > -100 && quoted.relative < 650, 'Actual quote button reaches its old message')
    assert.equal(await box.inputValue(), draft.draft)
    await box.fill('')
    console.log(`${width}px: ${before.rows} rows; exact old DOM/selection/copy, jump, earlier anchor, focus/draft, new reply/Latest, real resize, complete Find geometry, media and quote jump retained`)
  }
} finally { await browser.close() }
