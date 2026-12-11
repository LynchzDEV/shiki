import { beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${body}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Json = Record<string, unknown>
const LIMITS = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }
const bot = (id: string, name: string, kind: string, look: [string, string], extra: Json = {}): Json => ({
  id, name, description: `${name} helps`, kind, ownerId: 'owner', presetId: null, look: { kind: look[0], palette: look[1] },
  engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [],
  roles: ['admin'], canAsk: [], limits: LIMITS, power: 'talk', usable: true, unavailable: null, ...extra,
})
const BOTS = [
  bot('shikidan', 'Shiki', 'general', ['mochi', 'lilac'], { roles: ['admin', 'biz', 'po', 'dev'], model: null, power: 'full', ownerId: 'system', tools: { read: true, edit: true, web: true } }),
  bot('biz-preset', 'Biz research', 'preset', ['kumo', 'mint'], { roles: ['admin', 'biz'], allowedModels: ['sonnet', 'opus'], instructions: 'Answer from the docs.', starters: ['How is Acme using us?'], tools: { read: true, edit: false, web: true }, projects: ['proj-eiz', 'proj-kchat'], projectNames: ['eiz', 'kchat'], power: 'read', canAsk: ['super-dev'] }),
  bot('po-preset', 'PO preset', 'preset', ['ofuda', 'lilac'], { roles: ['admin', 'po'], power: 'read', tools: { read: true, edit: false, web: false }, projects: ['proj-kchat'], projectNames: ['kchat'] }),
  bot('super-dev', 'Super Dev', 'general', ['hoshi', 'lilac'], { roles: ['admin', 'biz', 'po', 'dev'], model: 'opus' }),
  bot('market', 'Market research', 'general', ['kumo', 'sky'], { roles: ['admin', 'po'], engine: 'glm', model: 'glm-5.3' }),
  bot('codex-preset', 'Codex preset', 'preset', ['hoshi', 'sky'], { engine: 'codex', model: null, power: 'full', tools: { read: true, edit: true, web: true } }),
  bot('codex-mine', 'My Codex bot', 'personal', ['hoshi', 'peach'], { presetId: 'codex-preset', engine: 'codex', model: null, roles: [], power: 'full', tools: { read: true, edit: true, web: true } }),
  bot('grill', 'Biz grill bot', 'personal', ['kitsune', 'peach'], { presetId: 'biz-preset', roles: [], model: 'opus', instructions: 'Grill me.', starters: ['Grill my pitch'], tools: { read: true, edit: false, web: true }, projects: ['proj-eiz', 'proj-kchat'], projectNames: ['eiz', 'kchat'], power: 'read' }),
]
const POLICY = {
  biz: { read: 'allowed', edit: 'off', web: 'ask', readProjects: ['proj-eiz', 'proj-kchat'] },
  po: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: ['proj-kchat'] },
  dev: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], terminal: 'off' },
}
const project = (name: string) => ({ id: `proj-${name}`, name, description: '', repos: [`/work/${name}`], missing: [], bots: [], roles: [] })
const PROJECTS = [project('army'), project('eiz'), project('kchat')]
const providers = [
  { id: 'claude', name: 'Claude', models: ['sonnet', 'opus', 'haiku'], signedIn: true },
  { id: 'glm', name: 'GLM', models: ['glm-5.3'], signedIn: true },
  { id: 'codex', name: 'Codex', models: ['gpt-5.6-sol'], signedIn: true },
  { id: 'grok', name: 'Grok', models: [], signedIn: false },
]

type Sent = { method: string; url: string; body: Json }
const CAT_SHAPE = { d: 'M50 30C72 30 86 46 86 66C86 84 70 92 50 92C30 92 14 84 14 66C14 46 28 30 50 30Z', f: [50, 64], e: 11, es: 1, spec: [36, 44], parts: [] }
const CAT_KIND = 'c-00000000000000ca'
let myLooks: Json[] = []
let makeReply: Json = { kind: CAT_KIND, shape: CAT_SHAPE }
let lookHold: Promise<void> | null = null
const OTHER_KIND = 'c-00000000000000db'
const OTHER_SHAPE = { ...CAT_SHAPE, e: 13 }
let bots: Json[] = BOTS
let saveReply: (sent: Json) => Response = (sent) => Response.json({ bot: { ...sent, id: 'saved', power: 'talk', usable: true, unavailable: null } })
let testRunning = true
let testAsks = false
let testApproval = false
let testApprovalId = 'ap-t1'
let hold: Promise<void> | null = null
let botReply: (() => Response) | null = null
const sent: Sent[] = []
const toasts: unknown[] = []
const views: unknown[] = []
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = <T extends HTMLElement = HTMLElement>(id: string): T => doc.getElementById(id) as T
const card = (section: string): HTMLElement => doc.querySelector<HTMLElement>(`#bot-config .cfg-card[data-section="${section}"]`)!
const tabs = (): string[] => [...doc.querySelectorAll<HTMLElement>('#cfg-tabs button')].map(tab => tab.textContent!)
const tab = (label: string): HTMLElement => [...doc.querySelectorAll<HTMLElement>('#cfg-tabs button')].find(entry => entry.textContent === label)!
const dotted = (): string[] => [...doc.querySelectorAll<HTMLElement>('#cfg-tabs button')].filter(entry => entry.querySelector('.cfg-dot')).map(entry => entry.textContent!)
const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
  input.value = text
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const change = (input: HTMLInputElement, text: string): void => {
  type(input, text)
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
}
const switchOf = (row: Element): HTMLButtonElement => row.querySelector<HTMLButtonElement>('[role="switch"]')!
const tool = (id: string): HTMLElement => card('tools').querySelector<HTMLElement>(`.cfg-tool[data-tool="${id}"]`)!
const role = (id: string): HTMLButtonElement => card('roles').querySelector<HTMLButtonElement>(`.cfg-roles button[data-role="${id}"]`)!
const save = (): HTMLButtonElement => byId<HTMLButtonElement>('cfg-save')
const of = (method: string, url: string): Sent[] => sent.filter(entry => entry.method === method && entry.url === url)
const open = async (target: Json, section?: string): Promise<void> => {
  const { openBotConfig } = await import('../client/bots-screen')
  openBotConfig(target as never, section as never)
  await flush()
}

beforeAll(async () => {
  const dialogProto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>
  dialogProto.showModal = function (this: HTMLDialogElement): void { this.open = true }
  dialogProto.close = function (this: HTMLDialogElement): void {
    if (!this.open) return
    this.open = false
    this.dispatchEvent(new window.Event('close'))
  }
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.HTMLElement.prototype.scrollTo = () => {}
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, HTMLDialogElement: window.HTMLDialogElement, HTMLInputElement: window.HTMLInputElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
    localStorage: window.localStorage, location: window.location, history: window.history, getComputedStyle: window.getComputedStyle,
    matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    EventSource: class { onmessage = null; onerror = null; close(): void {} },
    CSS: { escape: (value: string) => value },
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const payload = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Json
    if (method !== 'GET') sent.push({ method, url, body: payload })
    if (url === '/api/bots' && method === 'POST') return saveReply(payload)
    if (url.startsWith('/api/bots/') && method === 'PUT') return saveReply(payload)
    if (url === '/api/bots/test') { await hold; return Response.json({ id: 'test-1' }) }
    if (url === '/api/jobs/test-1/reply') { await hold; return Response.json({ id: 'test-2' }) }
    if (url === '/api/jobs/test-1' && method === 'PATCH') return Response.json({ id: 'test-1' })
    if (url.endsWith('/kill')) return Response.json({ ok: true })
    if (url === '/api/jobs/test-1/thread') return Response.json({ running: testRunning, messages: [{ role: 'user', kind: 'prompt', jobId: 'test-1', ts: 1, text: 'hello' }, ...(testAsks ? [{ role: 'assistant', kind: 'permission', jobId: 'test-1', requestId: 'r1', toolName: 'WebSearch', title: 'Biz research wants to search the web', description: '', command: null, target: null, plan: null, suppressAlways: false, state: 'pending' }] : []), ...(testApproval ? [{ role: 'assistant', kind: 'tool', jobId: 'test-1', title: 'mcp__shiki_apps__slack_post_message', detail: 'sales', input: '', result: '', resultIsError: false }, { role: 'assistant', kind: 'approval', jobId: 'test-1', approvalId: testApprovalId, app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: 'hi', editable: true, editFields: ['text'], fields: { channel: 'sales', text: 'hi' }, hasHidden: {}, approver: 'u-1', tool: 'mcp__shiki_apps__slack_post_message', input: '', test: true, state: 'pending' }] : []), ...(testRunning ? [] : [{ role: 'assistant', kind: 'text', jobId: 'test-1', text: 'Hi there.' }])] })
    if (url === '/api/jobs?chat=test-1') return Response.json({ jobs: [{ id: 'test-1', threadRoot: 'test-1', status: testRunning ? 'running' : 'done', startedAt: 1, endedAt: testRunning ? null : 2 }] })
    if (url === '/api/bots') return Response.json({ bots, recent: [], lastBotId: null, removed: [] })
    if (url.startsWith('/api/bots/') && botReply) return botReply()
    if (url.startsWith('/api/bots/')) return Response.json({ bot: bots.find(entry => entry.id === decodeURIComponent(url.slice('/api/bots/'.length))) })
    if (url === '/api/providers') return Response.json({ providers })
    if (url === '/api/policy') return Response.json({ policy: POLICY })
    if (url === '/api/chat/home') return Response.json({ ok: true, path: '/work' })
    if (url === '/api/projects') return Response.json({ projects: PROJECTS })
    if (url === '/api/history') return Response.json({ items: [{ kind: 'chat', id: 'c1', title: 'c1', updatedAt: 1, project: null, bot: 'grill', running: false, agents: [] }] })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    if (url.includes('/queue')) return Response.json({ items: [] })
    if (url === '/api/looks' && method === 'GET') return Response.json({ looks: myLooks })
    if (url === '/api/looks/make') return Response.json(makeReply)
    if (url === '/api/looks' && method === 'POST') {
      await lookHold
      const target = bots.find(entry => entry.id === payload.botId)
      const look = { kind: JSON.stringify(payload.shape) === JSON.stringify(CAT_SHAPE) ? CAT_KIND : OTHER_KIND, palette: (target?.look as Json | undefined)?.palette ?? 'lilac', shape: payload.shape }
      return Response.json({ kind: payload.shape === CAT_SHAPE || JSON.stringify(payload.shape) === JSON.stringify(CAT_SHAPE) ? CAT_KIND : OTHER_KIND, ...(target === undefined ? {} : { bot: { ...target, look, updatedAt: '2026-12-01T00:00:00Z' } }) })
    }
    if (url.startsWith('/api/looks/') && method === 'DELETE') return Response.json({ ok: true })
    return Response.json({})
  }) as typeof fetch
  addEventListener('quiet:toast', (event) => toasts.push((event as CustomEvent).detail))
  addEventListener('quiet:show', (event) => views.push((event as CustomEvent).detail))
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

