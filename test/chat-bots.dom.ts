import { beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ShellPage } from '../server/views/shell'

const page = ShellPage({ workspaceDir: '/work' })
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM(`<body>${page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))}</body>`, { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true, virtualConsole })
const doc = window.document

const GONE = 'This bot is no longer available'
const REMOVED_AT = '2026-11-20T09:00:00.000Z'
const REMOVED_DAY = new Date(REMOVED_AT).toLocaleDateString([], { month: 'short', day: 'numeric' })
const bot = (id: string, name: string, look: [string, string], power: string, extra: Record<string, unknown> = {}) => ({
  id, name, description: '', kind: 'preset', ownerId: 'owner', presetId: null, look: { kind: look[0], palette: look[1] }, engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [],
  tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [], limits: {}, power, usable: true, unavailable: null, ...extra,
})
const feed = {
  bots: [
    bot('shikidan', 'Shiki', ['mochi', 'lilac'], 'full', { tools: { read: true, edit: true, web: true } }),
    bot('grill', 'Biz grill bot', ['kitsune', 'peach'], 'talk', { description: 'Grills your pitch like a CFO would.', tools: { read: false, edit: false, web: true }, instructions: 'Act as a tough buyer.' }),
    bot('churn', 'Churn analyst', ['kumo', 'sky'], 'read', { description: 'Finds churn reasons.', usable: false, unavailable: GONE }),
    bot('mine', 'Pricing coach', ['ofuda', 'mint'], 'talk', { kind: 'personal', presetId: 'p-gone', usable: false, unavailable: GONE }),
  ],
  recent: [], lastBotId: 'grill', removed: [{ id: 'p-gone', name: 'Pricing preset', look: { kind: 'ofuda', palette: 'mint' }, removedAt: REMOVED_AT }, { id: 'helper', name: 'Old helper', look: { kind: 'kumo', palette: 'mint' }, removedAt: REMOVED_AT }],
}
const root = (id: string, botId?: string) => ({ id, threadRoot: id, purpose: 'chat', engine: 'claude', cwd: '/work', label: id, status: 'done', startedAt: 1000, endedAt: 2000, ...(botId ? { bot: botId } : {}) })
const roots: Record<string, Record<string, unknown>> = { 'c-grill': root('c-grill', 'grill'), 'c-grill-2': root('c-grill-2', 'grill'), 'c-old': root('c-old'), 'c-churn': root('c-churn', 'churn'), 'c-flip': root('c-flip', 'grill'), 'c-fold': { ...root('c-fold'), endedAt: 19_000 }, 'c-three': root('c-three'), 'c-mine': root('c-mine', 'mine'), 'c-helper': root('c-helper', 'helper') }
const prompt = (jobId: string, text: string) => ({ role: 'user', kind: 'prompt', jobId, ts: 1000, text })
const threads: Record<string, unknown[]> = {
  'c-grill': [
    prompt('c-grill', 'Run the pricing script on the Q3 sheet.'),
    { role: 'assistant', kind: 'tool', jobId: 'c-grill', title: 'Bash', detail: 'python pricing.py --quarter q3', input: JSON.stringify({ command: 'python pricing.py --quarter q3' }), result: 'Blocked: Biz grill bot can’t run commands or change files. It can only talk.', resultIsError: true },
    { role: 'assistant', kind: 'text', jobId: 'c-grill', text: 'I can’t run scripts here.' },
  ],
  'c-churn': [
    prompt('c-churn', 'Summarise the top churn reasons.'),
    { role: 'assistant', kind: 'tool', jobId: 'c-churn', title: 'Read', detail: 'eiz/reports/churn-q1.csv', input: JSON.stringify({ file_path: '/work/eiz/reports/churn-q1.csv' }), result: 'a,b\n1,2\n', resultIsError: false },
    { role: 'assistant', kind: 'text', jobId: 'c-churn', text: 'Three reasons cover most churn.' },
  ],
}
const ranTool = (jobId: string, index: number) => ({ role: 'assistant', kind: 'tool', jobId, title: 'Read', detail: `notes/${index}.md`, input: JSON.stringify({ file_path: `/work/notes/${index}.md` }), result: 'ok', resultIsError: false })
const blockedTool = (jobId: string) => ({ role: 'assistant', kind: 'tool', jobId, title: 'Bash', detail: 'rm -rf build', input: JSON.stringify({ command: 'rm -rf build' }), result: 'Blocked: Shikidan can’t delete files here.', resultIsError: true })
threads['c-fold'] = [prompt('c-fold', 'Read my notes.'), ...[1, 2, 3, 4, 5].map(index => ranTool('c-fold', index)), blockedTool('c-fold'), { role: 'assistant', kind: 'text', jobId: 'c-fold', text: 'Read them all.' }]
roots['c-wait'] = { ...root('c-wait', 'grill'), status: 'running', endedAt: null }
threads['c-wait'] = [prompt('c-wait', 'Search the web for rival pricing.'), { role: 'assistant', kind: 'permission', jobId: 'c-wait', requestId: 'r1', toolName: 'WebSearch', title: 'Biz grill bot wants to search the web', description: '', command: null, target: null, plan: null, suppressAlways: false, state: 'pending' }]
roots['c-app-perm'] = { ...root('c-app-perm', 'grill'), status: 'running', endedAt: null }
threads['c-app-perm'] = [prompt('c-app-perm', 'Find the Q3 deck.'), { role: 'assistant', kind: 'permission', jobId: 'c-app-perm', requestId: 'r2', toolName: 'mcp__shiki_apps__drive_search', title: 'Biz grill bot wants to search Drive', description: '', command: null, target: null, plan: null, suppressAlways: false, state: 'pending' }]
roots['c-approve'] = { ...root('c-approve', 'grill'), status: 'running', endedAt: null }
threads['c-approve'] = [prompt('c-approve', 'Post the summary to #sales.'), { role: 'assistant', kind: 'tool', jobId: 'c-approve', title: 'mcp__shiki_apps__slack_post_message', detail: 'sales', input: '', result: '', resultIsError: false }, { role: 'assistant', kind: 'approval', jobId: 'c-approve', approvalId: 'ap-1', app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: 'Acme is at 38 seats (+6)…', editable: true, editFields: ['text'], fields: { channel: 'sales', text: 'Acme is at 38 seats (+6)…' }, hasHidden: {}, approver: null, tool: 'mcp__shiki_apps__slack_post_message', input: '', test: false, state: 'pending', strictPreview: true }]
roots['c-approve-other'] = { ...root('c-approve-other', 'grill'), status: 'running', endedAt: null }
threads['c-approve-other'] = [prompt('c-approve-other', 'Post it.'), { ...(threads['c-approve']![2] as Record<string, unknown>), jobId: 'c-approve-other', approvalId: 'ap-2', approver: 'u-9', approverName: 'Ken' }]
roots['c-approve-refused'] = { ...root('c-approve-refused', 'grill'), status: 'running', endedAt: null }
threads['c-approve-refused'] = [prompt('c-approve-refused', 'Post it.'), { ...(threads['c-approve']![2] as Record<string, unknown>), jobId: 'c-approve-refused', approvalId: 'ap-4' }]
roots['c-approve-stop'] = { ...root('c-approve-stop', 'grill'), status: 'running', endedAt: null }
threads['c-approve-stop'] = [prompt('c-approve-stop', 'Post it.'), { ...(threads['c-approve']![2] as Record<string, unknown>), jobId: 'c-approve-stop', approvalId: 'ap-3' }]
roots['c-ai'] = { ...root('c-ai', 'grill'), ranOn: 'glm' }
roots['c-ai-pick'] = root('c-ai-pick', 'grill')
roots['c-ai-plain'] = root('c-ai-plain', 'grill')
roots['c-ai-queued'] = root('c-ai-queued', 'grill')
const AIS = [{ engine: 'claude', name: 'Claude', isDefault: true }, { engine: 'claude:palm', name: 'Claude · palm', isDefault: false }, { engine: 'glm', name: 'GLM', isDefault: false }]
const NOON_TODAY = new Date().setHours(12, 0, 0, 0)
const NOON_IN_TWO_DAYS = new Date(NOON_TODAY).setDate(new Date(NOON_TODAY).getDate() + 2)
const LIMIT_ERROR = { role: 'result', kind: 'result', text: 'Claude Code returned an error result: You’ve hit your weekly limit · resets 4pm', isError: true }
const chatJobs: Record<string, unknown[]> = {}
const failedTurn = (id: string, chat: string, startedAt: number, extra: Record<string, unknown> = {}) => ({ id, threadRoot: chat, prevTurnId: chat, purpose: 'chat', engine: 'claude', ranOn: 'claude', cwd: '/work', label: chat, status: 'failed', startedAt, endedAt: startedAt + 500, ...extra })
function limitChat(chat: string, botId: string | undefined, limit: Record<string, unknown> | undefined, after = false): void {
  roots[chat] = root(chat, botId)
  const failed = failedTurn(`${chat}-t2`, chat, 3000, limit === undefined ? {} : { limit })
  chatJobs[chat] = [roots[chat], failed, ...(after ? [{ ...failedTurn(`${chat}-t3`, chat, 5000), prevTurnId: failed.id, status: 'done', ranOn: 'glm', engine: 'glm' }] : [])]
  threads[chat] = [
    prompt(chat, 'Fix the build.'), { role: 'assistant', kind: 'text', jobId: chat, text: 'Fixed.' },
    prompt(`${chat}-t2`, 'Now ship it.'), { ...LIMIT_ERROR, jobId: `${chat}-t2` },
    ...(after ? [prompt(`${chat}-t3`, 'Try again.'), { role: 'assistant', kind: 'text', jobId: `${chat}-t3`, text: 'Shipped.' }] : []),
  ]
}
limitChat('c-limit', 'grill', { resetsAt: NOON_TODAY })
limitChat('c-limit-day', 'grill', { resetsAt: NOON_IN_TWO_DAYS })
limitChat('c-limit-plain', 'grill', {})
limitChat('c-fail-plain', 'grill', undefined)
limitChat('c-limit-one', undefined, { resetsAt: NOON_TODAY })
limitChat('c-limit-old', 'grill', { resetsAt: NOON_TODAY }, true)
threads['c-three'] = [prompt('c-three', 'Read three notes.'), ...[1, 2, 3].map(index => ranTool('c-three', index)), blockedTool('c-three'), { role: 'assistant', kind: 'text', jobId: 'c-three', text: 'Done.' }]
const chatItem = (id: string, title: string, botId: string, updatedAt: number) => ({ kind: 'chat', id, title, updatedAt, project: null, bot: botId, running: false, agents: [] })
const historyItems = [chatItem('c-grill', 'Pricing page objections', 'grill', Date.now() - 60_000), chatItem('c-grill-2', 'Grill the Q3 pitch', 'grill', Date.now() - 3_600_000), chatItem('c-old', 'Old chat', 'shikidan', Date.now() - 7_200_000), chatItem('c-churn', 'Churn reasons', 'churn', Date.now() - 9_000_000)]
const requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = []
const flush = async (times = 12): Promise<void> => { for (let index = 0; index < times; index++) await new Promise(resolve => setTimeout(resolve, 0)) }
const byId = (id: string): HTMLElement => doc.getElementById(id) as HTMLElement
const head = (): HTMLElement => byId('chat-head')
const openChat = async (id: string): Promise<void> => { dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: id })); await flush(16) }
const key = (target: Element, name: string): void => { target.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) }
let feedVersion = 0
const repaintInPlace = async (): Promise<void> => { dispatchEvent(new window.CustomEvent('quiet:bots', { detail: { ...feed, recent: [`v${++feedVersion}`] } })); await flush() }
const chatsMenu = (): HTMLElement | null => doc.querySelector<HTMLElement>('.chats-menu')
const aiPick = (): HTMLElement => byId('chat-ai')
const aiSelect = (): HTMLSelectElement => aiPick().querySelector('select')!
const sendText = async (text: string): Promise<Record<string, unknown> | undefined> => {
  ;(byId('message') as HTMLTextAreaElement).value = text
  ;(byId('composer') as HTMLFormElement).requestSubmit()
  await flush(16)
  return requests.findLast(entry => entry.url.endsWith('/reply'))?.body
}
const chatRows = (): HTMLElement[] => [...(chatsMenu()?.querySelectorAll<HTMLElement>('.chats-item') ?? [])]

