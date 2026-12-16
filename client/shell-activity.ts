import { activeAgents, scopedWork } from './awareness'
import { confirmButton } from './confirm-button'
import { morph, morphFrom, reveal, rollText, snapshot, type Snapshot } from './morph'
import { buildWork, type WorkItem, type WorkJob } from './work'
import { errorText, getJson, postJson, providerName, readArray } from './shared'
import { isPane } from './viewer'

type Session = { id: string; cwd: string }
type Scope = { kind: 'session'; session: Session } | { kind: 'chat'; chat: string }
type ChatAgent = { id: string; label: string; engine: string; model: string | null; reason?: string; status: string; reviewedAt: number | null; currentActivity?: string | null; purpose?: string; startedAt?: number; endedAt?: number | null; stoppedAt?: number | null }
type AgentRow = { id: string; jobId?: string; label: string; engine: string; pill: string; pillState: string; line: string; lineState: 'live' | 'still' | 'none'; startedAt?: number; endedAt?: number | null }

const PLAIN_STEPS: Record<string, string> = { Read: 'Reading', Edit: 'Editing', Write: 'Writing', Bash: 'Running', Grep: 'Searching', Glob: 'Searching' }
const FADE_MS = 300
const LOG_LINES = 40
const LOG_POLL_MS = 3000

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
let scope: Scope | null = null
let replyTarget: string | null = null
let generation = 0
let inflight: Promise<void> | null = null
let extra: { row: AgentRow; job: ChatAgent } | null = null
let paintedRows: AgentRow[] = []
let repaint: (() => void) | null = null
let agentSignature = ''
let openRow: string | null = null
let logTimer: ReturnType<typeof setInterval> | undefined
let openJob: string | undefined
const replyForm = $('agent-reply') as HTMLFormElement
const logBox = node('div', '', 'ag-log')

function node(tag: string, text = '', className = ''): HTMLElement {
  const element = document.createElement(tag)
  element.textContent = text
  element.className = className
  return element
}

function setActivityScope(next: Scope | null): void {
  generation++
  scope = next
  agentSignature = ''
  extra = null
  repaint = null
  paintedRows = []
  closeDetail()
  $('live-agents').hidden = !next
  document.querySelectorAll<HTMLElement>('#agents .activity-empty').forEach(node => { node.hidden = !!next })
  $('live-agents-list').replaceChildren()
  rollText($('agents-summary'), '')
  rollText($('live-agents-status'), next?.kind === 'chat' ? 'Loading the chat’s agents…' : 'Loading session activity…')
  if (next) void refresh()
}

function visibleChat(): string | undefined {
  if (document.body.dataset.live === 'true' || $('conversation').hidden) return undefined
  return document.body.dataset.chat
}

function syncChatScope(): void {
  const chat = visibleChat()
  if (chat && (scope?.kind !== 'chat' || scope.chat !== chat)) setActivityScope({ kind: 'chat', chat })
}

function agentState(job: ChatAgent, all: ChatAgent[]): { text: string; state: string } {
  if (job.status === 'running') return { text: 'Working', state: 'running' }
  if (job.stoppedAt != null) return { text: 'Stopped', state: 'stopped' }
  if (job.status === 'failed') return { text: 'Needs you', state: 'needs-you' }
  if (job.reviewedAt !== null) return { text: 'Landed', state: 'landed' }
  if (all.some(other => (other as ChatAgent & { reviewOf?: string | null }).reviewOf === job.id && other.status === 'running')) return { text: 'In review', state: 'reviewing' }
  return { text: 'Done', state: 'done' }
}

function parkReply(): void {
  replyTarget = null
  replyForm.hidden = true
  $('agents').append(replyForm)
}

function closeDetail(): void {
  if (openRow === null) return
  openRow = null
  clearInterval(logTimer)
  logTimer = undefined
  logBox.replaceChildren()
  logBox.remove()
  parkReply()
}

