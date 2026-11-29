import { beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

import type { ApprovalDeps, ApprovalView } from '../client/approval-card'

const { window } = new JSDOM('<body></body>', { url: 'http://127.0.0.1:7777/' })
const doc = window.document
type Sent = { url: string; body: Record<string, unknown> }
const sent: Sent[] = []
let reply: () => Promise<Response> = async () => Response.json({ state: 'posted' })
let answered = 0
let approvalCard: (view: ApprovalView, deps: ApprovalDeps) => HTMLElement
let expireApprovals: (jobId: string) => void
const flush = async (): Promise<void> => { for (let index = 0; index < 8; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const TEXT = 'Acme is at 38 seats (+6)…'
let serial = 0
const view = (extra: Partial<ApprovalView> = {}): ApprovalView => ({
  approvalId: `ap-${++serial}`, jobId: 'job-1', app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: TEXT, editable: true, editFields: ['text'],
  fields: { channel: 'sales', text: TEXT }, hasHidden: {}, approver: null, tool: 'mcp__shiki_apps__slack_post_message', input: '', test: false, state: 'pending', ...extra,
})
const deps = (extra: Partial<ApprovalDeps> = {}): ApprovalDeps => ({ viewerId: 'u-1', readOnlyBy: null, onAnswered: () => { answered++ }, ...extra })
const mount = (card: HTMLElement): HTMLElement => { doc.body.replaceChildren(card); return card }
const shownCard = (): HTMLElement => doc.body.querySelector<HTMLElement>('.approve')!
const labels = (): string[] => [...shownCard().querySelectorAll<HTMLButtonElement>('.approve-actions button')].filter(entry => !entry.hidden).map(entry => entry.textContent!)
const press = (label: string): void => [...shownCard().querySelectorAll<HTMLButtonElement>('.approve-actions button')].find(entry => entry.textContent === label)!.click()

beforeAll(async () => {
  Object.assign(globalThis, { window, document: doc, HTMLElement: window.HTMLElement, Node: window.Node, customElements: window.customElements })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
    return reply()
  }) as typeof fetch
  ;({ approvalCard, expireApprovals } = await import('../client/approval-card'))
})

beforeEach(() => {
  sent.length = 0
  answered = 0
  reply = async () => Response.json({ state: 'posted' })
})

test('the card shows the tile, title, pill and payload', () => {
  const card = mount(approvalCard(view(), deps()))
  expect(card.querySelector('.approve-tile')?.textContent).toBe('S')
  expect(card.querySelector<HTMLElement>('.approve-tile')!.style.getPropertyValue('--tone')).toBe('var(--tone-sakura)')
  expect(card.querySelector('.approve-title')?.textContent).toBe('Post to #sales in Slack')
  expect(card.querySelector('.approve-pill')?.textContent).toBe('Needs your OK')
  expect(card.querySelector('.approve-box')?.textContent).toBe(TEXT)
  expect([...card.querySelectorAll('.approve-fields dt')].map(term => [term.textContent, term.nextElementSibling?.textContent])).toEqual([['channel', 'sales']])
  expect(labels()).toEqual(['Post', 'Edit first', 'Don’t post'])
})

test('Edit first turns the box into a textarea and Post sends the edited text', async () => {
  const approval = view()
  mount(approvalCard(approval, deps()))
  press('Edit first')
  const area = shownCard().querySelector<HTMLTextAreaElement>('.approve-box textarea')!
  expect(area.value).toBe(TEXT)
  area.value = 'Edited'
  press('Post')
  await flush()
  expect(sent).toEqual([{ url: `/api/apps/approvals/${approval.approvalId}`, body: { decision: 'post', text: 'Edited' } }])
  expect(shownCard().querySelector('.approve-done')?.textContent).toBe('Posted.')
  expect(answered).toBe(1)
})

test('Post without editing sends no text', async () => {
  mount(approvalCard(view(), deps()))
  press('Post')
  await flush()
  expect(sent.map(entry => entry.body)).toEqual([{ decision: 'post' }])
})

test('Don’t post sends skip', async () => {
  reply = async () => Response.json({ state: 'skipped' })
  mount(approvalCard(view(), deps()))
  press('Don’t post')
  await flush()
  expect(sent.map(entry => entry.body)).toEqual([{ decision: 'skip' }])
  expect(shownCard().querySelector('.approve-done')?.textContent).toBe('Not posted')
})

test('every published field shows, and Edit first can change each text field', async () => {
  const fields = { repo: 'kumo-co/site', title: 'Typo on pricing', body: 'Small typo on the pricing page.' }
  mount(approvalCard(view({ app: 'github', title: 'Open an issue in kumo-co/site', fields, editFields: ['body', 'title'], text: fields.body }), deps()))
  expect(shownCard().querySelector('.approve-tile')?.textContent).toBe('G')
  expect([...shownCard().querySelectorAll('.approve-fields dt')].map(term => term.textContent)).toEqual(['repo', 'title'])
  expect(shownCard().querySelector('.approve-box')?.textContent).toBe(fields.body)
  press('Edit first')
  expect(shownCard().querySelectorAll('.approve-edit')).toHaveLength(2)
  expect(shownCard().querySelector('.approve-fields dd input')?.getAttribute('aria-label')).toBe('title')
  shownCard().querySelector<HTMLInputElement>('.approve-fields dd input')!.value = 'Typo on the pricing page'
  press('Post')
  await flush()
  expect(sent.map(entry => entry.body)).toEqual([{ decision: 'post', fields: { title: 'Typo on the pricing page' } }])
})

test('a field with hidden characters shows them escaped, with a muted line', () => {
  const text = 'hi​there'
  mount(approvalCard(view({ text, fields: { channel: 'sales', text }, hasHidden: { text: true } }), deps()))
  expect(shownCard().querySelector('.approve-box')?.textContent).toBe('hi\\u{200B}there')
  expect(shownCard().textContent).not.toContain('​')
  expect(shownCard().querySelector('.approve-hidden')?.textContent).toBe('This has hidden characters.')
})

test('each field with hidden characters gets its own line, and the title is escaped too', () => {
  mount(approvalCard(view({ title: 'Post to #sa\u200Bles in Slack', fields: { channel: 'sa\u200Bles', text: TEXT }, hasHidden: { channel: true } }), deps()))
  expect(shownCard().querySelector('.approve-title')?.textContent).toBe('Post to #sa\\u{200B}les in Slack')
  const value = shownCard().querySelector('.approve-fields dd')!
  expect(value.querySelector('.approve-value')?.textContent).toBe('sa\\u{200B}les')
  expect(value.querySelector('.approve-hidden')?.textContent).toBe('This has hidden characters.')
  expect(shownCard().querySelectorAll('.approve-hidden')).toHaveLength(1)
  expect(shownCard().textContent).not.toContain('\u200B')
})

test('while posting the buttons are off and the card says Posting…', async () => {
  let release: (response: Response) => void = () => {}
  reply = () => new Promise(resolve => { release = resolve })
  mount(approvalCard(view(), deps()))
  press('Post')
  await flush()
  expect([...shownCard().querySelectorAll<HTMLButtonElement>('.approve-actions button')].every(entry => entry.disabled)).toBe(true)
  expect(shownCard().querySelector('.approve-note')?.textContent).toBe('Posting…')
  release(Response.json({ state: 'failed', error: 'Slack said channel_not_found.' }))
  await flush()
  expect(shownCard().dataset.state).toBe('failed')
  expect(shownCard().querySelector('.approve-done')?.textContent).toBe('Slack said channel_not_found.')
})

test('a lost answer to Post reads may have been posted', async () => {
  reply = async () => { throw new TypeError('fetch failed') }
  mount(approvalCard(view(), deps()))
  press('Post')
  await flush()
  expect(shownCard().querySelector('.approve-done')?.textContent).toBe('It may have been posted. Check before posting again.')
})

test('a refused edit keeps the card open with the server message', async () => {
  reply = async () => Response.json({ error: 'text can’t be edited.' }, { status: 400 })
  mount(approvalCard(view(), deps()))
  press('Post')
  await flush()
  expect(shownCard().dataset.state).toBe('pending')
  expect(shownCard().querySelector('.approve-note')?.textContent).toBe('text can’t be edited.')
  expect([...shownCard().querySelectorAll<HTMLButtonElement>('.approve-actions button')].some(entry => entry.disabled)).toBe(false)
})

test('a refused post keeps the edit open through a repaint', async () => {
  reply = async () => Response.json({ error: 'That edit doesn’t fit this request.' }, { status: 400 })
  const approval = view()
  mount(approvalCard(approval, deps()))
  press('Edit first')
  shownCard().querySelector<HTMLTextAreaElement>('.approve-box textarea')!.value = 'Too long'
  press('Post')
  mount(approvalCard({ ...approval }, deps()))
  expect(shownCard().querySelector('.approve-note')?.textContent).toBe('Posting…')
  await flush()
  mount(approvalCard({ ...approval }, deps()))
  expect(shownCard().querySelector<HTMLTextAreaElement>('.approve-box textarea')?.value).toBe('Too long')
  expect(shownCard().querySelector('.approve-note')?.textContent).toBe('That edit doesn’t fit this request.')
})

test('stopping the turn takes the buttons off its pending cards at once', () => {
  const mine = view({ jobId: 'job-stop' })
  const other = view({ jobId: 'job-other' })
  doc.body.replaceChildren(approvalCard(mine, deps()), approvalCard(other, deps()))
  expireApprovals('job-stop')
  const [stoppedCard, otherCard] = [...doc.body.querySelectorAll<HTMLElement>('.approve')]
  expect(stoppedCard!.querySelector('.approve-actions')).toBeNull()
  expect(stoppedCard!.querySelector('.approve-done')?.textContent).toBe('Expired')
  expect(otherCard!.querySelector('.approve-actions')).not.toBeNull()
  mount(approvalCard({ ...mine }, deps()))
  expect(shownCard().querySelector('.approve-done')?.textContent).toBe('Expired')
})

test('a stopped turn’s answer keeps the buttons off and shows the server’s words', async () => {
  reply = async () => Response.json({ error: 'This turn was stopped.' }, { status: 409 })
  mount(approvalCard(view(), deps()))
  press('Post')
  await flush()
  expect(shownCard().querySelector('.approve-note')?.textContent).toBe('This turn was stopped.')
  expect([...shownCard().querySelectorAll<HTMLButtonElement>('.approve-actions button')].every(entry => entry.disabled)).toBe(true)
})

test('someone who isn’t the approver sees the card read-only', () => {
  mount(approvalCard(view({ approver: 'u-9', approverName: 'Ken' }), deps()))
  expect(shownCard().querySelector('.approve-actions')).toBeNull()
  expect(shownCard().querySelector('.approve-pill')).toBeNull()
  expect(shownCard().querySelector('.approve-note')?.textContent).toBe('Waiting for Ken')
  mount(approvalCard(view(), deps({ readOnlyBy: 'Mai' })))
  expect(shownCard().querySelector('.approve-note')?.textContent).toBe('Waiting for Mai')
  expect(shownCard().querySelector('.approve-pill')).toBeNull()
})

test('a test chat card reads Asks first, Edit, Skip and Test chats never post', () => {
  mount(approvalCard(view({ test: true }), deps()))
  expect(shownCard().hasAttribute('data-test')).toBe(true)
  expect(shownCard().querySelector('.approve-pill')?.textContent).toBe('Asks first')
  expect(labels()).toEqual(['Post', 'Edit', 'Skip'])
  expect(shownCard().querySelector('.approve-actions .approve-test')?.textContent).toBe('Test chats never post')
})

test('an answered card collapses to one line', () => {
  for (const [state, line] of [['posted', 'Posted.'], ['skipped', 'Not posted'], ['expired', 'Expired'], ['test', 'Not posted (test chat)'], ['unknown', 'It may have been posted. Check before posting again.']] as const) {
    mount(approvalCard(view({ state }), deps()))
    expect(shownCard().querySelector('.approve-done')?.textContent, state).toBe(line)
    expect(shownCard().querySelector('.approve-actions'), state).toBeNull()
  }
  mount(approvalCard(view({ state: 'failed', error: 'Slack is signed out.' }), deps()))
  expect(shownCard().querySelector('.approve-done')?.textContent).toBe('Slack is signed out.')
})

test('painting the same pending card again keeps an open edit', () => {
  const approval = view()
  const card = mount(approvalCard(approval, deps()))
  press('Edit first')
  shownCard().querySelector<HTMLTextAreaElement>('.approve-box textarea')!.value = 'Half typed'
  const again = mount(approvalCard({ ...approval }, deps()))
  expect(again).toBe(card)
  expect(shownCard().querySelector<HTMLTextAreaElement>('.approve-box textarea')?.value).toBe('Half typed')
  expect(mount(approvalCard({ ...approval, state: 'posted' }, deps()))).not.toBe(card)
})

test('a card that isn’t editable has no Edit first', () => {
  mount(approvalCard(view({ editable: false, editFields: [] }), deps()))
  expect(labels()).toEqual(['Post', 'Don’t post'])
})
