import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createAttentionStore } from '../server/attention'
import { createBotStore } from '../server/bots'
import type { Principal } from '../server/gate'
import type { JobRecord } from '../server/jobs'
import { pingsServerOwner, readerFor, terminalLinkOf, type RunLink } from '../server/ownership'
import { CLOSE_SIGNED_OUT } from '../server/routes/terminals'
import { writeSecrets } from '../server/secrets'
import { initScratchGitRepo } from './support/scratch-git-repo'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

type Init = { cookie?: string; bearer?: string }
type BotEntry = { id: string; kind: string; ownerId: string; owner?: string | null; mine?: boolean }

const signInAs = (team: TeamApp, who: 'aiko' | 'mai' | 'ravi' | 'lena') => team.signIn(`${who}@kumo.co`, { aiko: 'long-password-1', mai: 'long-password-2', ravi: 'long-password-3', lena: 'long-password-5' }[who])

const botBody = (name: string, extra: Record<string, unknown>) => ({
  name, description: '', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [], instructions: '',
  starters: [], projects: [], roles: [], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, tools: { read: true, edit: false, web: false }, ...extra,
})

async function makeBot(team: TeamApp, init: Init, name: string, extra: Record<string, unknown>): Promise<BotEntry> {
  const response = await team.call('POST', '/api/bots', { ...init, body: botBody(name, extra) })
  expect(response.status).toBe(200)
  return ((await response.json()) as { bot: BotEntry }).bot
}

async function people(team: TeamApp) {
  const preset = await makeBot(team, { bearer: team.bearer }, 'Helper', { kind: 'preset', roles: ['biz', 'po'] })
  const mai = await signInAs(team, 'mai')
  const lena = await signInAs(team, 'lena')
  const maiBot = await makeBot(team, { cookie: mai }, 'Mai helper', { kind: 'personal', presetId: preset.id })
  const lenaBot = await makeBot(team, { cookie: lena }, 'Lena helper', { kind: 'personal', presetId: preset.id })
  return { preset, mai, lena, maiBot, lenaBot }
}

async function jobsOf(team: TeamApp, init: Init, chat?: string): Promise<JobRecord[]> {
  return ((await (await team.call('GET', `/api/jobs${chat === undefined ? '' : `?chat=${chat}`}`, init)).json()) as { jobs: JobRecord[] }).jobs
}

async function settled(team: TeamApp, id: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (team.team.listJobs().filter(job => job.id === id || job.threadRoot === id || job.chatId === id).every(job => job.status !== 'running')) return
    await Bun.sleep(25)
  }
  throw new Error('chat still running')
}

const draftOf = (bot: BotEntry) => botBody('Draft', { kind: 'personal', presetId: (bot as unknown as { presetId: string }).presetId })

const person = (userId: string, via: Principal['via'] = 'session'): Principal => ({ via, role: 'admin', userId, user: null, sessionId: via === 'session' ? 's' : null, turn: null, chatId: null })

async function startChat(team: TeamApp, init: Init, prompt: string): Promise<JobRecord> {
  const chat = await (await team.call('POST', '/api/jobs', { ...init, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt } })).json() as JobRecord
  await settled(team, chat.id)
  return team.team.getJob(chat.id)!
}

async function openTerminal(team: TeamApp, init: Init): Promise<string> {
  return ((await (await team.call('POST', '/api/terminals', { ...init, body: { engine: 'claude', cwd: team.home } })).json()) as { id: string }).id
}

async function closeTerminals(team: TeamApp): Promise<void> {
  const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
  for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
}

async function groupChat(team: TeamApp, owner: Init, people: string[], asker: Init = owner, wait = true): Promise<{ group: string; chat: JobRecord }> {
  for (const [id, name] of [['m', 'Market research'], ['b', 'Biz grill bot']] as const) {
    await createBotStore().save({
      id, name, description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
      allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['biz'], canAsk: [],
      limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
    })
  }
  const made = await team.call('POST', '/api/groups', { ...owner, body: { bots: ['m', 'b'], people, name: 'Ops review' } })
  expect(made.status).toBe(201)
  const group = (await made.json() as { id: string }).id
  const opened = await team.call('POST', `/api/groups/${group}/chats`, { ...asker, body: { message: '@Market research hi' } })
  expect(opened.status).toBe(201)
  const chat = (await opened.json() as { chat: string }).chat
  if (wait) await settled(team, chat)
  return { group, chat: team.team.getJob(chat)! }
}