beforeEach(async () => {
  bots = BOTS
  myLooks = []
  makeReply = { kind: CAT_KIND, shape: CAT_SHAPE }
  lookHold = null
  doc.getElementById('look-maker')?.remove()
  testRunning = true
  testAsks = false
  hold = null
  botReply = null
  saveReply = (payload) => Response.json({ bot: { ...payload, id: 'saved', power: 'talk', usable: true, unavailable: null } })
  for (const id of ['cfg-save-confirm', 'cfg-leave', 'bot-remove']) if (byId<HTMLDialogElement>(id).open) byId<HTMLDialogElement>(id).close()
  if (!byId('bot-config').hidden && !byId('cfg-discard').hidden) byId('cfg-discard').click()
  sent.length = 0
  toasts.length = 0
  views.length = 0
})

test('only signed-in AIs are offered', async () => {
  await open({ id: 'biz-preset' })
  expect(byId('bot-config').hidden).toBe(false)
  expect([...card('ai').querySelectorAll('.cfg-engine')].map(entry => entry.querySelector('.cfg-engine-name')!.textContent)).toEqual(['Claude', 'GLM', 'Codex'])
  expect(card('ai').querySelector('.cfg-engine[aria-checked="true"]')?.getAttribute('data-engine')).toBe('claude')
  expect([...byId<HTMLSelectElement>('cfg-model').options].map(option => option.value)).toEqual(['sonnet', 'opus', 'haiku'])
})

test('codex forces Full access and admin-only sharing', async () => {
  await open({ id: 'biz-preset' })
  const codex = card('ai').querySelector<HTMLElement>('.cfg-engine[data-engine="codex"]')!
  expect(codex.title).toBe('Codex bots always edit projects and run commands, which is off for Biz.')
  codex.click()
  await flush()
  expect(switchOf(tool('edit')).getAttribute('aria-checked')).toBe('true')
  expect(role('biz').getAttribute('aria-pressed')).toBe('false')
  expect(role('biz').disabled).toBe(true)
  expect(byId('cfg-power').textContent).toBe('Full access')
  const notice = card('ai').querySelector<HTMLElement>('.cfg-notice')!
  expect(notice.hidden).toBe(false)
  expect(notice.querySelector('span')!.textContent).toBe('Codex bots always edit projects and run commands, which is off for Biz in Tools and access. Biz was removed from Who can use it.')
  notice.querySelector('button')!.click()
  await flush()
  expect(card('ai').querySelector('.cfg-engine[aria-checked="true"]')?.getAttribute('data-engine')).toBe('claude')
  expect(role('biz').getAttribute('aria-pressed')).toBe('true')
  expect(switchOf(tool('edit')).getAttribute('aria-checked')).toBe('false')
  expect(card('ai').querySelector<HTMLElement>('.cfg-notice')!.hidden).toBe(true)
})

test('a personal bot shows five sections and only its preset\'s tools', async () => {
  await open({ id: 'grill' })
  expect(tabs()).toEqual(['Identity', 'Instructions', 'AI and model', 'Tools', 'Can ask'])
  expect([...doc.querySelectorAll('#bot-config .cfg-card')].map(entry => entry.getAttribute('data-section'))).toEqual(['identity', 'instructions', 'ai', 'tools', 'ask'])
  expect(byId('cfg-save').textContent).toBe('Save bot')
  expect(card('ai').querySelectorAll('.cfg-engine')).toHaveLength(0)
  expect(card('identity').querySelector('.cfg-made-from')?.textContent).toBe('Biz research')
  expect([...card('tools').querySelectorAll<HTMLElement>('.cfg-tool')].filter(row => switchOf(row).disabled).map(row => row.dataset.tool)).toEqual(['edit'])
  expect(card('tools').querySelector('.cfg-card-head .cfg-hint')?.textContent).toBe('Your bot can use the tools the Biz research allows. You can turn any of them off.')
  expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('true')
  expect(tool('edit').querySelector('.cfg-why')?.textContent).toBe('Not in the Biz research')
  expect([...byId<HTMLSelectElement>('cfg-model').options].map(option => option.value)).toEqual(['sonnet', 'opus'])
  expect(card('ai').querySelector('.cfg-ai-note')?.textContent).toBe('The Biz research allows sonnet and opus.')
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Grill me harder.')
  save().click()
  await flush()
  const put = of('PUT', '/api/bots/grill')
  expect(put).toHaveLength(1)
  expect(Object.keys(put[0]!.body).sort()).toEqual(['apps', 'canAsk', 'description', 'instructions', 'look', 'name', 'starters', 'tools'])
  expect(put[0]!.body.instructions).toBe('Grill me harder.')
})

test('a personal bot can turn off a tool its preset allows', async () => {
  await open({ id: 'grill' })
  switchOf(tool('web')).click()
  expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('false')
  expect(tool('web').querySelector('.cfg-why')).toBeNull()
  expect(dotted()).toEqual(['Tools'])
  expect(byId('cfg-power').textContent).toBe('Reads files')
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/grill')[0]!.body.tools).toEqual({ read: true, edit: false, web: false })
})

test('editing marks the section unsaved and Discard restores', async () => {
  await open({ id: 'biz-preset' })
  expect(dotted()).toEqual([])
  expect(byId('cfg-unsaved').hidden).toBe(true)
  expect(save().disabled).toBe(true)
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Answer only from the docs.')
  expect(dotted()).toEqual(['Instructions'])
  expect(byId('cfg-unsaved').textContent).toBe('1 unsaved change')
  expect(byId('cfg-instructions-count').textContent).toBe('26 / 4,000')
  expect(save().disabled).toBe(false)
  switchOf(tool('web')).click()
  expect(dotted()).toEqual(['Instructions', 'Tools'])
  expect(byId('cfg-unsaved').textContent).toBe('2 unsaved changes')
  byId('cfg-discard').click()
  await flush()
  expect(byId<HTMLTextAreaElement>('cfg-instructions').value).toBe('Answer from the docs.')
  expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('true')
  expect(dotted()).toEqual([])
  expect(byId('cfg-toast').hidden).toBe(false)
  expect(byId('cfg-toast').textContent).toBe('Changes discarded.Undo')
  byId('cfg-toast').querySelector('button')!.click()
  expect(byId<HTMLTextAreaElement>('cfg-instructions').value).toBe('Answer only from the docs.')
  expect(dotted()).toEqual(['Instructions', 'Tools'])
  expect(byId('cfg-toast').hidden).toBe(true)
  byId('cfg-discard').click()
  expect(byId('cfg-toast').hidden).toBe(false)
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'A newer edit.')
  expect(byId('cfg-toast').hidden).toBe(true)
  expect(sent).toEqual([])
})

test('a test chat waiting on an approval card leaves an open edit alone between polls', async () => {
  testApproval = true
  await open({ id: 'biz-preset' })
  const chat = byId('test-chat')
  type(byId<HTMLTextAreaElement>('tc-input'), 'hello')
  chat.querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
  await flush()
  expect(chat.querySelector('.tc-status')?.textContent).toBe('Waiting for your OK')
  expect(chat.textContent).not.toContain('mcp__shiki_apps__slack_post_message')
  const reply = chat.querySelector('.tc-bot')
  ;[...chat.querySelectorAll<HTMLButtonElement>('.approve-actions button')].find(entry => entry.textContent === 'Edit')!.click()
  const area = chat.querySelector<HTMLTextAreaElement>('.approve textarea')!
  expect(doc.activeElement).toBe(area)
  await new Promise(resolve => setTimeout(resolve, 1800))
  await flush()
  expect(chat.querySelector('.tc-bot')).toBe(reply)
  expect(doc.activeElement).toBe(area)
  testApproval = false
  chat.querySelector<HTMLButtonElement>('.tc-restart')!.click()
  await flush()
})

