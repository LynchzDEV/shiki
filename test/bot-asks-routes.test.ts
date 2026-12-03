import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { createBotAsks } from '../server/bot-asks'
import { createBotStore, type Bot } from '../server/bots'
import { createJobManager, type JobManager, type JobRecord, type OwnerRole } from '../server/jobs'
import type { EngineResolver } from '../server/jobs-engine-iface'
import { logEvent } from '../server/log-events'
import { readRedactedLog } from '../server/log-redaction'
import { actorSlot } from '../server/connectors/actor'
import { writePersonal } from '../server/connectors/people-store'
import { useTeam } from '../server/gate'
import { botAsksRoutes } from '../server/routes/bot-asks'
import type { Team } from '../server/team'
import { botsRoutes } from '../server/routes/bots'
import { jobsRoutes } from '../server/routes/jobs'
import { readApiToken, writeConfig } from '../server/secrets'
import { appsKey, turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp } from './support/team-app'
import { createClaudeAccounts } from '../server/claude-accounts'

const SESSION_LINE = '{"type":"system","subtype":"init","session_id":"sess-1"}'
const ANSWER = [SESSION_LINE, '{"type":"assistant","message":{"content":[{"type":"text","text":"Mostly yes."}]}}', '{"type":"result","subtype":"success","result":"Mostly yes."}']
const PERMISSION_LINE = JSON.stringify({ type: logEvent('permission_request'), requestId: 'req_1', toolName: 'WebSearch', title: 'Super Dev wants to search the web', input: { query: 'x' } })

let configDir: string
let scratch: string
const managers: JobManager[] = []

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-bot-asks-routes-'))
  process.env.SKD_CONFIG_DIR = configDir
  scratch = await realpath(await mkdtemp(join(homedir(), 'skd-bot-asks-routes-')))
  await mkdir(join(scratch, 'home'), { recursive: true })
  await writeConfig({ chatHome: join(scratch, 'home') })
  const bot = (overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot => ({
    description: '', kind: 'general', ownerId: 'o', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [],
    instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: [], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  })
  const store = createBotStore()
  await store.save(bot({ id: 'biz-grill', name: 'Biz grill', kind: 'preset', roles: ['biz'], canAsk: ['super-dev'] }))
  await store.save(bot({ id: 'super-dev', name: 'Super Dev', roles: ['biz'] }))
})

afterEach(async () => {
  for (const manager of managers.splice(0)) for (const job of manager.listJobs()) if (job.status === 'running') await manager.killJob(job.id).catch(() => {})
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(scratch, { recursive: true, force: true })
})

const lines = (all: string[], tail = '') => ({ cmd: '/bin/sh', args: ['-c', `${all.map(line => `echo '${line}'`).join('; ')}${tail}`], env: {} })
const byPurpose = (chat: EngineResolver, ask: EngineResolver): EngineResolver => (params) => params.coreRules?.includes('is asking you') ? ask(params) : chat(params)
const slowChat: EngineResolver = () => lines([SESSION_LINE], '; sleep 5')
const answer: EngineResolver = () => lines(ANSWER)

function setup(resolver: EngineResolver, ownerRole: OwnerRole = async () => 'admin') {
  const manager = createJobManager({ ownerRole })
  managers.push(manager)
  const asks = createBotAsks({ dir: configDir, manager, resolver, knownDirectories: () => [], ownerRole, readLog: (id) => readRedactedLog(manager.logPath(id), { ended: manager.getJob(id)?.status !== 'running' }) })
  const app = new Elysia().use(jobsRoutes(manager, resolver, { asks })).use(botsRoutes(manager, resolver, () => [], asks)).use(botAsksRoutes(manager, asks))
  return { manager, asks, app }
}

async function chatRoot(manager: JobManager, resolver: EngineResolver, extra: Record<string, unknown> = {}): Promise<JobRecord> {
  const created = await manager.createJob({ purpose: 'chat', bot: 'biz-grill', engine: 'claude', cwd: join(scratch, 'home'), prompt: 'Grill my pitch', label: 'Q3 pitch', ...extra }, resolver)
  if (!created.ok) throw new Error(created.error)
  return created.job
}

