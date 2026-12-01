import { tag } from './bot-picker'
import type { Turn } from './chat-view'

export type SettingsCardState = 'pending' | 'applying' | 'approved' | 'skipped' | 'expired' | 'failed'
export type SettingsCardView = { approvalId: string; jobId: string; title: string; lines: string[]; affected: string[]; state: SettingsCardState; error?: string; deciderName?: string | null }
export type SettingsCardDeps = { readOnlyBy: string | null; onAnswered: () => void }

const notes = new Map<string, string>()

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

function doneText(view: SettingsCardView): string {
  const who = view.deciderName ?? 'the owner'
  switch (view.state) {
    case 'approved': return `Approved by ${who}.`
    case 'skipped': return `Skipped by ${who}. Nothing changed.`
    case 'expired': return 'Nobody answered within a day. Nothing changed.'
    default: return view.error ?? 'Nothing was changed.'
  }
}

export function withSettingsCards(turns: readonly Turn[], cards: readonly SettingsCardView[]): Turn[] {
  const ids = new Set(turns.map(turn => turn.id))
  const last = turns.at(-1)?.id
  const home = (card: SettingsCardView): string | undefined => ids.has(card.jobId) ? card.jobId : last
  return turns.map(turn => {
    const settings = cards.filter(card => home(card) === turn.id)
    return settings.length === 0 ? turn : { ...turn, settings }
  })
}

function head(answerable: boolean, title: string): HTMLElement {
  const tile = el('span', 'approve-tile', 'S')
  tile.style.setProperty('--tone', 'var(--tone-lilac)')
  return el('span', 'approve-head', tile, el('span', 'approve-title', title), ...(answerable ? [el('span', 'approve-pill', 'Needs your OK')] : []))
}

function resolved(view: SettingsCardView, deps: SettingsCardDeps, card: HTMLElement): HTMLElement {
  card.append(el('span', 'approve-done-title', view.title), el('span', 'approve-done', doneText(view)))
  if (view.state !== 'applying' || deps.readOnlyBy !== null) return card
  const note = el('span', 'approve-note', notes.get(view.approvalId) ?? '')
  card.append(el('span', 'approve-actions', button('approve-post', 'Retry', () => void send(view, deps, card, note, '/retry', undefined))), note)
  return card
}

async function send(view: SettingsCardView, deps: SettingsCardDeps, card: HTMLElement, note: HTMLElement, suffix: string, body: unknown): Promise<void> {
  for (const control of card.querySelectorAll('button')) control.disabled = true
  card.dataset.state = 'sending'
  const response = await fetch(`/api/settings-approvals/${encodeURIComponent(view.approvalId)}${suffix}`, { method: 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch(() => null)
  const data = await response?.json().catch(() => ({})) as Partial<SettingsCardView> & { error?: string } | undefined
  if (response?.ok === true && data?.state !== undefined) {
    notes.delete(view.approvalId)
    card.replaceWith(settingsCard({ ...view, ...data }, deps))
  } else {
    notes.set(view.approvalId, data?.error ?? 'Shikidan didn’t answer. Try again.')
    note.textContent = notes.get(view.approvalId)!
    note.dataset.tone = 'danger'
    card.dataset.state = view.state
    for (const control of card.querySelectorAll('button')) control.disabled = response?.status === 409
  }
  deps.onAnswered()
}

export function settingsCard(view: SettingsCardView, deps: SettingsCardDeps): HTMLElement {
  const card = el('div', 'approve')
  card.dataset.approval = view.approvalId
  card.dataset.state = view.state
  if (view.state !== 'pending') return resolved(view, deps, card)
  const answerable = deps.readOnlyBy === null
  const box = el('ul', 'approve-box', ...view.lines.map(line => el('li', '', line)))
  const affected = view.affected.length === 0 ? [] : [el('dl', 'approve-fields', el('dt', '', 'Affects'), ...view.affected.map(line => el('dd', '', line)))]
  const note = el('span', 'approve-note', answerable ? notes.get(view.approvalId) ?? '' : `Waiting for ${deps.readOnlyBy}`)
  if (notes.has(view.approvalId)) note.dataset.tone = 'danger'
  const actions = el('span', 'approve-actions',
    button('approve-post', 'Approve', () => void send(view, deps, card, note, '', { decision: 'approve' })),
    button('approve-text', 'Skip', () => void send(view, deps, card, note, '', { decision: 'skip' })))
  card.append(head(answerable, view.title), box, ...affected, ...(answerable ? [actions] : []), note)
  return card
}
