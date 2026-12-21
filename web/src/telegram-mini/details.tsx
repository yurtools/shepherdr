import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CameraIcon, PaperAirplaneIcon, PaperClipIcon } from '@heroicons/react/24/outline'
import type { MiniAction, MiniAnswer, MiniFeature, MiniPost, MiniQuestion, MiniReview, MiniSpace, MiniTask } from '@shared/telegram-mini.ts'
import { action, errorText, media } from './api.ts'
import { Back, Header, Pill, blocked, clock, status } from './screens.tsx'

export type RunAction = (value: MiniAction, file?: File) => Promise<boolean>

function Choice({ multiple, name, value, children }: {
  multiple: boolean; name: string; value: number; children: string
}) {
  return <label className="choice"><input type={multiple ? 'checkbox' : 'radio'} name={name} value={value} />{children}</label>
}

function indices(form: FormData, name: string) {
  return form.getAll(name).map(Number)
}

export function QuestionDetail({ question, onBack, run, busy, online }: {
  question: MiniQuestion; onBack: () => void; run: RunAction; busy: boolean; online: boolean
}) {
  const [error, setError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    let answer: MiniAnswer
    if (question.parts?.length) {
      const answers = question.parts.map((part, i) => {
        const name = `part-${i}`
        return part.choices.length ? indices(form, name).map(index => part.choices[index]).join(', ') : String(form.get(name) ?? '').trim()
      })
      if (answers.some(text => !text)) return setError('Answer every part before sending.')
      answer = { answers }
    } else {
      const picks = indices(form, 'choice')
      if (!picks.length && !question.choices.length && question.other) picks.push(-1)
      const note = String(form.get('note') ?? '').trim()
      if (!picks.length) return setError('Choose an answer before sending.')
      if (picks.includes(-1)) {
        if (picks.length > 1) return setError('Choose either the provided answers or your own answer.')
        const other = String(form.get('other') ?? '').trim()
        if (!other) return setError('Enter your answer.')
        answer = { choice: -1, other }
      } else if (question.multi) answer = { choice: picks[0], choices: picks }
      else answer = { choice: picks[0] }
      if (question.noteRequiredFor !== undefined && picks.includes(question.noteRequiredFor) && !note)
        return setError('Explain what must change before sending.')
      if (note) answer.note = note
    }
    setError('')
    if (await run({ kind: 'answer', space: question.space, question: question.id, answer })) onBack()
  }

  return <>
    <Back onClick={onBack}>Inbox</Back>
    <Header title={question.title} end={<Pill color="warning">{question.plan ? 'Plan' : 'Question'}</Pill>} />
    {question.plan && <section className="detail"><h2>Proposed plan</h2><pre>{question.plan}</pre></section>}
    <form className="form-stack" onSubmit={submit}>
      {question.parts?.length ? question.parts.map((part, i) => <fieldset key={i} disabled={busy}>
        <legend>{part.title}</legend>
        {part.choices.length ? part.choices.map((choice, j) =>
          <Choice key={j} multiple={!!part.multi} name={`part-${i}`} value={j}>{choice}</Choice>)
          : <textarea name={`part-${i}`} aria-label={part.title} maxLength={1600} required />}
      </fieldset>) : <fieldset disabled={busy}>
        {!!question.choices.length && <>
          <legend>{question.multi ? 'Choose one or more answers' : 'Choose an answer'}</legend>
          {question.choices.map((choice, i) => <Choice key={i} multiple={!!question.multi} name="choice" value={i}>{choice}</Choice>)}
          {question.other && <Choice multiple={!!question.multi} name="choice" value={-1}>Other answer</Choice>}
        </>}
        {question.other && <label>Your answer<textarea name="other" maxLength={4000} /></label>}
        {question.noteRequiredFor !== undefined && <label>Explain what should change<textarea name="note" maxLength={4000} /></label>}
      </fieldset>}
      {error && <p className="notice warning" role="alert">{error}</p>}
      <button className="primary" disabled={busy || !online}>{busy ? 'Sending…' : 'Send answer'}</button>
    </form>
  </>
}