beforeAll(async () => {
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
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
  window.HTMLElement.prototype.scrollTo = () => {}
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', clipboard: { writeText: async () => {} }, serviceWorker: { register: async () => ({}), ready: new Promise(() => {}), addEventListener() {} } } })
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (method !== 'GET') {
      requests.push({ url, method, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
      if (url === '/api/jobs/c-flip/reply') return Response.json({ error: GONE }, { status: 409 })
      if (url === '/api/jobs/c-ai-queued/reply') return Response.json({ queued: true, item: { id: 'q-1', chatId: 'c-ai-queued', text: 'queued', queuedAt: 1 } }, { status: 202 })
      if (url === '/api/jobs/c-approve-refused/kill') return Response.json({ error: 'Only people in this group can do that.' }, { status: 403 })
      if (url.startsWith('/api/apps/approvals/')) return Response.json({ state: 'posted' })
      return Response.json({ ok: true, id: 'turn-2' })
    }
    if (url === '/api/bots') return Response.json(feed)
    if (url === '/api/providers') return Response.json({ providers: [{ id: 'claude', name: 'Claude', models: [], signedIn: true }] })
    if (url === '/api/history') return Response.json({ items: historyItems })
    const aisOf = /^\/api\/bots\/([^/]+)\/ais$/.exec(url)?.[1]
    if (aisOf) return Response.json({ ais: aisOf === 'shikidan' ? AIS.slice(0, 1) : AIS })
    if (url === '/api/roster') return Response.json({ pinned: [] })
    const chat = new URL(url, 'http://x').searchParams.get('chat')
    if (url.startsWith('/api/jobs?chat=') && chat) return Response.json({ jobs: chatJobs[chat] ?? (roots[chat] ? [roots[chat]] : []) })
    const thread = /^\/api\/jobs\/([^/]+)\/thread/.exec(url)?.[1]
    if (thread) return Response.json({ messages: threads[thread] ?? [prompt(thread, 'Hello')], versions: {}, branchPoints: [], running: thread === 'c-approve-stop' || thread === 'c-approve-refused' })
    if (url.includes('/queue')) return Response.json({ items: [] })
    return Response.json({})
  }) as typeof fetch
  await import('../client/shell')
  await import('../client/shell-composer')
  await import('../client/chat')
  await flush()
})