function logLine(event: Record<string, unknown>): HTMLElement {
  const line = node('div')
  const time = typeof event.ts === 'number' ? new Date(event.ts).toTimeString().slice(0, 8) : ''
  if (time) line.append(node('span', time, 't'), ' ')
  if (event.kind === 'tool') line.append(node('span', String(event.title), 'k'), ' ')
  line.append(String(event.detail || event.title || ''))
  return line
}

async function loadLog(row: string, job: string): Promise<void> {
  const result = await getJson(`/api/jobs/${encodeURIComponent(job)}/activity`)
  if (row !== openRow) return
  if (!result.ok) { logBox.replaceChildren(node('div', `Log unavailable: ${errorText(result)}`, 't')); return }
  const events = readArray(result.data.events).slice(-LOG_LINES)
  logBox.replaceChildren(...(events.length ? events.map(logLine) : [node('div', 'No activity yet.', 't')]))
  logBox.scrollTop = logBox.scrollHeight
}

function showDetail(item: HTMLElement, row: AgentRow, animate = false): void {
  item.classList.add('open')
  const detail = item.querySelector('.ag-detail') as HTMLElement
  if (row.jobId) detail.prepend(logBox)
  if (scope?.kind !== 'chat') return
  replyTarget = row.id
  $('agent-reply-label').textContent = `Message ${row.label}`
  ;(detail.querySelector('.ag-why') as HTMLElement).after(replyForm)
  if (animate) reveal(replyForm, true, 'top center')
  else replyForm.hidden = false
}

function dropExtra(): void {
  if (!extra) return
  extra = null
  repaint?.()
}

function openDetail(item: HTMLElement, row: AgentRow): void {
  const wasOpen = openRow === row.id
  const closingExtra = extra !== null && openRow === extra.row.id
  morph(item, () => {
    $('live-agents-list').querySelectorAll('.ag-item.open').forEach(other => other.classList.remove('open'))
    closeDetail()
    if (wasOpen) return
    openRow = row.id
    showDetail(item, row, true)
  })
  if (closingExtra) dropExtra()
  if (wasOpen) return
  openJob = row.jobId
  watchLog()
}

function watchLog(): void {
  clearInterval(logTimer)
  logTimer = undefined
  const row = openRow, job = openJob
  if (!row || !job || !($('agents') as HTMLDialogElement).open) return
  void loadLog(row, job)
  logTimer = setInterval(() => { if (!document.hidden) void loadLog(row, job) }, LOG_POLL_MS)
}
$('agents').addEventListener('close', () => { dropExtra(); watchLog() })
$('open-agents').addEventListener('click', watchLog)

function plainActivity(text: string): string {
  const match = /^(Read|Edit|Write|Bash|Grep|Glob) (.*)$/s.exec(text)
  return match ? `${PLAIN_STEPS[match[1]]} ${match[2]}` : text
}

