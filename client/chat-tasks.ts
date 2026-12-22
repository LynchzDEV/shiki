import { describeTimetable, nextRunAt, parseTimetable, REPEATS, type Timetable } from '../server/task-timetable'
import { closeSheet, presentMenu } from './touch-sheet'
import type { Turn } from './chat-view'
import { deleteJson, errorText, getJson, postJson, readArray, readRecord, type ApiResult } from './shared'

export type TaskRunView = { jobId: string; at: number; endedAt: number | null; status: 'running' | 'done' | 'failed' | 'stopped'; late: boolean }
export type TaskView = { id: string; chatId: string; name: string; prompt: string; timetable: Timetable; on: boolean; nextAt: number | null; startError?: string; when: string; runs: TaskRunView[] }
type Counts = Record<string, { count: number; failed: number }>
type Status = { tone: 'done' | 'failed' | 'running' | 'paused' | 'none'; text: string }
type Draft = { name: string; prompt: string; timetable: Timetable }

const POLL_MS = 3000
const DAY_LETTERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const REPEAT_WORDS: Record<Timetable['repeat'], string> = { once: 'Once', daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week', monthly: 'Every month' }
const IDEAS: Array<{ label: string; draft: Draft }> = [
  { label: 'Every morning, a summary', draft: { name: 'Morning summary', prompt: 'Summarise what happened since yesterday and what needs me today.', timetable: { repeat: 'daily', time: '08:00' } } },
  { label: 'Every Monday, a report', draft: { name: 'Weekly report', prompt: 'Give me a short report of last week: what got done, what is stuck, what is next.', timetable: { repeat: 'weekly', time: '09:00', days: [1] } } },
  { label: 'Watch a website', draft: { name: 'Website check', prompt: 'Open https:// and tell me what changed since your last check.', timetable: { repeat: 'daily', time: '09:00' } } },
]

const icon = (id: string): string => `<svg aria-hidden="true"><use href="#${id}"/></svg>`
const el = <K extends keyof HTMLElementTagNameMap>(name: K, className = '', text?: string): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { className, ...(text === undefined ? {} : { textContent: text }) })
const button = (className: string, html: string, onClick: () => void, label?: string): HTMLButtonElement => {
  const node = Object.assign(el('button', className), { type: 'button' as const, innerHTML: html })
  if (label !== undefined) node.setAttribute('aria-label', label)
  node.addEventListener('click', onClick)
  return node
}
const toast = (detail: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail })) }