test('Stop in a test chat takes the buttons off the pending card at once', async () => {
  testApproval = true
  testApprovalId = 'ap-t2'
  await open({ id: 'biz-preset' })
  const chat = byId('test-chat')
  type(byId<HTMLTextAreaElement>('tc-input'), 'hello')
  chat.querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
  await flush()
  expect(chat.querySelector('.approve .approve-actions')).not.toBeNull()
  chat.querySelector<HTMLButtonElement>('.tc-send')!.click()
  expect(chat.querySelector('.approve .approve-actions')).toBeNull()
  expect(chat.querySelector('.approve .approve-done')?.textContent).toBe('Expired')
  await flush()
  expect(of('POST', '/api/jobs/test-1/kill')).toHaveLength(1)
  testApproval = false
  testApprovalId = 'ap-t1'
  chat.querySelector<HTMLButtonElement>('.tc-restart')!.click()
  await flush()
})

test('Test chat turn status reads Waiting for your OK while a permission request is pending, then goes back to Thinking', async () => {
  testAsks = true
  await open({ id: 'biz-preset' })
  const chat = byId('test-chat')
  type(byId<HTMLTextAreaElement>('tc-input'), 'hello')
  chat.querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
  await flush()
  expect(chat.querySelector('.tc-ask-title')?.textContent).toBe('Biz research wants to search the web')
  expect(chat.querySelector('.tc-status')?.textContent).toBe('Waiting for your OK')
  testAsks = false
  chat.querySelector<HTMLButtonElement>('.tc-ask-yes')!.click()
  await flush()
  expect(of('POST', '/api/jobs/test-1/permission').map(entry => entry.body)).toEqual([{ requestId: 'r1', decision: 'allow_once' }])
  expect(chat.querySelector('.tc-ask')).toBeNull()
  expect(chat.querySelector('.tc-status')?.textContent).toStartWith('Thinking · ')
  chat.querySelector<HTMLButtonElement>('.tc-restart')!.click()
  await flush()
})

test('Test chat posts the draft and restart deletes the test thread', async () => {
  testRunning = false
  await open({ id: 'biz-preset' })
  const chat = byId('test-chat')
  expect(chat.querySelector('.tc-as')?.textContent).toBe('Test as Biz')
  expect([...chat.querySelectorAll('.tc-starter')].map(entry => entry.textContent)).toEqual(['How is Acme using us?'])
  expect(chat.querySelector<HTMLButtonElement>('.tc-restart')!.disabled).toBe(true)
  expect(chat.querySelector('.tc-foot')?.textContent).toBe('Not saved to history. Uses real AI time; connectors run read-only.')
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Unsaved words.')
  type(byId<HTMLTextAreaElement>('tc-input'), 'hello')
  chat.querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
  await flush()
  const [post] = of('POST', '/api/bots/test')
  expect(post!.body).toMatchObject({ message: 'hello', cwd: '/work', role: 'biz', draft: { name: 'Biz research', kind: 'preset', instructions: 'Unsaved words.', roles: ['admin', 'biz'], engine: 'claude' } })
  expect(chat.querySelector('.tc-turns')?.textContent).toContain('Hi there.')
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Changed again.')
  expect(chat.querySelector<HTMLElement>('.tc-note')!.hidden).toBe(false)
  expect(chat.querySelector('.tc-note span')?.textContent).toBe('You changed Instructions since this test started. Replies below used the old settings.')
  chat.querySelector<HTMLButtonElement>('.tc-restart')!.click()
  await flush()
  expect(of('PATCH', '/api/jobs/test-1').map(entry => entry.body)).toEqual([{ deleted: true }])
  expect(chat.querySelector('.tc-turns')?.textContent).not.toContain('Hi there.')
  expect(chat.querySelector<HTMLButtonElement>('.tc-restart')!.disabled).toBe(true)
})

test('Test chat cannot send while a reply runs', async () => {
  await open({ id: 'biz-preset' })
  const chat = byId('test-chat')
  const form = chat.querySelector<HTMLFormElement>('.tc-composer')!
  type(byId<HTMLTextAreaElement>('tc-input'), 'hello')
  form.requestSubmit()
  await flush()
  expect(chat.querySelector('.tc-send')?.getAttribute('data-mode')).toBe('stop')
  type(byId<HTMLTextAreaElement>('tc-input'), 'again')
  byId('tc-input').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  form.requestSubmit()
  await flush()
  expect(of('POST', '/api/bots/test')).toHaveLength(1)
  expect(of('POST', '/api/jobs/test-1/reply')).toHaveLength(0)
  chat.querySelector<HTMLButtonElement>('.tc-send')!.click()
  await flush()
  expect(of('POST', '/api/jobs/test-1/kill')).toHaveLength(1)
})

test('a draft copy starts with an empty name and Save disabled', async () => {
  await open({ draftFrom: 'biz-preset' })
  const name = byId<HTMLInputElement>('cfg-name-input')
  expect(name.value).toBe('')
  expect(doc.activeElement).toBe(name)
  expect(byId<HTMLTextAreaElement>('cfg-instructions').value).toBe('Answer from the docs.')
  expect(save().disabled).toBe(true)
  type(name, 'Biz research two')
  expect(save().disabled).toBe(false)
  save().click()
  await flush()
  expect(of('POST', '/api/bots')[0]!.body).toMatchObject({ name: 'Biz research two', kind: 'preset', roles: ['admin', 'biz'], instructions: 'Answer from the docs.' })
  await open({ blank: true })
  expect(byId<HTMLInputElement>('cfg-name-input').value).toBe('')
  expect(card('ai').querySelector('.cfg-engine[aria-checked="true"]')?.getAttribute('data-engine')).toBe('claude')
  expect(byId('cfg-power').textContent).toBe('Talk only')
  expect([...card('roles').querySelectorAll('.cfg-roles button[aria-pressed="true"]')].map(entry => entry.getAttribute('data-role'))).toEqual(['bots', 'admin'])
})

test('a blank preset doesn\'t open with the roles error', async () => {
  await open({ blank: true })
  expect(byId('cfg-roles-error').hidden).toBe(true)
  expect(card('roles').querySelector('.cfg-roles')?.hasAttribute('data-error')).toBe(false)
  expect(dotted()).toEqual([])
  expect(save().disabled).toBe(true)
  type(byId<HTMLInputElement>('cfg-name-input'), 'Ops notes')
  expect(byId('cfg-roles-error').hidden).toBe(false)
  expect(card('roles').querySelector('.cfg-roles')?.hasAttribute('data-error')).toBe(true)
  expect(tab('Who can use it').querySelector('.cfg-dot')?.hasAttribute('data-error')).toBe(true)
  expect(save().disabled).toBe(true)
  role('po').click()
  expect(byId('cfg-roles-error').hidden).toBe(true)
  expect(save().disabled).toBe(false)
})

test('a retired model asks for another', async () => {
  bots = BOTS.map(entry => entry.id === 'super-dev' ? { ...entry, model: 'sonnet-4' } : entry)
  await open({ id: 'super-dev' })
  const model = byId<HTMLSelectElement>('cfg-model')
  expect([...model.options].map(option => option.value)).toEqual(['sonnet', 'opus', 'haiku'])
  expect(model.selectedIndex).toBe(-1)
  expect(byId('cfg-model-error').hidden).toBe(false)
  expect(byId('cfg-model-error').textContent).toBe('sonnet-4 was retired. Pick another model.')
  expect(tab('AI and model').querySelector('.cfg-dot')?.hasAttribute('data-error')).toBe(true)
  type(byId<HTMLTextAreaElement>('cfg-desc'), 'Writes code')
  expect(save().disabled).toBe(true)
  change(model as unknown as HTMLInputElement, 'opus')
  expect(byId('cfg-model-error').hidden).toBe(true)
  expect(save().disabled).toBe(false)
  byId('cfg-discard').click()
  bots = BOTS.map(entry => entry.id === 'grill' ? { ...entry, presetId: 'po-preset', model: 'sonnet-4' } : entry)
  await open({ id: 'grill' })
  expect(byId('cfg-model-error').textContent).toBe('sonnet-4 was retired. Pick another model.')
  expect([...model.options].map(option => option.value)).toEqual([''])
  expect(model.disabled).toBe(false)
})

