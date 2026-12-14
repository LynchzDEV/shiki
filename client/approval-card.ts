import { showHiddenChars } from '../server/hidden-chars'
import { tag } from './bot-picker'

export type ApprovalState = 'pending' | 'posted' | 'skipped' | 'failed' | 'unknown' | 'expired' | 'test'
export type ApprovalView = {
  approvalId: string; jobId: string; app: string; title: string; target: string; text: string; editable: boolean; editFields: string[]
  fields: Record<string, string>; hasHidden: Record<string, true>; approver: string | null; approverName?: string; tool: string; input: string; test: boolean; state: ApprovalState; error?: string
}
export type ApprovalDeps = { viewerId: string | null; readOnlyBy: string | null; onAnswered: () => void }
type Local = { state: ApprovalState | 'sending'; error?: string; note?: string; closed?: true }

const APPS: Record<string, { mono: string; tone: string }> = { slack: { mono: 'S', tone: 'sakura' }, drive: { mono: 'D', tone: 'mint' }, clickup: { mono: 'C', tone: 'lilac' }, github: { mono: 'G', tone: 'paper' } }
const HIDDEN_LINE = 'This has hidden characters.'
const MAY_HAVE_POSTED = 'It may have been posted. Check before posting again.'
const DONE: Record<Exclude<ApprovalState, 'pending'>, string> = { posted: 'Posted.', skipped: 'Not posted', expired: 'Expired', test: 'Not posted (test chat)', failed: 'Sending failed.', unknown: MAY_HAVE_POSTED }
const local = new Map<string, Local>()
const painted = new Map<string, { key: string; card: HTMLElement; view: ApprovalView; deps: ApprovalDeps }>()

function el<K extends keyof HTMLElementTagNameMap>(name: K, className: string, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const element = tag(name, className)
  element.append(...children)
  return element
}

function button(className: string, label: string, run: () => void): HTMLButtonElement {
  const element = el('button', className, label)
  element.type = 'button'
  element.onclick = run
  return element
}

const appLook = (app: string) => APPS[app] ?? { mono: app.replace(/^(mcp|plugin):/, '').charAt(0).toUpperCase(), tone: 'lilac' }
const shown = (view: ApprovalView, key: string): string => view.hasHidden[key] ? showHiddenChars(view.fields[key] ?? '') : view.fields[key] ?? ''
const mainKey = (view: ApprovalView): string | undefined => view.editFields[0] ?? Object.keys(view.fields).find(key => view.fields[key] === view.text)
export const mayAnswer = (view: Pick<ApprovalView, 'approver'>, deps: Pick<ApprovalDeps, 'viewerId' | 'readOnlyBy'>): boolean => view.approver === null ? deps.readOnlyBy === null : view.approver === deps.viewerId
const keyOf = (view: ApprovalView, deps: ApprovalDeps): string => {
  const saved = local.get(view.approvalId)
  return JSON.stringify([view, deps.viewerId, deps.readOnlyBy, saved?.state === 'sending' ? null : saved])
}
const doneText = (state: Exclude<ApprovalState, 'pending'>, error?: string): string => state === 'failed' && error ? error : DONE[state]

function head(view: ApprovalView, answerable: boolean): HTMLElement {
  const look = appLook(view.app)
  const tile = el('span', 'approve-tile', look.mono)
  tile.style.setProperty('--tone', `var(--tone-${look.tone})`)
  return el('span', 'approve-head', tile, el('span', 'approve-title', showHiddenChars(view.title)), ...(answerable ? [el('span', 'approve-pill', view.test ? 'Asks first' : 'Needs your OK')] : []))
}

export function approvalCard(view: ApprovalView, deps: ApprovalDeps): HTMLElement {
  const key = keyOf(view, deps)
  const last = painted.get(view.approvalId)
  if (last?.key === key) return last.card
  const card = buildCard(view, deps)
  painted.set(view.approvalId, { key, card, view, deps })
  return card
}

export function expireApprovals(jobId: string): () => void {
  const ids = [...painted].flatMap(([id, entry]) => entry.view.jobId === jobId && entry.view.state === 'pending' && local.get(id)?.state !== 'sending' ? [id] : [])
  const repaint = (): void => {
    for (const id of ids) {
      const entry = painted.get(id)!
      entry.card.replaceWith(approvalCard(entry.view, entry.deps))
    }
  }
  for (const id of ids) local.set(id, { state: 'expired' })
  repaint()
  return () => {
    for (const id of ids) local.delete(id)
    repaint()
  }
}