const clockText = (at: Date): string => `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
const startOfDay = (at: number): number => new Date(new Date(at).setHours(0, 0, 0, 0)).getTime()

export function whenLabel(at: number, now: number, capital = false): string {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000)
  const date = new Date(at)
  const word = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : null
  if (word !== null) return `${capital ? word[0]!.toUpperCase() + word.slice(1) : word} ${clockText(date)}`
  return `${date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${clockText(date)}`
}

const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
}

export function taskStatus(task: Pick<TaskView, 'on' | 'startError' | 'runs'>, now: number): Status {
  const run = task.runs[0]
  if (task.startError !== undefined) return { tone: 'failed', text: "Couldn't start" }
  if (run?.status === 'running') return { tone: 'running', text: `Running now · ${elapsed(now - run.at)}` }
  if (run?.status === 'failed') return { tone: 'failed', text: `Failed · ${whenLabel(run.at, now)}` }
  if (run?.status === 'stopped') return { tone: 'paused', text: `Stopped · ${whenLabel(run.at, now)}` }
  if (run?.status === 'done') return { tone: 'done', text: `Done · ${whenLabel(run.at, now)}` }
  return { tone: task.on ? 'none' : 'paused', text: task.on ? 'Not run yet' : 'Paused' }
}

export const failReason = (task: Pick<TaskView, 'startError' | 'runs'>): string | null =>
  task.startError ?? (task.runs[0]?.status === 'failed' ? 'The last run ended with an error. Open it to see why.' : null)

const nextText = (task: TaskView, now: number): string => task.on && task.nextAt !== null ? `next ${whenLabel(task.nextAt, now)}` : 'Paused'

let chatId: string | null = null
let tasks: TaskView[] | null = null
let counts: Counts = {}
let chatsOfBot = new Map<string, string[]>()
let holder: HTMLElement | null = null
let clock: HTMLButtonElement | null = null
let popover: HTMLElement | null = null
let view: string | null = null
let poll: number | undefined

const botName = (): string => document.getElementById('chat-head-name')?.textContent?.trim() || 'the bot'

async function send(method: 'PATCH', url: string, body: Record<string, unknown>): Promise<ApiResult> {
  try {
    const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) as Record<string, unknown> }
  } catch {
    return { ok: false, status: 0, data: {} }
  }
}

async function loadTasks(): Promise<void> {
  const asked = chatId
  if (asked === null) return
  const result = await getJson(`/api/jobs/${encodeURIComponent(asked)}/tasks`)
  if (asked !== chatId || !result.ok) return
  tasks = readArray(result.data.tasks) as unknown as TaskView[]
  paintAll()
}

async function loadCounts(): Promise<void> {
  const result = await getJson('/api/tasks')
  if (!result.ok) return
  counts = readRecord(result.data.chats) as Counts
  paintClock()
  paintSidebar()
}

async function act(result: Promise<ApiResult>, done?: string): Promise<boolean> {
  const answer = await result
  if (!answer.ok) toast(errorText(answer))
  else if (done !== undefined) toast(done)
  await Promise.all([loadTasks(), loadCounts()])
  return answer.ok
}

const setOn = (task: TaskView, on: boolean) => act(send('PATCH', `/api/tasks/${task.id}`, { on }), on ? `${task.name} is on.` : `${task.name} is paused.`)
const runNow = (task: TaskView) => act(postJson(`/api/tasks/${task.id}/run`, {}), `${task.name} is running.`)

function switchFor(task: TaskView): HTMLButtonElement {
  const toggle = button('cfg-switch', '<i></i>', () => void setOn(task, !task.on), task.on ? `Pause ${task.name}` : `Turn on ${task.name}`)
  toggle.setAttribute('role', 'switch')
  toggle.setAttribute('aria-checked', String(task.on))
  return toggle
}

function statusChip(task: TaskView, now: number): HTMLElement {
  const status = taskStatus(task, now)
  const chip = el('span', 'tk-status')
  chip.dataset.s = status.tone
  chip.append(el('i'), status.text)
  return chip
}

function jumpTo(jobId: string): void {
  const row = document.querySelector<HTMLElement>(`#messages [data-turn="${CSS.escape(jobId)}"]`)
  closePopover()
  if (row === null) { toast('That run is further back in this chat. Scroll up to find it.'); return }
  row.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function listView(list: TaskView[], now: number): HTMLElement[] {
  if (list.length === 0) {
    const empty = el('div', 'tk-empty')
    const ideas = el('div', 'tk-ideas')
    ideas.append(...IDEAS.map(idea => button('tk-idea', `${icon('spark-icon')}${idea.label}`, () => openDialog(null, idea.draft))))
    empty.append(Object.assign(el('span', 'tk-ico'), { innerHTML: icon('q-clock') }), el('b', '', 'No tasks in this chat'), el('p', '', `A task is a job ${botName()} does on its own at a set time. Results arrive in this chat.`), button('pw-btn', `${icon('plus-icon')}New task`, () => openDialog(null)), ideas)
    return [empty]
  }
  const rows = list.flatMap(task => {
    const row = el('div', 'tk-it')
    row.tabIndex = 0
    row.setAttribute('role', 'button')
    const open = () => { view = task.id; paintPopover() }
    row.addEventListener('click', (event) => { if (!(event.target instanceof Element && event.target.closest('button'))) open() })
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open() } })
    const text = el('span', 'tk-it-text')
    text.append(el('b', '', task.name), el('small', '', `${task.when} · ${nextText(task, now)}`), statusChip(task, now))
    row.append(Object.assign(el('span', 'tk-ico'), { innerHTML: icon(task.on ? 'q-clock' : 'pause-icon') }), text, switchFor(task))
    const reason = failReason(task)
    if (reason === null) return [row]
    const note = el('div', 'tk-fail')
    note.append(el('span', '', reason), button('pw-btn', `${icon('play-icon')}Run again`, () => void runNow(task)))
    return [row, note]
  })
  const foot = el('div', 'tk-foot')
  foot.append(button('pw-btn', `${icon('plus-icon')}New task`, () => openDialog(null)), el('small', '', 'Or ask in chat: "every Monday at 9, …"'))
  return [el('h4', 'tk-title', 'Tasks in this chat'), ...rows, foot]
}

