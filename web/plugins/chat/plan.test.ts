import { expect, test } from 'bun:test'
import type { Chat, Message } from '@shared/types.ts'
import type { Outgoing } from '@client/outbox.ts'
import { planMessages, samePlannedRow, skippableHistoryRow, type MessagePlan } from './plan.ts'

const day = Date.parse('2025-01-01T12:00:00Z')
const m = (id: string, at = day, extra: Partial<Message> = {}): Message => ({ id, who: 'agent', at, ...extra })
const chat = (messages: Message[], historyKey = 'history'): Chat => ({ key: 'p:fixture', cli: 'codex', historyKey, messages })
const picture = (id: string, at = day, extra: Partial<Message> = {}) => m(id, at, { file: { name: `${id}.png`, path: `/fixture/${id}.png` }, ...extra })
const signature = (plan: MessagePlan) => plan.rows.map(r => ({ key: r.key, date: r.dated, at: r.at, last: 'last' in r ? r.last : undefined, ids: 'quiet' in r ? r.quiet.map(m => m.id) : 'album' in r ? r.album.map(m => m.id) : [r.msg.id, ...(r.pics ?? []).map(m => m.id)], images: 'images' in r ? r.images : undefined }))

test('tail replacement reuses preceding groups, only the seam is rebuilt', () => {
  const rows = Array.from({ length: 1500 }, (_, i) => m(`m${i}`, day + i, { text: `reply ${i}` }))
  const a = planMessages(chat(rows), [])
  const tail = m('tail', day + 1500, { text: 'tail' })
  const b = planMessages(chat([...rows, tail]), [], a)
  expect(b.rows.length).toBe(1501)
  expect(b.rows.slice(0, 1499).every((row, i) => row === a.rows[i])).toBe(true)
  const c = planMessages(chat([...rows, { ...tail, text: 'stream' }]), [], b)
  expect(c.rows.slice(0, 1499).every((row, i) => row === b.rows[i])).toBe(true)
  expect(c.rows.at(-1)?.head.text).toBe('stream')
  expect(c.rows.at(-1)?.head).not.toBe(tail)
  expect(planMessages(chat(c.messages), [], c)).toBe(c)
  expect(signature(c)).toEqual(signature(planMessages(chat(c.messages), [])))
})

test('full and incremental plans preserve exact quiet, held, attached images, standalone albums and dated groups', () => {
  const earlier = m('earlier', day - 86400000, { text: 'earlier' })
  const words = m('words', day, { text: 'with picture', who: 'you', cid: 'sent' })
  const img = picture('picture', day, { who: 'you', cid: 'sent' })
  const count = m('count', day, { who: 'you', cid: 'sent', images: 2 })
  const news = m('news', day + 1, { news: { task: 'D-1', ref: 'D-1', mark: 'started', what: 'Started', text: '' } })
  const ended = m('ended', day + 2, { ended: 'Observed closed' })
  const held = m('held', day + 2, { cid: 'held', who: 'you', text: 'Held', waiting: true, waitsFor: 'turn' })
  const album1 = picture('album1', day + 3)
  const album2 = picture('album2', day + 3)
  const session = picture('session', day + 3, { newSession: true })
  const next = m('next', day + 86400000, { text: 'next day' })
  const messages = [earlier, words, img, count, news, ended, held, album1, album2, session, next]
  const full = planMessages(chat(messages), [])
  expect(signature(full).map(r => [r.ids, r.images, r.date])).toEqual([
    [['earlier'], undefined, true], [['words', 'picture'], 2, true], [['news', 'ended'], undefined, false],
    [['album1', 'album2'], undefined, false], [['session'], undefined, false], [['next'], undefined, true],
  ])
  let plan: MessagePlan | undefined
  for (let i = 1; i <= messages.length; i++) {
    const fresh = chat(messages.slice(0, i))
    const before = plan && signature(plan)
    const old = plan
    plan = planMessages(fresh, [], plan)
    expect(signature(plan)).toEqual(signature(planMessages(fresh, [])))
    if (old) expect(signature(old)).toEqual(before!)
  }
  expect(plan!.rows[1].head).toBe(words)
  expect('msg' in plan!.rows[1] && plan!.rows[1].pics?.[0]).toBe(img)
})

test('nonmonotonic timestamps, earlier pages, ties, truncation, and history replacement fall back exactly', () => {
  const a = m('a', day), b = m('b', day + 1), c = m('c', day + 2)
  const before = planMessages(chat([a, b, c]), [])
  const variants = [[a, b, m('older-tail', day - 1)], [m('earlier', day - 5), a, b, c], [a, c, b], [a, b, m('tie', day + 1)], [a, b], []]
  for (const messages of variants) {
    const actual = planMessages(chat(messages), [], before)
    expect(signature(actual)).toEqual(signature(planMessages(chat(messages), [])))
  }
  const changed = planMessages(chat([a, b, c], 'other'), [], before)
  expect(changed.rows[0]).not.toBe(before.rows[0])
  const other = planMessages({ ...chat([a, b, c]), key: 't:feature' }, [], before)
  expect(other.rows[0]).not.toBe(before.rows[0])
})