function buildCard(view: ApprovalView, deps: ApprovalDeps): HTMLElement {
  const card = el('div', 'approve')
  card.dataset.approval = view.approvalId
  card.toggleAttribute('data-test', view.test)
  const saved = local.get(view.approvalId)
  const state = view.state !== 'pending' ? view.state : saved?.state ?? 'pending'
  card.dataset.state = state
  if (state !== 'pending' && state !== 'sending') {
    card.append(el('span', 'approve-done-title', showHiddenChars(view.title)), el('span', 'approve-done', doneText(state, view.error ?? saved?.error)))
    return card
  }
  const main = mainKey(view)
  const others = Object.keys(view.fields).filter(key => key !== main)
  const editors = new Map<string, HTMLInputElement | HTMLTextAreaElement>()
  const hiddenLine = (key: string): HTMLElement[] => view.hasHidden[key] ? [el('span', 'approve-hidden', HIDDEN_LINE)] : []
  const values = new Map(others.map(key => [key, el('span', 'approve-value', shown(view, key))]))
  const list = el('dl', 'approve-fields', ...others.flatMap(key => [el('dt', '', key), el('dd', '', values.get(key)!, ...hiddenLine(key))]))
  const box = el('div', 'approve-box', main === undefined ? showHiddenChars(view.text) : shown(view, main))
  const hidden = main === undefined ? [] : hiddenLine(main)
  const note = el('span', 'approve-note', state === 'sending' ? 'Posting…' : saved?.note ?? '')
  const answerable = mayAnswer(view, deps)
  if (!answerable) note.textContent = `Waiting for ${view.approverName ?? deps.readOnlyBy ?? 'the person who asked'}`

  const edit = (): void => {
    for (const key of view.editFields) {
      const field = key === main ? el('textarea', 'approve-edit') : el('input', 'approve-edit')
      field.value = shown(view, key)
      field.setAttribute('aria-label', key)
      editors.set(key, field)
      if (key === main) box.replaceChildren(field)
      else values.get(key)?.replaceWith(field)
    }
    editButton.disabled = true
    editors.get(main ?? '')?.focus()
  }
  const changes = (): Record<string, string> => Object.fromEntries([...editors].filter(([key, field]) => field.value !== shown(view, key)).map(([key, field]) => [key, field.value]))
  const answer = async (decision: 'post' | 'skip'): Promise<void> => {
    const changed = decision === 'post' ? changes() : {}
    const { [main ?? '']: text, ...fields } = changed
    const body = { decision, ...(text === undefined ? {} : { text }), ...(Object.keys(fields).length > 0 ? { fields } : {}) }
    local.set(view.approvalId, { state: 'sending' })
    for (const control of actions.querySelectorAll('button')) control.disabled = true
    note.textContent = decision === 'post' ? 'Posting…' : ''
    card.dataset.state = 'sending'
    const response = await fetch(`/api/apps/approvals/${encodeURIComponent(view.approvalId)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const data = await response?.json().catch(() => ({})) as { state?: ApprovalState; error?: string } | undefined
    if (response?.ok === true && data?.state !== undefined) {
      local.set(view.approvalId, { state: data.state, ...(data.error === undefined ? {} : { error: data.error }) })
      card.replaceWith(approvalCard(view, deps))
    } else if (response === null && decision === 'post') {
      local.set(view.approvalId, { state: 'unknown' })
      card.replaceWith(approvalCard(view, deps))
    } else {
      const closed = response?.status === 409
      local.set(view.approvalId, { state: 'pending', note: data?.error ?? 'Shikidan didn’t answer. Try again.', ...(closed ? { closed } : {}) })
      for (const control of actions.querySelectorAll('button')) control.disabled = closed
      editButton.disabled = closed || editors.size > 0
      card.dataset.state = 'pending'
      note.textContent = local.get(view.approvalId)!.note!
      note.dataset.tone = 'danger'
      painted.set(view.approvalId, { key: keyOf(view, deps), card, view, deps })
    }
    deps.onAnswered()
  }
  const editButton = button('approve-raised', view.test ? 'Edit' : 'Edit first', edit)
  editButton.hidden = !view.editable
  const actions = el('span', 'approve-actions',
    button('approve-post', 'Post', () => void answer('post')),
    editButton,
    button('approve-text', view.test ? 'Skip' : 'Don’t post', () => void answer('skip')),
    ...(view.test ? [el('span', 'approve-test', 'Test chats never post')] : []))
  if (state === 'sending' || saved?.closed) for (const control of actions.querySelectorAll('button')) control.disabled = true
  if (saved?.note) note.dataset.tone = 'danger'
  card.append(head(view, answerable), ...(others.length > 0 ? [list] : []), box, ...hidden, ...(answerable ? [actions] : []), note)
  return card
}