function field(label: string, value: HTMLElement): HTMLElement {
  const box = el('div', 'tk-k')
  box.append(el('span', '', label), value)
  return box
}

function itemView(task: TaskView, now: number): HTMLElement[] {
  const head = el('div', 'tk-item-head')
  head.append(button('tk-back', icon('down-icon'), () => { view = null; paintPopover() }, 'Back to tasks'), el('b', '', task.name), switchFor(task))
  const runs = el('ul', 'tk-runs')
  runs.append(...task.runs.map(run => {
    const item = el('li')
    const open = button('tk-run-open', '', () => jumpTo(run.jobId), `Open the run from ${whenLabel(run.at, now)}`)
    open.append(el('span', '', whenLabel(run.at, now, true)), el('small', '', run.late ? 'Shikidan was off at the set time · ran when it started' : run.endedAt === null ? 'running' : elapsed(run.endedAt - run.at)))
    const status = el('span', 'tk-status', run.status === 'running' ? 'Running' : run.status === 'failed' ? 'Failed' : run.status === 'stopped' ? 'Stopped' : 'Done')
    status.dataset.s = run.status === 'stopped' ? 'paused' : run.status
    status.prepend(el('i'))
    item.append(open, status)
    return item
  }))
  if (task.runs.length === 0) runs.append(el('li', 'tk-none', 'No runs yet.'))
  const two = el('div', 'tk-two')
  two.append(field('When', el('p', '', task.when)), field('Next run', el('p', '', task.on && task.nextAt !== null ? whenLabel(task.nextAt, now, true) : 'Paused')))
  const reason = failReason(task)
  const actions = el('div', 'tk-acts')
  actions.append(
    button('pw-btn', `${icon('play-icon')}Run now`, () => void runNow(task)),
    button('pw-btn', `${icon('pencil-icon')}Edit`, () => openDialog(task)),
    button('pw-btn tk-danger', `${icon('trash-icon')}Delete`, () => confirmDelete(task)),
  )
  const body = el('div', 'tk-body')
  body.append(field('What it does', el('p', 'tk-q', task.prompt)), two, ...(reason === null ? [] : [Object.assign(el('p', 'tk-fail'), { textContent: reason })]), field('Recent runs', runs), actions)
  return [head, body]
}

function paintPopover(): void {
  if (popover === null) return
  const now = Date.now()
  const list = tasks ?? []
  const shown = view === null ? undefined : list.find(task => task.id === view)
  if (shown === undefined) view = null
  popover.replaceChildren(...(tasks === null ? [el('p', 'tk-loading', 'Loading tasks…')] : shown === undefined ? listView(list, now) : itemView(shown, now)))
}

function closePopover(): void {
  const sheeted = popover?.closest('.touch-sheet') != null
  popover?.remove()
  if (sheeted) closeSheet()
  popover = null
  view = null
  clearInterval(poll)
  clock?.setAttribute('aria-expanded', 'false')
}

function openPopover(): void {
  if (holder === null || clock === null) return
  popover = el('div', 'popover tk-pop')
  popover.setAttribute('role', 'dialog')
  popover.setAttribute('aria-label', 'Tasks in this chat')
  popover.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); closePopover(); clock?.focus() } })
  holder.append(popover)
  presentMenu(popover, { title: 'Tasks in this chat', anchor: document.querySelector<HTMLElement>('#chat-head .chat-head-more') ?? clock, onClose: closePopover })
  clock.setAttribute('aria-expanded', 'true')
  paintPopover()
  void loadTasks()
  poll = window.setInterval(() => void loadTasks(), POLL_MS)
}