test('the header uses the bot\'s tone and name', async () => {
  await openChat('c-grill')
  expect(head().hidden).toBe(false)
  expect(head().getAttribute('style')).toContain('--tone: var(--tone-peach)')
  expect(byId('chat-head-name').textContent).toBe('Biz grill bot')
  const spirit = byId('chat-head-tile').querySelector('shiki-spirit')!
  expect([spirit.getAttribute('kind'), spirit.getAttribute('palette'), spirit.getAttribute('size'), spirit.getAttribute('state'), spirit.hasAttribute('track')]).toEqual(['kitsune', 'peach', '50', 'idle', true])
  expect(byId('chat-head-status').textContent).toBe('Answered · 1 action blocked')
  expect(head().querySelector('.chat-head-desc')?.textContent).toBe('Grills your pitch like a CFO would.')
  const turn = doc.querySelector<HTMLElement>('#messages .msg.assistant')!
  expect(turn.querySelector('.msg-meta strong')?.textContent).toBe('Biz grill bot')
  expect(turn.querySelector<HTMLElement>('.avatar')!.getAttribute('style')).toContain('--tone: var(--tone-peach)')
  expect(turn.querySelector('.avatar shiki-spirit')?.getAttribute('state')).toBe('blocked')
  expect(turn.querySelector('.activity-line')?.textContent).toBe('Answered · 1 action blocked')
})