async function settled(manager: JobManager, id: string): Promise<JobRecord> {
  const deadline = Date.now() + 8000
  for (;;) {
    const job = manager.getJob(id)
    if (job !== undefined && job.status !== 'running') return job
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle`)
    await Bun.sleep(20)
  }
}

const call = async (app: Elysia, method: string, path: string, body?: unknown, turn?: string) => app.handle(new Request(`http://localhost${path}`, {
  method,
  headers: { 'content-type': 'application/json', ...(turn === undefined ? {} : { authorization: `Bearer ${turnToken(turn, await readApiToken())}` }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}))

describe('POST /api/bots/ask', () => {
  test("a running chat turn's token asks for that chat", async () => {
    const { manager, app } = setup(byPurpose(slowChat, answer))
    const root = await chatRoot(manager, slowChat)
    const response = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' }, root.id)
    expect(response.status).toBe(200)
    const { turn } = await response.json() as { turn: string }
    expect(manager.getJob(turn)).toMatchObject({ askChat: root.id, askTurn: root.id, actor: { kind: 'open' } })
  })

  test('a turn started for a person refuses to ask once team mode is off, and starts no ask', async () => {
    const { manager, app } = setup(byPurpose(slowChat, answer))
    const root = await chatRoot(manager, slowChat)
    expect(root.actor).toEqual({ kind: 'open' })
    Object.assign(manager.getJob(root.id)!, { actor: { kind: 'person', id: 'u-2' } })
    const response = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' }, root.id)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'Ask again so Shikidan knows whose logins to use.' })
    expect(manager.listJobs().filter(job => job.askChat === root.id)).toEqual([])
  })

  test('after team mode turns off, the owner’s turn asks as the owner, and a switch during the ask keeps the checked actor and hides the answer', async () => {
    const mode = { on: false, firstAdmin: 'u-1' as string | null }
    useTeam({ mode: () => mode, getJob: () => undefined } as unknown as Team)
    try {
      const { manager, asks } = setup(byPurpose(slowChat, answer))
      const root = await chatRoot(manager, slowChat)
      const app = new Elysia().use(botAsksRoutes(manager, asks))
      const asked = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' }, root.id)
      expect(asked.status).toBe(200)
      const ownersAsk = manager.getJob(((await asked.json()) as { turn: string }).turn)?.actor
      expect(ownersAsk).toEqual({ kind: 'open' })
      expect(actorSlot(ownersAsk, mode)).toEqual({ kind: 'person', slot: 'owner', owner: true })

      const browserRoot = await chatRoot(manager, slowChat)
      const fromBrowser = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'from the page', chat: browserRoot.id })
      expect(fromBrowser.status).toBe(200)
      expect(manager.getJob(((await fromBrowser.json()) as { turn: string }).turn)?.actor).toEqual({ kind: 'open' })

      mode.firstAdmin = null
      const switching = { ...asks, startAsk: async (input: Parameters<typeof asks.startAsk>[0]) => { mode.on = true; return asks.startAsk(input) } }
      const held = new Elysia().use(botAsksRoutes(manager, switching))
      const otherRoot = await chatRoot(manager, slowChat)
      const second = await call(held, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'again' }, otherRoot.id)
      expect(second.status).toBe(404)
      const child = manager.listJobs().find(job => job.askChat === otherRoot.id)
      expect(child?.actor).toEqual({ kind: 'open' })
      expect(actorSlot(child?.actor, mode)).toBeNull()
    } finally {
      useTeam(null)
    }
  })

  test('a browser ask admitted with team mode off is hidden when team mode turns on before its actor is built, and starts no ask', async () => {
    const mode = { on: false, firstAdmin: 'u-1' as string | null }
    const switchOnAfterAdmission = () => ({ on: mode.on, get firstAdmin() { const admin = mode.firstAdmin; mode.on = true; return admin } })
    useTeam({ mode: switchOnAfterAdmission, getJob: () => undefined } as unknown as Team)
    try {
      const { manager, asks } = setup(byPurpose(slowChat, answer))
      const root = await chatRoot(manager, slowChat, { owner: 'u-1' })
      mode.on = false
      const app = new Elysia().use(botAsksRoutes(manager, asks))
      const response = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'from the page', chat: root.id })
      expect(mode.on).toBe(true)
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'job not found' })
      expect(manager.listJobs().filter(job => job.askChat === root.id)).toEqual([])
    } finally {
      useTeam(null)
    }
  })

  test('a browser ask on the owner’s chat with team mode off uses the owner’s login, and nobody’s once team mode turns on', async () => {
    const seen: Array<string | null> = []
    const fetcher = (async (_url: string | URL | Request, init: RequestInit = {}) => {
      seen.push(new Headers(init.headers).get('authorization'))
      return Response.json({ items: [] })
    }) as unknown as typeof fetch
    try {
      const team = await teamApp({ fetch: fetcher })
      const base = {
        description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [], instructions: '',
        starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
      }
      await createBotStore().save({ ...base, id: 'research', name: 'Biz research', apps: [], canAsk: ['scout'] } as Bot)
      await createBotStore().save({ ...base, id: 'scout', name: 'Biz scout', apps: ['github'], canAsk: [] } as Bot)
      await writePersonal('owner', 'github', { token: 'github_pat_aiko-token-1', as: 'aiko', what: '1 repo', by: 'u-1', connectedAt: 1 })
      expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
      const chat = await (await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold', bot: 'research' } })).json() as JobRecord
      const asked = await team.call('POST', '/api/bots/ask', { body: { bot: 'scout', question: 'fixture:hold', chat: chat.id } })
      expect(asked.status).toBe(200)
      const ask = ((await asked.json()) as { turn: string }).turn
      expect(team.team.getJob(ask)?.actor).toEqual({ kind: 'open' })
      const search = async () => await (await team.call('POST', '/api/apps/call', { bearer: turnToken(ask, team.bearer), headers: { 'x-skd-apps': appsKey(ask, team.bearer) }, body: { tool: 'github_search', input: { query: 'renewal' } } })).json() as { isError: boolean; text: string }
      expect((await search()).isError).toBe(false)
      expect([...new Set(seen)]).toEqual(['Bearer github_pat_aiko-token-1'])

      seen.length = 0
      expect((await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: {} })).status).toBe(200)
      const refused = await search()
      expect(refused.isError).toBe(true)
      expect(refused.text).toContain('Ask again so Shikidan knows whose GitHub to use')
      expect(seen).toEqual([])
      for (const id of [ask, chat.id]) await team.call('POST', `/api/jobs/${id}/kill`, { bearer: team.bearer })
      while ([ask, chat.id].some(id => team.team.getJob(id)?.status === 'running')) await Bun.sleep(20)
    } finally {
      await closeTeamApps()
    }
  })

  test("a finished turn's token can't ask", async () => {
    const { manager, app } = setup(answer)
    const root = await chatRoot(manager, answer)
    await settled(manager, root.id)
    const response = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' }, root.id)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: "This turn can't ask other bots." })
  })

  test("a bot-to-bot turn's token can't ask", async () => {
    const { manager, app } = setup(byPurpose(slowChat, slowChat))
    const root = await chatRoot(manager, slowChat)
    const asked = await (await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' }, root.id)).json() as { turn: string }
    const nested = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' }, asked.turn)
    expect(nested.status).toBe(403)
    expect(await nested.json()).toEqual({ error: "This turn can't ask other bots." })
  })

  test('without a turn token the chat id is required', async () => {
    const { manager, app } = setup(answer)
    const root = await chatRoot(manager, answer)
    const missing = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' })
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({ error: 'Send chat with the chat id.' })
    const response = await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q', chat: root.id })
    expect(response.status).toBe(200)
    const { turn } = await response.json() as { turn: string }
    expect(manager.getJob(turn)?.askTurn).toBeUndefined()
  })
})