export function TaskDetail({ task, feature, session, online, onBack, onFeature, backLabel, run, busy }: {
  task: MiniTask; feature?: MiniFeature; session: string; online: boolean; onBack: () => void;
  onFeature: (feature: MiniFeature) => void; backLabel: string; run: RunAction; busy: boolean
}) {
  const [review, setReview] = useState<MiniReview>()
  const [reviewError, setReviewError] = useState('')
  const [loading, setLoading] = useState(false)
  const [retry, setRetry] = useState(0)
  const [donePending, setDonePending] = useState(false)
  const [confirmReceipt, setConfirmReceipt] = useState<string>()
  const { ready, space, id } = task

  useEffect(() => {
    setReview(undefined)
    setReviewError('')
    if (!ready || !online) { setLoading(false); return }
    const controller = new AbortController()
    setLoading(true)
    void action(session, { kind: 'review', space, task: id }, undefined, controller.signal)
      .then(({ review }) => {
        if (controller.signal.aborted) return
        if (!review || review.task !== id) throw new Error('Review evidence is unavailable.')
        setReview(review)
      })
      .catch(error => { if (!controller.signal.aborted) setReviewError(errorText(error)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [ready, online, session, space, id, retry])

  const accept = async () => {
    if (!review || !task.ready || confirmReceipt !== review.receipt) return
    setConfirmReceipt(undefined)
    if (await run({ kind: 'accept', space, task: id, receipt: review.receipt })) onBack()
    else setRetry(n => n + 1)
  }

  const change = async (kind: 'resume' | 'done') => {
    if (await run({ kind, space, task: id })) onBack()
  }

  return <>
    <Back onClick={onBack}>{backLabel}</Back>
    <Header title={task.name} detail={[task.ref, feature?.name, task.planning].filter(Boolean).join(' · ')}
      end={<Pill color={blocked(task) || task.state === 'merging' ? 'warning' : ''}>{status(task.state)}</Pill>} />
    {task.reason && <section className="detail"><h2>{blocked(task) ? 'Why it is blocked' : 'Latest update'}</h2><p>{task.reason}</p></section>}
    {task.progress !== undefined && <p className="group-title">Progress · {task.progress}%</p>}
    {task.ready && <>
      {loading && <p className="screen-empty" role="status">Loading review evidence…</p>}
      {reviewError && <>
        <p className="notice warning" role="alert">{reviewError}</p>
        <button type="button" className="secondary" onClick={() => setRetry(n => n + 1)}>Reload evidence</button>
      </>}
      {review && <section className="detail"><h2>Review evidence</h2><pre>{review.text}</pre></section>}
    </>}
    <div className="actions">
      {task.ready && review && confirmReceipt !== review.receipt &&
        <button type="button" className="primary" disabled={busy || !online} onClick={() => setConfirmReceipt(review.receipt)}>{review.label}</button>}
      {task.canResume && <button type="button" className="primary" disabled={busy || !online} onClick={() => change('resume')}>Resume task</button>}
      {task.canDone && !task.ready && !donePending &&
        <button type="button" className="secondary" disabled={busy || !online} onClick={() => setDonePending(true)}>Mark done</button>}
      {feature && <button type="button" className="secondary" onClick={() => onFeature(feature)}>Open conversation</button>}
    </div>
    {task.ready && review && confirmReceipt === review.receipt &&
      <section className="detail form-stack" aria-label="Confirm review decision">
        <h2>{review.label} for {task.ref}?</h2>
        <div className="actions">
          <button type="button" className="primary" disabled={busy || !online} onClick={accept}>Confirm</button>
          <button type="button" className="secondary" onClick={() => setConfirmReceipt(undefined)}>Cancel</button>
        </div>
      </section>}
    {task.canDone && !task.ready && donePending && <section className="detail form-stack" aria-label="Confirm task completion">
      <h2>Mark {task.ref} done?</h2>
      <div className="actions">
        <button type="button" className="primary" disabled={busy || !online} onClick={() => change('done')}>Confirm done</button>
        <button type="button" className="secondary" onClick={() => setDonePending(false)}>Cancel</button>
      </div>
    </section>}
  </>
}

const previewImage = /^image\/(png|jpeg|webp|gif|avif)$/i
function useMedia(session: string, kind: 'attachment' | 'screenshot', id: string) {
  const [resource, setResource] = useState<{ url: string; preview: boolean }>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const liveURL = useRef<string | undefined>(undefined)
  useEffect(() => () => {
    pending.current?.abort()
    if (liveURL.current) URL.revokeObjectURL(liveURL.current)
  }, [])
  const load = async () => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setError('')
    try {
      const blob = await media(session, kind, id, controller.signal)
      if (controller.signal.aborted) return
      if (kind === 'screenshot' && blob.type !== 'image/png') throw new Error('The editor screenshot was unavailable.')
      const url = URL.createObjectURL(blob)
      if (liveURL.current) URL.revokeObjectURL(liveURL.current)
      liveURL.current = url
      setResource({ url, preview: previewImage.test(blob.type) })
    } catch (error) {
      if (!controller.signal.aborted) setError(errorText(error))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  return { resource, error, loading, load }
}

function Attachment({ session, post }: { session: string; post: MiniPost }) {
  const { resource, error, loading, load } = useMedia(session, 'attachment', post.id)
  const filename = post.file?.name ?? 'attachment'
  return <>
    {resource?.preview && <img src={resource.url} alt={filename} />}
    <div className="attachment-actions">
      {resource ? <a className="secondary" href={resource.url} download={filename}>Download {filename}</a>
        : <button type="button" className="secondary" disabled={loading} onClick={load}><PaperClipIcon aria-hidden />{loading ? 'Loading…' : filename}</button>}
    </div>
    {error && <p className="notice warning" role="alert">{error}</p>}
  </>
}

export function Conversation({ feature, posts, tasks, session, online, backLabel, onBack, openTask, run, busy }: {
  feature: MiniFeature; posts: MiniPost[]; tasks: MiniTask[]; session: string; online: boolean; backLabel: string; onBack: () => void;
  openTask: (task: MiniTask) => void; run: RunAction; busy: boolean
}) {
  const [error, setError] = useState('')
  const [view, setView] = useState<'chat' | 'tasks'>('chat')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!feature.chat) return
    const form = event.currentTarget
    const values = new FormData(form)
    const text = String(values.get('message') ?? '').trim()
    const selected = values.get('file')
    const file = selected instanceof File && selected.size ? selected : undefined
    if (!text && !file) return setError('Enter a message or attach a file.')
    if (file && file.size > 20 * 1024 * 1024) return setError('Choose a file smaller than 20 MB.')
    setError('')
    if (await run({ kind: 'send', space: feature.space, chat: feature.chat, text }, file)) form.reset()
  }

  return <>
    <Back onClick={onBack}>{backLabel}</Back>
    <Header title={feature.kind === 'assistant' ? 'Main Assistant' : feature.name} end={<Pill>{status(feature.state)}</Pill>} />
    {!!tasks.length && <div className="detail-tab" aria-label="Feature details">
      <button type="button" className="secondary" aria-pressed={view === 'chat'} onClick={() => setView('chat')}>Conversation</button>
      <button type="button" className="secondary" aria-pressed={view === 'tasks'} onClick={() => setView('tasks')}>Tasks</button>
    </div>}
    {view === 'tasks' ? <div className="item-list">{tasks.map(task =>
      <button type="button" className="item-row task-link" key={task.id} onClick={() => openTask(task)}>
        <span><strong>{task.name}</strong><span className="item-meta">{[task.ref, task.reason].filter(Boolean).join(' · ')}</span></span><Pill>{status(task.state)}</Pill>
      </button>)}</div> : <>
      {posts.length ? <div className="messages">{[...posts].sort((a, b) => a.at - b.at).map(post =>
        <article className={`message${post.who === 'you' ? ' mine' : ''}`} key={post.id}>
          <span className="item-meta">{[post.who === 'you' ? 'You' : post.from, clock(post.at)].filter(Boolean).join(' · ')}</span>
          {post.text && <p>{post.text}</p>}
          {post.file && <Attachment session={session} post={post} />}
        </article>)}</div> : <p className="screen-empty">No recent messages.</p>}
      {feature.chat ? <form className="form-stack" onSubmit={submit} aria-label="Send instructions">
        <label>Message<textarea name="message" placeholder="Give the Assistant more instructions" maxLength={12000} disabled={busy || !online} /></label>
        <label className="upload">Attach image or document<input type="file" name="file" accept="image/*,.pdf,.doc,.docx,.odt,.txt,.md" disabled={busy || !online} /></label>
        {error && <p className="notice warning" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !online}><PaperAirplaneIcon aria-hidden />{busy ? 'Sending…' : 'Send'}</button>
      </form> : <p className="group-title">This Assistant’s conversation is unavailable.</p>}
    </>}
  </>
}

export function Editor({ space, session, online }: { space: MiniSpace; session: string; online: boolean }) {
  const { resource, error, loading, load } = useMedia(session, 'screenshot', space.id)
  return <>
    <Header title="Editor" detail="Screenshot of the full Shepherdr editor on the serving machine" />
    {resource && <img className="capture" alt="Shepherdr editor screenshot" src={resource.url} />}
    {error && <p className="notice warning" role="alert">{error}</p>}
    {space.screenshots ? <div className="actions">
      <button type="button" className="primary" disabled={loading || !online} onClick={load}><CameraIcon aria-hidden />
        {loading ? 'Capturing…' : resource ? 'Refresh screenshot' : 'Request screenshot'}</button>
      {resource && <a className="secondary" href={resource.url} download="shepherdr-editor.png">Download screenshot</a>}
    </div> : <p className="screen-empty">Enable editor screenshots in Telegram settings for this destination.</p>}
  </>
}
