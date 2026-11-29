import { approvalCard, expireApprovals } from './approval-card'
import { ROLE_NAMES, listed, plural, withSlash } from './bot-fields'
import { icon, spirit, tag, type BotLook } from './bot-picker'
import { turnStatus, turnsFrom, waitsForOk, WAITING_FOR_OK, type PermissionView, type ThreadMessage, type Turn, type TurnJob } from './chat-view'
import { createLiveFeed, type LiveFeed } from './live-text'
import { enterIntent, errorText, getJson, postJson, readArray, type JsonRecord } from './shared'
import type { ToolCard } from './tool-cards'

export type TestView = {
  draft: JsonRecord
  name: string
  look: BotLook
  engineName: string
  starters: string[]
  roles: string[] | null
  dirty: boolean
  cwd: string
  projects: Array<{ name: string; repos: string[] }>
  changes: (since: JsonRecord) => string[]
}
export type TestChat = { show(view: TestView | null): boolean; reset(): Promise<void> }

const ROLE_TONES: Record<string, string> = { admin: 'lilac', biz: 'sakura', po: 'sky', dev: 'mint' }
const POLL_MS = 1500
const LIVE_REFRESH_MS = 150
const DELETE_TRIES = 6
const WEB_VERBS = new Set(['WebSearch', 'WebFetch'])

type Event = { tone: string; iconId: string; title: string; meta: string; items: string[] }

