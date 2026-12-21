import type { MiniAction, MiniReview, MiniSnapshot } from '@shared/telegram-mini.ts'

type TelegramWebApp = {
  initData: string
  colorScheme?: 'light' | 'dark'
  ready(): void
  onEvent?(event: 'themeChanged', fn: () => void): void
  offEvent?(event: 'themeChanged', fn: () => void): void
}

const base = './api/telegram-mini/'
const SESSION = 'X-Telegram-Session'

export class MiniError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export const telegramWebApp = () => (window as Window & { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp

export function startItem(initData: string) {
  const param = new URLSearchParams(initData).get('start_param')
  const match = /^(question|task)-([\w-]{1,80})$/.exec(param ?? '')
  if (!match) return null
  return { kind: match[1] === 'question' ? 'question' as const : 'task' as const, id: match[2] }
}

async function request(path: string, options: RequestInit) {
  let response: Response
  try {
    response = await fetch(base + path, { ...options, cache: 'no-store' })
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new MiniError('Unable to reach Shepherdr. Check your connection and try again.', 0)
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const fallback = response.status === 401 || response.status === 403
      ? 'Open the Mini App again from the configured Telegram bot.'
      : 'Shepherdr could not complete that request.'
    throw new MiniError(typeof body?.error === 'string' ? body.error : fallback, response.status)
  }
  return response
}

export async function login(initData: string, signal?: AbortSignal) {
  const response = await request('login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shepherdr': '1' },
    body: JSON.stringify({ initData }), signal,
  })
  const body = await response.json() as { session?: string }
  if (!body.session) throw new MiniError('Shepherdr did not return a Mini App session.', 502)
  return body.session
}

export async function snapshot(session: string, signal?: AbortSignal): Promise<MiniSnapshot> {
  const response = await request('snapshot', { headers: { [SESSION]: session }, signal })
  return response.json()
}

export async function action(session: string, value: MiniAction, file?: File, signal?: AbortSignal): Promise<{ ok?: boolean; review?: MiniReview }> {
  const headers: Record<string, string> = { [SESSION]: session, 'X-Shepherdr': '1' }
  let body: BodyInit
  if (file) {
    const form = new FormData()
    form.set('action', JSON.stringify(value))
    form.set('file', file)
    body = form
  } else {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(value)
  }
  const response = await request('action', { method: 'POST', headers, body, signal })
  return response.json()
}

export async function media(session: string, kind: 'attachment' | 'screenshot', id: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ [kind === 'attachment' ? 'id' : 'space']: id })
  const response = await request(kind + '?' + query, { headers: { [SESSION]: session }, signal })
  return response.blob()
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Shepherdr could not complete that request.'