describe('bots belong to a person', () => {
  test('a member lists shared bots and only their own personal bots', async () => {
    const team = await teamApp()
    const { preset, mai, maiBot, lenaBot } = await people(team)
    const ids = ((await (await team.call('GET', '/api/bots', { cookie: mai })).json()) as { bots: BotEntry[] }).bots.map(bot => bot.id)
    expect(ids).toContain(preset.id)
    expect(ids).toContain(maiBot.id)
    expect(ids).toContain('shikidan')
    expect(ids).not.toContain(lenaBot.id)
    const lenaOpened = await team.call('GET', `/api/bots/${lenaBot.id}`, { cookie: mai })
    expect(lenaOpened.status).toBe(404)
    expect((await team.call('PUT', `/api/bots/${lenaBot.id}`, { cookie: mai, body: { name: 'Mine now' } })).status).toBe(404)
    expect((await team.call('DELETE', `/api/bots/${lenaBot.id}`, { cookie: mai })).status).toBe(404)
  })

  test('a member makes only personal bots', async () => {
    const team = await teamApp()
    const { preset, mai } = await people(team)
    const made = await makeBot(team, { cookie: mai }, 'Sneaky', { kind: 'preset', presetId: preset.id, roles: ['biz'] })
    expect(made.kind).toBe('personal')
    expect(made.ownerId).toBe('u-2')
  })

  test('a member cannot edit or remove a preset', async () => {
    const team = await teamApp()
    const { preset, mai } = await people(team)
    const edited = await team.call('PUT', `/api/bots/${preset.id}`, { cookie: mai, body: { name: 'Renamed' } })
    expect(edited.status).toBe(403)
    expect(await edited.json()).toEqual({ error: 'Admins only.' })
    expect((await team.call('DELETE', `/api/bots/${preset.id}`, { cookie: mai })).status).toBe(403)
  })

  test('a member edits and removes their own personal bot', async () => {
    const team = await teamApp()
    const { mai, maiBot } = await people(team)
    expect((await team.call('PUT', `/api/bots/${maiBot.id}`, { cookie: mai, body: { name: 'Mai notes' } })).status).toBe(200)
    expect((await team.call('DELETE', `/api/bots/${maiBot.id}`, { cookie: mai })).status).toBe(200)
  })

  test('a member tests only as themselves', async () => {
    const team = await teamApp()
    const { mai, maiBot } = await people(team)
    const started = await team.call('POST', '/api/bots/test', { cookie: mai, body: { role: 'po', draft: draftOf(maiBot), message: 'hi' } })
    expect(started.status).toBe(200)
    const { id } = await started.json() as { id: string }
    const root = (await jobsOf(team, { cookie: mai }, id)).find(job => job.id === id)
    expect(root?.chatRole).toBe('biz')
    expect(root?.owner).toBe('u-2')
  })

  test("a member's test chat ignores the folder it sends", async () => {
    const team = await teamApp()
    const { mkdir } = await import('node:fs/promises')
    const other = join(team.home, 'other-folder')
    await mkdir(other, { recursive: true })
    const { mai, maiBot } = await people(team)
    const cwdOf = async (init: Init) => {
      const started = await team.call('POST', '/api/bots/test', { ...init, body: { draft: draftOf(maiBot), message: 'hi', cwd: other } })
      expect(started.status).toBe(200)
      const { id } = await started.json() as { id: string }
      return (await jobsOf(team, { bearer: team.bearer }, id)).find(job => job.id === id)?.cwd
    }
    expect(await cwdOf({ cookie: mai })).not.toBe(other)
    expect(await cwdOf({ bearer: team.bearer })).toBe(other)
  })

  test("a member's test chat refuses a non-personal draft", async () => {
    const team = await teamApp()
    const { mai } = await people(team)
    const refused = await team.call('POST', '/api/bots/test', { cookie: mai, body: { draft: botBody('General', { kind: 'general', roles: ['biz'] }), message: 'hi' } })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Admins only.' })
  })

  test("a member's test-chat reply cannot raise the role", async () => {
    const team = await teamApp()
    const { mai, maiBot } = await people(team)
    const { id } = await (await team.call('POST', '/api/bots/test', { cookie: mai, body: { draft: draftOf(maiBot), message: 'hi' } })).json() as { id: string }
    await settled(team, id)
    const wide = botBody('Wide', { kind: 'general', tools: { read: true, edit: true, web: true }, roles: ['admin'] })
    const raised = await team.call('POST', `/api/jobs/${id}/reply`, { cookie: mai, body: { message: 'hi', draft: wide } })
    expect(raised.status).toBe(403)
    expect(await raised.json()).toEqual({ error: 'Admins only.' })
    const asAdmin = await team.call('POST', `/api/jobs/${id}/reply`, { cookie: mai, body: { message: 'role check', draft: draftOf(maiBot), role: 'admin' } })
    expect(asAdmin.status).toBe(200)
    const entry = team.resolved.find(item => item.params.prompt?.includes('role check'))!
    expect((entry.params.toolGuard as { tools: { edit: string } }).tools.edit).toBe('off')
  })

  test("an admin cannot start a chat with a member's personal bot", async () => {
    const team = await teamApp()
    const { lenaBot } = await people(team)
    const chat = await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'claude', prompt: 'hi', bot: lenaBot.id } })
    expect(chat.status).toBe(409)
    expect(await chat.json()).toEqual({ error: 'This bot is no longer available' })
    const tested = await team.call('POST', '/api/bots/test', { bearer: team.bearer, body: { draft: { ...draftOf(lenaBot), id: lenaBot.id }, message: 'hi' } })
    expect(tested.status).toBe(409)
  })

  test('pins keep only bots the member can see', async () => {
    const team = await teamApp()
    const { mai, maiBot, lenaBot } = await people(team)
    const pinned = await team.call('PUT', '/api/roster', { cookie: mai, body: { pinned: [maiBot.id, lenaBot.id] } })
    expect(((await pinned.json()) as { pinned: string[] }).pinned).toEqual([maiBot.id])
    expect(((await (await team.call('GET', '/api/roster', { cookie: mai })).json()) as { pinned: string[] }).pinned).toEqual([maiBot.id])
  })

  test("members see only their role's policy", async () => {
    const team = await teamApp()
    const policy = ((await (await team.call('GET', '/api/policy', { cookie: await signInAs(team, 'mai') })).json()) as { policy: Record<string, unknown> }).policy
    expect(Object.keys(policy)).toEqual(['biz'])
  })

  test('the admin feed marks owners', async () => {
    const team = await teamApp()
    const { preset, lenaBot } = await people(team)
    const feed = ((await (await team.call('GET', '/api/bots', { bearer: team.bearer })).json()) as { bots: BotEntry[] }).bots
    expect(feed.find(bot => bot.id === lenaBot.id)).toMatchObject({ owner: 'u-5', mine: false })
    expect(feed.find(bot => bot.id === preset.id)).toMatchObject({ owner: 'u-1', mine: true })
  })

  test('a member sees the projects of the bots they can use', async () => {
    const team = await teamApp()
    const { mkdir } = await import('node:fs/promises')
    const repos = ['site', 'secret'].map(name => join(team.home, name))
    for (const repo of repos) await mkdir(join(repo, '.git'), { recursive: true })
    const made = await Promise.all(repos.map(async (repo, index) => ((await (await team.call('POST', '/api/projects', { bearer: team.bearer, body: { name: `Project ${index}`, description: 'd', repos: [repo] } })).json()) as { project: { id: string } }).project.id))
    await makeBot(team, { bearer: team.bearer }, 'Site bot', { kind: 'general', roles: ['biz'], projects: [made[0]] })
    await makeBot(team, { bearer: team.bearer }, 'Admin bot', { kind: 'general', roles: [], projects: [made[1]] })
    const response = await team.call('GET', '/api/projects', { cookie: await signInAs(team, 'mai') })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ projects: [{ id: made[0], name: 'Project 0', description: 'd' }] })
  })

  test('a member cannot pick the permission mode of a chat turn', async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'biz', tool: 'read', access: 'off' } })
    const mai = await signInAs(team, 'mai')
    const started = await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', prompt: 'mode start', permissionMode: 'bypass' } })
    expect(started.status).toBe(200)
    const { id } = await started.json() as { id: string }
    await settled(team, id)
    expect((await team.call('POST', `/api/jobs/${id}/reply`, { cookie: mai, body: { message: 'mode reply', permissionMode: 'bypass' } })).status).toBe(200)
    for (const prompt of ['mode start', 'mode reply']) {
      const entry = team.resolved.find(item => item.params.prompt?.includes(prompt))!
      expect(entry.params.permissionMode).not.toBe('bypass')
    }
  })
})

