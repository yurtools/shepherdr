import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BellIcon, BellSlashIcon, CircleStackIcon, CodeBracketSquareIcon, InboxIcon, ComputerDesktopIcon, RectangleStackIcon,
} from '@heroicons/react/24/outline'
import type { MiniAction, MiniFeature, MiniQuestion, MiniSnapshot, MiniTask } from '@shared/telegram-mini.ts'
import { action, errorText, login, MiniError, snapshot, startItem } from './api.ts'
import { Conversation, Editor, QuestionDetail, TaskDetail } from './details.tsx'
import { Activity, Back, Features, Header, Inbox } from './screens.tsx'

const tabs = [
  { id: 'inbox', name: 'Inbox', icon: InboxIcon },
  { id: 'features', name: 'Features', icon: RectangleStackIcon },
  { id: 'activity', name: 'Activity', icon: CircleStackIcon },
  { id: 'editor', name: 'Editor', icon: ComputerDesktopIcon },
] as const
type Tab = typeof tabs[number]['id']
type Page = Tab | 'task' | 'question' | 'conversation'
type View = { page: Page; id?: string; tab: Tab; fromChat?: string }
type Notice = { error?: boolean; text: string }
const inbox: View = { page: 'inbox', tab: 'inbox' }
const tabView = (tab: Tab): View => ({ page: tab, tab })
const feedback: Record<MiniAction['kind'], string> = {
  send: 'Message sent.', answer: 'Answer sent.', review: 'Review loaded.', accept: 'Decision accepted.',
  done: 'Task marked done.', resume: 'Task resumed.', follow: '',
}

