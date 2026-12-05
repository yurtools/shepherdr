import type { Chat, Message } from '@shared/types.ts'
import { isImage } from '@shared/files.ts'
import { keyOf, partsOf, placesOf, type Outgoing } from '@client/outbox.ts'
import { sameRefs } from '@client/chat-state.ts'

/** Held messages are shown above the composer, not in the history. */
export const isHeld = (m: Message) => !!m.waiting && m.waitsFor === 'turn' && !!m.cid
export const isPicture = (m: Message) => !!m.file && !m.text && !m.answered && isImage(m.file.name)
const isQuiet = (m: Message) => !!(m.activity || m.brief || m.news || m.publishing || m.ended || m.pilot)

// These are presentation-only records. Every message (including a question,
// its exact receipt/hash and its media) is the original current Message ref.
type Item = { at: number; start: number; msg: Message; out?: Outgoing; last?: boolean }
type Group = { at: number; start: number } & (
  { quiet: Message[] } | { album: Message[]; out?: Outgoing; last?: boolean } |
  { msg: Message; out?: Outgoing; last?: boolean; pics?: Message[]; images?: number }
)
export type PlannedRow = Group & { head: Message; key: string; day: string; dated: boolean }
export type MessagePlan = {
  chat: string; history?: string; messages: Message[]; mine: Outgoing[];
  ordered: boolean; rows: PlannedRow[]
}

const atOf = (m: Message) => m.at ?? 0
function orderedFrom(messages: Message[], start: number) {
  for (let i = Math.max(1, start); i < messages.length; i++)
    if (atOf(messages[i]) < atOf(messages[i - 1])) return false
  return true
}
function shownFrom(messages: Message[], start: number): Item[] {
  const shown: Item[] = []
  for (let i = start; i < messages.length; i++) {
    const msg = messages[i]
    if (!isHeld(msg)) shown.push({ at: atOf(msg), start: i, msg })
  }
  return shown
}

/** Pending sends are anchored using the accepted outbox planner. Their
 * confirmation, placement, Retry and attachment groups are never guessed. */
function withOutbox(shown: Item[], chat: Chat, mine: Outgoing[]) {
  if (!mine.length) return shown
  const places = placesOf(shown.map(it => ({ id: it.msg.id, cid: it.msg.cid })), mine)
  const extra = new Map<number, Item[]>()
  for (const out of mine) {
    const parts = partsOf(out, chat)
    const at = places.get(out.cid)!
    const list = extra.get(at) ?? extra.set(at, []).get(at)!
    parts.forEach((msg, i) => list.push({ at: out.at, start: -1, msg, out, last: i === parts.length - 1 }))
  }
  const items: Item[] = []
  for (let i = 0; i <= shown.length; i++) {
    items.push(...(extra.get(i) ?? []))
    if (i < shown.length) items.push(shown[i])
  }
  return items
}

/** Group only the given suffix; no previously published row or array is
 * mutated. Date dividers carry the preceding day's identity across the seam. */
function group(items: Item[], day: string): PlannedRow[] {
  const rows: Group[] = []
  for (const it of items) {
    const last = rows.at(-1)
    if (isQuiet(it.msg)) {
      if (last && 'quiet' in last) last.quiet.push(it.msg)
      else rows.push({ at: it.at, start: it.start, quiet: [it.msg] })
      continue
    }
    const words = last && 'msg' in last && last.msg.text && !last.msg.card ? last : null
    const together = (m: Message) => words && words.msg.who === m.who && words.msg.at === m.at && words.msg.cid === m.cid
    // Attachments under the words take over the last part's pending/Retry line.
    if (it.msg.images && together(it.msg) && words) { words.images = it.msg.images; if (it.last) words.last = true; continue }
    if (!isPicture(it.msg)) { rows.push(it); continue }
    const m = it.msg
    if (together(m) && words) { (words.pics ??= []).push(m); if (it.last) words.last = true; continue }
    const prev = last && 'album' in last ? last.album.at(-1)! : null
    if (prev && last && 'album' in last && prev.who === m.who && !m.newSession && !!prev.waiting === !!m.waiting && m.at === prev.at && prev.cid === m.cid) {
      last.album.push(m); last.last = it.last
    } else rows.push({ at: it.at, start: it.start, album: [m], out: it.out, last: it.last })
  }
  return rows.map(it => {
    const at = it.at > 1e12 ? it.at : 0
    const next = at ? new Date(at).toDateString() : day
    const dated = !!at && next !== day
    day = next
    const head = 'quiet' in it ? it.quiet[0] : 'album' in it ? it.album[0] : it.msg
    return { ...it, head, key: keyOf(head), day, dated }
  })
}