export function createTestChat(host: HTMLElement): TestChat {
  let view: TestView | null = null
  let root: string | null = null
  let since: JsonRecord | null = null
  let turns: Turn[] = []
  let running = false
  let pending = false
  let liveJob: string | null = null
  let role = 'admin'
  let picked = false
  let failedSend: { message: string; title: string; error: string } | null = null
  let source: EventSource | null = null
  let feed: LiveFeed | null = null
  let poll = 0
  let generation = 0
  let epoch = 0
  let turnsKey = ''
  let painted = ''

  const face = tag('span', 'tc-face')
  const sub = tag('span', 'tc-sub')
  const titles = tag('span', 'tc-titles')
  titles.append(tag('strong', '', 'Test chat'), sub)
  const as = tag('button', 'tc-as')
  as.type = 'button'
  const restart = tag('button', 'tc-restart')
  restart.type = 'button'
  restart.title = 'Restart the test chat'
  restart.setAttribute('aria-label', 'Restart the test chat')
  restart.innerHTML = icon('mk-refresh')
  const head = tag('div', 'tc-head')
  head.append(face, titles, tag('span', 'tc-gap'), as, restart)
  const note = tag('div', 'tc-note')
  note.hidden = true
  const noteText = tag('span', '')
  const noteRestart = tag('button', '', 'Restart')
  noteRestart.type = 'button'
  note.innerHTML = icon('pencil-icon')
  note.append(noteText, noteRestart)
  const list = tag('div', 'tc-turns')
  const input = tag('textarea', 'tc-input')
  input.id = 'tc-input'
  input.rows = 1
  const send = tag('button', 'tc-send')
  send.type = 'submit'
  const box = tag('div', 'tc-box')
  box.append(input, send)
  const composer = tag('form', 'tc-composer')
  composer.append(box, tag('p', 'tc-foot', 'Not saved to history. Uses real AI time; connectors run read-only.'))
  host.replaceChildren(head, note, list, composer)

  const roles = (): string[] => view?.roles === null || view === null ? ['admin'] : ['admin', ...view.roles]
  const blank = (): boolean => turns.length === 0 && failedSend === null && root === null

  function closeStream(): void {
    source?.close()
    source = null
    feed = null
  }

  function soon(): void {
    clearTimeout(poll)
    poll = window.setTimeout(() => void refresh(), LIVE_REFRESH_MS)
  }

  function openStream(live: { jobId: string; offset: number; partial: boolean }): void {
    closeStream()
    feed = createLiveFeed(soon)
    feed.setPartial(live.partial)
    source = new EventSource(`/api/jobs/${encodeURIComponent(live.jobId)}/stream?offset=${live.offset}`)
    source.onmessage = (event) => { feed?.push(`${event.data}\n`); paintTurns(true) }
    source.onerror = () => closeStream()
  }

  async function refresh(): Promise<void> {
    const id = root
    if (id === null) return
    const mine = ++generation
    clearTimeout(poll)
    const [thread, jobs] = await Promise.all([getJson(`/api/jobs/${encodeURIComponent(id)}/thread`), getJson(`/api/jobs?chat=${encodeURIComponent(id)}`)])
    if (mine !== generation || id !== root) return
    const rows = readArray(jobs.data.jobs).filter(job => job.threadRoot === id || job.id === id) as unknown as TurnJob[]
    turns = turnsFrom(readArray(thread.data.messages) as unknown as ThreadMessage[], rows)
    running = thread.data.running === true
    const live = thread.data.live as { jobId: string; offset: number; partial: boolean } | null | undefined
    if (live) openStream(live)
    else closeStream()
    if (running) poll = window.setTimeout(() => void refresh(), POLL_MS)
    paint()
  }

  async function sendMessage(message: string): Promise<void> {
    if (view === null || running || pending || message.trim() === '') return
    pending = true
    input.value = ''
    paint()
    const body = { message, draft: view.draft, role }
    const mine = epoch
    const thread = root
    const result = thread === null ? await postJson('/api/bots/test', { ...body, cwd: view.cwd }) : await postJson(`/api/jobs/${encodeURIComponent(thread)}/reply`, body)
    if (mine !== epoch) {
      if (typeof result.data.id === 'string') void dispose(thread ?? result.data.id, result.data.id)
      return
    }
    pending = false
    if (!result.ok || typeof result.data.id !== 'string') {
      failedSend = { message, title: result.status === 0 || result.status >= 500 ? `Couldn’t reach ${view.engineName}` : 'Didn’t send', error: errorText(result) }
      paint()
      return
    }
    failedSend = null
    if (root === null) { root = result.data.id; since = view.draft }
    liveJob = result.data.id
    running = true
    await refresh()
  }

  async function stop(): Promise<void> {
    const job = [...turns].reverse().find(turn => turn.running)?.id ?? liveJob
    if (job !== null) {
      const restoreApprovals = expireApprovals(job)
      if (!(await postJson(`/api/jobs/${encodeURIComponent(job)}/kill`, {})).ok) restoreApprovals()
    }
    await refresh()
  }

  async function reset(): Promise<void> {
    const id = root
    const job = running ? [...turns].reverse().find(turn => turn.running)?.id ?? liveJob : null
    generation++
    epoch++
    root = null
    since = null
    turns = []
    running = false
    pending = false
    liveJob = null
    failedSend = null
    clearTimeout(poll)
    closeStream()
    paint()
    if (id !== null) await dispose(id, job)
  }

  async function dispose(id: string, job: string | null): Promise<void> {
    if (job !== null) await postJson(`/api/jobs/${encodeURIComponent(job)}/kill`, {})
    for (let attempt = 0; attempt < DELETE_TRIES; attempt++) {
      const response = await fetch(`/api/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deleted: true }) }).catch(() => null)
      if (response?.status !== 409) return
      await new Promise(resolve => setTimeout(resolve, 300))
    }
  }

  async function answer(turnId: string, permission: PermissionView, decision: 'allow_once' | 'deny'): Promise<void> {
    await postJson(`/api/jobs/${encodeURIComponent(turnId)}/permission`, { requestId: permission.requestId, decision })
    await refresh()
  }

  function events(cards: ToolCard[]): Event[] {
    const ran = cards.filter(card => card.blocked === null)
    const reads = ran.filter(card => card.verb === 'Read')
    const web = ran.filter(card => WEB_VERBS.has(card.verb))
    const where = (view?.projects ?? []).filter(project => project.repos.some(repo => reads.some(card => card.target.startsWith(withSlash(repo))))).map(project => project.name)
    return [
      ...(reads.length > 0 ? [{ tone: 'mint', iconId: 'eye-icon', title: `Read ${plural(reads.length, 'file')}`, meta: where.join(', '), items: reads.map(card => card.target) }] : []),
      ...(web.length > 0 ? [{ tone: 'sky', iconId: 'search-icon', title: 'Searched the web', meta: plural(web.length, 'page'), items: web.map(card => card.target) }] : []),
      ...ran.filter(card => !reads.includes(card) && !web.includes(card)).map(card => ({ tone: 'paper', iconId: card.kind === 'bash' ? 'terminal-icon' : card.kind === 'edit' ? 'pencil-icon' : 'search-icon', title: card.verb, meta: card.summary, items: [card.target].filter(Boolean) })),
    ]
  }

  function eventElement(event: Event): HTMLElement {
    const element = tag('div', 'tc-event')
    element.style.setProperty('--tone', `var(--tone-${event.tone})`)
    const line = tag('span', 'tc-event-head')
    const mark = tag('span', 'tc-event-icon')
    mark.innerHTML = icon(event.iconId)
    line.append(mark, tag('span', 'tc-event-title', event.title), tag('span', 'tc-event-meta', event.meta))
    element.append(line, ...event.items.map(item => tag('code', '', item)))
    return element
  }

  function errorCard(title: string, detail: string, retry: () => void): HTMLElement {
    const card = tag('div', 'tc-error')
    const line = tag('span', 'tc-error-head')
    line.innerHTML = icon('alert-icon')
    line.append(title)
    const again = tag('button', '', 'Try again')
    again.type = 'button'
    again.onclick = retry
    card.append(line, tag('span', 'tc-error-text', `${detail} Your settings weren’t affected.`), again)
    return card
  }

  function blockedCard(card: ToolCard): HTMLElement {
    const box = tag('div', 'tc-error')
    const line = tag('span', 'tc-error-head')
    line.innerHTML = icon('lock-icon')
    line.append(`Blocked · ${card.blocked!.target}`)
    box.append(line, tag('span', 'tc-error-text', `${card.blocked!.reason} Nothing ran.`))
    return box
  }

  function permissionCard(turnId: string, permission: PermissionView): HTMLElement {
    const card = tag('div', 'tc-ask')
    const line = tag('span', 'tc-ask-head')
    line.append(tag('span', 'tc-ask-title', permission.title), tag('span', 'tc-ask-badge', 'Asks first'))
    const actions = tag('span', 'tc-ask-actions')
    for (const [label, decision, className] of [['Allow once', 'allow_once', 'tc-ask-yes'], ['Deny', 'deny', '']] as const) {
      const button = tag('button', className, label)
      button.type = 'button'
      button.onclick = () => void answer(turnId, permission, decision)
      actions.append(button)
    }
    card.append(line, ...(permission.description ? [tag('span', 'tc-ask-text', permission.description)] : []), actions)
    return card
  }

  function botTurn(state: string, status: string, failed: boolean, parts: HTMLElement[]): HTMLElement {
    const turn = tag('div', 'tc-bot')
    const avatar = tag('span', 'tc-avatar')
    avatar.append(spirit(view!.look, 26, { state }))
    const reply = tag('div', 'tc-reply')
    const name = tag('span', 'tc-name', view!.name)
    const label = tag('span', 'tc-status', status)
    label.toggleAttribute('data-failed', failed)
    name.append(label)
    reply.append(name, ...parts)
    turn.append(avatar, reply)
    return turn
  }

  function turnElements(turn: Turn): HTMLElement[] {
    const failed = turn.failed && !turn.stopped
    const text = turn.running && feed !== null ? feed.text(turn.text) : turn.text
    const parts = [
      ...events(turn.cards).map(eventElement),
      ...turn.cards.filter(card => card.blocked !== null).map(blockedCard),
      ...turn.permissions.filter(permission => permission.state === 'pending').map(permission => permissionCard(turn.id, permission)),
      ...turn.approvals.map(approval => approvalCard(approval, { viewerId: approval.approver, readOnlyBy: null, onAnswered: () => void refresh() })),
      ...(failed ? [errorCard(`Couldn’t reach ${view!.engineName}`, turn.error, () => void sendMessage(turn.prompt))] : []),
      ...text.split(/\n{2,}/).filter(paragraph => paragraph.trim() !== '').map(paragraph => tag('p', 'tc-text', paragraph)),
    ]
    const state = turn.running ? 'thinking' : failed ? 'blocked' : 'happy'
    return [tag('div', 'tc-user', turn.prompt), botTurn(state, failed ? 'Didn’t answer' : waitsForOk(turn) ? WAITING_FOR_OK : turnStatus(turn, Date.now()), failed, parts)]
  }

  function emptyState(): HTMLElement {
    const empty = tag('div', 'tc-empty')
    const ring = tag('span', 'tc-empty-face')
    ring.append(spirit(view!.look, 72, { state: 'idle', track: '1' }))
    const chips = tag('div', 'tc-starters')
    chips.append(...view!.starters.filter(Boolean).map(starter => {
      const chip = tag('button', 'tc-starter', starter)
      chip.type = 'button'
      chip.onclick = () => { input.value = starter; input.focus() }
      return chip
    }))
    empty.append(ring, tag('strong', '', 'Try it before you save'), tag('span', 'tc-empty-text', 'Messages here use the settings on the left, including changes you haven’t saved.'), chips)
    return empty
  }

  function paintTurns(force = false): void {
    if (view === null) return
    const key = JSON.stringify([view.look, view.name, view.starters, view.engineName, turns, failedSend, root, running && !turns.some(waitsForOk) ? Math.floor(Date.now() / 1000) : 0])
    if (!force && key === turnsKey) return
    turnsKey = key
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40
    if (blank()) list.replaceChildren(emptyState())
    else list.replaceChildren(...turns.flatMap(turnElements), ...(failedSend ? [tag('div', 'tc-user', failedSend.message), botTurn('blocked', 'Didn’t answer', true, [errorCard(failedSend.title, failedSend.error, () => void sendMessage(failedSend!.message))])] : []))
    list.toggleAttribute('data-empty', blank())
    if (stick) list.scrollTop = list.scrollHeight
  }

  function paint(): boolean {
    if (view === null) return false
    if (!roles().includes(role) || !picked) role = roles()[1] ?? 'admin'
    const last = turns.at(-1)
    const state = running || pending ? 'thinking' : failedSend || (last?.failed && !last.stopped) ? 'blocked' : blank() ? 'idle' : 'happy'
    const faceKey = JSON.stringify([view.look, state])
    if (faceKey !== painted) { painted = faceKey; face.replaceChildren(spirit(view.look, 30, { state })) }
    host.style.setProperty('--tone', `var(--tone-${view.look.palette})`)
    sub.textContent = view.dirty ? `${view.name} · ${blank() ? 'unsaved changes' : 'unsaved version'}` : view.name
    as.innerHTML = `<i style="background: var(--tone-${ROLE_TONES[role] ?? 'lilac'})"></i>`
    as.append(view.roles === null ? 'Testing as you' : `Test as ${ROLE_NAMES[role] ?? role}`)
    if (view.roles !== null) as.insertAdjacentHTML('beforeend', icon('chevron-icon'))
    as.title = view.roles === null ? 'Your own bot runs with your role’s tools' : 'Runs with this role’s tools and limits'
    as.disabled = view.roles === null || roles().length < 2
    restart.disabled = blank()
    const changed = since === null ? [] : view.changes(since)
    note.hidden = changed.length === 0
    noteText.textContent = `You changed ${listed(changed)} since this test started. Replies below used the old settings.`
    input.placeholder = `Message ${view.name}…`
    const busy = running || pending
    send.dataset.mode = busy ? 'stop' : 'send'
    send.type = busy ? 'button' : 'submit'
    send.setAttribute('aria-label', busy ? 'Stop the reply' : 'Send')
    send.innerHTML = icon(busy ? 'stop-icon' : 'arrow-icon')
    paintTurns()
    return !note.hidden
  }

  function closeMenu(): void {
    document.querySelector('.tc-menu')?.remove()
    as.setAttribute('aria-expanded', 'false')
  }

  as.setAttribute('aria-haspopup', 'menu')
  as.onclick = () => {
    if (document.querySelector('.tc-menu')) { closeMenu(); return }
    const menu = tag('div', 'popover row-menu anchored tc-menu')
    menu.setAttribute('role', 'menu')
    for (const entry of roles()) {
      const item = tag('button', 'row', `Test as ${ROLE_NAMES[entry] ?? entry}`)
      item.type = 'button'
      item.setAttribute('role', 'menuitemradio')
      item.setAttribute('aria-checked', String(entry === role))
      item.onclick = () => { role = entry; picked = true; closeMenu(); paint(); as.focus() }
      menu.append(item)
    }
    document.body.append(menu)
    const rect = as.getBoundingClientRect()
    menu.style.top = `${Math.round(rect.bottom + 6)}px`
    menu.style.right = `${Math.round(document.documentElement.clientWidth - rect.right)}px`
    as.setAttribute('aria-expanded', 'true')
    menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
  }
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && document.querySelector('.tc-menu')) { closeMenu(); as.focus() } })
  document.addEventListener('click', (event) => { if (!(event.target as Element).closest?.('.tc-menu, .tc-as')) closeMenu() })
  restart.onclick = () => void reset()
  noteRestart.onclick = () => void reset()
  send.onclick = (event) => { if (send.dataset.mode === 'stop') { event.preventDefault(); void stop() } }
  composer.addEventListener('submit', (event) => { event.preventDefault(); void sendMessage(input.value) })
  input.addEventListener('keydown', (event) => {
    if (enterIntent(event, false) !== 'send') return
    event.preventDefault()
    void sendMessage(input.value)
  })

  return {
    show(next) {
      view = next
      host.hidden = input.disabled = send.disabled = next === null
      return paint()
    },
    reset,
  }
}