function paintClock(): void {
  if (clock === null) return
  const mine = chatId === null ? undefined : counts[chatId]
  const count = tasks?.length ?? mine?.count ?? 0
  const failed = tasks === null ? (mine?.failed ?? 0) : tasks.filter(task => failReason(task) !== null).length
  clock.querySelector('.chat-chats-count')?.remove()
  if (count > 0) {
    const badge = el('span', 'chat-chats-count', String(count))
    if (failed > 0) badge.dataset.failed = 'true'
    clock.append(badge)
  }
  const label = count === 0 ? 'Tasks in this chat' : `Tasks in this chat: ${count}${failed > 0 ? `, ${failed} need${failed === 1 ? 's' : ''} you` : ''}`
  clock.title = label
  clock.setAttribute('aria-label', label)
}

function markFor(bot: string): { text: string; failed: boolean } | null {
  const chats = chatsOfBot.get(bot) ?? []
  const total = chats.reduce((sum, id) => sum + (counts[id]?.count ?? 0), 0)
  return total === 0 ? null : { text: String(total), failed: chats.some(id => (counts[id]?.failed ?? 0) > 0) }
}

function paintSidebar(): void {
  for (const row of document.querySelectorAll<HTMLElement>('#sidebar-list .sb-row[data-key^="bot:"]')) {
    const want = markFor(row.dataset.key!.slice(4))
    const mark = row.querySelector<HTMLElement>('.tk-mark')
    if (want === null) { mark?.remove(); continue }
    if (mark !== null && mark.textContent === want.text && (mark.dataset.failed === 'true') === want.failed) continue
    const next = Object.assign(el('span', 'tk-mark'), { innerHTML: `${icon('q-clock')}${want.text}`, title: `${want.text} task${want.text === '1' ? '' : 's'}${want.failed ? ', one needs you' : ''}` })
    if (want.failed) next.dataset.failed = 'true'
    if (mark !== null) mark.replaceWith(next)
    else row.querySelector('time')?.before(next)
  }
}

function paintCard(card: HTMLElement): void {
  const task = tasks?.find(entry => entry.id === card.dataset.task)
  if (tasks === null) return
  if (task === undefined) { card.replaceChildren(el('p', 'tk-gone', 'This task was deleted.')); card.dataset.state = 'gone'; return }
  const now = Date.now()
  card.dataset.state = task.on ? 'on' : 'paused'
  const head = el('div', 'tk-card-head')
  const who = el('span', 'tk-who')
  who.append(el('b', '', task.name), el('small', '', `${task.when} · ${nextText(task, now)}`))
  const pill = el('span', 'tk-pill', task.on ? 'On' : 'Paused')
  head.append(Object.assign(el('span', 'tk-ico'), { innerHTML: icon('q-clock') }), who, pill)
  const actions = el('div', 'tk-acts')
  actions.append(
    button('pw-btn', `${icon('play-icon')}Run now`, () => void runNow(task)),
    button('pw-btn', `${icon('pencil-icon')}Edit`, () => openDialog(task)),
    button('pw-btn', task.on ? `${icon('pause-icon')}Pause` : `${icon('play-icon')}Resume`, () => void setOn(task, !task.on)),
    button('pw-btn tk-danger', `${icon('trash-icon')}Delete`, () => confirmDelete(task)),
  )
  card.replaceChildren(head, el('p', 'tk-q', task.prompt), el('p', 'tk-meta', 'Runs as you, at the set time · results arrive in this chat'), actions)
}

function paintAll(): void {
  paintClock()
  paintPopover()
  document.querySelectorAll<HTMLElement>('#messages .tk-card[data-task]').forEach(paintCard)
}

export function taskCard(id: string): HTMLElement {
  const card = el('div', 'tk-card')
  card.dataset.task = id
  paintCard(card)
  return card
}

export function taskDivider(turn: Pick<Turn, 'task' | 'started' | 'prompt'>): HTMLElement {
  const row = el('div', 'tk-run')
  const label = el('span')
  label.innerHTML = icon('q-clock')
  label.append(`${turn.task?.name ?? 'Task'} · ${whenLabel(turn.started, Date.now())}${turn.task?.late === true ? ' · ran late' : ''}`)
  row.title = turn.prompt
  row.append(label)
  return row
}

