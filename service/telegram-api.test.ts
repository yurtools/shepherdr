import { expect, test } from 'bun:test'
import { TelegramAPIError, TelegramClient } from './telegram-api.ts'

const token = '123456:synthetic_secret'
const origin = 'https://api.telegram.org'
const ok = (result: unknown) => Response.json({ ok: true, result })
type Call = { url: string; init: RequestInit }
function mock(...responses: (((call: Call) => Response) | Response)[]) {
  const calls: Call[] = []
  const fetcher = (async (input: string, init: RequestInit) => {
    const call = { url: String(input), init }
    calls.push(call)
    const reply = responses.shift()
    if (!reply) throw new Error('Unexpected Telegram request')
    return typeof reply === 'function' ? reply(call) : reply
  }) as typeof fetch
  return { calls, bot: new TelegramClient(token, fetcher) }
}

test('polls only new messages and channel posts, sends plain text, and refuses redirects', async () => {
  const update = { update_id: 7, channel_post: { message_id: 8, date: 10, chat: { id: -100123, type: 'channel' }, text: '/status' } }
  const { bot, calls } = mock(ok({ username: 'ExampleBot' }), ok([update]), ok({ message_id: 12 }))
  expect(await bot.getUsername()).toBe('ExampleBot')
  expect(await bot.updates(7)).toEqual([update])
  await bot.sendText('-100123', '<plain> https://example.test')
  expect(calls.map(({ url }) => url)).toEqual(['getMe', 'getUpdates', 'sendMessage'].map(method => `${origin}/bot${token}/${method}`))
  expect(JSON.parse(calls[1].init.body as string)).toEqual({ offset: 7, timeout: 25, limit: 50, allowed_updates: ['message', 'channel_post'] })
  expect(JSON.parse(calls[2].init.body as string)).toEqual({
    chat_id: '-100123', text: '<plain> https://example.test', link_preview_options: { is_disabled: true },
  })
  expect(calls.every(({ init }) => init.method === 'POST' && init.redirect === 'error' && init.signal instanceof AbortSignal)).toBe(true)
})

test('never puts bot credentials or Telegram response bodies into errors', async () => {
  const { bot: throttled } = mock(Response.json({ ok: false, error_code: 429, description: token, parameters: { retry_after: 11 } }, { status: 429 }))
  await expect(throttled.sendText('12', 'hello')).rejects.toMatchObject({ status: 429, retryAfter: 11, message: 'Telegram asked the bot to slow down.' })
  const { bot } = mock(({ url }) => { throw Error(url) })
  await expect(bot.getUsername()).rejects.toThrow(new TelegramAPIError('Could not reach Telegram.'))
  const { bot: denied } = mock(new Response(token, { status: 401 }))
  await expect(denied.getUsername()).rejects.toThrow('Telegram rejected the bot token.')
  expect(() => new TelegramClient(token + '/getMe')).toThrow('Enter a valid Telegram bot token.')
})

test('serializes draft-link and clipboard buttons for text and documents', async () => {
  const { bot, calls } = mock(ok({ message_id: 19 }), ok({ message_id: 20 }))
  const link = { text: 'Answer', url: 'tg://resolve?domain=example_bot&text=%2Fanswer%20q123%201' }
  const clipboard = { text: 'Question', copy_text: { text: '/question q123' } }
  const buttons = [link, clipboard]
  const keyboard = { inline_keyboard: [[link], [clipboard]] }
  await bot.sendText('10', 'Choose an option', undefined, buttons)
  await bot.sendFile('10', new File(['Plan body'], 'plan.txt', { type: 'text/plain' }), 'Review this plan', undefined, buttons)
  const message = JSON.parse(calls[0].init.body as string)
  const document = calls[1].init.body as FormData
  expect(message.reply_markup).toEqual(keyboard)
  expect(JSON.parse(document.get('reply_markup') as string)).toEqual(keyboard)
  expect(calls.map(({ url }) => url.split('/').at(-1))).toEqual(['sendMessage', 'sendDocument'])
})

test('sends PNG screenshots as images and falls back to a document on an explicit image rejection', async () => {
  const { bot, calls } = mock(Response.json({ ok: false, error_code: 400 }), ok({}), ok({}))
  await bot.sendFile('10', new File(['png'], '../editor shot.png', { type: 'image/png' }), 'Editor screenshot')
  await bot.sendFile('10', new File(['%PDF'], 'proposal.pdf', { type: 'application/pdf' }))
  expect(calls.map(({ url }) => url.split('/').at(-1))).toEqual(['sendPhoto', 'sendDocument', 'sendDocument'])
  const image = calls[0].init.body as FormData
  expect(image.get('chat_id')).toBe('10')
  expect(image.get('caption')).toBe('Editor screenshot')
  expect((image.get('photo') as File).name).toBe('editor-shot.png')
  expect(((calls[2].init.body as FormData).get('document') as File).name).toBe('proposal.pdf')
})

test('downloads from the fixed file origin and preserves a safe name and media type', async () => {
  const cases = [
    { remote: 'documents/file_1.pdf', name: '../../weekly report.pdf', type: 'application/pdf', expected: 'weekly-report.pdf' },
    { remote: 'photos/file_1.jpg', name: undefined, type: 'image/jpeg', expected: 'file_1.jpg' },
  ]
  for (const entry of cases) {
    const { bot, calls } = mock(ok({ file_path: entry.remote, file_size: 3 }), new Response('abc'))
    const file = await bot.download({ file_id: 'tg-file', file_name: entry.name })
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ file_id: 'tg-file' })
    expect(calls[1].url).toBe(`${origin}/file/bot${token}/${entry.remote}`)
    expect(calls[1].init.redirect).toBe('error')
    expect([file.name, file.type, await file.text()]).toEqual([entry.expected, entry.type, 'abc'])
  }
})

test('blocks path traversal, unexpected file URLs, oversized metadata, and an oversized stream with a false header', async () => {
  for (const path of ['https://example.test/file.pdf', '../file.pdf', 'photos/%2e%2e/file.pdf', '/root/file.pdf', 'photos/file.pdf?x=1']) {
    const { bot, calls } = mock(ok({ file_path: path }))
    await expect(bot.download({ file_id: 'x' })).rejects.toThrow('Telegram returned an invalid file path.')
    expect(calls).toHaveLength(1)
  }
  const tooBig = 20 * 1024 * 1024 + 1
  const { bot: rejected, calls } = mock()
  await expect(rejected.download({ file_id: 'x', file_size: tooBig })).rejects.toThrow('20 MB')
  expect(calls).toHaveLength(0)
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(tooBig)) },
    cancel() { cancelled = true },
  })
  const { bot } = mock(ok({ file_path: 'documents/file_1.pdf' }), new Response(stream, { headers: { 'content-length': '20' } }))
  await expect(bot.download({ file_id: 'x' })).rejects.toThrow('20 MB')
  expect(cancelled).toBe(true)
})

test('propagates cancellation to Telegram calls without exposing its transport error', async () => {
  const controller = new AbortController()
  const { bot, calls } = mock(({ init }) => {
    expect(init.signal?.aborted).toBe(true)
    throw new Error(token)
  })
  controller.abort()
  await expect(bot.updates(undefined, controller.signal)).rejects.toThrow('Could not reach Telegram.')
  expect(JSON.parse(calls[0].init.body as string).offset).toBeUndefined()
})