test('the header shows the power and Web chips', () => {
  const chips = [...head().querySelectorAll<HTMLElement>('.chat-head-chip')]
  expect(chips.map(chip => chip.textContent)).toEqual(['Talk only', 'Web'])
  expect(chips.map(chip => chip.querySelector('use')?.getAttribute('href'))).toEqual(['#mk-chat', '#search-icon'])
  expect(chips.map(chip => chip.style.getPropertyValue('--chip'))).toEqual(['var(--tone-paper)', 'var(--tone-sky)'])
})

test('a tool result starting with Blocked: renders the Blocked card with the command', () => {
  const card = doc.querySelector<HTMLElement>('#messages .blocked-card')!
  expect(card).not.toBeNull()
  expect(card.querySelector('.blocked-pill')?.textContent).toBe('Blocked')
  expect(card.querySelector('.blocked-pill use')?.getAttribute('href')).toBe('#lock-icon')
  expect(card.querySelector('code')?.textContent).toBe('Bash · python pricing.py --quarter q3')
  expect(card.querySelector('.blocked-why')?.textContent).toBe('Biz grill bot can’t run commands or change files. It can only talk.')
  expect(card.querySelector('.blocked-what')?.textContent).toBe('What this bot can do')
  expect(card.querySelector('.blocked-none')?.textContent).toBe('Nothing ran.')
  expect(doc.querySelectorAll('#messages .tool-row')).toHaveLength(0)
})

test('What this bot can do opens the detail card', () => {
  const link = doc.querySelector<HTMLButtonElement>('#messages .blocked-what')!
  link.click()
  const detail = doc.querySelector<HTMLElement>('.bot-detail')!
  expect(detail).not.toBeNull()
  expect(detail.querySelector('.bot-card-name')?.textContent).toBe('Biz grill bot')
  expect(detail.querySelector('.bot-card-power strong')?.textContent).toBe('Talk only')
  expect(detail.querySelector('.bot-card-said')?.textContent).toBe('“Act as a tough buyer.”')
  expect(link.getAttribute('aria-expanded')).toBe('true')
  key(detail, 'Escape')
  expect(doc.querySelector('.bot-detail')).toBeNull()
  expect(doc.activeElement).toBe(link)
  expect(link.getAttribute('aria-expanded')).toBe('false')
})

test('the N chats menu lists the bot\'s chats and opens one', async () => {
  const button = byId('chat-chats')
  expect(button.hidden).toBe(false)
  expect(button.getAttribute('aria-label')).toBe('2 chats')
  expect(button.title).toBe('2 chats')
  expect(button.querySelector('.chat-chats-count')?.textContent).toBe('2')
  button.click()
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(chatRows().map(row => row.querySelector('.chats-title')?.textContent)).toEqual(['Pricing page objections', 'Grill the Q3 pitch'])
  expect(chatRows().map(row => row.querySelector('.chats-open .check') !== null)).toEqual([true, false])
  expect(chatRows()[1]!.querySelector('.chats-time')?.textContent).toBe('1h')
  key(chatsMenu()!, 'Escape')
  expect(chatsMenu()).toBeNull()
  expect(doc.activeElement).toBe(button)
  button.click()
  chatRows()[1]!.querySelector<HTMLButtonElement>('.chats-open')!.click()
  await flush(16)
  expect(chatsMenu()).toBeNull()
  expect(doc.body.dataset.chat).toBe('c-grill-2')
  expect(new URL(window.location.href).searchParams.get('chat')).toBe('c-grill-2')
})

function clickRenameAction(): void {
  const actions = [...doc.querySelectorAll<HTMLButtonElement>('.chat-chats > .row-menu .row')]
  actions.find(row => row.textContent === 'Rename')!.click()
}

test('Rename, Export and Delete work from the chats menu', async () => {
  const actions = (index: number): string[] => {
    byId('chat-chats').click()
    chatRows()[index]!.querySelector<HTMLButtonElement>('.chats-more')!.click()
    return [...doc.querySelectorAll<HTMLElement>('.chat-chats > .row-menu .row')].map(row => row.textContent ?? '')
  }
  expect(actions(1)).toEqual(['Rename', 'Export as Markdown', 'Delete chat'])
  key(chatsMenu()!, 'Escape')
  expect(actions(0)).toEqual(['Open beside', 'Rename', 'Export as Markdown', 'Delete chat'])
  clickRenameAction()
  const input = chatsMenu()!.querySelector<HTMLInputElement>('.chats-item input')!
  expect(input.value).toBe('Pricing page objections')
  input.value = 'Pricing objections v2'
  key(input, 'Enter')
  await flush()
  expect(requests.at(-1)).toEqual({ url: '/api/jobs/c-grill', method: 'PATCH', body: { label: 'Pricing objections v2', titleLocked: true } })
  key(chatsMenu() ?? doc.body, 'Escape')

  actions(1)
  const exportLink = [...doc.querySelectorAll<HTMLAnchorElement>('.chat-chats > .row-menu a.row')].find(row => row.textContent === 'Export as Markdown')!
  expect(exportLink.getAttribute('href')).toBe('/api/jobs/c-grill-2/export.md')
  key(chatsMenu()!, 'Escape')

  actions(1)
  const remove = [...doc.querySelectorAll<HTMLButtonElement>('.chat-chats > .row-menu button.row')].find(row => row.textContent === 'Delete chat')!
  const before = requests.length
  remove.click()
  expect(requests.length).toBe(before)
  remove.click()
  await flush()
  expect(requests.at(-1)).toEqual({ url: '/api/jobs/c-grill-2', method: 'PATCH', body: { deleted: true } })
})