function confirmDelete(task: TaskView): void {
  const dialog = el('dialog', 'cfg-confirm')
  const actions = el('div', 'cfg-confirm-actions')
  actions.append(button('', 'Cancel', () => dialog.close()), button('cfg-confirm-primary tk-danger', 'Delete task', () => { dialog.close(); void act(deleteJson(`/api/tasks/${task.id}`), `${task.name} is deleted.`) }))
  dialog.append(el('strong', 'cfg-confirm-head', `Delete ${task.name}?`), el('p', 'cfg-confirm-body', 'It stops running. Past results stay in this chat.'), actions)
  dialog.addEventListener('close', () => dialog.remove())
  document.body.append(dialog)
  dialog.showModal()
}

function labelled(text: string, control: HTMLElement): HTMLLabelElement {
  const label = el('label', 'tk-label')
  label.append(el('span', '', text), control)
  return label
}

function openDialog(task: TaskView | null, start?: Draft): void {
  if (chatId === null) return
  const chat = chatId
  const draft: Draft = task ?? start ?? { name: '', prompt: '', timetable: { repeat: 'daily', time: '09:00' } }
  let repeat = draft.timetable.repeat
  let days = new Set(draft.timetable.repeat === 'weekly' ? draft.timetable.days : [new Date().getDay()])
  const dialog = el('dialog', 'cfg-confirm tk-dialog')
  const form = el('form', 'tk-form')
  form.noValidate = true
  const prompt = Object.assign(el('textarea', 'tk-area'), { value: draft.prompt, rows: 3, maxLength: 4000, placeholder: 'Write it as you would ask in chat.' })
  const name = Object.assign(el('input', ''), { value: draft.name, maxLength: 80, placeholder: 'A short name' })
  const time = Object.assign(el('input', ''), { type: 'time', value: draft.timetable.time })
  const dayOfMonth = Object.assign(el('input', ''), { type: 'number', min: '1', max: '31', value: String(draft.timetable.repeat === 'monthly' ? draft.timetable.day : new Date().getDate()) })
  const today = new Date()
  const date = Object.assign(el('input', ''), { type: 'date', value: draft.timetable.repeat === 'once' ? draft.timetable.date : `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}` })
  const repeats = el('div', 'tk-seg')
  const weekDays = el('div', 'tk-days')
  const next = el('p', 'tk-next')
  const error = el('p', 'pw-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const save = Object.assign(el('button', 'cfg-confirm-primary', task === null ? 'Create task' : 'Save'), { type: 'submit' as const })

  const timetable = (): Timetable | null => parseTimetable({ repeat, time: time.value, days: [...days], day: Number(dayOfMonth.value), date: date.value })
  const onLabel = labelled('On', weekDays)
  const dayLabel = labelled('Day of the month', dayOfMonth)
  const dateLabel = labelled('Date', date)
  const sync = (): void => {
    for (const choice of repeats.children) (choice as HTMLElement).setAttribute('aria-pressed', String((choice as HTMLElement).dataset.repeat === repeat))
    for (const choice of weekDays.children) (choice as HTMLElement).setAttribute('aria-pressed', String(days.has(Number((choice as HTMLElement).dataset.day))))
    onLabel.hidden = repeat !== 'weekly'
    dayLabel.hidden = repeat !== 'monthly'
    dateLabel.hidden = repeat !== 'once'
    const shape = timetable()
    const at = shape === null ? null : nextRunAt(shape, Date.now())
    next.textContent = shape === null ? 'Pick when it runs.' : at === null ? 'That time has passed. Pick a later one.' : `${shape.repeat === 'once' ? 'Runs once' : `${describeTimetable(shape)}. Next run`}: ${whenLabel(at, Date.now())}. Results arrive in this chat.`
    save.disabled = shape === null || at === null || prompt.value.trim() === '' || name.value.trim() === ''
  }
  repeats.append(...REPEATS.map(choice => { const pick = button('tk-choice', REPEAT_WORDS[choice], () => { repeat = choice; sync() }); pick.dataset.repeat = choice; return pick }))
  weekDays.append(...[1, 2, 3, 4, 5, 6, 0].map(day => {
    const pick = button('tk-day', DAY_LETTERS[day]!, () => { const nextDays = new Set(days); if (nextDays.has(day) && nextDays.size > 1) nextDays.delete(day); else nextDays.add(day); days = nextDays; sync() })
    pick.dataset.day = String(day)
    return pick
  }))
  const ideas = el('div', 'tk-ideas')
  if (task === null) ideas.append(...IDEAS.map(idea => button('tk-idea', `${icon('spark-icon')}${idea.label}`, () => {
    prompt.value = idea.draft.prompt
    name.value = idea.draft.name
    repeat = idea.draft.timetable.repeat
    time.value = idea.draft.timetable.time
    if (idea.draft.timetable.repeat === 'weekly') days = new Set(idea.draft.timetable.days)
    sync()
    prompt.focus()
  })))
  const when = el('div', 'tk-when')
  when.append(onLabel, dayLabel, dateLabel, labelled('At', time))
  const actions = el('div', 'cfg-confirm-actions')
  actions.append(button('', 'Cancel', () => dialog.close()), save)
  form.append(el('strong', 'cfg-confirm-head', task === null ? 'New task in this chat' : 'Edit task'), ...(task === null ? [ideas] : []), labelled(`What should ${botName()} do?`, prompt), labelled('Name', name), labelled('Repeat', repeats), when, next, el('p', 'tk-note', 'Runs while Shikidan is on. If it was off at that time, the task runs once when Shikidan starts.'), error, actions)
  form.addEventListener('input', sync)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const shape = timetable()
    if (shape === null || save.disabled) return
    save.disabled = true
    const body = { name: name.value, prompt: prompt.value, timetable: shape }
    void (task === null ? postJson(`/api/jobs/${encodeURIComponent(chat)}/tasks`, body) : send('PATCH', `/api/tasks/${task.id}`, body)).then(async (result) => {
      if (!result.ok) { error.textContent = errorText(result); error.hidden = false; save.disabled = false; return }
      dialog.close()
      toast(task === null ? `${body.name} is made.` : `${body.name} is saved.`)
      await Promise.all([loadTasks(), loadCounts()])
    })
  })
  dialog.append(form)
  dialog.addEventListener('close', () => dialog.remove())
  document.body.append(dialog)
  sync()
  dialog.showModal()
  ;(task === null && start === undefined ? prompt : name).focus()
}