test('outbox anchor, attachments, pending identity, and server echo follow the accepted placement', () => {
  const a = m('a', day), b = m('b', day + 20), out: Outgoing = { cid: 'pending', chat: 'p:fixture', at: day + 10, after: 'a', text: 'pending words', files: [{ name: 'pink.png', path: '/fixture/pink.png' }], state: 'failed' }
  const pending = planMessages(chat([a, b]), [out])
  expect(signature(pending).map(r => r.ids)).toEqual([['a'], ['out:pending', 'out:pending:0'], ['b']])
  expect(pending.rows[1].key).toBe('pending')
  expect('out' in pending.rows[1] && pending.rows[1].out).toBe(out)
  expect('last' in pending.rows[1] && pending.rows[1].last).toBe(true)
  const echo = m('echo', out.at, { text: out.text, cid: out.cid, who: 'you' })
  const file = picture('echo-picture', out.at, { file: out.files[0], cid: out.cid, who: 'you' })
  const received = planMessages(chat([a, echo, file, b]), [out], pending)
  expect(signature(received).map(r => r.ids)).toEqual([['a'], ['echo', 'echo-picture'], ['b']])
  expect(received.rows[1].key).toBe(pending.rows[1].key)
  expect('out' in received.rows[1]).toBe(false)
  expect(samePlannedRow(received.rows[1], pending.rows[1])).toBe(false)
})

test('exact changed request/secret and quiet news refs cannot be reused across updates', () => {
  const card = m('ask', day + 2, { question: { id: 'request', kind: 'Question', title: 'Synthetic request', to: 'p:fixture', choices: [], requestHash: 'one' } })
  const secret = m('secret', day + 3, { secret: { id: 'secret', name: 'FIXTURE', levels: [] } })
  const news = m('news', day + 1, { news: { task: 'D-1', ref: 'D-1', mark: 'ready', what: 'Ready', text: 'Old result', accept: true } })
  const a = planMessages(chat([news, card, secret]), [])
  const changed = { ...card, question: { ...card.question!, requestHash: 'two' } }
  const saved = { ...secret, secret: { ...secret.secret!, saved: 'This space' } }
  const gone = { ...news, news: { ...news.news!, accept: false } }
  const b = planMessages(chat([gone, changed, saved]), [], a)
  expect(b.rows.map(r => r.head)).toEqual([gone, changed, saved])
  expect(b.rows.every((r, i) => !samePlannedRow(r, a.rows[i]))).toBe(true)
})

// A deterministic sequence includes the hard cases at the incremental seam:
// group extension/removal, equal-time images, changed held status and sorting.
test('incremental planner matches cold planner through mixed edit sequences', () => {
  let seed = 41
  const pick = (max: number) => (seed = (seed * 16807) % 2147483647) % max
  let messages: Message[] = []
  let plan = planMessages(chat(messages), [])
  for (let step = 0; step < 300; step++) {
    const at = (messages.at(-1)?.at ?? day) + pick(2)
    const newMsg = m(`random-${step}`, at, [ { text: 'reply' }, { ended: 'closed' }, { file: { name: 'image.png', path: '/fixture/image.png' } }, { images: 1 }, { waiting: true, waitsFor: 'turn' as const, cid: 'held' }, { publishing: true } ][pick(6)])
    switch (pick(5)) {
      case 0: messages = [...messages, newMsg]; break
      case 1: messages = [...messages.slice(0, -1), newMsg]; break
      case 2: messages = messages.slice(0, -1); break
      case 3: messages = [{ ...newMsg, at: day - step }, ...messages]; break
      default: messages = [...messages, { ...newMsg, at: at - 3 }]; break
    }
    const next = planMessages(chat(messages), [], plan)
    expect(signature(next)).toEqual(signature(planMessages(chat(messages), [])))
    plan = next
  }
})


test('only simple historic text and inactive news are eligible for offscreen layout', () => {
  const row = (extra: Partial<Message>) => planMessages(chat([m('row', day, { text: 'Simple **reply**', ...extra })]), []).rows[0]
  expect(skippableHistoryRow(row({}))).toBe(true)
  expect(skippableHistoryRow(row({ news: { task: 'D-1', ref: 'D-1', mark: 'done', what: 'Fixture completed', text: '' } }))).toBe(true)
  for (const extra of [
    { question: { id: 'q', title: 'Fixture', kind: 'Question', to: 'p:fixture', choices: [] } },
    { secret: { id: 's', name: 'FIXTURE', levels: [] } },
    { waiting: true, waitsFor: 'menu' }, { file: { name: 'picture.png', path: '/fixture/picture.png' } },
    { text: '![picture](picture.png)' }, { text: '```js\ncode\n```' }, { text: 'long '.repeat(300) },
    { images: 1 }, { publishing: true }, { brief: { label: 'Task brief' } },
    { news: { task: 'D-1', ref: 'D-1', mark: 'ready', what: 'Ready', text: '', accept: true } },
    { news: { task: 'D-1', ref: 'D-1', mark: 'needs', what: 'Awaiting a person', text: '', live: true } },
  ] as Partial<Message>[]) expect(skippableHistoryRow(row(extra))).toBe(false)
  const out: Outgoing = { cid: 'out', chat: 'p:fixture', at: day, text: 'Pending', files: [], state: 'failed' }
  expect(skippableHistoryRow(planMessages(chat([]), [out]).rows[0])).toBe(false)
})
