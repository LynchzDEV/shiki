import { beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

import type { SettingsCardDeps, SettingsCardView } from '../client/settings-card'

const { window } = new JSDOM('<body></body>', { url: 'http://127.0.0.1:7777/' })
const doc = window.document
const sent: Array<{ url: string; body: string }> = []
let reply: () => Promise<Response> = async () => Response.json({ state: 'approved', deciderName: 'Aiko' })
let answered = 0
let settingsCard: (view: SettingsCardView, deps: SettingsCardDeps) => HTMLElement
const flush = async (): Promise<void> => { for (let index = 0; index < 8; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
let serial = 0
const view = (extra: Partial<SettingsCardView> = {}): SettingsCardView => ({
  approvalId: `sa-${++serial}`, jobId: 'job-1', title: 'Change Overview', lines: ['AI: Claude sonnet → Codex gpt-6.2-sol', 'Tools: Reads files → Full access'], affected: ['Roles that use it: Admin'], state: 'pending', ...extra,
})
const deps = (extra: Partial<SettingsCardDeps> = {}): SettingsCardDeps => ({ readOnlyBy: null, onAnswered: () => { answered++ }, ...extra })
const mount = (card: HTMLElement): HTMLElement => { doc.body.replaceChildren(card); return card }
const shown = (): HTMLElement => doc.body.querySelector<HTMLElement>('.approve')!
const labels = (): string[] => [...shown().querySelectorAll<HTMLButtonElement>('.approve-actions button')].map(entry => entry.textContent!)
const press = (label: string): void => [...shown().querySelectorAll<HTMLButtonElement>('.approve-actions button')].find(entry => entry.textContent === label)!.click()

beforeAll(async () => {
  Object.assign(globalThis, { window, document: doc, HTMLElement: window.HTMLElement, Node: window.Node, customElements: window.customElements })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    sent.push({ url: String(input), body: String(init?.body ?? '') })
    return reply()
  }) as typeof fetch
  ;({ settingsCard } = await import('../client/settings-card'))
})

beforeEach(() => {
  sent.length = 0
  answered = 0
  reply = async () => Response.json({ state: 'approved', deciderName: 'Aiko' })
})

test('a waiting card shows the exact change, who it affects, and Approve and Skip', () => {
  mount(settingsCard(view(), deps()))
  expect(shown().querySelector('.approve-title')!.textContent).toBe('Change Overview')
  expect(shown().querySelector('.approve-pill')!.textContent).toBe('Needs your OK')
  expect([...shown().querySelectorAll('.approve-box li')].map(line => line.textContent)).toEqual(['AI: Claude sonnet → Codex gpt-6.2-sol', 'Tools: Reads files → Full access'])
  expect(shown().querySelector('.approve-fields dd')!.textContent).toBe('Roles that use it: Admin')
  expect(labels()).toEqual(['Approve', 'Skip'])
})

test('Approve posts the decision and shows who approved', async () => {
  const card = view()
  mount(settingsCard(card, deps()))
  press('Approve')
  await flush()
  expect(sent).toEqual([{ url: `/api/settings-approvals/${card.approvalId}`, body: JSON.stringify({ decision: 'approve' }) }])
  expect(shown().dataset.state).toBe('approved')
  expect(shown().querySelector('.approve-done')!.textContent).toBe('Approved by Aiko.')
  expect(answered).toBe(1)
})

test('a refused Approve keeps the card and says why', async () => {
  reply = async () => Response.json({ error: 'This changed since the card was made, so nothing was changed. Ask again.' }, { status: 409 })
  mount(settingsCard(view(), deps()))
  press('Approve')
  await flush()
  expect(shown().querySelector('.approve-note')!.textContent).toBe('This changed since the card was made, so nothing was changed. Ask again.')
})

test('someone else’s chat shows who it waits for, with no buttons', () => {
  mount(settingsCard(view(), deps({ readOnlyBy: 'Aiko' })))
  expect(shown().querySelector('.approve-actions')).toBeNull()
  expect(shown().querySelector('.approve-note')!.textContent).toBe('Waiting for Aiko')
})

test('answered cards read as a resolved line; a half-applied one offers Retry', async () => {
  mount(settingsCard(view({ state: 'skipped', deciderName: 'Aiko' }), deps()))
  expect(shown().querySelector('.approve-done')!.textContent).toBe('Skipped by Aiko. Nothing changed.')
  mount(settingsCard(view({ state: 'failed', error: 'That bot no longer exists. Nothing was changed.' }), deps()))
  expect(shown().querySelector('.approve-done')!.textContent).toBe('That bot no longer exists. Nothing was changed.')
  mount(settingsCard(view({ state: 'expired' }), deps()))
  expect(shown().querySelector('.approve-done')!.textContent).toBe('Nobody answered within a day. Nothing changed.')
  const stuck = view({ state: 'applying', error: 'disk full' })
  mount(settingsCard(stuck, deps()))
  expect(labels()).toEqual(['Retry'])
  press('Retry')
  await flush()
  expect(sent[0]!.url).toBe(`/api/settings-approvals/${stuck.approvalId}/retry`)
})