describe('the bot knows who it talks with', () => {
  const coreRulesOf = (team: TeamApp, prompt: string) => String(team.resolved.find(item => item.params.prompt?.includes(prompt))?.params.coreRules)

  test("in team mode a member's prompt names the person", async () => {
    const team = await teamApp()
    const grill = await makeBot(team, { bearer: team.bearer }, 'Biz grill bot', { kind: 'general', roles: ['biz'], tools: { read: false, edit: false, web: false } })
    const mai = await signInAs(team, 'mai')
    expect((await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', prompt: 'grill me', bot: grill.id } })).status).toBe(200)
    expect(coreRulesOf(team, 'grill me')).toStartWith('You are Biz grill bot, a bot in Shikidan, talking with Mai Tan, who has the Biz role.')
    expect((await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', prompt: 'guide me' } })).status).toBe(200)
    expect(coreRulesOf(team, 'guide me')).toStartWith('You are Shiki, the built-in guide to Shikidan, talking with Mai Tan, who has the Biz role.')
  })

  test('the CLI token speaks as the owner', async () => {
    const team = await teamApp()
    expect((await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'token turn' } })).status).toBe(200)
    expect(coreRulesOf(team, 'token turn')).toStartWith('You are Shiki, the built-in guide to Shikidan, talking with Aiko Sato, who has the Admin role.')
  })

  test('team mode off keeps "talking with its owner."', async () => {
    const team = await teamApp({ on: false })
    expect((await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'open turn' } })).status).toBe(200)
    expect(coreRulesOf(team, 'open turn')).toStartWith('You are Shiki, the built-in guide to Shikidan, talking with its owner.')
  })
})