function ensureClock(): void {
  if (holder !== null) return
  const chats = document.querySelector('#chat-head .chat-chats')
  if (chats === null) return
  holder = el('span', 'chat-tasks')
  clock = button('chat-chats-button chat-tasks-button', icon('q-clock'), () => { if (popover === null) openPopover(); else closePopover() })
  clock.setAttribute('aria-haspopup', 'dialog')
  clock.setAttribute('aria-expanded', 'false')
  holder.append(clock)
  chats.before(holder)
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && popover !== null && !document.querySelector('dialog[open]')) closePopover() })
  document.addEventListener('click', (event) => { if (popover !== null && holder !== null && !event.composedPath().includes(holder) && !document.querySelector('dialog[open]')) closePopover() })
}

export function initChatTasks(): void {
  addEventListener('quiet:chat-scope', (event) => {
    const scope = (event as CustomEvent<{ chat: string; bot: string | null; group: string | null; live: boolean } | null>).detail
    const next = scope === null || scope.group !== null ? null : scope.chat
    ensureClock()
    if (holder !== null) holder.hidden = next === null
    if (next !== chatId) {
      closePopover()
      chatId = next
      tasks = null
      paintClock()
    }
    void loadTasks()
    void loadCounts()
  })
  addEventListener('quiet:history', (event) => {
    const groups = new Map<string, string[]>()
    for (const entry of readArray((event as CustomEvent<unknown>).detail)) {
      if (entry.kind !== 'chat' || typeof entry.id !== 'string' || typeof entry.bot !== 'string' || entry.group !== undefined) continue
      groups.set(entry.bot, [...(groups.get(entry.bot) ?? []), entry.id])
    }
    chatsOfBot = groups
    void loadCounts()
  })
  addEventListener('quiet:sidebar-drawn', paintSidebar)
  for (const name of ['quiet:chat-open', 'quiet:new-chat', 'quiet:screen']) addEventListener(name, closePopover)
}