test('an old chat shows the Shiki header', async () => {
  await openChat('c-old')
  expect(byId('chat-head-name').textContent).toBe('Shiki')
  expect(head().getAttribute('style')).toContain('--tone: var(--tone-lilac)')
  const spirit = byId('chat-head-tile').querySelector('shiki-spirit')!
  expect([spirit.getAttribute('kind'), spirit.getAttribute('palette')]).toEqual(['mochi', 'lilac'])
  expect([...head().querySelectorAll('.chat-head-l1 .chat-head-chip')].map(chip => chip.textContent)).toEqual(['Full access', 'Web'])
  expect(head().querySelector('.chat-head-desc')).toBeNull()
  expect(byId('composer').hidden).toBe(false)
  expect(byId('chat-notice').hidden).toBe(true)
})

test('the header Sessions button opens the drawer and says whether it is open', () => {
  const nav = head().querySelector<HTMLButtonElement>('.chat-head-nav')!
  const before = nav.getAttribute('aria-expanded')
  nav.click()
  expect(nav.getAttribute('aria-expanded')).toBe(before === 'true' ? 'false' : 'true')
  expect(byId('phone-sessions').getAttribute('aria-expanded')).toBe(nav.getAttribute('aria-expanded'))
  nav.click()
  expect(nav.getAttribute('aria-expanded')).toBe(before)
})

test('an unavailable bot shows the notice on load', async () => {
  await openChat('c-churn')
  expect(byId('composer').hidden).toBe(true)
  const notice = byId('chat-notice')
  expect(notice.hidden).toBe(false)
  expect(notice.querySelector('strong')?.textContent).toBe('This bot is no longer available')
  expect(notice.querySelector('.chat-notice-text > span')?.textContent).toBe('Its preset was removed or is no longer shared with your role. You can read this chat but not continue it.')
  const sleeping = notice.querySelector('shiki-spirit')!
  expect([sleeping.getAttribute('kind'), sleeping.getAttribute('palette'), sleeping.getAttribute('size'), sleeping.getAttribute('state')]).toEqual(['kumo', 'paper', '34', 'sleep'])
  expect(byId('chat-notice-new').textContent).toBe('New chat')
  expect(byId('chat-head-status').textContent).toBe('No longer available')
  expect(byId('chat-head-status').dataset.tone).toBe('gone')
  expect(head().querySelector('.chat-head-desc')?.textContent).toBe(GONE)
  expect(head().querySelectorAll('.chat-head-chip')).toHaveLength(0)
  expect(byId('chat-head-tile').querySelector('shiki-spirit')?.getAttribute('state')).toBe('sleep')
  expect(doc.querySelector('#messages .avatar shiki-spirit')?.getAttribute('state')).toBe('sleep')
  const actions = [...doc.querySelectorAll<HTMLElement>('#messages .u-actions .u-act')].map(button => button.getAttribute('aria-label'))
  expect(actions).toEqual(['Copy'])
  const tool = doc.querySelector<HTMLElement>('#messages .tool-row')!
  expect(tool.dataset.kind).toBe('read')
  expect(doc.querySelector('#messages .activity-line')?.textContent).toBe('Answered · read 1 file')
})

test('a 409 no longer available replaces the composer with the notice', async () => {
  await openChat('c-flip')
  expect(byId('composer').hidden).toBe(false)
  const message = byId('message') as HTMLTextAreaElement
  message.value = 'One more question'
  ;(byId('composer') as HTMLFormElement).requestSubmit()
  await flush(16)
  expect(requests.at(-1)?.url).toBe('/api/jobs/c-flip/reply')
  expect(byId('composer').hidden).toBe(true)
  expect(byId('chat-notice').hidden).toBe(false)
  expect(byId('chat-head-status').textContent).toBe('No longer available')
  expect(doc.querySelector('#messages .chat-error')).toBeNull()
  byId('chat-notice-new').click()
  await flush()
  expect(byId('composer').hidden).toBe(false)
  expect(byId('chat-notice').hidden).toBe(true)
  expect(head().hidden).toBe(true)
  expect(doc.body.dataset.chat).toBeUndefined()
  expect(message.value).toBe('One more question')
})

test('a finished turn with more than three tools folds into one summary card', async () => {
  await openChat('c-fold')
  const folds = doc.querySelectorAll<HTMLDetailsElement>('#messages .tool-fold')
  expect(folds).toHaveLength(1)
  const fold = folds[0]!
  expect(fold.open).toBe(false)
  expect(fold.querySelector(':scope > summary .tool-fold-text')?.textContent).toBe('Worked 18s · used 5 tools')
  expect(fold.querySelector(':scope > summary .tool-caret use')?.getAttribute('href')).toBe('#chevron-icon')
  expect(fold.querySelectorAll('.tool-row')).toHaveLength(5)
  expect([...doc.querySelectorAll('#messages .tool-row')].every(row => fold.contains(row))).toBe(true)
  expect(doc.querySelector('#messages .activity-line')?.textContent).toBe('Answered · read 5 files · 1 action blocked')
  fold.querySelector<HTMLElement>(':scope > summary')!.click()
  expect(fold.open).toBe(true)
  await repaintInPlace()
  const again = doc.querySelectorAll<HTMLDetailsElement>('#messages .tool-fold')
  expect(again).toHaveLength(1)
  expect(again[0]!.open).toBe(true)
  expect(again[0]!.querySelectorAll('.tool-row')).toHaveLength(5)
  expect(doc.querySelectorAll('#messages .tool-row')).toHaveLength(5)
  const kept = again[0]!
  dispatchEvent(new window.CustomEvent('quiet:bots', { detail: { ...feed, bots: feed.bots.map(entry => entry.id === 'shikidan' ? { ...entry, description: 'Rebuilt' } : entry) } }))
  await flush()
  const rebuilt = doc.querySelector<HTMLDetailsElement>('#messages .tool-fold')!
  expect(rebuilt).not.toBe(kept)
  expect(rebuilt.open).toBe(true)
  dispatchEvent(new window.CustomEvent('quiet:bots', { detail: feed }))
  await flush()

  await openChat('c-three')
  expect(doc.querySelector('#messages .tool-fold')).toBeNull()
  expect(doc.querySelectorAll('#messages .tool-card > .tool-row')).toHaveLength(3)
})