describe('terminals belong to a person', () => {
  type Socket = { opened: Promise<void>; closed: Promise<number> }

  function openSocket(port: number, id: string, cookie: string): Socket {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal/${id}`, { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie } } as unknown as string[])
    let resolveClosed: (code: number) => void = () => {}
    const closed = new Promise<number>(resolve => { resolveClosed = resolve })
    const opened = new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('socket errored before open')))
    })
    socket.addEventListener('close', event => resolveClosed(event.code))
    return { opened, closed }
  }

  const openTerminal = async (team: TeamApp, init: Init): Promise<string> => ((await (await team.call('POST', '/api/terminals', { ...init, body: { engine: 'claude', cwd: team.home } })).json()) as { id: string }).id
  const terminalIds = async (team: TeamApp, init: Init): Promise<string[]> => ((await (await team.call('GET', '/api/terminals', init)).json()) as { sessions: Array<{ id: string }> }).sessions.map(terminal => terminal.id)

  test('turning the Dev terminal switch off ends Dev terminals', async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
    const listening = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    try {
      const ravi = await signInAs(team, 'ravi')
      const id = await openTerminal(team, { cookie: ravi })
      const aikoTerminal = await openTerminal(team, { bearer: team.bearer })
      const socket = openSocket(listening.server!.port!, id, ravi)
      await socket.opened
      expect((await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'off' } })).status).toBe(200)
      expect(await socket.closed).toBe(CLOSE_SIGNED_OUT)
      const left = await terminalIds(team, { bearer: team.bearer })
      expect(left).not.toContain(id)
      expect(left).toContain(aikoTerminal)
      await team.call('DELETE', `/api/terminals/${aikoTerminal}`, { bearer: team.bearer })
    } finally {
      void listening.stop(true)
    }
  })

  test('a dev sees only their own terminals', async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
    const ravi = await signInAs(team, 'ravi')
    const aikoTerminal = await openTerminal(team, { bearer: team.bearer })
    const raviTerminal = await openTerminal(team, { cookie: ravi })
    const seen = await terminalIds(team, { cookie: ravi })
    expect(seen).toEqual([raviTerminal])
    expect((await team.call('DELETE', `/api/terminals/${aikoTerminal}`, { cookie: ravi })).status).toBe(404)
    expect((await team.call('GET', `/api/terminals/${aikoTerminal}/thread`, { cookie: ravi })).status).toBe(404)
    expect((await terminalIds(team, { bearer: team.bearer })).sort()).toEqual([aikoTerminal, raviTerminal].sort())
    for (const id of [aikoTerminal, raviTerminal]) await team.call('DELETE', `/api/terminals/${id}`, { bearer: team.bearer })
  })

  test('Dev may list resumable sessions, and Biz may not', async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
    const sessions = async (name: 'ravi' | 'mai') => team.call('GET', `/api/terminals/sessions?cwd=${encodeURIComponent(team.home)}`, { cookie: await signInAs(team, name) })
    expect((await sessions('ravi')).status).toBe(200)
    expect((await sessions('mai')).status).toBe(403)
  })
})

describe('history and alerts belong to a person', () => {
  test('member history holds only their chats and their reply previews', async () => {
    const replies = ['Aiko’s private reply', 'Mai’s reply']
    const team = await teamApp({ spawnAs: () => {
      const event = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: replies.shift() }] } })
      return { cmd: 'echo', args: [event], env: {} }
    } })
    const aikoChat = await (await team.call('POST', '/api/jobs', { cookie: await signInAs(team, 'aiko'), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    const mai = await signInAs(team, 'mai')
    const maiChat = await (await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    const history = async (init: Init) => ((await (await team.call('GET', '/api/history', init)).json()) as { items: Array<{ kind: string; id: string; running?: boolean; reply?: string }> }).items
    let all = [...await history({ bearer: team.bearer }), ...await history({ cookie: mai })]
    for (let tries = 0; tries < 50 && all.some(item => item.running); tries++) {
      await Bun.sleep(20)
      all = [...await history({ bearer: team.bearer }), ...await history({ cookie: mai })]
    }
    expect(all.find(item => item.id === aikoChat.id)?.reply).toBe('Aiko’s private reply')
    const items = await history({ cookie: mai })
    expect(items).toEqual([expect.objectContaining({ id: maiChat.id, kind: 'chat', reply: 'Mai’s reply' })])
  })

  test('only the chat owner marks it read', async () => {
    const team = await teamApp()
    const mai = await signInAs(team, 'mai')
    const chat = await startChat(team, { cookie: mai }, 'hi')
    const lena = await signInAs(team, 'lena')
    expect((await team.call('POST', `/api/jobs/${chat.id}/read`, { cookie: lena })).status).toBe(404)
    const read = await team.call('POST', `/api/jobs/${chat.id}/read`, { cookie: mai })
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual({ read: 0 })
  })

  test('history items name their owner, and admins see only their own chats', async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
    const maiChat = await (await team.call('POST', '/api/jobs', { cookie: await signInAs(team, 'mai'), body: { purpose: 'chat', engine: 'claude', prompt: 'hi' } })).json() as JobRecord
    const tokenChat = await (await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    const ravi = await signInAs(team, 'ravi')
    const terminal = ((await (await team.call('POST', '/api/terminals', { cookie: ravi, body: { engine: 'claude', cwd: team.home } })).json()) as { id: string }).id
    const items = ((await (await team.call('GET', '/api/history', { bearer: team.bearer })).json()) as { items: Array<{ id: string; owner?: string }> }).items
    expect(items.find(item => item.id === maiChat.id)).toBeUndefined()
    expect(items.find(item => item.id === tokenChat.id)?.owner).toBe('u-1')
    expect(items.find(item => item.id === terminal)?.owner).toBe('u-3')
    expect(((await (await team.call('GET', '/api/history', { cookie: ravi })).json()) as { items: Array<{ id: string; owner?: string }> }).items).toEqual([expect.objectContaining({ id: terminal, owner: 'u-3' })])
    await team.call('DELETE', `/api/terminals/${terminal}`, { bearer: team.bearer })
  })

  test("waiting on you shows a member's request only to that member", async () => {
    const attention = createAttentionStore(join(await import('node:os').then(os => os.tmpdir()), `skd-attention-${crypto.randomUUID()}.json`))
    const team = await teamApp({ attention })
    const aiko = await signInAs(team, 'aiko')
    const aikoChat = await (await team.call('POST', '/api/jobs', { cookie: aiko, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    const mai = await signInAs(team, 'mai')
    const maiChat = await (await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    expect([typeof aikoChat.id, typeof maiChat.id]).toEqual(['string', 'string'])
    for (const chat of [aikoChat, maiChat]) await attention.raise({ key: `permission:${chat.id}:r1`, kind: 'permission', title: chat.label, detail: 'Run ls', command: null, chatId: chat.id, jobId: chat.id, requestId: 'r1' })
    await attention.raise({ key: 'queue:1', kind: 'needs', title: 'Queue', detail: 'Pick one', command: null, chatId: null, jobId: null, requestId: null })
    const keys = ((await (await team.call('GET', '/api/attention', { cookie: aiko })).json()) as { items: Array<{ key: string }> }).items.map(item => item.key).sort()
    expect(keys).toEqual([`permission:${aikoChat.id}:r1`, 'queue:1'].sort())
    const dismiss = await team.call('POST', `/api/attention/${encodeURIComponent(`permission:${maiChat.id}:r1`)}/dismiss`, { cookie: aiko })
    expect(dismiss.status).toBe(404)
    const history = ((await (await team.call('GET', '/api/history', { cookie: mai })).json()) as { items: Array<{ id: string; waiting?: boolean }> }).items
    expect(history.find(item => item.id === maiChat.id)?.waiting).toBe(true)
  })

  test("the webhook stays quiet for a member's request, and for work started from their chat", async () => {
    const team = await teamApp()
    const mai = await signInAs(team, 'mai')
    const maiChat = await (await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    const aikoChat = await (await team.call('POST', '/api/jobs', { cookie: await signInAs(team, 'aiko'), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    const agent = { ...aikoChat, id: 'agent-1', purpose: 'agent', threadRoot: '', owner: undefined } as unknown as JobRecord
    expect(typeof maiChat.id).toBe('string')
    expect(typeof aikoChat.id).toBe('string')
    const getJob = (id: string) => [maiChat, aikoChat, agent].find(job => job.id === id)
    expect(await pingsServerOwner(maiChat, getJob)).toBe(false)
    expect(await pingsServerOwner(aikoChat, getJob)).toBe(true)
    expect(await pingsServerOwner(agent, getJob)).toBe(true)
    expect(await pingsServerOwner({ ...agent, id: 'agent-2', chatId: maiChat.id } as JobRecord, getJob)).toBe(false)
    const maiAgent = { ...agent, id: 'agent-3', threadRoot: 'agent-3', chatId: maiChat.id } as JobRecord
    const review = { ...agent, id: 'review-1', threadRoot: 'review-1', reviewOf: maiAgent.id } as JobRecord
    const withMai = (id: string) => [maiChat, aikoChat, agent, maiAgent].find(job => job.id === id)
    expect(await pingsServerOwner(review, withMai)).toBe(false)
    expect(await pingsServerOwner({ ...review, id: 'review-2', threadRoot: 'review-2', reviewOf: 'gone' } as JobRecord, withMai)).toBe(false)
  })

  test("the webhook follows what the server owner reads now: not a group they left, nor a group chat that names someone's private terminal", async () => {
    const team = await teamApp()
    try {
      const aiko = { cookie: await signInAs(team, 'aiko') }
      const kenji = { cookie: await team.signIn('kenji@kumo.co', 'long-password-4') }
      const getJob = (id: string) => team.team.getJob(id)
      const plain = await startChat(team, aiko, 'Aiko plain')
      const { chat: named } = await groupChat(team, aiko, ['u-4'])
      const { group, chat: left } = await groupChat(team, kenji, ['u-1'], aiko)
      const kenjiChat = await startChat(team, kenji, 'Kenji alone')
      const terminal = await openTerminal(team, kenji)
      Object.assign(terminalLinkOf(terminal)!, { sourceChat: kenjiChat.id })
      expect({ named: await pingsServerOwner(named, getJob), left: await pingsServerOwner(left, getJob) }).toEqual({ named: true, left: true })
      expect((await team.call('PUT', `/api/groups/${group}`, { ...kenji, body: { people: [] } })).status).toBe(200)
      Object.assign(named, { terminalId: terminal })
      expect({ plain: await pingsServerOwner(plain, getJob), named: await pingsServerOwner(named, getJob), left: await pingsServerOwner(left, getJob) }).toEqual({ plain: true, named: false, left: false })
    } finally {
      await closeTerminals(team)
    }
  })

  test("a slow group turn whose chat names someone's private terminal sends no webhook, while a plain one does", async () => {
    const hits: string[] = []
    const hook = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async request => { hits.push(await request.text()); return new Response('ok') } })
    const release = join(tmpdir(), `skd-slow-${crypto.randomUUID()}`)
    const assistant = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] } })
    const team = await teamApp({ spawnAs: () => ({ cmd: '/bin/sh', args: ['-c', `while [ ! -f '${release}' ]; do sleep 0.05; done; for i in $(seq 81); do echo '${assistant}'; done; sleep 30`], env: {} }) })
    try {
      await writeSecrets({ notifyWebhookUrl: `http://127.0.0.1:${hook.port}/hook` })
      const aiko = { cookie: await signInAs(team, 'aiko') }
      const kenji = { cookie: await team.signIn('kenji@kumo.co', 'long-password-4') }
      const kenjiChat = await (await team.call('POST', '/api/jobs', { ...kenji, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'Kenji alone' } })).json() as JobRecord
      const terminal = await openTerminal(team, kenji)
      Object.assign(terminalLinkOf(terminal)!, { sourceChat: kenjiChat.id })
      const named = await groupChat(team, aiko, ['u-4'], aiko, false)
      const plain = await groupChat(team, aiko, ['u-4'], aiko, false)
      Object.assign(named.chat, { terminalId: terminal, label: 'OKAPI-NAMED' })
      Object.assign(plain.chat, { label: 'OKAPI-PLAIN' })
      await writeFile(release, '')
      const slow = (id: string) => team.team.getJob(id)?.slowAt != null
      for (let tries = 0; tries < 200 && !(slow(named.chat.id) && slow(plain.chat.id) && hits.length > 0); tries++) await Bun.sleep(50)
      await Bun.sleep(300)
      expect({ slow: [slow(named.chat.id), slow(plain.chat.id)], named: hits.some(hit => hit.includes('OKAPI-NAMED')), plain: hits.some(hit => hit.includes('OKAPI-PLAIN')) }).toEqual({ slow: [true, true], named: false, plain: true })
    } finally {
      for (const job of team.team.listJobs()) if (job.status === 'running') await team.call('POST', `/api/jobs/${job.id}/kill`, { bearer: team.bearer })
      await closeTerminals(team)
      void hook.stop(true)
      await rm(release, { force: true })
    }
  })

  test('with team mode off the webhook always pings', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {}, 'Open chat')
    expect(await pingsServerOwner(chat, id => team.team.getJob(id))).toBe(true)
  })
})