function elapsed(row: { startedAt?: number; endedAt?: number | null }): string {
  if (!row.startedAt) return ''
  const seconds = Math.max(0, Math.floor(((row.endedAt ?? Date.now()) - row.startedAt) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function tickTimes(): void {
  $('live-agents-list').querySelectorAll<HTMLElement>('time[data-job]').forEach(time => { time.textContent = elapsed({ startedAt: Number(time.dataset.start), endedAt: time.dataset.end ? Number(time.dataset.end) : null }) })
}

function fadeTo(tick: HTMLElement, text: string): void {
  void tick.offsetWidth
  tick.classList.add('out')
  setTimeout(() => { tick.textContent = text; tick.classList.remove('out') }, FADE_MS)
}

function paintRows(shownRows: AgentRow[], shownDetail: (row: AgentRow) => HTMLElement): void {
  if (extra && shownRows.some(row => row.jobId === extra?.row.jobId)) extra = null
  const kept = extra
  const rows = kept ? [...shownRows, kept.row] : shownRows
  const detail = (row: AgentRow): HTMLElement => row === kept?.row ? chatDetail(kept.job) : shownDetail(row)
  paintedRows = rows
  repaint = () => paintRows(shownRows, shownDetail)
  const list = $('live-agents-list')
  const shown = new Map([...list.querySelectorAll<HTMLElement>('.ag-tick')].map(tick => [tick.dataset.job, tick.textContent ?? '']))
  const openNow = rows.find(row => row.id === openRow)
  const box = $('reply') as HTMLTextAreaElement
  const typing = openNow && replyForm.contains(document.activeElement) ? [box.selectionStart, box.selectionEnd] as const : null
  if (openNow) { logBox.remove(); parkReply() } else if (openRow) closeDetail()
  const pills = new Map<string, { look: Snapshot; text: string; state: string }>([...list.querySelectorAll<HTMLElement>('.ag-item')].flatMap(item => { const pill = item.querySelector<HTMLElement>('.pill-state'); return pill && item.dataset.job ? [[item.dataset.job, { look: snapshot(pill), text: pill.textContent ?? '', state: pill.dataset.s ?? '' }] as const] : [] }))
  list.replaceChildren()
  for (const row of rows) {
    const item = node('div', '', 'ag-item')
    item.dataset.job = row.id
    item.dataset.engine = row.engine
    item.tabIndex = 0
    item.onclick = (event) => { if (!(event.target as Element).closest('.ag-detail')) openDetail(item, row) }
    item.onkeydown = (event) => { if (event.target === item && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openDetail(item, row) } }
    const line = node('div', '', 'ag-row')
    const disc = node('span', '', 'ag-disc')
    const logo = document.createElement('img')
    logo.src = `/providers/${row.engine}.svg`
    logo.alt = ''
    disc.append(logo)
    const time = node('time', elapsed(row))
    if (row.startedAt) Object.assign(time.dataset, { job: row.id, start: String(row.startedAt), end: row.endedAt ? String(row.endedAt) : '' })
    const pill = node('span', row.pill, 'pill-state')
    pill.dataset.s = row.pillState
    line.append(disc, node('span', row.label, 'l'), time, pill)
    item.append(line)
    const before = shown.get(row.id)
    const tick = row.lineState === 'none' ? null : node('p', row.lineState === 'live' && before ? before : row.line, row.lineState === 'still' ? 'ag-tick still' : 'ag-tick')
    if (tick) { tick.dataset.job = row.id; item.append(tick) }
    item.append(detail(row))
    list.append(item)
    const was = pills.get(row.id)
    if (was && (was.text !== row.pill || was.state !== row.pillState)) morphFrom(pill, was.look)
    if (row === openNow) showDetail(item, row)
    if (tick && row.lineState === 'live' && before && before !== row.line) fadeTo(tick, row.line)
  }
  if (typing) { box.focus(); box.setSelectionRange(...typing) }
}

function lastLine(text: string | null | undefined): string {
  return (text ?? '').split('\n').map(line => line.trim()).filter(Boolean).pop() ?? ''
}

function chatRow(job: ChatAgent, all: ChatAgent[]): AgentRow {
  const { text, state } = agentState(job, all)
  const pill = state === 'landed' ? 'Done' : text
  const pillState = state === 'needs-you' ? 'needs' : state === 'running' || state === 'reviewing' ? 'running' : 'done'
  const base = { id: job.id, jobId: job.id, label: job.label, engine: job.engine, pill, pillState, startedAt: job.startedAt, endedAt: job.endedAt }
  if (state === 'running') return { ...base, line: plainActivity(job.currentActivity || 'Starting…'), lineState: 'live' }
  if (state === 'needs-you') return { ...base, line: lastLine(job.currentActivity) || 'Needs you', lineState: 'still' }
  if (state === 'stopped') return { ...base, line: lastLine(job.currentActivity), lineState: 'still' }
  return { ...base, line: '', lineState: 'none' }
}

function summarize(working: number, total: number): void {
  rollText($('agents-summary'), total ? `${working} working · ${total} total` : '')
}

function paintChatAgents(agents: ChatAgent[]): void {
  rollText($('live-agents-status'), agents.length ? '' : 'No agents in this chat yet.')
  summarize(agents.filter(job => job.status === 'running').length, agents.length)
  tickTimes()
  const signature = JSON.stringify([agents.map(item => [item.id, item.label, item.status, item.currentActivity, item.reviewedAt, item.stoppedAt]), extraSignature()])
  if (signature === agentSignature) return
  agentSignature = signature
  const byId = new Map(agents.map(job => [job.id, job]))
  paintRows(agents.map(job => chatRow(job, agents)), row => chatDetail(byId.get(row.id) as ChatAgent))
}

function chatDetail(job: ChatAgent): HTMLElement {
  const body = node('div', '', 'ag-detail')
  body.append(node('p', `${providerName(job.engine)}${job.model ? ` · ${job.model}` : ''}${job.reason ? ` — ${job.reason}` : ''}`, 'ag-why'))
  const actions = node('div', '', 'ag-actions0')
  if (job.status === 'running' || (job.status === 'failed' && job.stoppedAt == null)) {
    const stop = node('button', '', 'confirm-morph') as HTMLButtonElement
    stop.type = 'button'
    stop.setAttribute('aria-label', `Stop ${job.label}`)
    stop.append(node('span', 'Stop'), node('span', 'Stop agent'))
    confirmButton(stop, 'Stop agent', async () => { morph(stop, () => { stop.disabled = true; stop.replaceChildren(node('span', 'Stopping…')) }); const result = await postJson(`/api/jobs/${encodeURIComponent(job.id)}/kill`, {}); if (!result.ok) rollText($('live-agents-status'), `Could not stop: ${errorText(result)}`); agentSignature = ''; void refresh() })
    actions.append(stop)
  }
  body.append(actions)
  return body
}

async function refreshChat(chat: string, request: number): Promise<void> {
  const shownExtra = extra?.job.id
  const [jobsResult, allResult] = await Promise.all([getJson(`/api/jobs?chat=${encodeURIComponent(chat)}`), shownExtra ? getJson('/api/jobs') : null])
  if (request !== generation) return
  if (!jobsResult.ok) { rollText($('live-agents-status'), `Agents unavailable: ${errorText(jobsResult)}. Retrying…`); agentSignature = ''; return }
  if (shownExtra && allResult?.ok) rebuildExtra(shownExtra, readArray(allResult.data.jobs) as unknown as ChatAgent[])
  paintChatAgents((readArray(jobsResult.data.jobs) as unknown as ChatAgent[]).filter(job => job.purpose !== 'chat'))
}

function paintAgents(agents: WorkItem[]): void {
  rollText($('live-agents-status'), agents.length ? '' : 'No active agents linked to this session.')
  summarize(agents.filter(item => item.state === 'running').length, agents.length)
  tickTimes()
  const signature = JSON.stringify([agents.map(item => [item.id, item.label, item.provider, item.state, item.activity]), extraSignature()])
  if (signature === agentSignature) return
  agentSignature = signature
  paintRows(agents.map(item => ({
    id: item.id, jobId: item.job?.id, label: item.label, engine: item.provider,
    pill: item.state === 'running' ? 'Working' : 'Queued', pillState: item.state === 'running' ? 'running' : 'queued',
    line: plainActivity(item.activity || 'Starting…'), lineState: item.state === 'running' ? 'live' : 'none',
    startedAt: item.job?.startedAt, endedAt: item.job?.endedAt,
  })), row => { const body = node('div', '', 'ag-detail'); body.append(node('p', providerName(row.engine), 'ag-why')); return body })
}

function refresh(): Promise<void> {
  if (inflight) return inflight
  if (!scope || document.hidden || !($('agents') as HTMLDialogElement).open) return Promise.resolve()
  const running = scope.kind === 'chat' ? refreshChat(scope.chat, generation) : refreshSession(scope.session, generation)
  inflight = running.finally(() => { inflight = null })
  return inflight
}

async function refreshSession(session: Session, request: number): Promise<void> {
  const jobsResult = await getJson('/api/jobs')
  if (request !== generation) return
  if (!jobsResult.ok) {
    $('live-agents-status').textContent = `Activity unavailable: ${errorText(jobsResult)}. Retrying…`
    $('live-agents-list').replaceChildren()
    agentSignature = ''
    return
  }
  if (extra) rebuildExtra(extra.job.id, readArray(jobsResult.data.jobs) as unknown as ChatAgent[])
  const jobs = (readArray(jobsResult.data.jobs) as WorkJob[]).map(job => ({ ...job, threadRoot: job.threadRoot || job.id }))
  const linked = scopedWork(buildWork(jobs), session).flatMap(item => item.members ?? [])
  paintAgents(activeAgents(linked, session))
}

function extraSignature(): unknown[] | null {
  if (!extra) return null
  const { job, row } = extra
  return [job.id, job.label, job.status, job.currentActivity, job.reviewedAt, job.stoppedAt, row.pill]
}

function rebuildExtra(jobId: string, all: ChatAgent[]): void {
  if (extra?.job.id !== jobId) return
  const job = all.find(candidate => candidate.id === jobId)
  extra = job ? { row: chatRow(job, all), job } : null
}

async function jobFromServer(jobId: string): Promise<ChatAgent | undefined> {
  const result = await getJson('/api/jobs')
  return result.ok ? (readArray(result.data.jobs) as unknown as ChatAgent[]).find(job => job.id === jobId) : undefined
}

function revealJob(jobId: string): void {
  const row = paintedRows.find(candidate => candidate.jobId === jobId)
  const item = row ? [...$('live-agents-list').querySelectorAll<HTMLElement>('.ag-item')].find(candidate => candidate.dataset.job === row.id) : undefined
  if (!row || !item) return
  if (openRow !== row.id) openDetail(item, row)
  item.scrollIntoView({ block: 'nearest' })
}

async function openAgentFor(jobId: string): Promise<void> {
  const request = generation
  await inflight
  agentSignature = ''
  await refresh()
  if (request !== generation) return
  if (!paintedRows.some(row => row.jobId === jobId)) {
    const job = await jobFromServer(jobId)
    if (request !== generation) return
    if (!job) { dispatchEvent(new CustomEvent('quiet:agent-open-missing', { detail: { jobId } })); return }
    extra = { row: chatRow(job, [job]), job }
    repaint?.()
  }
  revealJob(jobId)
}

$('open-agents').addEventListener('click', () => void refresh())
addEventListener('quiet:agent-open', (event) => void openAgentFor((event as CustomEvent<{ jobId: string }>).detail.jobId))
addEventListener('quiet:activity-scope', (event) => {
  const session = (event as CustomEvent<Session | null>).detail
  if (session) setActivityScope({ kind: 'session', session })
  else if (visibleChat()) syncChatScope()
  else setActivityScope(null)
})
addEventListener('quiet:chat-agents', syncChatScope)
addEventListener('quiet:pane-chat', (event) => {
  const chat = (event as CustomEvent<string>).detail
  if (scope?.kind !== 'chat' || scope.chat !== chat) setActivityScope({ kind: 'chat', chat })
})
addEventListener('quiet:screen', syncChatScope)
syncChatScope()
;($('agent-reply') as HTMLFormElement).onsubmit = async (event) => {
  event.preventDefault()
  const box = $('reply') as HTMLTextAreaElement
  const text = box.value.trim()
  if (!text || !replyTarget) return
  const result = await postJson(`/api/jobs/${encodeURIComponent(replyTarget)}/reply`, { message: text })
  if (!result.ok) { rollText($('live-agents-status'), `Could not send: ${errorText(result)}`); return }
  box.value = ''
  agentSignature = ''
  void refresh()
}
;($('reply') as HTMLTextAreaElement).placeholder = 'Message this agent…'
if (!isPane()) setInterval(() => void refresh(), 3000)

export { plainActivity }