/** Full/earlier/reordered histories use the same stable sort and grouping as
 * before. For an ordered history with no pending sends, exact retained raw
 * message refs prove the unchanged prefix. Rebuild from the last group in
 * that prefix (which may absorb more quiet lines or images) and retain every
 * earlier planned row. No time-based inference, cross-history reuse or
 * partial publication. Outbox/ambiguous ordering always get the full plan. */
export function planMessages(chat: Chat, mine: Outgoing[], previous?: MessagePlan): MessagePlan {
  const { messages } = chat
  const prev = previous?.chat === chat.key && previous.history === chat.historyKey ? previous : undefined
  if (prev && prev.messages === messages && sameRefs(prev.mine, mine)) return prev
  const result = (rows: PlannedRow[], ordered: boolean): MessagePlan => ({ chat: chat.key, history: chat.historyKey, messages, mine, ordered, rows })
  if (prev?.ordered && !prev.mine.length && !mine.length) {
    let common = 0
    while (common < prev.messages.length && common < messages.length && prev.messages[common] === messages[common]) common++
    if (orderedFrom(messages, common)) {
      const boundary = prev.rows.findLastIndex(row => row.start < common)
      if (boundary >= 0) {
        const prefix = prev.rows.slice(0, boundary)
        return result([...prefix, ...group(shownFrom(messages, prev.rows[boundary].start), prefix.at(-1)?.day ?? '')], true)
      }
      return result(group(shownFrom(messages, 0), ''), true)
    }
  }
  const ordered = orderedFrom(messages, 0)
  const shown = shownFrom(messages, 0)
  if (!ordered) shown.sort((a, b) => a.at - b.at)
  return result(group(withOutbox(shown, chat, mine), ''), ordered)
}

/** On an earlier page or an outbox change, group records may be rebuilt even
 * though their payload is identical. Only exact references can skip rendering. */
export function samePlannedRow(a: PlannedRow, b: PlannedRow) {
  if (a === b) return true
  if (a.head !== b.head || a.at !== b.at) return false
  if ('quiet' in a || 'quiet' in b) return 'quiet' in a && 'quiet' in b && sameRefs(a.quiet, b.quiet)
  if (a.out !== b.out || a.last !== b.last) return false
  if ('album' in a || 'album' in b) return 'album' in a && 'album' in b && sameRefs(a.album, b.album)
  return a.msg === b.msg && a.images === b.images && sameRefs(a.pics ?? [], b.pics ?? [])
}

/** The accepted Bubble memo fence: these rows may consult the full current
 * conversation, not just their own message. Never keep an older Chat here. */
export const needsChatContext = (m: Message) => !!(m.card || m.question || m.secret || m.artifact || m.waitsFor === 'menu')

/** Only simple historic text and inactive quiet news can skip offscreen
 * layout. Active cards, pending sends, media, reply/mention dependencies and
 * potentially expanding/complex Markdown always use ordinary layout. */
export function skippableHistoryRow(it: PlannedRow) {
  if ('quiet' in it) return it.quiet.every(m => !m.activity && !m.brief && !m.publishing && !needsChatContext(m) && !m.waiting &&
    (m.news ? !m.news.accept && !m.news.live : !!(m.ended || m.pilot)))
  if (!('msg' in it) || it.out || it.pics || it.images) return false
  const m = it.msg
  return !needsChatContext(m) && !m.waiting && !m.file && !m.images && !m.answered && !m.asked && !m.error &&
    !m.reply && !m.mentions?.length && !m.reactions?.length && !m.discard && !!m.text &&
    m.text.length <= 1000 && !/[<\[]|```|~~~/.test(m.text)
}
