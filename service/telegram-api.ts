// Telegram credentials stay inside the fixed API origin. Callers receive stable errors without URLs or provider bodies.
export type TelegramMedia = { file_id: string; file_size?: number; file_name?: string; mime_type?: string }
export type TelegramMessage = {
  message_id: number
  date: number
  chat: { id: number; type: string }
  from?: { id: number; is_bot?: boolean }
  sender_chat?: { id: number }
  forward_origin?: unknown
  forward_date?: number
  text?: string
  caption?: string
  photo?: TelegramMedia[]
  document?: TelegramMedia
}
export type TelegramUpdate = { update_id: number; message?: TelegramMessage; channel_post?: TelegramMessage }
export type TelegramButton = { text: string } & ({ url: string } | { copy_text: { text: string } })

export interface TelegramAPI {
  getUsername(signal?: AbortSignal): Promise<string>
  updates(offset?: number, signal?: AbortSignal): Promise<TelegramUpdate[]>
  sendText(target: string, text: string, signal?: AbortSignal, buttons?: readonly TelegramButton[]): Promise<void>
  sendFile(target: string, file: File, caption?: string, signal?: AbortSignal, buttons?: readonly TelegramButton[]): Promise<void>
  download(media: TelegramMedia, signal?: AbortSignal): Promise<File>
}

export class TelegramAPIError extends Error {
  constructor(message: string, readonly status?: number, readonly retryAfter?: number) {
    super(message)
    this.name = 'TelegramAPIError'
  }
}

const ORIGIN = 'https://api.telegram.org'
const TOKEN = /^\d{1,20}:[\w-]{1,128}$/
const FILE_PATH = /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/
const MB = 1024 * 1024
const DOWNLOAD_LIMIT = 20 * MB
const DOCUMENT_LIMIT = 50 * MB
const PHOTO_LIMIT = 10 * MB
const MIME = /^[\w!#$&.+^_-]+\/[\w!#$&.+^_-]+$/
const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
}

function timeout(ms: number, caller?: AbortSignal): AbortSignal {
  const limit = AbortSignal.timeout(ms)
  return caller ? AbortSignal.any([caller, limit]) : limit
}

function filename(name: string): string {
  return name.split(/[\\/]/).at(-1)?.replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '').slice(-120) || 'file'
}

function inlineKeyboard(buttons: readonly TelegramButton[]) {
  return { inline_keyboard: buttons.map(button => [button]) }
}

function apiError(response: Response, body?: { error_code?: number; parameters?: { retry_after?: number } }): TelegramAPIError {
  const code = body?.error_code
  const status = typeof code === 'number' && Number.isInteger(code) && code >= 400 && code <= 599 ? code : response.status
  const delay = body?.parameters?.retry_after
  const retryAfter = typeof delay === 'number' && Number.isSafeInteger(delay) && delay > 0 ? delay : undefined
  const message = status === 401 ? 'Telegram rejected the bot token.'
    : status === 403 ? 'Telegram denied the bot access to this chat.'
    : status === 409 ? 'This bot is already receiving updates elsewhere or has a webhook.'
    : status === 429 ? 'Telegram asked the bot to slow down.'
    : 'Telegram could not complete the request.'
  return new TelegramAPIError(message, status, retryAfter)
}

