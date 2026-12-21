import type { ComponentType, ReactNode } from 'react'
import {
  ArrowLeftIcon, ChatBubbleLeftIcon, CheckIcon, ChevronRightIcon,
  ClipboardDocumentCheckIcon, CodeBracketIcon, QueueListIcon, WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline'
import type { MiniFeature, MiniPost, MiniQuestion, MiniTask } from '@shared/telegram-mini.ts'

type Icon = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
const format = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
export const clock = (value: number) => format.format(new Date(value))
const statusText: Record<string, string> = {
  assistant: 'Assistant', available: 'Available', running: 'Working', working: 'Working', work: 'Working', idle: 'Idle',
  blocked: 'Blocked', needs: 'Blocked', need: 'Blocked', ready: 'Ready for review', merging: 'Merging', done: 'Done',
  complete: 'Complete', completed: 'Complete', planned: 'Planned', queued: 'Queued', todo: 'To do', paused: 'Paused',
  stopped: 'Stopped', archived: 'Archived', closed: 'Closed', offline: 'Offline',
}
export const status = (value: string) => statusText[value.toLowerCase()] ?? value
export const blocked = (task: MiniTask) => /^(need|needs|blocked)$/i.test(task.state)
const merging = (task: MiniTask) => /^merging$/i.test(task.state)
const done = (value: string) => /^(done|complete|completed)$/i.test(value)
const tone = (value: string) => /^(blocked|needs|need|merging)$/i.test(value) ? 'warning' : done(value) ? 'success' : ''

export function Pill({ children, color = '' }: { children: ReactNode; color?: string }) {
  return <span className={`pill ${color}`}>{children}</span>
}

export function Header({ title, detail, end }: { title: string; detail?: string; end?: ReactNode }) {
  return <div className="screen-header"><div><h1>{title}</h1>{detail && <p>{detail}</p>}</div>{end}</div>
}

export function Back({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button type="button" className="back-button" onClick={onClick}><ArrowLeftIcon aria-hidden />{children}</button>
}

function Item({ icon: Icon, color = '', name, meta, end, onClick }: {
  icon: Icon; color?: string; name: string; meta?: string; end?: ReactNode; onClick?: () => void
}) {
  const contents = <>
    <span className={`item-icon ${color}`}><Icon aria-hidden /></span>
    <span><strong>{name}</strong>{meta && <span className="item-meta">{meta}</span>}</span>
    <span className="item-end">{end ?? (onClick ? <ChevronRightIcon aria-hidden /> : null)}</span>
  </>
  return onClick ? <button type="button" className="item-row" onClick={onClick}>{contents}</button> : <div className="item-row">{contents}</div>
}

function featureName(features: MiniFeature[], id?: string) {
  return features.find(f => f.id === id)?.name
}

function questionOwner(features: MiniFeature[], question: MiniQuestion) {
  return features.find(f => f.chat === question.chat)?.name
}

function taskMeta(task: MiniTask, features: MiniFeature[]) {
  return [featureName(features, task.feature), status(task.state), task.planning, task.reason].filter(Boolean).join(' · ')
}

function taskIcon(task: MiniTask) {
  return task.planning ? QueueListIcon : done(task.state) ? CheckIcon : blocked(task) ? WrenchScrewdriverIcon : ClipboardDocumentCheckIcon
}

export function Inbox({ tasks, questions, features, openTask, openQuestion }: {
  tasks: MiniTask[]; questions: MiniQuestion[]; features: MiniFeature[];
  openTask: (task: MiniTask) => void; openQuestion: (question: MiniQuestion) => void
}) {
  const decisions = tasks.filter(task => !merging(task) && (task.ready || blocked(task)))
  const checks = tasks.filter(merging)
  const total = decisions.length + questions.length
  return <>
    <Header title="Needs you" detail="Questions and decisions waiting for you" end={<Pill>{total} waiting</Pill>} />
    {total ? <div className="item-list">
      {questions.map(q => <Item key={q.id} icon={q.plan ? QueueListIcon : ChatBubbleLeftIcon} color="warning"
        name={q.title} meta={[questionOwner(features, q), q.plan ? 'Plan to decide' : 'Question'].filter(Boolean).join(' · ')} onClick={() => openQuestion(q)} />)}
      {decisions.map(t => <Item key={t.id} icon={taskIcon(t)} color={tone(t.state)} name={t.name}
        meta={taskMeta(t, features)} onClick={() => openTask(t)} />)}
    </div> : <p className="screen-empty">You’re caught up.</p>}
    {!!checks.length && <>
      <h2 className="group-title">Merges in progress</h2>
      <div className="item-list">{checks.map(t => <Item key={t.id} icon={CodeBracketIcon} color="warning" name={t.name}
        meta={taskMeta(t, features)} onClick={() => openTask(t)} />)}</div>
    </>}
  </>
}

export function Features({ features, since, open }: { features: MiniFeature[]; since: number | null; open: (feature: MiniFeature) => void }) {
  return <>
    <Header title="Features" detail="Unfinished work and recent replies" />
    {features.length ? <div className="item-list">
      {features.map(f => <Item key={f.id} icon={f.kind === 'assistant' ? ChatBubbleLeftIcon : CodeBracketIcon}
        name={f.kind === 'assistant' ? 'Main Assistant' : f.name}
        meta={f.kind === 'assistant' ? 'Space Assistant'
          : f.openTasks ? `${f.openTasks} unfinished ${f.openTasks === 1 ? 'task' : 'tasks'}`
          : f.lastOutput ? `Assistant replied at ${clock(f.lastOutput)}` : undefined}
        end={<Pill color={tone(f.state)}>{status(f.state)}</Pill>} onClick={() => open(f)} />)}
    </div> : <p className="screen-empty">No Features to show in this space.</p>}
    {since !== null && <p className="group-title">Features with unfinished tasks or output since {clock(since)}</p>}
  </>
}

export function Activity({ tasks, posts, features, openTask, openFeature }: {
  tasks: MiniTask[]; posts: MiniPost[]; features: MiniFeature[];
  openTask: (task: MiniTask) => void; openFeature: (feature: MiniFeature) => void
}) {
  const updates = [
    ...tasks.map(task => ({ at: task.at ?? 0, task })),
    ...posts.filter(p => p.who !== 'you').map(post => ({ at: post.at, post })),
  ].sort((a, b) => b.at - a.at).slice(0, 40)
  return <>
    <Header title="Activity" detail="Recent work in this space" />
    {updates.length ? <div className="item-list">{updates.map(update => {
      if ('task' in update) {
        const { task } = update
        return <Item key={`task-${task.id}`} icon={taskIcon(task)} color={tone(task.state)} name={task.name}
          meta={[taskMeta(task, features), task.progress !== undefined ? `${task.progress}%` : '', task.at ? clock(task.at) : ''].filter(Boolean).join(' · ')}
          onClick={() => openTask(task)} />
      }
      const { post } = update
      const feature = features.find(f => f.chat === post.chat)
      return <Item key={`post-${post.id}`} icon={ChatBubbleLeftIcon}
        name={post.text?.slice(0, 110) || post.file?.name || post.from}
        meta={[post.from, clock(post.at)].join(' · ')} onClick={feature ? () => openFeature(feature) : undefined} />
    })}</div> : <p className="screen-empty">No recent activity.</p>}
  </>
}