test('a model given by its full ID is not called retired', async () => {
  bots = BOTS.map(entry => entry.id === 'super-dev' ? { ...entry, model: 'claude-sonnet-4-5-20250929' } : entry.id === 'market' ? { ...entry, model: 'glm-4.6' } : entry)
  await open({ id: 'super-dev' })
  const model = byId<HTMLSelectElement>('cfg-model')
  expect(byId('cfg-model-error').hidden).toBe(true)
  expect(model.value).toBe('claude-sonnet-4-5-20250929')
  expect([...model.options].map(option => option.value)).toEqual(['claude-sonnet-4-5-20250929', 'sonnet', 'opus', 'haiku'])
  type(byId<HTMLTextAreaElement>('cfg-desc'), 'Writes code')
  expect(save().disabled).toBe(false)
  byId('cfg-discard').click()
  const glm = providers.find(entry => entry.id === 'glm')! as Json
  glm.modelsLive = false
  try {
    await open({ id: 'market' })
    expect(byId('cfg-model-error').hidden).toBe(true)
    expect(model.value).toBe('glm-4.6')
  } finally { delete glm.modelsLive }
})

test('the model select offers Default when the model is unset', async () => {
  bots = BOTS.map(entry => entry.id === 'grill' ? { ...entry, model: null } : entry)
  await open({ id: 'grill' })
  const model = byId<HTMLSelectElement>('cfg-model')
  expect([...model.options].map(option => option.textContent)).toEqual(['Default', 'sonnet', 'opus'])
  expect(model.selectedIndex).toBe(0)
  await open({ id: 'shikidan' })
  expect(model.options[0]?.textContent).toBe('Default')
  expect(model.selectedIndex).toBe(0)
})

test('a project that no longer exists is struck through', async () => {
  bots = BOTS.map(entry => entry.id === 'biz-preset' ? { ...entry, projects: ['proj-eiz', 'proj-gone'], missingProjects: ['proj-gone'] } : entry)
  await open({ id: 'biz-preset' })
  const chip = (name: string): HTMLButtonElement => tool('read').querySelector<HTMLButtonElement>(`.cfg-project[data-project="proj-${name}"]`)!
  expect(chip('gone').querySelector('s')?.textContent).toBe('proj-gone')
  expect(chip('gone').querySelector('.cfg-gone')?.textContent).toBe('No longer exists')
  expect(chip('eiz').querySelector('.cfg-gone')).toBeNull()
  expect(chip('gone').disabled).toBe(false)
  chip('gone').click()
  expect(chip('gone').getAttribute('aria-pressed')).toBe('false')
  expect(chip('gone').disabled).toBe(true)
})

test('a ticked project that no longer exists disables Save', async () => {
  bots = BOTS.map(entry => entry.id === 'biz-preset' ? { ...entry, projects: ['proj-eiz', 'proj-gone'], missingProjects: ['proj-gone'] } : entry)
  await open({ id: 'biz-preset' })
  type(byId<HTMLTextAreaElement>('cfg-desc'), 'Answers from the docs')
  expect(save().disabled).toBe(true)
  expect(tab('Tools').querySelector('.cfg-dot')?.hasAttribute('data-error')).toBe(true)
  tool('read').querySelector<HTMLButtonElement>('.cfg-project[data-project="proj-gone"]')!.click()
  expect(save().disabled).toBe(false)
  expect(tab('Tools').querySelector('.cfg-dot')?.hasAttribute('data-error')).toBe(false)
})

test('Read locks on while Edit is on', async () => {
  await open({ blank: true })
  expect(switchOf(tool('read')).getAttribute('aria-checked')).toBe('false')
  switchOf(tool('edit')).click()
  expect(switchOf(tool('read')).getAttribute('aria-checked')).toBe('true')
  expect(switchOf(tool('read')).disabled).toBe(true)
  switchOf(tool('edit')).click()
  expect(switchOf(tool('read')).getAttribute('aria-checked')).toBe('true')
  expect(switchOf(tool('read')).disabled).toBe(false)
})

test('the header says when the bot was last saved', async () => {
  bots = BOTS.map(entry => ['biz-preset', 'grill'].includes(entry.id) ? { ...entry, updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() } : entry)
  await open({ id: 'biz-preset' })
  expect(byId('cfg-used').textContent).toBe('Used by 1 bot and 1 chat · Last saved by you, 2 days ago')
  await open({ id: 'grill' })
  expect(byId('cfg-used').textContent).not.toContain('Last saved')
  await open({ id: 'super-dev' })
  expect(byId('cfg-used').textContent).not.toContain('Last saved')
  await open({ draftFrom: 'biz-preset' })
  expect(byId('cfg-used').textContent).not.toContain('Last saved')
})

test('a duplicate preset name shows inline', async () => {
  saveReply = () => Response.json({ error: 'A preset called PO preset already exists.', field: 'name' }, { status: 400 })
  await open({ id: 'biz-preset' })
  type(byId<HTMLInputElement>('cfg-name-input'), 'PO preset')
  save().click()
  await flush()
  expect(byId('cfg-name-error').hidden).toBe(false)
  expect(byId('cfg-name-error').textContent).toBe('A preset called PO preset already exists.')
  expect(byId('cfg-name-input').getAttribute('aria-invalid')).toBe('true')
  expect(dotted()).toEqual(['Identity'])
  expect(tab('Identity').querySelector('.cfg-dot')?.hasAttribute('data-error')).toBe(true)
  saveReply = () => Response.json({ error: 'boom' }, { status: 500 })
  type(byId<HTMLInputElement>('cfg-name-input'), 'Biz research 2')
  save().click()
  await flush()
  expect(byId('cfg-banner').hidden).toBe(false)
  expect(byId('cfg-banner').textContent).toContain('Couldn’t save. Your changes are kept.')
  expect(byId<HTMLInputElement>('cfg-name-input').value).toBe('Biz research 2')
})

test('Save confirms when tools change and bots were made from the preset', async () => {
  await open({ id: 'biz-preset' })
  switchOf(tool('web')).click()
  save().click()
  await flush()
  const dialog = byId<HTMLDialogElement>('cfg-save-confirm')
  expect(dialog.open).toBe(true)
  expect(of('PUT', '/api/bots/biz-preset')).toHaveLength(0)
  expect(dialog.querySelector('#cfg-save-head')?.textContent).toBe('Save Biz research?')
  expect([...dialog.querySelectorAll('.cfg-confirm-row')].map(row => row.textContent)).toEqual(['Biz grill botYou'])
  expect(byId('cfg-save-go').textContent).toBe('Save preset')
  byId('cfg-save-go').click()
  await flush()
  expect(dialog.open).toBe(false)
  expect(of('PUT', '/api/bots/biz-preset')[0]!.body).toMatchObject({ tools: { read: true, edit: false, web: false }, kind: 'preset' })
})

test('Try again on the save banner asks again before saving over bots made from the preset', async () => {
  saveReply = () => Response.json({ error: 'boom' }, { status: 500 })
  await open({ id: 'biz-preset' })
  switchOf(tool('web')).click()
  save().click()
  await flush()
  byId('cfg-save-go').click()
  await flush()
  expect(byId('cfg-banner').hidden).toBe(false)
  byId('cfg-banner').querySelector('button')!.click()
  await flush()
  expect(byId<HTMLDialogElement>('cfg-save-confirm').open).toBe(true)
  expect(of('PUT', '/api/bots/biz-preset')).toHaveLength(1)
})

test('Codex Undo keeps edits made after picking Codex', async () => {
  bots = BOTS.map(entry => entry.id === 'biz-preset' ? { ...entry, tools: { read: true, edit: false, web: false } } : entry)
  await open({ id: 'biz-preset' })
  card('ai').querySelector<HTMLElement>('.cfg-engine[data-engine="codex"]')!.click()
  await flush()
  expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('true')
  type(byId<HTMLTextAreaElement>('cfg-desc'), 'Typed after Codex')
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Also typed after Codex.')
  card('ai').querySelector<HTMLElement>('.cfg-notice button')!.click()
  await flush()
  expect(card('ai').querySelector('.cfg-engine[aria-checked="true"]')?.getAttribute('data-engine')).toBe('claude')
  expect(role('biz').getAttribute('aria-pressed')).toBe('true')
  expect(switchOf(tool('edit')).getAttribute('aria-checked')).toBe('false')
  expect(byId<HTMLTextAreaElement>('cfg-desc').value).toBe('Typed after Codex')
  expect(byId<HTMLTextAreaElement>('cfg-instructions').value).toBe('Also typed after Codex.')
  expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('false')
  save().click()
  await flush()
  byId('cfg-save-go').click()
  await flush()
  expect(of('PUT', '/api/bots/biz-preset')[0]!.body).toMatchObject({ engine: 'claude', description: 'Typed after Codex', instructions: 'Also typed after Codex.', tools: { read: true, edit: false, web: false }, roles: ['admin', 'biz'] })
})

test('Codex Undo turns off a tool a restored role can\'t have', async () => {
  const biz = POLICY.biz as Record<string, unknown>
  biz.web = 'off'
  bots = BOTS.map(entry => entry.id === 'biz-preset' ? { ...entry, tools: { read: true, edit: false, web: true } } : entry)
  try {
    await open({ id: 'biz-preset' })
    card('ai').querySelector<HTMLElement>('.cfg-engine[data-engine="codex"]')!.click()
    await flush()
    card('ai').querySelector<HTMLElement>('.cfg-notice button')!.click()
    await flush()
    expect(role('biz').getAttribute('aria-pressed')).toBe('true')
    expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('false')
    expect(switchOf(tool('web')).disabled).toBe(true)
  } finally { biz.web = 'ask' }
})