test('blocked cards stay outside the fold', async () => {
  await openChat('c-fold')
  const fold = doc.querySelector<HTMLElement>('#messages .tool-fold')!
  const blocked = doc.querySelectorAll<HTMLElement>('#messages .blocked-card')
  expect(blocked).toHaveLength(1)
  expect(fold.contains(blocked[0]!)).toBe(false)
  expect(doc.querySelector('#messages .tool-card .blocked-card')).toBeNull()
  expect(blocked[0]!.parentElement?.classList.contains('tool-blocked')).toBe(true)
  await repaintInPlace()
  expect(doc.querySelectorAll('#messages .blocked-card')).toHaveLength(1)
  expect(doc.querySelector('#messages .tool-fold .blocked-card')).toBeNull()
})

test('the notice and header say why the bot is gone, and reset for the next chat', async () => {
  const text = (): string => byId('chat-notice').querySelector('.chat-notice-text > span')?.textContent ?? ''
  const about = (): string => head().querySelector('.chat-head-desc')?.textContent ?? ''
  await openChat('c-mine')
  expect(byId('chat-notice').hidden).toBe(false)
  expect(text()).toBe('Pricing coach’s preset was removed. You can read this chat but not continue it.')
  expect(about()).toBe(`Preset removed on ${REMOVED_DAY}.`)
  await openChat('c-helper')
  expect(byId('chat-head-name').textContent).toBe('Old helper')
  expect(text()).toBe('Old helper was removed. You can read this chat but not continue it.')
  expect(about()).toBe(`Removed on ${REMOVED_DAY}.`)
  await openChat('c-churn')
  expect(text()).toBe('Its preset was removed or is no longer shared with your role. You can read this chat but not continue it.')
  expect(about()).toBe(GONE)
})

test('a history update does not discard an in-progress rename', async () => {
  await openChat('c-grill')
  const update = (minutesAgo: number): void => {
    const items = historyItems.map(entry => entry.id === 'c-grill-2' ? { ...entry, updatedAt: Date.now() - minutesAgo * 60_000 } : entry)
    dispatchEvent(new window.CustomEvent('quiet:history', { detail: items }))
  }
  byId('chat-chats').click()
  chatRows()[0]!.querySelector<HTMLButtonElement>('.chats-more')!.click()
  clickRenameAction()
  const input = chatsMenu()!.querySelector<HTMLInputElement>('.chats-rename')!
  input.value = 'Half-typed name'
  update(30)
  expect(input.isConnected).toBe(true)
  expect(doc.activeElement).toBe(input)
  expect(input.value).toBe('Half-typed name')
  key(input, 'Enter')
  expect(chatRows().map(row => row.querySelector('.chats-time')?.textContent)).toEqual([expect.any(String), '30m'])
  expect(chatRows()[0]!.querySelector('.chats-title')?.textContent).toBe('Half-typed name')
  expect(doc.activeElement).toBe(chatRows()[0]!.querySelector('.chats-open'))
  await flush()
  expect(requests.at(-1)).toEqual({ url: '/api/jobs/c-grill', method: 'PATCH', body: { label: 'Half-typed name', titleLocked: true } })

  chatRows()[1]!.querySelector<HTMLButtonElement>('.chats-more')!.click()
  const remove = [...doc.querySelectorAll<HTMLButtonElement>('.chat-chats > .row-menu button.row')].find(row => row.textContent === 'Delete chat')!
  remove.click()
  expect(remove.dataset.armed).toBe('true')
  update(10)
  expect(remove.isConnected).toBe(true)
  expect(remove.dataset.armed).toBe('true')
  key(doc.querySelector('.chat-chats > .row-menu')!, 'Escape')
  expect(doc.querySelector('.chat-chats > .row-menu')).toBeNull()
  expect(chatRows()[1]!.querySelector('.chats-time')?.textContent).toBe('10m')
  expect(doc.activeElement).toBe(chatRows()[1]!.querySelector('.chats-more'))
  key(chatsMenu()!, 'Escape')
})

test('opening an unavailable chat never shows the composer', async () => {
  await openChat('c-grill')
  const composer = byId('composer')
  expect(composer.hidden).toBe(false)
  const shown: boolean[] = []
  const watch = new window.MutationObserver(() => { shown.push(!composer.hidden) })
  dispatchEvent(new window.CustomEvent('quiet:open-chat', { detail: 'c-churn' }))
  watch.observe(composer, { attributes: true, attributeFilter: ['hidden'] })
  expect(composer.hidden).toBe(true)
  expect(byId('chat-notice').hidden).toBe(false)
  expect(head().hidden).toBe(false)
  expect(byId('chat-head-name').textContent).toBe('Churn analyst')
  await flush(16)
  watch.disconnect()
  expect(shown).not.toContain(true)
  expect(composer.hidden).toBe(true)
})