describe('one read check per job', () => {
  test('a legacy step linked to a group chat and a private terminal is unreadable to a group member everywhere, not only in lists', async () => {
    const team = await teamApp()
    for (const [id, name] of [['m', 'Market research'], ['b', 'Biz grill bot']] as const) {
      await createBotStore().save({
        id, name, description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
        allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['biz'], canAsk: [],
        limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
      })
    }
    const aiko = { cookie: await signInAs(team, 'aiko') }
    const kenji = { cookie: await team.signIn('kenji@kumo.co', 'long-password-4') }
    const made = await team.call('POST', '/api/groups', { ...aiko, body: { bots: ['m', 'b'], people: ['u-4'], name: 'Ops review' } })
    expect(made.status).toBe(201)
    const opened = await team.call('POST', `/api/groups/${(await made.json() as { id: string }).id}/chats`, { ...aiko, body: { message: '@Market research hi' } })
    expect(opened.status).toBe(201)
    const groupChat = (await opened.json() as { chat: string }).chat
    const aikoChat = await (await team.call('POST', '/api/jobs', { ...aiko, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    const terminal = ((await (await team.call('POST', '/api/terminals', { ...aiko, body: { engine: 'claude', cwd: team.home } })).json()) as { id: string }).id
    try {
      Object.assign(terminalLinkOf(terminal)!, { sourceChat: aikoChat.id })
      const repo = join(team.home, 'repo')
      await mkdir(repo)
      await initScratchGitRepo(repo)
      const step = await (await team.call('POST', '/api/jobs', { ...aiko, body: { engine: 'claude', cwd: repo, prompt: 'p', label: 'OKAPI-LEGACY-STEP' } })).json() as JobRecord
      await settled(team, step.id)
      Object.assign(team.team.getJob(step.id)!, { chatId: groupChat, terminalId: terminal })
      expect((await jobsOf(team, kenji)).map(job => job.id)).not.toContain(step.id)
      for (const path of ['log', 'stream', 'activity']) {
        const response = await team.call('GET', `/api/jobs/${step.id}/${path}`, kenji)
        const body = response.status === 404 ? await response.json() : await response.body?.cancel().then(() => 'readable')
        expect({ path, status: response.status, body }).toEqual({ path, status: 404, body: { error: 'job not found' } })
      }
      expect((await team.call('GET', `/api/jobs/${step.id}/log`, aiko)).status).toBe(200)
    } finally {
      for (const job of team.team.listJobs()) if (job.status === 'running') await team.call('POST', `/api/jobs/${job.id}/kill`, { bearer: team.bearer })
      await team.call('DELETE', `/api/terminals/${terminal}`, { bearer: team.bearer })
    }
  })
})

describe('a record linked to a chat is read only by those who read that chat', () => {
  type Linked = { root: JobRecord; kind: string; job?: JobRecord; run?: RunLink }

  const linkedTo = (root: JobRecord): Linked[] => {
    const agent = (id: string, fields: Partial<JobRecord>) => ({ ...root, id, purpose: 'agent', threadRoot: id, terminalId: null, chatId: undefined, group: undefined, ...fields }) as JobRecord
    return [
      { root, kind: 'agent', job: agent(`${root.id}-agent`, { chatId: root.id }) },
      { root, kind: 'agent saved from the chat', job: agent(`${root.id}-saved`, { sourceChat: root.id }) },
      { root, kind: 'agent asked from the chat', job: agent(`${root.id}-asked`, { askChat: root.id }) },
      { root, kind: 'turn', job: { ...root, id: `${root.id}-turn`, threadRoot: root.id } as JobRecord },
      { root, kind: 'run', run: { chatId: root.id } },
      { root, kind: 'run saved from the chat', run: { sourceChat: root.id } },
    ]
  }

  async function chatsWithAPrivateTerminal(team: TeamApp) {
    const aiko = { cookie: await signInAs(team, 'aiko') }
    const kenji = { cookie: await team.signIn('kenji@kumo.co', 'long-password-4') }
    const mai = { cookie: await signInAs(team, 'mai') }
    const kenjiChat = await startChat(team, kenji, 'Kenji alone')
    const terminal = await openTerminal(team, kenji)
    Object.assign(terminalLinkOf(terminal)!, { sourceChat: kenjiChat.id })
    const shared = await startChat(team, aiko, 'Aiko with a private terminal')
    Object.assign(shared, { terminalId: terminal })
    return { aiko, kenjiChat, shared, plain: await startChat(team, aiko, 'Aiko plain'), maiChat: await startChat(team, mai, 'Mai alone') }
  }

  test("work started from Aiko's chat is closed to her once that chat names someone else's private terminal", async () => {
    const team = await teamApp()
    try {
      const { shared } = await chatsWithAPrivateTerminal(team)
      const reader = await readerFor(person('u-1'))
      const [agent, , , , run] = linkedTo(shared)
      expect({ root: reader.job(shared), agent: reader.job(agent!.job!), run: reader.run(run!.run!) }).toEqual({ root: false, agent: false, run: false })
    } finally {
      await closeTerminals(team)
    }
  })

  test('for every record linked to a chat, reading the record means reading that chat', async () => {
    const team = await teamApp()
    try {
      const { aiko, kenjiChat, shared, plain, maiChat } = await chatsWithAPrivateTerminal(team)
      const { chat: inGroup } = await groupChat(team, aiko, ['u-4'])
      const records = [kenjiChat, shared, plain, maiChat, inGroup].flatMap(linkedTo)
      const readers = [person('u-1'), person('u-4'), { ...person('u-2'), role: 'biz' as const }, person('u-1', 'token')]
      const broken: string[] = []
      for (const principal of readers) {
        const reader = await readerFor(principal)
        for (const record of records) {
          const reads = record.job === undefined ? reader.run(record.run!) : reader.job(record.job)
          if (reads && !reader.job(record.root)) broken.push(`${principal.userId} via ${principal.via} reads the ${record.kind} of "${record.root.label}"`)
        }
      }
      expect(broken).toEqual([])
    } finally {
      await closeTerminals(team)
    }
  })

  test('a chat that names a terminal which came from that same chat resolves and is read by nobody in team mode', async () => {
    const team = await teamApp()
    try {
      const aiko = { cookie: await signInAs(team, 'aiko') }
      const chat = await startChat(team, aiko, 'Loops back')
      const terminal = await openTerminal(team, aiko)
      Object.assign(terminalLinkOf(terminal)!, { sourceChat: chat.id })
      Object.assign(chat, { terminalId: terminal })
      const reads = await Promise.all([person('u-1'), person('u-4'), person('u-1', 'token'), person('u-1', 'open')].map(async principal => (await readerFor(principal)).job(chat)))
      expect(reads).toEqual([false, false, false, true])
      expect((await team.call('GET', `/api/jobs/${chat.id}/thread`, aiko)).status).toBe(404)
    } finally {
      await closeTerminals(team)
    }
  })
})