const otherAisNote = () => [...card('ai').querySelectorAll<HTMLElement>('.cfg-note')].find(entry => entry.textContent === 'Other AIs use their own default model.')!

test('the AI card is an ordered checklist: first is default, Make default moves one first, the last one can\'t be unticked', async () => {
  await open({ id: 'biz-preset' })
  const engine = (id: string) => card('ai').querySelector<HTMLElement>(`.cfg-engine[data-engine="${id}"]`)!
  const order = () => [...card('ai').querySelectorAll<HTMLElement>('.cfg-engine[aria-checked="true"]')].map(entry => entry.dataset.engine)
  expect(engine('claude').disabled).toBe(true)
  expect(card('ai').querySelector('.cfg-engine-default')?.textContent).toBe('default')
  engine('glm').click()
  await flush()
  expect(order()).toEqual(['claude', 'glm'])
  expect(engine('claude').disabled).toBe(false)
  expect(card('ai').querySelectorAll('.cfg-engine-make')).toHaveLength(1)
  expect(otherAisNote().hidden).toBe(false)
  card('ai').querySelector<HTMLElement>('.cfg-engine-make[data-make-default="glm"]')!.click()
  await flush()
  expect(order()).toEqual(['glm', 'claude'])
  expect(card('ai').querySelector('.cfg-engine-default')?.parentElement?.querySelector('.cfg-engine')?.getAttribute('data-engine')).toBe('glm')
  save().click()
  await flush()
  byId('cfg-save-go').click()
  await flush()
  expect(of('PUT', '/api/bots/biz-preset')[0]!.body).toMatchObject({ engine: 'glm', engines: ['glm', 'claude'] })
})

test('a bot saved before the list existed shows its engine as the only entry', async () => {
  await open({ id: 'biz-preset' })
  expect([...card('ai').querySelectorAll('.cfg-engine[aria-checked="true"]')]).toHaveLength(1)
  expect(otherAisNote().hidden).toBe(true)
})

test('a Codex bot\'s Web switch is locked', async () => {
  bots = BOTS.map(entry => entry.id === 'biz-preset' ? { ...entry, tools: { read: true, edit: false, web: false } } : entry)
  await open({ id: 'biz-preset' })
  expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('false')
  card('ai').querySelector<HTMLElement>('.cfg-engine[data-engine="codex"]')!.click()
  card('ai').querySelector<HTMLElement>('.cfg-engine[data-engine="claude"]')!.click()
  await flush()
  for (const name of ['read', 'edit', 'web']) {
    expect(switchOf(tool(name)).getAttribute('aria-checked')).toBe('true')
    expect(switchOf(tool(name)).disabled).toBe(true)
  }
  expect(tool('web').textContent).toContain('Always on for Codex bots')
  expect(tool('edit').querySelector('.cfg-why')?.textContent).toBe('Always on for Codex bots')
  expect(card('tools').querySelector('.cfg-picker')?.textContent).toContain('· Web')
  save().click()
  await flush()
  byId('cfg-save-go').click()
  await flush()
  expect(of('PUT', '/api/bots/biz-preset')[0]!.body).toMatchObject({ engine: 'codex', tools: { read: true, edit: true, web: true } })
  await open({ id: 'codex-mine' })
  expect(card('tools').querySelector('.cfg-card-head .cfg-hint')?.textContent).toBe('Your bot can use the tools the Codex preset allows. Codex bots always have all of them on.')
  for (const name of ['read', 'edit', 'web']) {
    expect(switchOf(tool(name)).getAttribute('aria-checked')).toBe('true')
    expect(switchOf(tool(name)).disabled).toBe(true)
  }
  expect(tool('web').textContent).toContain('Always on for Codex bots')
  expect(tool('edit').querySelector('.cfg-why')?.textContent).toBe('Always on for Codex bots')
})

test('a blank bot on Codex starts with every tool on', async () => {
  const removed = providers.splice(0, 2)
  try {
    await open({ blank: true })
    expect(card('ai').querySelector('.cfg-engine[aria-checked="true"]')?.getAttribute('data-engine')).toBe('codex')
    for (const name of ['read', 'edit', 'web']) expect(switchOf(tool(name)).getAttribute('aria-checked')).toBe('true')
  } finally { providers.unshift(...removed) }
})

test('discarding refills the text fields', async () => {
  await open({ id: 'biz-preset' })
  const name = byId<HTMLInputElement>('cfg-name-input')
  type(name, 'Renamed')
  byId('cfg-discard').click()
  expect(name.value).toBe('Biz research')
  byId('cfg-toast').querySelector('button')!.click()
  expect(name.value).toBe('Renamed')
  byId('cfg-back').click()
  await flush()
  byId('cfg-leave-discard').click()
  await flush()
  expect(byId('bot-config').hidden).toBe(true)
  expect(name.value).toBe('Biz research')
})

test('an unchanged unnamed draft shows no change note after the first message', async () => {
  testRunning = false
  await open({ blank: true })
  const chat = byId('test-chat')
  type(byId<HTMLTextAreaElement>('tc-input'), 'hello')
  chat.querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
  await flush()
  expect(of('POST', '/api/bots/test')[0]!.body).toMatchObject({ draft: { name: 'New bot' } })
  expect(chat.querySelector<HTMLElement>('.tc-note')!.hidden).toBe(true)
})

test('a reply that lands after Restart is ignored', async () => {
  testRunning = false
  await open({ id: 'biz-preset' })
  const chat = byId('test-chat')
  const sendText = async (text: string): Promise<void> => {
    type(byId<HTMLTextAreaElement>('tc-input'), text)
    chat.querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
    await flush()
  }
  await sendText('hello')
  let release = (): void => {}
  hold = new Promise(resolve => { release = resolve })
  await sendText('again')
  chat.querySelector<HTMLButtonElement>('.tc-restart')!.click()
  await flush()
  hold = null
  release()
  await flush()
  expect(chat.querySelector('.tc-turns')?.textContent).not.toContain('Hi there.')
  expect(of('POST', '/api/jobs/test-2/kill')).toHaveLength(1)
  await sendText('fresh start')
  expect(of('POST', '/api/bots/test')).toHaveLength(2)
})

test('opening another bot on phone goes back to Settings', async () => {
  await open({ id: 'biz-preset' })
  byId('bot-config').querySelector<HTMLElement>('.cfg-phone-tabs [data-pane="test"]')!.click()
  expect(byId('bot-config').dataset.pane).toBe('test')
  await open({ id: 'super-dev' })
  expect(byId('bot-config').dataset.pane).toBe('settings')
  expect(byId('bot-config').querySelector('.cfg-phone-tabs [data-pane="settings"]')?.getAttribute('aria-selected')).toBe('true')
})

test('the description stays one paragraph', async () => {
  await open({ id: 'biz-preset' })
  const description = byId<HTMLTextAreaElement>('cfg-desc')
  const enter = new window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
  description.dispatchEvent(enter)
  expect(enter.defaultPrevented).toBe(true)
  const composing = new window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true })
  description.dispatchEvent(composing)
  expect(composing.defaultPrevented).toBe(false)
  type(description, 'Answers from sales docs\n\nand product notes.')
  expect(description.value).toBe('Answers from sales docs and product notes.')
  expect(byId('cfg-desc-count').textContent).toBe('42 / 80')
})

test('text-only edits save without a confirm', async () => {
  await open({ id: 'biz-preset' })
  type(byId<HTMLTextAreaElement>('cfg-desc'), 'Answers from sales docs.')
  expect(byId('cfg-desc-count').textContent).toBe('24 / 80')
  save().click()
  expect(save().textContent).toBe('Saving…')
  expect(save().disabled).toBe(true)
  await flush()
  expect(byId<HTMLDialogElement>('cfg-save-confirm').open).toBe(false)
  expect(of('PUT', '/api/bots/biz-preset')[0]!.body).toMatchObject({ description: 'Answers from sales docs.' })
  expect(save().textContent).toBe('Save preset')
  expect(save().disabled).toBe(true)
})

test('leaving with unsaved changes names the sections', async () => {
  await open({ id: 'biz-preset' })
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Changed.')
  switchOf(tool('web')).click()
  byId('cfg-back').click()
  await flush()
  const dialog = byId<HTMLDialogElement>('cfg-leave')
  expect(dialog.open).toBe(true)
  expect(byId('cfg-leave-body').textContent).toBe('Your changes to Instructions and Tools will be lost. The test chat is cleared either way.')
  byId('cfg-leave-stay').click()
  expect(byId('bot-config').hidden).toBe(false)
  byId('new-chat').click()
  await flush()
  expect(dialog.open).toBe(true)
  expect(byId('bot-config').hidden).toBe(false)
  byId('cfg-leave-discard').click()
  await flush()
  expect(byId('bot-config').hidden).toBe(true)
  expect(byId('welcome').hidden).toBe(false)
})