test('a pending permission makes the header wait for your OK in the soft tone', async () => {
  await openChat('c-wait')
  expect(byId('chat-head-status').textContent).toBe('Waiting for your OK')
  expect(byId('chat-head-status').dataset.tone).toBe('waiting')
})

test('a connector tool’s permission card has no Always allow', async () => {
  await openChat('c-app-perm')
  expect([...doc.querySelectorAll<HTMLButtonElement>('.chat-perm-actions button')].map(entry => entry.textContent)).toEqual(['Deny', 'Allow once'])
  await openChat('c-wait')
  expect([...doc.querySelectorAll<HTMLButtonElement>('.chat-perm-actions button')].map(entry => entry.textContent)).toContain('Always allow in this chat')
})

test('a pending approval shows the pink card and makes the header wait for your OK', async () => {
  await openChat('c-approve')
  expect(byId('chat-head-status').textContent).toBe('Waiting for your OK')
  expect(doc.querySelector('#messages [data-part="reply"] .activity-line')?.textContent).toBe('Waiting for your OK')
  expect(byId('messages').textContent).not.toContain('mcp__shiki_apps__slack_post_message')
  const card = doc.querySelector<HTMLElement>('#messages .approve')!
  expect(card.querySelector('.approve-title')?.textContent).toBe('Post to #sales in Slack')
  requests.length = 0
  card.querySelector<HTMLButtonElement>('.approve-post')!.click()
  await flush()
  expect(requests).toEqual([{ url: '/api/apps/approvals/ap-1', method: 'POST', body: { decision: 'post' } }])
  expect(doc.querySelector('#messages .approve .approve-done')?.textContent).toBe('Posted.')
})

test('Stop takes the buttons off the pending card before the stop request answers', async () => {
  await openChat('c-approve-stop')
  requests.length = 0
  byId('composer').querySelector<HTMLButtonElement>('.send')!.click()
  expect(doc.querySelector('#messages .approve .approve-actions')).toBeNull()
  expect(doc.querySelector('#messages .approve .approve-done')?.textContent).toBe('Expired')
  await flush()
  expect(requests).toContainEqual(expect.objectContaining({ url: '/api/jobs/c-approve-stop/kill', method: 'POST' }))
})

test('a refused Stop gives the pending card its buttons back', async () => {
  await openChat('c-approve-refused')
  byId('composer').querySelector<HTMLButtonElement>('.send')!.click()
  expect(doc.querySelector('#messages .approve .approve-actions')).toBeNull()
  await flush()
  expect(doc.querySelector('#messages .approve .approve-actions')).not.toBeNull()
  expect(doc.querySelector('#messages .approve .approve-done')).toBeNull()
})

test('an approval someone else answers is read-only and doesn’t make the header wait', async () => {
  await openChat('c-approve-other')
  expect(byId('chat-head-status').textContent).not.toBe('Waiting for your OK')
  expect(doc.querySelector('#messages .approve .approve-actions')).toBeNull()
  expect(doc.querySelector('#messages [data-part="reply"] .activity-line')?.textContent).toBe('Waiting for Ken')
  expect(doc.querySelector('#messages .approve .approve-note')?.textContent).toBe('Waiting for Ken')
})

test('moving from one row menu to another keeps the deferred repaint waiting', async () => {
  await openChat('c-grill')
  byId('chat-chats').click()
  chatRows()[0]!.querySelector<HTMLButtonElement>('.chats-more')!.click()
  dispatchEvent(new window.CustomEvent('quiet:history', { detail: historyItems.map(entry => entry.id === 'c-grill-2' ? { ...entry, updatedAt: Date.now() - 20 * 60_000 } : entry) }))
  const second = chatRows()[1]!.querySelector<HTMLButtonElement>('.chats-more')!
  second.click()
  expect(second.isConnected).toBe(true)
  expect(second.getAttribute('aria-expanded')).toBe('true')
  clickRenameAction()
  const input = chatsMenu()!.querySelector<HTMLInputElement>('.chats-rename')
  expect(input?.isConnected).toBe(true)
  key(input!, 'Escape')
  expect(chatRows()[1]!.querySelector('.chats-time')?.textContent).toBe('20m')
  key(chatsMenu()!, 'Escape')
})

test('a one-bot chat whose bot lists several AIs shows the AI picker on the AI the newest turn ran on', async () => {
  await openChat('c-ai')
  expect(aiPick().hidden).toBe(false)
  expect(aiSelect().getAttribute('aria-label')).toBe('AI')
  expect([...aiSelect().options].map(option => [option.value, option.textContent])).toEqual([['claude', 'Claude'], ['claude:palm', 'Claude · palm'], ['glm', 'GLM']])
  expect(aiSelect().options[0]!.title).toBe('Default')
  expect(aiSelect().value).toBe('glm')
})

test('picking GLM then sending posts ai: glm, and the next send posts no ai', async () => {
  await openChat('c-ai-pick')
  expect(aiSelect().value).toBe('claude')
  aiSelect().value = 'glm'
  aiSelect().dispatchEvent(new window.Event('change', { bubbles: true }))
  expect((await sendText('Try it on GLM'))?.ai).toBe('glm')
  expect(Object.keys((await sendText('And again')) ?? {})).not.toContain('ai')
})