export class TelegramClient implements TelegramAPI {
  #token: string
  constructor(token: string, private readonly fetcher: typeof fetch = fetch) {
    if (!TOKEN.test(token)) throw new TelegramAPIError('Enter a valid Telegram bot token.')
    this.#token = token
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetcher(url, { ...init, redirect: 'error' })
    } catch {
      throw new TelegramAPIError('Could not reach Telegram.')
    }
  }

  private async call<T>(method: string, body: Record<string, unknown> | FormData, ms: number, signal?: AbortSignal): Promise<T> {
    const init = body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
    type Envelope = { ok?: boolean; result?: T; error_code?: number; parameters?: { retry_after?: number } }
    const response = await this.request(`${ORIGIN}/bot${this.#token}/${method}`, { ...init, signal: timeout(ms, signal), method: 'POST' })
    const result = await response.json().catch(() => null) as Envelope | null
    if (!response.ok || result?.ok !== true || result.result === undefined) throw apiError(response, result ?? undefined)
    return result.result
  }

  async getUsername(signal?: AbortSignal): Promise<string> {
    const bot = await this.call<{ username?: string }>('getMe', {}, 10_000, signal)
    if (typeof bot?.username !== 'string' || !/^[\w]{1,64}$/.test(bot.username)) throw new TelegramAPIError('Telegram did not identify this bot.')
    return bot.username
  }

  async updates(offset?: number, signal?: AbortSignal): Promise<TelegramUpdate[]> {
    const result = await this.call<TelegramUpdate[]>('getUpdates', {
      ...(offset === undefined ? {} : { offset }),
      timeout: 25,
      limit: 50,
      allowed_updates: ['message', 'channel_post'],
    }, 35_000, signal)
    if (!Array.isArray(result)) throw new TelegramAPIError('Telegram returned an invalid update list.')
    return result.filter(update => Number.isSafeInteger(update?.update_id))
  }

  async sendText(target: string, text: string, signal?: AbortSignal, buttons?: readonly TelegramButton[]): Promise<void> {
    if (!text.trim() || text.length > 4096) throw new TelegramAPIError('Telegram messages must contain 1 to 4,096 characters.')
    await this.call('sendMessage', {
      chat_id: target, text, link_preview_options: { is_disabled: true },
      ...(buttons?.length ? { reply_markup: inlineKeyboard(buttons) } : {}),
    }, 15_000, signal)
  }

  async sendFile(target: string, file: File, caption?: string, signal?: AbortSignal, buttons?: readonly TelegramButton[]): Promise<void> {
    if (!file.size || file.size > DOCUMENT_LIMIT) throw new TelegramAPIError('Telegram attachments must be between 1 byte and 50 MB.')
    const photo = file.size <= PHOTO_LIMIT && /^(image\/jpeg|image\/png)$/.test(file.type)
    const name = filename(file.name)
    const upload = name === file.name ? file : new File([file], name, { type: file.type })
    const send = async (asPhoto: boolean) => {
      const form = new FormData()
      form.set('chat_id', target)
      if (caption) form.set('caption', caption.slice(0, 1024).replace(/[\uD800-\uDBFF]$/, ''))
      if (buttons?.length) form.set('reply_markup', JSON.stringify(inlineKeyboard(buttons)))
      form.set(asPhoto ? 'photo' : 'document', upload)
      await this.call(asPhoto ? 'sendPhoto' : 'sendDocument', form, 90_000, signal)
    }
    try {
      await send(photo)
    } catch (error) {
      // Telegram rejects some otherwise valid images by dimension or aspect ratio.
      if (!photo || !(error instanceof TelegramAPIError) || error.status !== 400) throw error
      await send(false)
    }
  }

  async download(media: TelegramMedia, signal?: AbortSignal): Promise<File> {
    if ((media.file_size ?? 0) > DOWNLOAD_LIMIT) throw new TelegramAPIError('Telegram downloads are limited to 20 MB.')
    const file = await this.call<{ file_path?: string; file_size?: number }>('getFile', { file_id: media.file_id }, 15_000, signal)
    if ((file?.file_size ?? 0) > DOWNLOAD_LIMIT) throw new TelegramAPIError('Telegram downloads are limited to 20 MB.')
    const path = file?.file_path
    if (typeof path !== 'string' || !FILE_PATH.test(path)) throw new TelegramAPIError('Telegram returned an invalid file path.')

    const response = await this.request(`${ORIGIN}/file/bot${this.#token}/${path}`, { signal: timeout(45_000, signal) })
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => undefined)
      throw apiError(response)
    }
    if (Number(response.headers.get('content-length')) > DOWNLOAD_LIMIT) {
      void response.body.cancel().catch(() => undefined)
      throw new TelegramAPIError('Telegram downloads are limited to 20 MB.')
    }
    const reader = response.body.getReader()
    const chunks: ArrayBuffer[] = []
    let bytes = 0
    try {
      for (;;) {
        const { value, done } = await reader.read().catch(() => {
          throw new TelegramAPIError('The Telegram file transfer was interrupted.')
        })
        if (done) break
        bytes += value.byteLength
        if (bytes > DOWNLOAD_LIMIT) {
          void reader.cancel().catch(() => undefined)
          throw new TelegramAPIError('Telegram downloads are limited to 20 MB.')
        }
        chunks.push(value.slice().buffer)
      }
    } finally {
      reader.releaseLock()
    }
    if (!bytes) throw new TelegramAPIError('Telegram returned an empty attachment.')
    const name = filename(media.file_name || path)
    const declared = media.mime_type || response.headers.get('content-type')?.split(';')[0]
    const extension = name.split('.').at(-1)?.toLowerCase()
    const type = declared && MIME.test(declared) && declared !== 'application/octet-stream' ? declared
      : MIME_BY_EXTENSION[extension ?? ''] ?? 'application/octet-stream'
    return new File(chunks, name, { type })
  }
}