test('a sidebar chat opened with unsaved changes waits for the leave confirm', async () => {
  await open({ id: 'biz-preset' })
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Changed.')
  const row = doc.querySelector<HTMLElement>('#sidebar-list .sb-row[data-key="bot:grill"]')!
  row.click()
  await flush()
  const dialog = byId<HTMLDialogElement>('cfg-leave')
  expect(dialog.open).toBe(true)
  expect(doc.body.dataset.chat).toBeUndefined()
  expect(location.search).not.toContain('chat=')
  byId('cfg-leave-stay').click()
  expect(byId('bot-config').hidden).toBe(false)
  expect(doc.body.dataset.chat).toBeUndefined()
  row.click()
  await flush()
  byId('cfg-leave-discard').click()
  await flush()
  expect(byId('bot-config').hidden).toBe(true)
  expect(doc.body.dataset.chat).toBe('c1')
  expect(byId('conversation').hidden).toBe(false)
})

test('opening a terminal from the sidebar with unsaved changes asks first', async () => {
  await open({ id: 'biz-preset' })
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Changed.')
  doc.querySelector<HTMLButtonElement>('#sidebar .sb-new[data-live]')!.click()
  await flush()
  expect(byId<HTMLDialogElement>('cfg-leave').open).toBe(true)
  expect(doc.body.dataset.live).not.toBe('true')
  expect(sent.filter(entry => entry.url.startsWith('/api/terminals'))).toEqual([])
  byId('cfg-leave-stay').click()
  expect(byId('bot-config').hidden).toBe(false)
  expect(doc.body.dataset.live).not.toBe('true')
})

test('starting a chat from the sidebar asks once and keeps the picked bot', async () => {
  await open({ id: 'biz-preset' })
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Changed.')
  const picks: unknown[] = []
  const record = (event: Event): void => { picks.push((event as CustomEvent).detail) }
  addEventListener('quiet:pick-bot', record)
  const { startChat } = await import('../client/sidebar')
  startChat('super-dev')
  await flush()
  expect(byId<HTMLDialogElement>('cfg-leave').open).toBe(true)
  expect(picks).toEqual([])
  byId('cfg-leave-discard').click()
  await flush()
  removeEventListener('quiet:pick-bot', record)
  expect(byId('welcome').hidden).toBe(false)
  expect(byId<HTMLDialogElement>('cfg-leave').open).toBe(false)
  expect(picks).toEqual([{ botId: 'super-dev' }])
})

test('limits clamp out-of-range values and say so', async () => {
  await open({ id: 'biz-preset' })
  const limit = (id: string): HTMLElement => card('limits').querySelector<HTMLElement>(`.cfg-limit[data-limit="${id}"]`)!
  const minutes = limit('maxRunMinutes').querySelector('input')!
  change(minutes, '45')
  expect(minutes.value).toBe('30')
  expect(limit('maxRunMinutes').querySelector('.cfg-limit-note')?.textContent).toBe('Set to 30, the most allowed.')
  expect(limit('generalAsks').textContent).toContain('Questions to other bots')
  expect(limit('generalAsks').textContent).toContain('Per answer, across all bots it asks.')
  const asks = limit('generalAsks').querySelector('input')!
  limit('generalAsks').querySelector<HTMLButtonElement>('.cfg-plus')!.click()
  expect(asks.value).toBe('4')
  change(asks, '-2')
  expect(asks.value).toBe('0')
  expect(limit('generalAsks').querySelector('.cfg-limit-note')?.textContent).toBe('Set to 0, the least allowed.')
  expect(limit('answersPerDay').querySelector('input')!.value).toBe('0')
  expect(dotted()).toEqual(['Limits'])
})

test('the member-facing rows render Off and disabled', async () => {
  await open({ id: 'biz-preset' }, 'roles')
  const rows = (): HTMLElement[] => [...card('roles').querySelectorAll<HTMLElement>('.cfg-toggle')]
  expect(rows().map(row => row.querySelector('.cfg-toggle-name')!.textContent)).toEqual(['People can make their own bot from it', 'Start new Biz people here'])
  expect(rows().every(row => switchOf(row).disabled && switchOf(row).getAttribute('aria-checked') === 'false')).toBe(true)
  await open({ id: 'super-dev' })
  expect(rows().map(row => row.querySelector('.cfg-toggle-name')!.textContent)).toEqual(['Start new Biz, PO and Dev people here'])
  expect(card('limits')).toBeTruthy()
  expect(byId('cfg-save').textContent).toBe('Save')
})

test('a Full-access bot with no project can save', async () => {
  await open({ id: 'super-dev' })
  for (const name of ['biz', 'po', 'dev']) role(name).click()
  switchOf(tool('edit')).click()
  expect(byId('cfg-power').textContent).toBe('Full access')
  expect(tool('read').querySelectorAll('.cfg-project[aria-pressed="true"]')).toHaveLength(0)
  expect(tool('read').querySelector<HTMLElement>('.cfg-error')!.hidden).toBe(true)
  expect(save().disabled).toBe(false)
  switchOf(tool('edit')).click()
  expect(tool('read').querySelector<HTMLElement>('.cfg-error')!.hidden).toBe(false)
  expect(save().disabled).toBe(true)
})

test('a general bot\'s roles row starts with Bots, ticked when the bot has no Bots field; Bots only is valid and nothing ticked asks for one', async () => {
  await open({ id: 'super-dev' })
  expect([...card('roles').querySelectorAll<HTMLElement>('.cfg-roles button')].map(chip => chip.dataset.role)).toEqual(['bots', 'admin', 'biz', 'po', 'dev'])
  expect(role('bots').textContent).toBe('Bots')
  expect(role('bots').getAttribute('aria-pressed')).toBe('true')
  expect(role('bots').querySelector('.cfg-role-icon use')?.getAttribute('href')).toBe('#bot-icon')
  for (const name of ['biz', 'po', 'dev']) role(name).click()
  expect(byId('cfg-roles-error').hidden).toBe(true)
  expect(save().disabled).toBe(false)
  role('bots').click()
  expect(role('bots').getAttribute('aria-pressed')).toBe('false')
  expect(byId('cfg-roles-error').hidden).toBe(false)
  expect(byId('cfg-roles-error').textContent).toBe('Pick at least one.')
  expect(tab('Who can use it').querySelector('.cfg-dot')?.hasAttribute('data-error')).toBe(true)
  expect(save().disabled).toBe(true)
  role('biz').click()
  expect(byId('cfg-roles-error').hidden).toBe(true)
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/super-dev').at(-1)!.body).toMatchObject({ roles: ['admin', 'biz'], botsCanAsk: false })
})

test("a preset's roles row starts with the Bots choice, on by default", async () => {
  await open({ blank: true })
  const first = card('roles').querySelector<HTMLButtonElement>('.cfg-role')!
  expect(first.dataset.role).toBe('bots')
  expect(first.textContent).toBe('Bots')
  expect(first.getAttribute('aria-pressed')).toBe('true')
})

test('a preset never set reads Bots on; switching kind ticks it, switching back restores what was saved, and off saves off', async () => {
  await open({ id: 'po-preset' })
  expect(role('bots').getAttribute('aria-pressed')).toBe('true')
  const kind = (label: string): HTMLButtonElement => [...card('identity').querySelectorAll<HTMLButtonElement>('.cfg-kind button')].find(entry => entry.textContent === label)!
  role('bots').click()
  expect(role('bots').getAttribute('aria-pressed')).toBe('false')
  kind('General bot').click()
  expect(role('bots').getAttribute('aria-pressed')).toBe('true')
  kind('Preset').click()
  expect(role('bots').getAttribute('aria-pressed')).toBe('true')
  role('bots').click()
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/po-preset').at(-1)!.body).toMatchObject({ kind: 'preset', botsCanAsk: false })
})

const ASKABLE = [
  bot('moni', 'moni bot', 'preset', ['tama', 'mint'], { roles: ['admin', 'biz', 'po', 'dev'], botsCanAsk: true }),
  bot('quiet', 'Quiet preset', 'preset', ['kumo', 'paper'], { roles: ['admin', 'biz', 'po', 'dev'], botsCanAsk: false }),
  bot('legal-check', 'Legal check', 'general', ['ofuda', 'sky'], { roles: ['admin', 'biz', 'po', 'dev'], botsCanAsk: false }),
]

test('Can ask lists presets that take questions and dims the rest', async () => {
  bots = [...BOTS, ...ASKABLE]
  await open({ id: 'biz-preset' })
  const rows = [...card('ask').querySelectorAll<HTMLElement>('.cfg-general')]
  expect(rows.map(row => row.dataset.bot)).toEqual(['shikidan', 'po-preset', 'super-dev', 'market', 'codex-preset', 'moni', 'quiet', 'legal-check'])
  const general = (id: string): HTMLElement => rows.find(row => row.dataset.bot === id)!
  expect(general('moni').hasAttribute('data-dim')).toBe(false)
  expect(switchOf(general('moni')).disabled).toBe(false)
  for (const id of ['quiet', 'legal-check']) {
    expect(general(id).hasAttribute('data-dim')).toBe(true)
    expect(general(id).querySelector('.cfg-general-sub')?.textContent).toBe("Doesn't take questions from bots")
    expect(switchOf(general(id)).disabled).toBe(true)
  }
  switchOf(general('moni')).click()
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/biz-preset').at(-1)!.body).toMatchObject({ canAsk: ['super-dev', 'moni'] })
})

