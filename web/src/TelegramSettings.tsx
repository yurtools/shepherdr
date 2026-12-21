import { useEffect, useState, type FormEvent } from 'react'
import { TELEGRAM as W } from '@core/settings.js'
import type { TelegramAuditEntry } from '@shared/telegram-audit.ts'
import { field, Ghost, Primary, Small } from './ui.tsx'

type Mode = 'inherit' | 'enabled' | 'disabled'
type Options = { mode: Mode; target: string | null; hasToken: boolean; screenshots: boolean | null; miniUser: string | null }
type Status = { enabled: boolean; target: string | null; hasToken: boolean; screenshots: boolean; miniUser: string | null }
type Response = { ok: true; settings: Options; effective: Status } | { ok: false; error: string }
type Change = Omit<Options, 'hasToken'> & { token?: string | null }

async function request(space: string | undefined, change?: Change, signal?: AbortSignal) {
  const url = space && !change ? `api/telegram?space=${encodeURIComponent(space)}` : 'api/telegram'
  const response = await fetch(url, change ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shepherdr': '1' },
    body: JSON.stringify({ ...change, ...(space ? { space } : {}) }),
  } : { cache: 'no-store', signal })
  const result: Response | null = await response.json().catch(() => null)
  if (result?.ok !== true) throw new Error(result?.error || W.unavailable)
  if (!response.ok) throw new Error(W.unavailable)
  return result
}

const input = `${field} min-h-11 w-full rounded-row bg-bg px-3 text-base placeholder:text-fg3`
const label = 'flex min-w-0 flex-col gap-1.5 text-sm font-medium'
const help = 'text-xs font-normal text-fg2 phone:text-[0.8125rem]'
const describeError = (error: unknown) => error instanceof Error ? error.message : W.unavailable

function TelegramMessageLog() {
  const [open, setOpen] = useState(false)
  const log = W.audit

  return <section aria-labelledby="telegram-message-log-title" className="flex flex-col gap-2 border-t border-line pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="telegram-message-log-title" className="text-sm font-medium">{log.title}</h3>
      <Ghost aria-expanded={open} aria-controls="telegram-message-log" onClick={() => setOpen(!open)}>
        {open ? log.hide : log.show}
      </Ghost>
    </div>
    <Small>{log.about}</Small>
    <div id="telegram-message-log" hidden={!open}>
      {open ? <TelegramAuditEntries /> : null}
    </div>
  </section>
}