describe('ask status and views', () => {
  test('the ask status reports the answer', async () => {
    const { manager, app } = setup(answer)
    const root = await chatRoot(manager, answer)
    const { turn } = await (await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q', chat: root.id })).json() as { turn: string }
    await settled(manager, turn)
    expect(await (await call(app, 'GET', `/api/bots/asks/${turn}`)).json()).toEqual({ status: 'done', name: 'Super Dev', answer: 'Mostly yes.', error: '', limit: false })
    expect((await call(app, 'GET', `/api/bots/asks/${crypto.randomUUID()}`)).status).toBe(404)
  })

  test('the chat thread lists its asks with pending permissions', async () => {
    const askingPermission: EngineResolver = () => lines([SESSION_LINE, PERMISSION_LINE], '; sleep 5')
    const { manager, app } = setup(byPurpose(slowChat, askingPermission))
    const root = await chatRoot(manager, slowChat)
    const { turn } = await (await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' }, root.id)).json() as { turn: string }
    const deadline = Date.now() + 3000
    let thread: { asks: Array<{ bot: string; status: string; askedIn: string; permissions: unknown[] }> }
    do {
      await Bun.sleep(30)
      thread = await (await call(app, 'GET', `/api/jobs/${root.id}/thread`)).json()
    } while (thread.asks[0]?.permissions.length === 0 && Date.now() < deadline)
    expect(thread.asks[0]).toMatchObject({ turn, bot: 'super-dev', status: 'running', askedIn: root.id })
    expect(thread.asks[0]!.permissions[0]).toMatchObject({ requestId: 'req_1', state: 'pending', title: 'Super Dev wants to search the web' })
  })

  test('the bot-to-bot thread names who asked and in which chat', async () => {
    const { manager, app } = setup(answer)
    const root = await chatRoot(manager, answer)
    const { thread } = await (await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q', chat: root.id })).json() as { thread: string }
    const body = await (await call(app, 'GET', `/api/jobs/${thread}/thread`)).json()
    expect(body.askedBy).toEqual({ id: 'biz-grill', name: 'Biz grill' })
    expect(body.askedIn).toEqual({ id: root.id, title: 'Q3 pitch' })
    expect(body.asks).toBeUndefined()
  })

  test('the chat a bot was asked in is named with a code in its title as [REDACTED], even when the title was saved before the code was registered', async () => {
    const { manager, app } = setup(answer)
    const root = await chatRoot(manager, answer, { label: 'Q3 sk-ant-oat01-TESTaskedin0123456789' })
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTaskedin0123456789')
    const { thread } = await (await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q', chat: root.id })).json() as { thread: string }
    const body = await (await call(app, 'GET', `/api/jobs/${thread}/thread`)).json()
    expect(body.askedIn).toEqual({ id: root.id, title: 'Q3 [REDACTED]' })
  })

  test('exporting a bot-to-bot thread credits the asking bot', async () => {
    const { manager, app } = setup(answer)
    const root = await chatRoot(manager, answer)
    const { thread, turn } = await (await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q', chat: root.id })).json() as { thread: string; turn: string }
    await settled(manager, turn)
    const text = await (await call(app, 'GET', `/api/jobs/${thread}/export.md`)).text()
    expect(text).toContain('## Biz grill')
    expect(text).not.toContain('## You')
  })

  test("GET /api/bots/asks?chat= lists a chat's asks", async () => {
    const { manager, app } = setup(answer)
    const root = await chatRoot(manager, answer)
    await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q', chat: root.id })
    const { asks } = await (await call(app, 'GET', `/api/bots/asks?chat=${root.id}`)).json() as { asks: Array<{ question: string }> }
    expect(asks).toHaveLength(1)
    expect(asks[0]!.question).toBe('q')
  })
})

describe('stopping', () => {
  test('stopping the asking turn stops its ask', async () => {
    const holder: { asks?: ReturnType<typeof createBotAsks> } = {}
    const manager = createJobManager({ onJobSettled: (record) => { if (record.purpose === 'chat' && record.askChat === undefined) void holder.asks?.stopAsksOf(record.id) } })
    managers.push(manager)
    const resolver = byPurpose(slowChat, slowChat)
    holder.asks = createBotAsks({ dir: configDir, manager, resolver, knownDirectories: () => [], ownerRole: async () => 'admin', readLog: (id) => readRedactedLog(manager.logPath(id), { ended: manager.getJob(id)?.status !== 'running' }) })
    const app = new Elysia().use(jobsRoutes(manager, resolver, { asks: holder.asks })).use(botAsksRoutes(manager, holder.asks))
    const root = await chatRoot(manager, slowChat)
    const { turn } = await (await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q' }, root.id)).json() as { turn: string }
    await manager.killJob(root.id)
    expect((await settled(manager, turn)).stoppedAt).toBeNumber()
  })

  test('editing a bot so it is no longer shared ends its running answer', async () => {
    const memberRole: OwnerRole = async (owner) => owner === 'u-2' ? 'biz' : 'admin'
    const { manager, app } = setup(byPurpose(slowChat, slowChat), memberRole)
    const root = await chatRoot(manager, slowChat, { owner: 'u-2' })
    const { turn } = await (await call(app, 'POST', '/api/bots/ask', { bot: 'super-dev', question: 'q', chat: root.id })).json() as { turn: string }
    expect((await call(app, 'PUT', '/api/bots/super-dev', { roles: ['po'] })).status).toBe(200)
    await settled(manager, turn)
    expect(await (await call(app, 'GET', `/api/bots/asks/${turn}`)).json()).toMatchObject({ status: 'failed', error: 'Super Dev is no longer shared with Biz.' })
  })
})