test('a chat that never touches the picker sends no ai', async () => {
  await openChat('c-ai-plain')
  expect(aiPick().hidden).toBe(false)
  const body = await sendText('Plain message')
  expect(body?.message).toBe('Plain message')
  expect(Object.keys(body ?? {})).not.toContain('ai')
})

test('the picker is hidden when the bot lists one AI', async () => {
  await openChat('c-old')
  expect(byId('chat-head-name').textContent).toBe('Shiki')
  expect(aiPick().hidden).toBe(true)
})

test('the picker is hidden in a read-only chat', async () => {
  await openChat('c-churn')
  expect(byId('composer').hidden).toBe(true)
  expect(aiPick().hidden).toBe(true)
})

test('a new chat has no picker before its first message', async () => {
  await openChat('c-ai')
  expect(aiPick().hidden).toBe(false)
  dispatchEvent(new window.Event('quiet:new-chat'))
  await flush()
  expect(aiPick().hidden).toBe(true)
})

test('a pick survives a send that is queued behind a running reply', async () => {
  await openChat('c-ai-queued')
  aiSelect().value = 'glm'
  aiSelect().dispatchEvent(new window.Event('change', { bubbles: true }))
  expect((await sendText('Queue this on GLM'))?.ai).toBe('glm')
  expect((await sendText('And this one too'))?.ai).toBe('glm')
})

const replyOf = (turnId: string): HTMLElement => doc.querySelector<HTMLElement>(`#messages [data-turn="${turnId}"][data-part="reply"]`)!
const limitLine = (turnId: string): string | null | undefined => replyOf(turnId).querySelector('.turn-error .limit-line')?.textContent
const continueButton = (turnId: string): HTMLButtonElement | null => replyOf(turnId).querySelector<HTMLButtonElement>('.turn-error .continue-button')
const continuePick = (turnId: string): HTMLSelectElement | null => replyOf(turnId).querySelector<HTMLSelectElement>('.turn-error select.continue-pick')
const retryButton = (turnId: string): HTMLButtonElement | null => replyOf(turnId).querySelector<HTMLButtonElement>('.turn-error .retry-button')

test('a reply cut off by a usage limit says when Claude resets, today as a time and later with the day', async () => {
  await openChat('c-limit')
  expect(limitLine('c-limit-t2')).toBe(`Claude hit its usage limit. Resets ${new Date(NOON_TODAY).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`)
  await openChat('c-limit-day')
  expect(limitLine('c-limit-day-t2')).toBe(`Claude hit its usage limit. Resets ${new Date(NOON_IN_TWO_DAYS).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.`)
  await openChat('c-limit-plain')
  expect(limitLine('c-limit-plain-t2')).toBe('Claude hit its usage limit.')
})

test('Continue on the next AI re-sends the cut-off message there', async () => {
  await openChat('c-limit')
  expect(retryButton('c-limit-t2')).not.toBeNull()
  expect(continueButton('c-limit-t2')?.textContent).toBe('Continue on Claude · palm')
  requests.length = 0
  continueButton('c-limit-t2')!.click()
  await flush(16)
  const sent = requests.find(entry => entry.url === '/api/jobs/c-limit/reply')?.body
  expect(sent).toMatchObject({ message: 'Now ship it.', continueFrom: 'c-limit-t2', ai: 'claude:palm' })
  expect(Object.keys(sent ?? {})).not.toContain('parentTurnId')
  expect(Object.keys(sent ?? {})).not.toContain('from')
})

test('Pick another AI lists the bot’s other AIs and continues on the one picked', async () => {
  await openChat('c-limit')
  const pick = continuePick('c-limit-t2')!
  expect(pick.getAttribute('aria-label')).toBe('Pick another AI')
  expect([...pick.options].filter(option => !option.disabled).map(option => [option.value, option.textContent])).toEqual([['claude:palm', 'Claude · palm'], ['glm', 'GLM']])
  requests.length = 0
  pick.value = 'glm'
  pick.dispatchEvent(new window.Event('change', { bubbles: true }))
  await flush(16)
  expect(requests.find(entry => entry.url === '/api/jobs/c-limit/reply')?.body).toMatchObject({ continueFrom: 'c-limit-t2', ai: 'glm' })
})

test('a failed reply without a usage limit shows only Retry', async () => {
  await openChat('c-fail-plain')
  expect(retryButton('c-fail-plain-t2')).not.toBeNull()
  expect(limitLine('c-fail-plain-t2')).toBeUndefined()
  expect(replyOf('c-fail-plain-t2').querySelector('.turn-error p')?.textContent).toBe('Claude Code returned an error result: You’ve hit your weekly limit · resets 4pm')
  expect(continueButton('c-fail-plain-t2')).toBeNull()
  expect(continuePick('c-fail-plain-t2')).toBeNull()
})

test('a bot with one AI offers no Continue and no picker after a usage limit', async () => {
  await openChat('c-limit-one')
  expect(limitLine('c-limit-one-t2')).toStartWith('Claude hit its usage limit. Resets ')
  expect(retryButton('c-limit-one-t2')).not.toBeNull()
  expect(continueButton('c-limit-one-t2')).toBeNull()
  expect(continuePick('c-limit-one-t2')).toBeNull()
})

test('an older reply cut off by a usage limit shows only the line', async () => {
  await openChat('c-limit-old')
  expect(limitLine('c-limit-old-t2')).toStartWith('Claude hit its usage limit. Resets ')
  expect(continueButton('c-limit-old-t2')).toBeNull()
  expect(continuePick('c-limit-old-t2')).toBeNull()
})