function TelegramAuditEntries() {
  const [entries, setEntries] = useState<TelegramAuditEntry[] | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const log = W.audit

  useEffect(() => {
    const abort = new AbortController()
    async function load() {
      try {
        const response = await fetch('api/telegram?audit=1', { cache: 'no-store', signal: abort.signal })
        const result: { ok: true; entries: TelegramAuditEntry[]; warning?: string } | { ok: false; error?: string } | null =
          await response.json().catch(() => null)
        if (result?.ok === false) throw new Error(result.error || log.unavailable)
        if (!response.ok || result?.ok !== true || !Array.isArray(result.entries)) throw new Error(log.unavailable)
        if (!abort.signal.aborted) {
          setEntries(result.entries)
          setWarning(result.warning ?? '')
        }
      } catch (error) {
        if (!abort.signal.aborted) setError(error instanceof Error ? error.message : log.unavailable)
      } finally {
        if (!abort.signal.aborted) setBusy(false)
      }
    }
    void load()
    return () => abort.abort()
  }, [attempt, log.unavailable])

  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-center gap-2">
      <Ghost disabled={busy} onClick={() => { setError(''); setBusy(true); setAttempt((n) => n + 1) }}>{log.refresh}</Ghost>
      {busy ? <Small role="status">{log.loading}</Small> : null}
      {entries?.length ? <Small>{log.ignoredCount(entries.filter((entry) => entry.result === 'ignored').length)}</Small> : null}
    </div>
    {error || warning ? <Small role="alert" className="text-need-fg!">{error || warning}</Small> : null}
    {entries?.length === 0 && !busy && !error ? <Small>{log.empty}</Small> : null}
    {entries?.length ? <ul aria-label={log.title} tabIndex={0} className="max-h-80 divide-y divide-line overflow-y-auto">
      {entries.map((entry, index) => {
        const time = new Date(entry.at)
        const timestamp = Number.isFinite(time.getTime()) ? time.toISOString() : undefined
        const identity = log.identity(entry)
        const detail = entry.reason || entry.preview
        return <li key={`${entry.at}-${index}`} className="flex flex-col gap-1 py-2">
          <div className="flex flex-wrap gap-x-2 text-xs">
            <time className="tabular-nums text-fg2" dateTime={timestamp}>{time.toLocaleString()}</time>
            <span className={entry.result === 'ignored' ? 'font-medium text-need-fg' : 'font-medium'}>{log.outcome(entry)}</span>
          </div>
          {identity ? <Small className="break-all tabular-nums">{identity}</Small> : null}
          {detail ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm">{detail}</p> : null}
        </li>
      })}
    </ul> : null}
  </div>
}

export function TelegramSettings({ space }: { space?: string }) {
  const [loaded, setLoaded] = useState<Extract<Response, { ok: true }> | null>(null)
  const [mode, setMode] = useState<Mode>(space ? 'inherit' : 'disabled')
  const [target, setTarget] = useState('')
  const [token, setToken] = useState('')
  const [clearToken, setClearToken] = useState(false)
  const [miniUser, setMiniUser] = useState('')
  const [inheritMiniUser, setInheritMiniUser] = useState(Boolean(space))
  const [screenshots, setScreenshots] = useState<boolean | null>(space ? null : false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const isSpace = Boolean(space)

  function fill(response: Extract<Response, { ok: true }>) {
    setLoaded(response)
    setMode(response.settings.mode)
    setTarget(response.settings.target ?? '')
    setToken('')
    setClearToken(false)
    setMiniUser(response.settings.miniUser ?? '')
    setInheritMiniUser(isSpace && response.settings.miniUser == null)
    setScreenshots(response.settings.screenshots ?? (isSpace ? null : false))
  }

  useEffect(() => {
    const abort = new AbortController()
    void request(space, undefined, abort.signal).then((response) => {
      if (!abort.signal.aborted) fill(response)
    }, (error: unknown) => {
      if (!abort.signal.aborted) setError(describeError(error))
    })
    return () => abort.abort()
  }, [space, attempt])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const value = token.trim()
    setBusy(true)
    setSaved(false)
    setError('')
    try {
      fill(await request(space, { mode, target: target.trim() || null, screenshots, miniUser: inheritMiniUser ? null : miniUser.trim(),
        ...(value ? { token: value } : clearToken ? { token: null } : {}) }))
      setSaved(true)
    } catch (error) {
      setError(describeError(error))
    } finally {
      setBusy(false)
    }
  }

  if (!loaded) return <div className="flex flex-col items-start gap-3">
    <Small role={error ? 'alert' : 'status'} className={error ? 'text-need-fg!' : undefined}>{error || W.load}</Small>
    {error ? <Ghost onClick={() => { setError(''); setAttempt((n) => n + 1) }}>{W.retry}</Ghost> : null}
  </div>

  const { settings, effective } = loaded
  const clearLabel = clearToken ? W.undoToken : W.clearToken
  return (
    <form className="flex max-w-lg flex-col gap-4" onSubmit={save} onChange={() => setSaved(false)}>
      <div className="flex flex-col gap-1">
        <p className="text-pretty text-sm">{W.about}</p>
        <Small className="text-pretty">{W.setup}</Small>
        <Small className="text-pretty">{W.access}</Small>
        <Small role="status">{W.status(effective)}</Small>
      </div>
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
        <label className={label}>
          {W.mode}
          <select className={input} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            {W.modes(isSpace).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
        <label className={label}>
          {W.target}
          <input className={input} name="telegram-target" autoComplete="off" spellCheck={false} maxLength={20}
            aria-describedby="telegram-target-help" value={target} onChange={(e) => setTarget(e.target.value)} />
          <span id="telegram-target-help" className={help}>{W.targetHint(isSpace, settings.target ? null : effective.target)}</span>
        </label>
        <div className="flex min-w-0 flex-col items-start gap-2">
          <label className={`${label} w-full`}>
            {W.token}
            <input className={input} name="telegram-token" type="password" autoComplete="new-password" maxLength={256}
              aria-describedby="telegram-token-help" value={token} onChange={(e) => { setToken(e.target.value); setClearToken(false) }} />
            <span id="telegram-token-help" className={help}>
              {clearToken ? 'The saved token will be cleared on Save.' : W.tokenHint(isSpace, settings.hasToken, effective.hasToken)}
            </span>
          </label>
          {settings.hasToken ? <Ghost onClick={() => { setToken(''); setClearToken(!clearToken); setSaved(false) }}>{clearLabel}</Ghost> : null}
        </div>
        <div className="flex flex-col gap-2">
          {isSpace ? <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={inheritMiniUser} onChange={(e) => setInheritMiniUser(e.target.checked)} />
            {W.miniUserFollow}
          </label> : null}
          {inheritMiniUser ? <Small>{settings.miniUser == null ? W.miniUserInherited(effective.miniUser) : W.miniUserMatch}</Small> :
            <label className={label}>
              {W.miniUser}
              <input className={input} name="telegram-mini-user" inputMode="numeric" autoComplete="off" maxLength={16}
                value={miniUser} aria-describedby="telegram-mini-help" onChange={(e) => setMiniUser(e.target.value)} />
              <span id="telegram-mini-help" className={help}>{W.miniUserHint}</span>
            </label>}
        </div>
        <label className={label}>
          {W.screenshots}
          <select className={input} value={String(screenshots)} aria-describedby="telegram-screenshot-help"
            onChange={(e) => setScreenshots(e.target.value === 'null' ? null : e.target.value === 'true')}>
            {W.screenshotOptions(isSpace).map(([value, text]) => <option key={String(value)} value={String(value)}>{text}</option>)}
          </select>
          <span id="telegram-screenshot-help" className={help}>{W.screenshotHint(isSpace)}</span>
        </label>
      </fieldset>
      {error ? <Small role="alert" className="text-need-fg!">{error}</Small> : null}
      <div className="flex items-center gap-3">
        <Primary type="submit" disabled={busy}>{busy ? W.saving : W.save}</Primary>
        {saved ? <Small role="status">{W.saved}</Small> : null}
      </div>
      {isSpace ? null : <TelegramMessageLog />}
    </form>
  )
}