export function App({ initData }: { initData: string }) {
  const [session, setSession] = useState<string>()
  const [appError, setAppError] = useState('')
  const [network, setNetwork] = useState('')
  const [data, setData] = useState<MiniSnapshot>()
  const [spaceId, setSpaceId] = useState('')
  const [view, setView] = useState<View>(inbox)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>()
  const launch = useRef(startItem(initData))
  const locked = useRef(false)
  const requested = useRef(0)
  const applied = useRef(0)
  const heading = useRef<HTMLElement>(null)
  const lastPage = useRef<Page | undefined>(undefined)
  const lastSpace = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (!initData) return
    const controller = new AbortController()
    void login(initData, controller.signal).then(jwt => {
      if (!controller.signal.aborted) setSession(jwt)
    }).catch(error => {
      if (!controller.signal.aborted) setAppError(errorText(error))
    })
    return () => controller.abort()
  }, [initData])

  const refresh = useCallback(async (jwt: string, signal?: AbortSignal) => {
    const sequence = ++requested.current
    try {
      const next = await snapshot(jwt, signal)
      if (signal?.aborted || sequence < applied.current) return
      applied.current = sequence
      setData(next)
      setNetwork('')
    } catch (error) {
      if (signal?.aborted || sequence < applied.current) return
      applied.current = sequence
      if (error instanceof MiniError && (error.status === 401 || error.status === 403)) {
        setSession(undefined)
        setData(undefined)
        setAppError('The session ended. Reopen the Mini App from the configured Telegram bot.')
      } else setNetwork(errorText(error))
    }
  }, [])

  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    const update = () => { if (document.visibilityState !== 'hidden') void refresh(session, controller.signal) }
    void refresh(session, controller.signal)
    const timer = window.setInterval(update, 4500)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [session, refresh])

  useEffect(() => {
    const item = launch.current
    if (!item || !data?.online) return
    const target = (item.kind === 'task' ? data.tasks : data.questions).find(row => row.id === item.id)
    if (!target || !data.spaces.some(space => space.id === target.space)) return
    launch.current = null
    setSpaceId(target.space)
    setView({ page: item.kind, id: item.id, tab: 'inbox' })
  }, [data])

  const space = data?.spaces.find(row => row.id === spaceId) ?? data?.spaces[0]
  const available = !!(data?.online && !network && session)
  const select = (next: View) => {
    launch.current = null
    setView(next)
    setNotice(undefined)
  }
  const openTask = (task: MiniTask, fromChat?: string) => select({ page: 'task', id: task.id, tab: view.tab, fromChat })
  const openQuestion = (question: MiniQuestion) => select({ page: 'question', id: question.id, tab: view.tab })
  const openFeature = (feature: MiniFeature) => select({ page: 'conversation', id: feature.id, tab: view.tab })
  const backTab = () => setView(tabView(view.tab))
  const backFromTask = () => view.fromChat ? setView({ page: 'conversation', id: view.fromChat, tab: view.tab }) : backTab()
  const backLabel = tabs.find(tab => tab.id === view.tab)?.name ?? 'Inbox'

  useEffect(() => {
    const changed = lastPage.current !== undefined && (lastPage.current !== view.page || lastSpace.current !== space?.id)
    lastPage.current = view.page
    lastSpace.current = space?.id
    if (changed && session) heading.current?.focus()
  }, [view.page, space?.id, session])

  const run = async (value: MiniAction, file?: File) => {
    if (!session || !available || locked.current) return false
    locked.current = true
    setBusy(true)
    setNotice(undefined)
    try {
      const result = await action(session, value, file)
      if (result.ok === false) throw new Error('Shepherdr refused this action.')
      const text = value.kind === 'follow' ? (value.on ? 'Pushes are on for this destination.' : 'Pushes are off for this destination.') : feedback[value.kind]
      if (text) setNotice({ text })
      await refresh(session)
      return true
    } catch (error) {
      setNotice({ text: errorText(error), error: true })
      if (error instanceof MiniError && (error.status === 401 || error.status === 403)) await refresh(session)
      return false
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  if (!session || !data || !space) {
    const error = appError || network || (!initData ? 'Open Shepherdr from its configured Telegram bot.' : '')
    return <div className="app-shell">
      <header className="app-header"><Brand /></header>
      <main className="app-main" aria-busy={!error && !data}>
        <Header title="Shepherdr" detail={data && !space ? 'No authorized spaces are available.' : undefined} />
        {error && <p className="notice warning" role="alert">{error}</p>}
        {!error && !data && <p className="screen-empty" role="status">Connecting to the workspace…</p>}
        {session && network && <button type="button" className="secondary" onClick={() => refresh(session)}>Retry</button>}
      </main>
    </div>
  }

  const features = data.features.filter(row => row.space === space.id)
  const tasks = data.tasks.filter(row => row.space === space.id)
  const questions = data.questions.filter(row => row.space === space.id)
  const posts = data.posts.filter(row => row.space === space.id)
  const task = view.page === 'task' ? tasks.find(row => row.id === view.id) : undefined
  const question = view.page === 'question' ? questions.find(row => row.id === view.id) : undefined
  const conversation = view.page === 'conversation' ? features.find(row => row.id === view.id) : undefined

  const body = () => {
    switch (view.page) {
      case 'inbox':
        return <Inbox features={features} tasks={tasks} questions={questions} openTask={openTask} openQuestion={openQuestion} />
      case 'features':
        return <Features features={features} since={space.since} open={openFeature} />
      case 'activity':
        return <Activity features={features} tasks={tasks} posts={posts} openTask={openTask} openFeature={openFeature} />
      case 'editor':
        return <Editor key={space.id} space={space} session={session} online={available} />
      case 'task':
        if (task) return <TaskDetail key={task.id} task={task} feature={features.find(f => f.id === task.feature)}
          session={session} online={available} onBack={backFromTask} backLabel={view.fromChat ? 'Conversation' : backLabel} onFeature={openFeature} run={run} busy={busy} />
        break
      case 'question':
        if (question) return <QuestionDetail key={question.id} question={question} onBack={backTab} online={available} run={run} busy={busy} />
        break
      case 'conversation':
        if (conversation) return <Conversation key={conversation.id} feature={conversation}
          posts={conversation.chat ? posts.filter(post => post.chat === conversation.chat) : []}
          tasks={tasks.filter(task => conversation.kind === 'assistant' ? !task.feature : task.feature === conversation.id)}
          session={session} online={available} backLabel={backLabel} onBack={backTab} openTask={task => openTask(task, conversation.id)} run={run} busy={busy} />
    }
    return <><Back onClick={backTab}>{backLabel}</Back><Header title="Item unavailable" detail="This item changed or is no longer in this space." /></>
  }
  return <div className="app-shell">
    <header className="app-header">
      <Brand />
      <button className="push-control" type="button" aria-pressed={space.following} disabled={busy || !available}
        onClick={() => run({ kind: 'follow', space: space.id, on: !space.following })}>
        {space.following ? <BellIcon aria-hidden /> : <BellSlashIcon aria-hidden />}
        {space.following ? 'Pushes on' : 'Pushes off'}
      </button>
    </header>
    <div className="space-bar">
      {data.spaces.length > 1 ? <>
        <label htmlFor="mini-space"><RectangleStackIcon aria-hidden />Space</label>
        <select id="mini-space" value={space.id} disabled={busy} onChange={event => {
          setSpaceId(event.currentTarget.value)
          select(inbox)
        }}>{data.spaces.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</select></>
        : <><span className="space-caption"><RectangleStackIcon aria-hidden />Space</span><strong>{space.name}</strong></>}
    </div>
    <main className="app-main" ref={heading} tabIndex={-1}>
      {!available && <p role="status" className="notice warning">{network || 'The workspace is currently unavailable.'}</p>}
      {notice && <p className={`notice ${notice.error ? 'warning' : 'success'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      {body()}
    </main>
    <nav className="app-nav" aria-label="Shepherdr screens">
      {tabs.map(({ id, name, icon: Icon }) =>
        <button type="button" key={id} aria-current={view.tab === id ? 'page' : undefined} disabled={busy} onClick={() => select(tabView(id))}>
          <Icon aria-hidden />{name}
        </button>)}
    </nav>
  </div>
}

function Brand() {
  return <div className="app-brand"><span className="app-logo"><CodeBracketSquareIcon aria-hidden /></span><strong>Shepherdr</strong></div>
}