test("a ticked bot that stopped taking questions can still be turned off", async () => {
  bots = [...BOTS.map(entry => entry.id === 'biz-preset' ? { ...entry, canAsk: ['super-dev', 'quiet'] } : entry), ...ASKABLE]
  await open({ id: 'biz-preset' })
  const quiet = card('ask').querySelector<HTMLElement>('.cfg-general[data-bot="quiet"]')!
  expect(switchOf(quiet).getAttribute('aria-checked')).toBe('true')
  expect(switchOf(quiet).disabled).toBe(false)
})

test('Can ask with no bot that takes questions says how to turn Bots on', async () => {
  bots = BOTS.filter(entry => entry.kind === 'personal' || entry.id === 'po-preset')
  await open({ id: 'po-preset' })
  expect(card('ask').querySelector('.cfg-empty')?.textContent).toBe("No bots take questions yet. Turn on Bots in a bot's settings.")
})

test('Can ask says other bots see only its questions', async () => {
  await open({ id: 'biz-preset' })
  expect(card('ask').querySelector('.cfg-card-head .cfg-hint')?.textContent).toBe('Bots it may ask mid-chat. They see only its questions, never this chat.')
})

test("Shiki's read-only Can ask shows the bots it may ask", async () => {
  bots = BOTS.map(entry => entry.id === 'shikidan' ? { ...entry, canAsk: ['super-dev'] } : entry)
  await open({ id: 'shikidan' })
  const general = (id: string): HTMLElement => card('ask').querySelector<HTMLElement>(`.cfg-general[data-bot="${id}"]`)!
  expect(switchOf(general('super-dev')).getAttribute('aria-checked')).toBe('true')
  expect(switchOf(general('market')).getAttribute('aria-checked')).toBe('false')
})

test('ticking a role that can\'t have a tool turns it off with the reason', async () => {
  const dev = POLICY.dev as Record<string, unknown>
  dev.web = 'off'
  try {
    await open({ id: 'biz-preset' })
    expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('true')
    role('dev').click()
    expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('false')
    expect(switchOf(tool('web')).disabled).toBe(true)
    expect(tool('web').textContent).toContain('Off for Dev in Tools and access')
    expect(tool('web').textContent).not.toContain('Asks first')
    expect(dotted()).toContain('Tools')
    role('dev').click()
    expect(switchOf(tool('web')).disabled).toBe(false)
    expect(switchOf(tool('web')).getAttribute('aria-checked')).toBe('false')
  } finally { dev.web = 'allowed' }
})

test('a preset with no role but Admin cannot save, and Can ask dims general bots it does not share roles with', async () => {
  await open({ id: 'biz-preset' })
  role('biz').click()
  expect(byId('cfg-roles-error').hidden).toBe(false)
  expect(byId('cfg-roles-error').textContent).toBe('Pick Biz, PO or Dev. A preset only admins can use has no one to make bots from it.')
  expect(tab('Who can use it').querySelector('.cfg-dot')?.hasAttribute('data-error')).toBe(true)
  expect(save().disabled).toBe(true)
  role('biz').click()
  const general = (id: string): HTMLElement => card('ask').querySelector<HTMLElement>(`.cfg-general[data-bot="${id}"]`)!
  expect(switchOf(general('super-dev')).getAttribute('aria-checked')).toBe('true')
  expect(switchOf(general('market')).disabled).toBe(true)
  expect(general('market').querySelector('.cfg-general-sub')?.textContent).toBe('Not shared with Biz')
  expect(tool('read').querySelector('.cfg-project[data-project="proj-army"]')?.hasAttribute('disabled')).toBe(true)
  expect(tool('read').querySelector<HTMLElement>('.cfg-project[data-project="proj-army"]')?.title).toBe('Biz can’t read army')
  expect(tool('web').querySelector('.cfg-ask')?.textContent).toBe('Asks first')
  expect(tool('edit').querySelector('.cfg-why')?.textContent).toBe('Off for Biz in Tools and access')
})

test('the built-in bot opens read-only with Save hidden', async () => {
  await open({ id: 'biz-preset' })
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Changed.')
  byId('cfg-discard').click()
  expect(byId('cfg-toast').hidden).toBe(false)
  await open({ id: 'shikidan' })
  expect(save().hidden).toBe(true)
  expect(byId<HTMLFieldSetElement>('cfg-form').disabled).toBe(true)
  expect(dotted()).toEqual([])
  expect(byId('cfg-toast').hidden).toBe(true)
})

test('a bot that fails to load shows a failed state, keeps the form off and never saves', async () => {
  await open({ id: 'grill' })
  botReply = () => Response.json({ error: 'boom' }, { status: 500 })
  await open({ id: 'biz-preset' })
  const failed = byId('bot-config').querySelector<HTMLElement>('.cfg-failed')!
  expect(failed.hidden).toBe(false)
  expect(failed.querySelector('.bot-note-head')?.textContent).toBe('Couldn’t load Biz research.')
  expect(failed.getAttribute('role')).toBe('alert')
  expect(byId<HTMLFieldSetElement>('cfg-form').disabled).toBe(true)
  expect(byId('cfg-form').children).toHaveLength(0)
  expect(byId('cfg-title').textContent).toBe('Biz research')
  expect(save().disabled).toBe(true)
  dispatchEvent(new window.CustomEvent('quiet:bots', { detail: { bots: BOTS.filter(entry => entry.id !== 'market'), recent: [], lastBotId: null, removed: [] } }))
  dispatchEvent(new window.CustomEvent('quiet:history', { detail: [] }))
  await flush()
  expect(save().disabled).toBe(true)
  expect(byId('cfg-title').textContent).toBe('Biz research')
  save().click()
  byId('cfg-banner').querySelector<HTMLButtonElement>('button')!.click()
  await flush()
  expect(sent.filter(entry => entry.method === 'PUT' || entry.method === 'POST')).toEqual([])
  botReply = () => Response.json({ error: 'bot not found' }, { status: 404 })
  await open({ id: 'gone-elsewhere' })
  expect(failed.querySelector('.bot-note-head')?.textContent).toBe('Couldn’t load this bot.')
  expect(byId('cfg-title').textContent).not.toBe('New preset')
  expect(byId<HTMLFieldSetElement>('cfg-form').disabled).toBe(true)
  botReply = null
  await open({ id: 'biz-preset' })
  botReply = () => Response.json({ error: 'boom' }, { status: 500 })
  await open({ id: 'biz-preset' })
  botReply = null
  failed.querySelector<HTMLButtonElement>('.bot-note-action')!.click()
  await flush()
  expect(failed.hidden).toBe(true)
  expect(byId<HTMLFieldSetElement>('cfg-form').disabled).toBe(false)
  expect(byId('cfg-title').textContent).toBe('Biz research')
  expect(tabs()).toContain('Who can use it')
  expect(sent.filter(entry => entry.method === 'PUT' || entry.method === 'POST')).toEqual([])
})

test('a bot that fails to load leaves no Test chat for the previous bot', async () => {
  testRunning = false
  await open({ id: 'biz-preset' })
  const chat = byId('test-chat')
  const input = byId<HTMLTextAreaElement>('tc-input')
  const submit = (): void => {
    type(input, 'hello')
    chat.querySelector<HTMLFormElement>('.tc-composer')!.requestSubmit()
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  }
  expect(input.placeholder).toBe('Message Biz research…')
  botReply = () => Response.json({ error: 'boom' }, { status: 500 })
  await open({ id: 'super-dev' })
  submit()
  await flush()
  expect(of('POST', '/api/bots/test')).toEqual([])
  expect(chat.hidden).toBe(true)
  expect(input.disabled).toBe(true)
  botReply = null
  byId('bot-config').querySelector<HTMLButtonElement>('.cfg-failed .bot-note-action')!.click()
  await flush()
  expect(chat.hidden).toBe(false)
  expect(input.disabled).toBe(false)
  expect(chat.querySelector('.tc-sub')?.textContent).toBe('Super Dev')
  submit()
  await flush()
  expect(of('POST', '/api/bots/test').map(entry => entry.body)).toMatchObject([{ message: 'hello', draft: { name: 'Super Dev' } }])
})

test('a personal bot of a preset that allows no list of models shows the preset model read-only and never sends it', async () => {
  bots = [...BOTS, bot('po-mine', 'PO helper', 'personal', ['kumo', 'sky'], { presetId: 'po-preset', roles: [], model: 'sonnet', tools: { read: true, edit: false, web: false }, projects: ['proj-kchat'], projectNames: ['kchat'], power: 'read' })]
  await open({ id: 'po-mine' })
  const select = byId<HTMLSelectElement>('cfg-model')
  expect([...select.options].map(option => option.value)).toEqual(['sonnet'])
  expect(select.disabled).toBe(true)
  expect(card('ai').querySelector('.cfg-ai-note')?.textContent).toBe('Set by PO preset.')
  expect(card('instructions').querySelector('.cfg-hint')?.textContent).toBe('Started from PO preset. Yours to change.')
  type(byId<HTMLInputElement>('cfg-name-input'), 'PO helper two')
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/po-mine')).toHaveLength(1)
  expect(of('PUT', '/api/bots/po-mine')[0]!.body).not.toHaveProperty('model')
})

