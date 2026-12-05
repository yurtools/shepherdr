/** Keep ordinary historic rows mounted. Only far-offscreen rows with a real
 * measured block size may skip layout/paint. There is one observer pair per
 * long conversation, no guessed heights, timers or offscreen React state. */
const MARGIN = '1200px 0px'
export const HISTORY_LAYOUT_MIN_ROWS = 200

type Row = { el: HTMLElement; near: boolean; height?: number; contained: boolean }

export class HistoryLayout {
  private rows = new Map<HTMLElement, Row>()
  private list: HTMLElement | null = null
  private size?: ResizeObserver
  private vicinity?: IntersectionObserver
  private width?: number
  private finding = false
  private selecting = false
  private target: Row | undefined

  /** Register only rows whose content is suitable for skipping. A changed
   * row must release its previous measurement before the browser lays it out. */
  add(el: HTMLElement) {
    const row: Row = { el, near: true, contained: false }
    this.rows.set(el, row)
    this.size?.observe(el)
    this.vicinity?.observe(el)
    return () => {
      this.reveal(row, false)
      this.size?.unobserve(el)
      this.vicinity?.unobserve(el)
      if (this.rows.get(el) === row) this.rows.delete(el)
      if (this.target === row) this.target = undefined
    }
  }

  attach(list: HTMLElement) {
    if (typeof ResizeObserver === 'undefined' || typeof IntersectionObserver === 'undefined' ||
        typeof CSS === 'undefined' || !CSS.supports('content-visibility', 'auto') || !CSS.supports('contain-intrinsic-block-size', '1px')) return
    let root = list.parentElement
    while (root && !/auto|scroll/.test(getComputedStyle(root).overflowY)) root = root.parentElement
    if (!root) return
    this.list = list
    let attached = true
    this.size = new ResizeObserver(entries => {
      if (!attached) return
      const width = entries.find(e => e.target === list)?.contentRect.width
      if (width !== undefined && this.width !== undefined && width !== this.width) {
        // Old sizes belong to the old width. Reveal before reobserving and do
        // not accept the skipped boxes' previous heights as new measurements.
        this.width = width
        this.remeasure()
        return
      }
      if (width !== undefined) this.width = width
      for (const e of entries) {
        const row = this.rows.get(e.target as HTMLElement)
        if (!row || row.contained) continue
        row.height = e.contentRect.height > 0 ? e.contentRect.height : undefined
        this.apply(row)
      }
    })
    this.vicinity = new IntersectionObserver(entries => {
      if (!attached) return
      for (const e of entries) {
        const row = this.rows.get(e.target as HTMLElement)
        if (!row) continue
        row.near = e.isIntersecting
        if (row.near && this.target === row) this.target = undefined
        this.apply(row)
      }
    }, { root, rootMargin: MARGIN })
    this.size.observe(list)
    this.remeasure()
    document.addEventListener('selectionchange', this.selectionChanged)
    document.fonts?.addEventListener('loadingdone', this.fontsChanged)
    list.addEventListener('chat-jump', this.jump)
    list.addEventListener('focusin', this.jump)
    this.selectionChanged()
    return () => {
      attached = false
      this.size?.disconnect(); this.vicinity?.disconnect()
      this.size = undefined; this.vicinity = undefined; this.list = null; this.width = undefined; this.target = undefined
      document.removeEventListener('selectionchange', this.selectionChanged)
      document.fonts?.removeEventListener('loadingdone', this.fontsChanged)
      list.removeEventListener('chat-jump', this.jump)
      list.removeEventListener('focusin', this.jump)
      for (const row of this.rows.values()) this.reveal(row)
    }
  }

  /** The existing Find indexes the complete rendered DOM, including folded
   * text. Never make its geometry depend on a skipped row. */
  setFinding(finding: boolean) {
    if (this.finding === finding) return
    this.finding = finding
    this.changedSuspension()
  }

  private changedSuspension() {
    if (!this.list) return
    if (this.finding || this.selecting) for (const row of this.rows.values()) this.reveal(row)
    else this.remeasure()
  }

  private selectionChanged = () => {
    const sel = getSelection()
    let selecting = false
    if (this.list && sel && !sel.isCollapsed) for (let i = 0; i < sel.rangeCount; i++) {
      if (sel.getRangeAt(i).intersectsNode(this.list)) { selecting = true; break }
    }
    if (this.selecting === selecting) return
    this.selecting = selecting
    this.changedSuspension()
  }

  /** Quote/alert/keyboard jumps may reach a far row in the same event. Reveal
   * that exact row before its existing scrollIntoView/geometry code runs. */
  private jump = (e: Event) => {
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-arrive]') : null
    const row = el ? this.rows.get(el) : undefined
    const previous = this.target
    this.target = row
    if (previous && previous !== row) this.apply(previous)
    if (row) this.reveal(row)
  }

  private fontsChanged = () => this.remeasure()

  private remeasure() {
    // Discard vicinity records queued for the old measured geometry.
    this.vicinity?.takeRecords()
    for (const row of this.rows.values()) {
      this.reveal(row, false)
      row.height = undefined
      row.near = true
      this.size?.unobserve(row.el); this.size?.observe(row.el)
      this.vicinity?.unobserve(row.el); this.vicinity?.observe(row.el)
    }
  }

  private reveal(row: Row, refresh = true) {
    if (!row.contained) return
    row.contained = false
    row.el.style.removeProperty('content-visibility')
    row.el.style.removeProperty('contain-intrinsic-block-size')
    row.height = undefined
    // Browser relevance can have temporarily laid out an auto row before its
    // vicinity event. Force a fresh observation of the fully revealed box;
    // do not later reuse the skipped box's measurement.
    if (refresh && row.el.isConnected) { this.size?.unobserve(row.el); this.size?.observe(row.el) }
  }

  private apply(row: Row) {
    if (!this.list || this.finding || this.selecting || row.near || row === this.target ||
        row.el.contains(document.activeElement) || row.height === undefined || !row.el.isConnected) {
      this.reveal(row)
      return
    }
    if (!row.contained) {
      // The outer flex item has no border/padding. Use its exact observed
      // content height, not an estimate or an old remembered intrinsic size.
      row.el.style.containIntrinsicBlockSize = `${row.height}px`
      row.el.style.contentVisibility = 'auto'
      row.contained = true
    }
  }
}
