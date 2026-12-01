type Change = { sha: string; title: string }
type Finished = { from: string; to: string; at?: number; result: 'updated' | 'rolled-back' }
type Status = {
  phase: string
  ref: string | null
  current: string | null
  target: string | null
  changes: Change[]
  reason: string | null
  waitingFor: string[]
  lastUpdate: Finished | null
  openTerminals: number
}

const POLL_MS = 2000
const short = (sha: string | null): string => (sha ?? '').slice(0, 8)
const el = <K extends keyof HTMLElementTagNameMap>(name: K, className: string, text?: string): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { className, ...(text === undefined ? {} : { textContent: text }) })

export function updateSummary(status: Status): string {
  switch (status.phase) {
    case 'off': return 'Updating from the app is off on this server. Set SKD_UPDATE_REF where it starts, for example origin/main.'
    case 'current': return `Up to date with ${status.ref} (${short(status.current)}).`
    case 'available': return `${status.changes.length} new on ${status.ref}. Shikidan waits for running replies to finish, then restarts. Messages sent meanwhile wait in each chat’s queue.`
    case 'waiting': return `Waiting for ${status.waitingFor.length} running repl${status.waitingFor.length === 1 ? 'y' : 'ies'} to finish. New messages wait in the queue.`
    case 'installing': return 'Moving to the new version…'
    case 'restarting': return 'Restarting on the new version…'
    default: return status.reason ?? status.phase
  }
}

export function lastUpdateLine(last: Finished | null): string {
  if (last === null) return ''
  return last.result === 'updated' ? `Updated ${short(last.from)} → ${short(last.to)}.` : `The update to ${short(last.to)} kept failing to start, so ${short(last.from)} is back.`
}

const UNREACHABLE = 'unreachable'

async function call(method: string, path: string): Promise<{ ok: boolean; status?: Status; error?: string }> {
  const response = await fetch(path, { method, cache: 'no-store' })
  const body = await response.json().catch(() => null) as (Status & { error?: string }) | null
  if (body === null || response.status >= 502) return { ok: false, error: UNREACHABLE }
  return response.ok ? { ok: true, status: body } : { ok: false, error: body.error ?? `Shikidan answered ${response.status}.` }
}

function build(): HTMLDialogElement {
  const dialog = el('dialog', 'cfg-confirm update-dialog')
  dialog.id = 'update-dialog'
  dialog.setAttribute('aria-labelledby', 'update-head')
  const head = el('strong', 'cfg-confirm-head', 'Update Shikidan')
  head.id = 'update-head'
  const last = el('p', 'cfg-confirm-body update-last')
  const summary = el('p', 'cfg-confirm-body')
  summary.setAttribute('aria-live', 'polite')
  const list = el('ul', 'update-list')
  const terminals = el('p', 'cfg-confirm-body update-warn')
  const error = el('p', 'pw-error')
  error.setAttribute('role', 'alert')
  const actions = el('div', 'cfg-confirm-actions')
  const close = Object.assign(el('button', '', 'Close'), { type: 'button' as const })
  const stop = Object.assign(el('button', '', 'Stop waiting'), { type: 'button' as const })
  const go = Object.assign(el('button', 'cfg-confirm-primary', 'Update'), { type: 'button' as const })
  actions.append(close, stop, go)
  dialog.append(head, last, summary, list, terminals, error, actions)
  document.body.append(dialog)

  let timer: ReturnType<typeof setTimeout> | null = null
  let updatingSince: number | null | undefined
  const stopPolling = (): void => { if (timer !== null) clearTimeout(timer); timer = null }

  function render(status: Status): void {
    last.textContent = lastUpdateLine(status.lastUpdate)
    last.hidden = last.textContent === ''
    summary.textContent = updateSummary(status)
    const shown = status.phase === 'waiting' ? status.waitingFor.map(label => ({ sha: '', title: label })) : status.phase === 'available' ? status.changes : []
    list.replaceChildren(...shown.map(change => {
      const row = el('li', '')
      if (change.sha !== '') row.append(el('code', '', short(change.sha)), ' ')
      row.append(change.title)
      return row
    }))
    list.hidden = shown.length === 0
    terminals.textContent = status.openTerminals > 0 && ['available', 'waiting'].includes(status.phase) ? `Restarting closes ${status.openTerminals} open terminal${status.openTerminals === 1 ? '' : 's'}.` : ''
    terminals.hidden = terminals.textContent === ''
    go.hidden = status.phase !== 'available'
    stop.hidden = status.phase !== 'waiting'
    if (['waiting', 'installing', 'restarting'].includes(status.phase)) poll()
  }

  function fail(text: string): void {
    error.textContent = text
    error.hidden = false
  }

  async function waitForRestart(): Promise<void> {
    summary.textContent = 'Restarting on the new version…'
    go.hidden = true
    stop.hidden = true
    try {
      const answer = await call('GET', '/api/update')
      if (answer.ok && restartedSince(answer.status!)) { location.reload(); return }
      if (answer.ok) { render(answer.status!); return }
    } catch {}
    timer = setTimeout(() => void waitForRestart(), POLL_MS)
  }

  function poll(): void {
    stopPolling()
    timer = setTimeout(async () => {
      try {
        const answer = await call('GET', '/api/update')
        if (answer.ok && restartedSince(answer.status!)) location.reload()
        else if (answer.ok) render(answer.status!)
        else if (answer.error === UNREACHABLE) void waitForRestart()
        else fail(answer.error!)
      } catch {
        void waitForRestart()
      }
    }, POLL_MS)
  }

  const restartedSince = (status: Status): boolean => updatingSince !== undefined && (status.lastUpdate?.at ?? null) !== updatingSince

  async function act(method: string, path: string): Promise<void> {
    error.hidden = true
    go.disabled = stop.disabled = true
    try {
      const answer = await call(method, path)
      if (answer.ok && method === 'POST' && path === '/api/update') updatingSince = answer.status!.lastUpdate?.at ?? null
      if (answer.ok && method === 'DELETE') updatingSince = undefined
      if (answer.ok) render(answer.status!)
      else fail(answer.error === UNREACHABLE ? `Can’t reach Shikidan at ${location.host}.` : answer.error!)
    } catch {
      fail(`Can’t reach Shikidan at ${location.host}.`)
    } finally {
      go.disabled = stop.disabled = false
    }
  }

  close.onclick = () => dialog.close()
  dialog.addEventListener('close', stopPolling)
  go.onclick = () => void act('POST', '/api/update')
  stop.onclick = () => void act('DELETE', '/api/update')
  dialog.addEventListener('quiet:update-open', () => {
    error.hidden = true
    go.hidden = stop.hidden = true
    last.hidden = list.hidden = terminals.hidden = true
    summary.textContent = 'Checking for a new version…'
    void act('POST', '/api/update/check')
  })
  return dialog
}

export function openUpdate(): void {
  const dialog = (document.getElementById('update-dialog') as HTMLDialogElement | null) ?? build()
  dialog.showModal()
  dialog.dispatchEvent(new Event('quiet:update-open'))
}