test('a personal bot offers only the preset models the AI still has, as the New bot dialog does', async () => {
  bots = BOTS.map(entry => entry.id === 'biz-preset' ? { ...entry, allowedModels: ['sonnet', 'opus', 'retired-model'] } : entry)
  await open({ id: 'grill' })
  expect([...byId<HTMLSelectElement>('cfg-model').options].map(option => option.value)).toEqual(['sonnet', 'opus'])
})

test('a save the server refuses shows its reason in the banner, and other failures keep the usual copy', async () => {
  await open({ id: 'super-dev' })
  saveReply = () => Response.json({ error: 'GLM isn’t signed in on this server.' }, { status: 400 })
  type(byId<HTMLTextAreaElement>('cfg-instructions'), 'Answer briefly.')
  save().click()
  await flush()
  expect(byId('cfg-banner').hidden).toBe(false)
  expect(byId('cfg-banner').querySelector('span')?.textContent).toBe('GLM isn’t signed in on this server.')
  saveReply = () => Response.json({ error: 'boom' }, { status: 500 })
  byId('cfg-banner').querySelector<HTMLButtonElement>('button')!.click()
  await flush()
  expect(byId('cfg-banner').hidden).toBe(false)
  expect(byId('cfg-banner').querySelector('span')?.textContent).toBe('Couldn’t save. Your changes are kept.')
})

const mine = (): HTMLElement => card('identity').querySelector<HTMLElement>('.cfg-mine')!
const preview = (): HTMLElement => card('identity').querySelector<HTMLElement>('.cfg-preview shiki-spirit')!

test('My characters lists my own characters, and picking one or a built-in sets the look', async () => {
  myLooks = [{ kind: CAT_KIND, shape: CAT_SHAPE, prompt: 'a round cat', createdAt: '2026-12-01T00:00:00Z' }]
  await open({ id: 'biz-preset' })
  const tile = mine().querySelector<HTMLButtonElement>('.cfg-character')!
  expect(tile.getAttribute('aria-label')).toBe('a round cat')
  tile.click()
  expect(preview().getAttribute('kind')).toBe(CAT_KIND)
  expect(tile.isConnected ? tile.getAttribute('aria-pressed') : mine().querySelector('.cfg-character')!.getAttribute('aria-pressed')).toBe('true')
  expect(dotted()).toEqual(['Identity'])
  card('identity').querySelector<HTMLButtonElement>('.cfg-characters .cfg-character[aria-label="usagi"]')!.click()
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/biz-preset')[0]!.body.look).toEqual({ kind: 'usagi', palette: 'mint' })
})

test('removing from My characters asks the server and drops the tile', async () => {
  myLooks = [{ kind: CAT_KIND, shape: CAT_SHAPE, prompt: 'a round cat', createdAt: '2026-12-01T00:00:00Z' }]
  await open({ id: 'biz-preset' })
  mine().querySelector<HTMLButtonElement>('.cfg-mine-remove')!.click()
  await flush()
  expect(of('DELETE', `/api/looks/${CAT_KIND}`)).toHaveLength(1)
  expect(mine().querySelector('.cfg-character')).toBeNull()
})

test('Make one with AI previews at three sizes, and Use this saves it on the bot with no unsaved change', async () => {
  await open({ id: 'biz-preset' })
  mine().querySelector<HTMLButtonElement>('.cfg-mine-make')!.click()
  const dialog = byId<HTMLDialogElement>('look-maker')
  expect(dialog.open).toBe(true)
  const buttons = (): HTMLButtonElement[] => [...dialog.querySelectorAll<HTMLButtonElement>('.cfg-confirm-actions button')]
  buttons().find(entry => entry.textContent === 'Make it')!.click()
  await flush()
  expect(dialog.querySelector('.look-maker-error')!.textContent).toBe('Describe it in a few words.')
  type(dialog.querySelector<HTMLTextAreaElement>('textarea')!, 'a round cat')
  buttons().find(entry => entry.textContent === 'Make it')!.click()
  await flush()
  expect(of('POST', '/api/looks/make')[0]!.body).toEqual({ description: 'a round cat', botId: 'biz-preset' })
  expect([...dialog.querySelectorAll('.look-maker-preview figcaption')].map(entry => entry.textContent)).toEqual(['Big', 'Chat', 'Sidebar'])
  expect([...dialog.querySelectorAll('.look-maker-preview shiki-spirit')].map(entry => entry.getAttribute('size'))).toEqual(['88', '32', '22'])
  expect(buttons().map(entry => entry.hidden ? '' : entry.textContent).filter(Boolean)).toEqual(['Cancel', 'Try again', 'Use this'])
  buttons().find(entry => entry.textContent === 'Use this')!.click()
  await flush()
  expect(of('POST', '/api/looks')[0]!.body).toEqual({ shape: CAT_SHAPE, prompt: 'a round cat', botId: 'biz-preset' })
  expect(dialog.isConnected).toBe(false)
  expect(preview().getAttribute('kind')).toBe(CAT_KIND)
  expect(dotted()).toEqual([])
  expect(mine().querySelector<HTMLElement>('.cfg-character')!.getAttribute('aria-pressed')).toBe('true')
})

test('a refused make shows the server words as text', async () => {
  makeReply = { error: '<b>Couldn’t make that one, try other words.</b>' }
  await open({ id: 'biz-preset' })
  mine().querySelector<HTMLButtonElement>('.cfg-mine-make')!.click()
  const dialog = byId<HTMLDialogElement>('look-maker')
  type(dialog.querySelector<HTMLTextAreaElement>('textarea')!, 'a cat')
  dialog.querySelector<HTMLButtonElement>('.cfg-confirm-primary')!.click()
  await flush()
  expect(dialog.querySelector('.look-maker-error')!.textContent).toBe('<b>Couldn’t make that one, try other words.</b>')
  expect(dialog.querySelector('b')).toBeNull()
  dialog.close()
})

test('Shiki offers no Make one with AI', async () => {
  await open({ id: 'shikidan' })
  expect(mine().querySelector('.cfg-mine-make')).toBeNull()
})

test('while Use this is saving, Try again is locked and the saved character is the one shown', async () => {
  await open({ id: 'biz-preset' })
  mine().querySelector<HTMLButtonElement>('.cfg-mine-make')!.click()
  const dialog = byId<HTMLDialogElement>('look-maker')
  const buttons = (): HTMLButtonElement[] => [...dialog.querySelectorAll<HTMLButtonElement>('.cfg-confirm-actions button')]
  const named = (label: string): HTMLButtonElement => buttons().find(entry => entry.textContent === label)!
  type(dialog.querySelector<HTMLTextAreaElement>('textarea')!, 'a round cat')
  named('Make it').click()
  await flush()
  let release = (): void => {}
  lookHold = new Promise(resolve => { release = resolve })
  named('Use this').click()
  await flush()
  expect(named('Try again').disabled).toBe(true)
  makeReply = { kind: OTHER_KIND, shape: OTHER_SHAPE }
  named('Try again').click()
  dialog.querySelector('textarea')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await flush()
  expect(of('POST', '/api/looks/make')).toHaveLength(1)
  release()
  await flush()
  expect(of('POST', '/api/looks')[0]!.body.shape).toEqual(CAT_SHAPE)
  expect(preview().getAttribute('kind')).toBe(CAT_KIND)
  expect(mine().querySelector<HTMLElement>('.cfg-character')!.getAttribute('aria-pressed')).toBe('true')
  expect(dotted()).toEqual([])
})

test('while a preview is being made, Use this is locked', async () => {
  await open({ id: 'biz-preset' })
  mine().querySelector<HTMLButtonElement>('.cfg-mine-make')!.click()
  const dialog = byId<HTMLDialogElement>('look-maker')
  type(dialog.querySelector<HTMLTextAreaElement>('textarea')!, 'a round cat')
  const primary = (): HTMLButtonElement[] => [...dialog.querySelectorAll<HTMLButtonElement>('.cfg-confirm-primary')]
  primary()[0]!.click()
  await flush()
  primary()[0]!.click()
  expect(primary()[1]!.disabled).toBe(true)
  await flush()
  expect(primary()[1]!.disabled).toBe(false)
  dialog.close()
})

test('a late Use this answer for one bot leaves another bot opened meanwhile alone', async () => {
  await open({ id: 'biz-preset' })
  mine().querySelector<HTMLButtonElement>('.cfg-mine-make')!.click()
  const dialog = byId<HTMLDialogElement>('look-maker')
  type(dialog.querySelector<HTMLTextAreaElement>('textarea')!, 'a round cat')
  dialog.querySelector<HTMLButtonElement>('.cfg-confirm-primary')!.click()
  await flush()
  let release = (): void => {}
  lookHold = new Promise(resolve => { release = resolve })
  ;[...dialog.querySelectorAll<HTMLButtonElement>('.cfg-confirm-primary')].find(entry => entry.textContent === 'Use this')!.click()
  await flush()
  dialog.close()
  await open({ id: 'super-dev' })
  release()
  await flush()
  expect(preview().getAttribute('kind')).toBe('hoshi')
  expect(dotted()).toEqual([])
  type(byId<HTMLInputElement>('cfg-name-input'), 'Super Dev 2')
  save().click()
  await flush()
  expect(of('PUT', '/api/bots/super-dev')[0]!.body.look).toEqual({ kind: 'hoshi', palette: 'lilac' })
})
