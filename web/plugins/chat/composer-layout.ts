import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** Own the composer textarea's measurement lifecycle separately from message
 * delivery, drafts and permission state. The ref survives ordinary snapshots;
 * a live-input replacement reattaches the observer to the new textarea. */
export function useComposerLayout(text: string, live: boolean) {
  const ref = useRef<HTMLTextAreaElement>(null)
  // a narrower box wraps the words too; a shorter one (a phone's keyboard coming up) keeps where you type in view
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth)
      if (document.activeElement === el) reveal(el)
      fades(el)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [live])
  // its max height follows the screen's (a phone's keyboard coming or going): it fits it again at once, once the app
  // has taken the new height (viewport.ts)
  const [room, setRoom] = useState(0)
  useEffect(() => {
    const vv = window.visualViewport
    const on = () => requestAnimationFrame(() => setRoom(vv?.height ?? innerHeight))
    vv?.addEventListener('resize', on)
    addEventListener('resize', on)
    return () => {
      vv?.removeEventListener('resize', on)
      removeEventListener('resize', on)
    }
  }, [])
  // the last full fit: its words, what it was fitted for, and the box's sizes then (its height's cap, a line, paddings)
  const fit = useRef<{ text: string; width: number; room: number; live: boolean; max: number; lh: number; pads: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // a letter typed on at the end (the box, its width and the screen as they were): the box can only grow, so it is
    // measured as it stands, once, and grows only when the words no longer fit. A layout or two for each letter, not
    // five: typing on a phone keeps up (#631)
    const f = fit.current
    if (f && f.width === width && f.room === room && f.live === live && text.length > f.text.length && text.startsWith(f.text)) {
      f.text = text
      const h = el.scrollHeight
      if (h > el.clientHeight) el.style.height = `${h > f.max && f.lh ? f.pads + Math.floor((f.max - f.pads) / f.lh) * f.lh : h}px`
      if (document.activeElement === el) reveal(el)
      fades(el)
      return
    }
    // the words grow the box upward, between buttons that stay put, up to its max height (CSS), then scroll inside.
    // Measuring at auto height loses where it was scrolled to: it scrolls back, then the line you type comes into full
    // view, padding and all (the browser alone stops short, under the fade)
    const top = el.scrollTop
    // measured at auto height, which is one line: what holds it keeps its height meanwhile, or the chat above would
    // grow for a moment, pull its newest message up out of view and let go of the bottom
    const hold = el.parentElement!
    hold.style.height = `${hold.offsetHeight}px`
    el.style.height = 'auto'
    // once it scrolls, it holds whole lines between its paddings, so at the end the line above shows only in the top
    // padding, where it fades: no line looks cut, and none under the fades is one you can read
    const cs = getComputedStyle(el)
    const [max, lh, pads] = [parseFloat(cs.maxHeight), parseFloat(cs.lineHeight), parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)]
    el.style.height = `${el.scrollHeight > max && lh ? pads + Math.floor((max - pads) / lh) * lh : el.scrollHeight}px`
    fit.current = { text, width, room, live: live, max, lh, pads }
    hold.style.height = ''
    el.scrollTop = top
    if (document.activeElement === el) reveal(el)
    fades(el)
    // and again when the box comes back after talking to type or a call: it is a new textarea then
  }, [text, width, room, live])
  return ref
}

/** mark which ends of the message box have more words past them, for its fades */
export function fades(el: HTMLElement) {
  // only words past the padding count: a box a few px short of its end (a phone showing the caret) has none below
  const cs = getComputedStyle(el)
  el.toggleAttribute('data-more-up', el.scrollTop > parseFloat(cs.paddingTop) + 1)
  el.toggleAttribute('data-more-down', el.scrollTop + el.clientHeight < el.scrollHeight - parseFloat(cs.paddingBottom) - 1)
}

/** the line with the caret in full view in the message box, with the padding round it, so no fade is on it */
export function reveal(el: HTMLTextAreaElement) {
  if (el.scrollHeight <= el.clientHeight || el.selectionStart !== el.selectionEnd) return
  // at the end (typing on), its line is the last: the end of the box, its padding and all, no copy to measure
  if (el.selectionEnd === el.value.length) {
    el.scrollTop = el.scrollHeight - el.clientHeight
    return
  }
  const cs = getComputedStyle(el)
  const [pt, pb, pl, pr, lh] = [cs.paddingTop, cs.paddingBottom, cs.paddingLeft, cs.paddingRight, cs.lineHeight].map(parseFloat)
  if (!lh) return
  // which line the caret is on: the words up to it, wrapped as the box wraps them, in a copy nobody sees
  const copy = document.createElement('div')
  const props = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'wordSpacing', 'lineHeight', 'tabSize', 'textIndent', 'textTransform', 'whiteSpace', 'overflowWrap', 'wordBreak'] as const
  for (const k of props) copy.style[k] = cs[k]
  Object.assign(copy.style, { position: 'absolute', top: '0', left: '-9999px', visibility: 'hidden', width: `${el.clientWidth - pl - pr}px` })
  copy.textContent = el.value.slice(0, el.selectionEnd)
  const caret = copy.appendChild(document.createElement('span'))
  caret.textContent = '\u200b'
  document.body.appendChild(copy)
  const line = Math.floor(caret.offsetTop / lh)
  copy.remove()
  const top = line * lh
  const bottom = pt + (line + 1) * lh + pb
  if (top < el.scrollTop) el.scrollTop = top
  else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight
}

