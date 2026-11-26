import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { createJobManager, type JobManager, type JobRecord } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { botsRoutes } from '../server/routes/bots'
import { jobsRoutes } from '../server/routes/jobs'
import { createBotStore, recordRecentBot, type Bot } from '../server/bots'
import { createConnectionStore } from '../server/agent-connections'
import { initScratchGitRepo } from './support/scratch-git-repo'

type Entry = Bot & { power: 'talk' | 'read' | 'full'; usable: boolean; unavailable: string | null }

let configDir: string
let repo: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-bots-routes-config-'))
  process.env.SKD_CONFIG_DIR = configDir
  process.env.SKD_FAKE_ENGINES = '1'
  repo = await mkdtemp(join(homedir(), 'skd-bots-routes-scratch-'))
  await initScratchGitRepo(repo)
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_FAKE_ENGINES
  await rm(configDir, { recursive: true, force: true })
  await rm(repo, { recursive: true, force: true })
})

async function waitUntil(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time')
    await Bun.sleep(10)
  }
}

const noopResolver: EngineResolver = () => ({ cmd: 'echo', args: ['ok'], env: {} })
const sessionLine = JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-test', resumeSupported: true })
const capture = (calls: EngineResolverParams[]): EngineResolver => (params) => {
  calls.push(params)
  return { cmd: '/bin/sh', args: ['-c', `echo '${sessionLine}'`], env: process.env as Record<string, string> }
}

function buildApp(manager: JobManager = createJobManager(), resolver: EngineResolver = noopResolver): Elysia {
  return new Elysia().use(botsRoutes(manager, resolver)).use(jobsRoutes(manager, resolver))
}

const send = (app: Elysia, method: string, path: string, body?: unknown) =>
  app.handle(new Request(`http://localhost${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }))

const botFields = (overrides: Partial<Bot> = {}) => ({
  name: 'Reader', description: 'Reads files', kind: 'general', presetId: null,
  look: { kind: 'ofuda', palette: 'paper' }, engine: 'claude', model: 'sonnet', allowedModels: [], instructions: 'Be brief.',
  starters: [], tools: { read: true, edit: false, web: false }, projects: [repo], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})

const storedBot = (overrides: Partial<Bot> = {}): Bot => ({ id: 'reader', ownerId: 'o', ...botFields(), ...overrides } as Bot)

describe('POST /api/bots validation', () => {
  test('saves a valid bot with a server-made id and the owner', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields())
    expect(response.status).toBe(200)
    const { bot } = (await response.json()) as { bot: Entry }
    expect(bot.id).toMatch(/^bot-[0-9a-f]{8}$/)
    expect(bot).toMatchObject({ ownerId: 'owner', power: 'read', usable: true, unavailable: null, projects: [await realpath(repo)] })
    expect(await createBotStore().get(bot.id)).not.toBeNull()
  })

  test('engine not signed in is rejected', async () => {
    delete process.env.SKD_FAKE_ENGINES
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ engine: 'glm' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "GLM isn't signed in on this server." })
  })

  test('a schema failure answers with the first issue', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ name: '' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Too small: expected string to have >=1 characters' })
  })

  test('codex bot needs edit', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ engine: 'codex' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Codex bots need Full access.' })
  })

  test('a bot with edit can only be shared with admin', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ tools: { read: true, edit: true, web: false }, roles: ['admin', 'dev'] }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Full access bots can only be shared with Admin.' })
  })

  test('a project outside home is rejected', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ projects: ['/tmp'] }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'cwd must be under $HOME' })
  })

  test('a personal bot without a preset is rejected', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'ghost' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Pick a preset to make this bot from.' })
  })

  test('personal bot cannot change its preset\'s tools', async () => {
    await createBotStore().save(storedBot({ id: 'preset-one', kind: 'preset', engine: 'claude', tools: { read: true, edit: false, web: false } }))
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({
      kind: 'personal', presetId: 'preset-one', engine: 'claude', tools: { read: true, edit: true, web: true }, projects: [],
    }))
    expect(response.status).toBe(200)
    const { bot } = (await response.json()) as { bot: Entry }
    expect(bot.tools).toEqual({ read: true, edit: false, web: false })
    expect(bot.projects).toEqual([await realpath(repo)])
    expect(bot.engine).toBe('claude')
  })

  test('a personal bot picks only models the preset allows', async () => {
    await createBotStore().save(storedBot({ id: 'preset-one', kind: 'preset', allowedModels: ['sonnet'] }))
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'preset-one', model: 'opus' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "Pick one of the preset's models." })
  })

  test('a personal bot saves its preset engine, not the body engine', async () => {
    await createBotStore().save(storedBot({ id: 'preset-one', kind: 'preset', engine: 'claude' }))
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'preset-one', engine: 'codex', model: null }))
    expect(response.status).toBe(200)
    expect(((await response.json()) as { bot: Entry }).bot).toMatchObject({ engine: 'claude', roles: [] })
  })

  test('a personal bot from a preset whose AI is not signed in is rejected', async () => {
    delete process.env.SKD_FAKE_ENGINES
    await createBotStore().save(storedBot({ id: 'preset-glm', kind: 'preset', engine: 'glm' }))
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'preset-glm', engine: 'claude', model: null }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "GLM isn't signed in on this server." })
  })

  test('the built-in bot is not a preset to copy', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'shikidan', model: null }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Pick a preset to make this bot from.' })
  })

  test('a custom connection bot needs Full access', async () => {
    await createConnectionStore(configDir).save({ id: 'qwen', name: 'Qwen Code', adapter: 'acp', command: 'qwen', args: ['--acp'], models: [] })
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ engine: 'qwen', model: null }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Qwen Code bots need Full access.' })
  })

  test('admin can make a personal bot from any preset', async () => {
    await createBotStore().save(storedBot({ id: 'preset-biz', kind: 'preset', roles: ['biz'] }))
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'preset-biz', model: null }))
    expect(response.status).toBe(200)
  })
})

describe('bots CRUD', () => {
  test('GET /api/bots lists power tags and the built-in first', async () => {
    await createBotStore().save(storedBot())
    await createBotStore().save(storedBot({ id: 'talker', tools: { read: false, edit: false, web: true } }))
    const { bots } = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { bots: Entry[] }
    expect(bots[0]).toMatchObject({ id: 'shikidan', power: 'full' })
    expect(bots.slice(1).map(bot => [bot.id, bot.power]).sort()).toEqual([['reader', 'read'], ['talker', 'talk']])
  })

  test('GET /api/bots marks a personal bot whose preset was deleted as unavailable', async () => {
    await createBotStore().save(storedBot({ id: 'mine', kind: 'personal', presetId: 'gone' }))
    const { bots } = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { bots: Entry[] }
    expect(bots.find(bot => bot.id === 'mine')).toMatchObject({ usable: false, unavailable: 'This bot is no longer available' })
  })

  test('recent and last bot keep only usable bots', async () => {
    await createBotStore().save(storedBot())
    await recordRecentBot('admin', 'reader')
    await recordRecentBot('admin', 'ghost')
    const body = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { recent: string[]; lastBotId: string | null }
    expect(body.recent).toEqual(['reader'])
    expect(body.lastBotId).toBeNull()
  })

  test('recent still lists 4 usable bots after one of them is deleted', async () => {
    const app = buildApp()
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      await createBotStore().save(storedBot({ id }))
      await recordRecentBot('admin', id)
    }
    const recent = async (): Promise<string[]> => ((await (await send(app, 'GET', '/api/bots')).json()) as { recent: string[] }).recent
    expect(await recent()).toEqual(['e', 'd', 'c', 'b'])
    await send(app, 'DELETE', '/api/bots/e')
    expect(await recent()).toEqual(['d', 'c', 'b', 'a'])
  })

  test('a personal bot is listed with its preset engine, model, tools and projects', async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'preset-one', kind: 'preset', engine: 'claude', model: 'sonnet', allowedModels: ['sonnet'] }))
    await store.save(storedBot({ id: 'mine', kind: 'personal', presetId: 'preset-one', engine: 'claude', model: 'sonnet', tools: { read: true, edit: false, web: false }, projects: [] }))
    await store.save(storedBot({ id: 'preset-one', kind: 'preset', engine: 'glm', model: 'glm-5', allowedModels: ['glm-5'], tools: { read: true, edit: false, web: true }, projects: [repo] }))
    const { bot } = (await (await send(buildApp(), 'GET', '/api/bots/mine')).json()) as { bot: Entry }
    expect(bot).toMatchObject({ engine: 'glm', model: 'glm-5', tools: { read: true, edit: false, web: true }, projects: [repo] })
    const { bots } = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { bots: Entry[] }
    expect(bots.find(entry => entry.id === 'mine')).toMatchObject({ engine: 'glm', tools: { read: true, edit: false, web: true } })
  })

  test('GET /api/bots/:id returns one entry and 404s an unknown id', async () => {
    await createBotStore().save(storedBot())
    const found = await send(buildApp(), 'GET', '/api/bots/reader')
    expect(((await found.json()) as { bot: Entry }).bot.id).toBe('reader')
    const missing = await send(buildApp(), 'GET', '/api/bots/ghost')
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'bot not found' })
  })

  test('PUT keeps kind and ownerId', async () => {
    await createBotStore().save(storedBot({ ownerId: 'someone' }))
    const response = await send(buildApp(), 'PUT', '/api/bots/reader', botFields({ name: 'Renamed', kind: 'preset' }))
    expect(response.status).toBe(200)
    expect(await createBotStore().get('reader')).toMatchObject({ name: 'Renamed', kind: 'general', ownerId: 'someone', id: 'reader' })
  })

  test('PUT to an unknown bot is 404', async () => {
    expect((await send(buildApp(), 'PUT', '/api/bots/ghost', botFields())).status).toBe(404)
  })

  test('DELETE removes a bot, refuses the built-in and 404s an unknown id', async () => {
    await createBotStore().save(storedBot())
    const app = buildApp()
    expect(await (await send(app, 'DELETE', '/api/bots/reader')).json()).toEqual({ ok: true })
    expect(await createBotStore().get('reader')).toBeNull()
    const builtIn = await send(app, 'DELETE', '/api/bots/shikidan')
    expect(builtIn.status).toBe(400)
    expect(await builtIn.json()).toEqual({ error: 'The Shikidan bot is built in.' })
    expect((await send(app, 'DELETE', '/api/bots/reader')).status).toBe(404)
  })

  test('a rebinding host is refused', async () => {
    const response = await buildApp().handle(new Request('http://rebind.example/api/bots'))
    expect(response.status).toBe(403)
  })
})

const withChats = (botIds: string[]): JobManager => {
  const manager = createJobManager()
  const roots = botIds.map((bot, index) => ({ id: `chat-${index}`, threadRoot: `chat-${index}`, purpose: 'chat', bot, label: 'old chat', status: 'done', startedAt: 1 }) as unknown as JobRecord)
  return { ...manager, listJobs: () => roots }
}

describe('removed bots and the pinned roster', () => {
  test('GET /api/bots lists removed bots separately', async () => {
    await createBotStore().save(storedBot())
    await createBotStore().save(storedBot({ id: 'kept', name: 'Kept' }))
    const app = buildApp()
    expect((await send(app, 'DELETE', '/api/bots/reader')).status).toBe(200)
    const body = (await (await send(app, 'GET', '/api/bots')).json()) as { bots: Entry[]; removed: unknown[] }
    expect(body.bots.map(bot => bot.id)).toEqual(['shikidan', 'kept'])
    expect(body.removed).toEqual([{ id: 'reader', name: 'Reader', look: { kind: 'ofuda', palette: 'paper' }, removedAt: expect.any(String) }])
  })

  test('PUT /api/roster validates and stores the order', async () => {
    await createBotStore().save(storedBot())
    await createBotStore().save(storedBot({ id: 'gone', name: 'Gone' }))
    const app = buildApp(withChats(['gone']))
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: [] })
    for (const body of [{}, { pinned: 'reader' }, { pinned: ['reader', 'reader'] }, { pinned: [1] }, { pinned: Array.from({ length: 51 }, (_, index) => `bot-${index}`) }]) {
      const refused = await send(app, 'PUT', '/api/roster', body)
      expect(refused.status, JSON.stringify(body)).toBe(400)
      expect(await refused.json()).toEqual({ error: 'Send pinned as a list of bot ids.' })
    }
    const unknown = await send(app, 'PUT', '/api/roster', { pinned: ['reader', 'ghost'] })
    expect(unknown.status).toBe(400)
    expect(await unknown.json()).toEqual({ error: 'Unknown bot ghost.' })
    const saved = await send(app, 'PUT', '/api/roster', { pinned: ['gone', 'reader', 'shikidan'] })
    expect(await saved.json()).toEqual({ pinned: ['gone', 'reader', 'shikidan'] })
    expect(JSON.parse(await readFile(join(configDir, 'roster.json'), 'utf8'))).toEqual({ pinned: ['gone', 'reader', 'shikidan'] })
    await send(app, 'DELETE', '/api/bots/gone')
    await send(app, 'DELETE', '/api/bots/reader')
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: ['gone', 'shikidan'] })
    expect((await send(app, 'PUT', '/api/roster', { pinned: ['reader'] })).status).toBe(200)
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: [] })
    expect((await buildApp().handle(new Request('http://rebind.example/api/roster'))).status).toBe(403)
  })
})

describe('/api/policy', () => {
  test('GET returns the policy and PUT changes one tool', async () => {
    const app = buildApp()
    const put = await send(app, 'PUT', '/api/policy', { role: 'dev', tool: 'web', access: 'off' })
    expect(((await put.json()) as { policy: { dev: { web: string } } }).policy.dev.web).toBe('off')
    const got = await send(app, 'GET', '/api/policy')
    expect(((await got.json()) as { policy: { dev: { web: string } } }).policy.dev.web).toBe('off')
  })

  test('PUT sets read projects', async () => {
    const put = await send(buildApp(), 'PUT', '/api/policy', { role: 'biz', readProjects: [repo] })
    expect(((await put.json()) as { policy: { biz: { readProjects: string[] } } }).policy.biz.readProjects).toEqual([repo])
  })

  test('PUT /api/policy rejects edit for dev', async () => {
    const response = await send(buildApp(), 'PUT', '/api/policy', { role: 'dev', tool: 'edit', access: 'allowed' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Edit projects and run commands is admin only.' })
  })

  test('PUT with read projects that are not strings is refused, not a server error', async () => {
    const response = await send(buildApp(), 'PUT', '/api/policy', { role: 'biz', readProjects: [1] })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Send role with tool and access, or role with readProjects.' })
  })

  test('PUT with an empty read project says what is wrong', async () => {
    const response = await send(buildApp(), 'PUT', '/api/policy', { role: 'biz', readProjects: [''] })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Too small: expected string to have >=1 characters' })
  })

  test('PUT with another shape is refused', async () => {
    const response = await send(buildApp(), 'PUT', '/api/policy', { role: 'dev' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Send role with tool and access, or role with readProjects.' })
  })
})

describe('POST /api/bots/test', () => {
  const draft = () => botFields()

  test('POST /api/bots/test starts an ephemeral guarded chat that stays out of the lists', async () => {
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capture(calls))
    const response = await send(app, 'POST', '/api/bots/test', { draft: draft(), message: 'hello' })
    expect(response.status).toBe(200)
    const { id } = (await response.json()) as { id: string }
    expect(calls[0]).toMatchObject({ engine: 'claude', edit: false, permissionMode: 'ask' })
    expect(calls[0]!.toolGuard).toMatchObject({ botName: 'Reader', cwd: await realpath(repo) })
    const { jobs } = (await (await send(app, 'GET', '/api/jobs')).json()) as { jobs: Array<{ id: string }> }
    expect(jobs.find(job => job.id === id)).toBeUndefined()
  })

  test('a test chat is recorded under the draft id, so a reply without the draft is refused', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    const { id } = (await (await send(app, 'POST', '/api/bots/test', { draft: draft(), message: 'one' })).json()) as { id: string }
    expect(manager.getJob(id)?.bot).toBe('draft')
    await waitUntil(() => manager.getJob(id)?.status !== 'running')
    const reply = await send(app, 'POST', `/api/jobs/${id}/reply`, { message: 'two' })
    expect(reply.status).toBe(409)
  })

  test('a draft cannot claim the built-in id to dodge the guard', async () => {
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capture(calls))
    await send(app, 'POST', '/api/bots/test', { draft: { ...draft(), id: 'shikidan' }, message: 'hello' })
    expect(calls[0]!.toolGuard).toBeTruthy()
  })

  test('POST /api/bots/test rejects a codex draft without edit', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots/test', { draft: botFields({ engine: 'codex' }), message: 'hi' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Codex bots need Full access.' })
  })

  test('a message is required', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots/test', { draft: draft(), message: ' ' })
    expect(response.status).toBe(400)
  })

  test('a later turn with the draft runs the draft again and restarting hides the chat', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    const { id } = (await (await send(app, 'POST', '/api/bots/test', { draft: draft(), message: 'one' })).json()) as { id: string }
    await waitUntil(() => manager.getJob(id)?.status !== 'running')
    const reply = await send(app, 'POST', `/api/jobs/${id}/reply`, { message: 'two', draft: draft() })
    expect(reply.status).toBe(200)
    expect(calls[1]!.toolGuard).toMatchObject({ botName: 'Reader' })
    await waitUntil(() => calls.length === 2 && manager.listJobs().every(job => job.status !== 'running'))
    expect((await send(app, 'GET', `/api/jobs/${id}/thread`)).status).toBe(200)
    const hidden = await send(app, 'PATCH', `/api/jobs/${id}`, { deleted: true })
    expect(hidden.status).toBe(200)
    expect((await send(app, 'GET', `/api/jobs/${id}/thread`)).status).toBe(404)
  })

  test('a reply with a draft to a non-test chat is refused', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    const started = await send(app, 'POST', '/api/jobs', { cwd: repo, prompt: 'hi', purpose: 'chat', engine: 'claude' })
    const { id } = (await started.json()) as { id: string }
    await waitUntil(() => manager.getJob(id)?.status !== 'running')
    const reply = await send(app, 'POST', `/api/jobs/${id}/reply`, { message: 'again', draft: draft() })
    expect(reply.status).toBe(400)
    expect(await reply.json()).toEqual({ error: 'draft bots only run in test chats' })
  })
})

describe('bot names and new personal bots', () => {
  const preset = (overrides: Partial<Bot> = {}): Bot => storedBot({ id: 'biz', name: 'Biz preset', kind: 'preset', tools: { read: false, edit: false, web: false }, projects: [], ...overrides })
  const personal = (name: string) => botFields({ kind: 'personal', presetId: 'biz', name, model: null })

  test('a duplicate name is refused: per owner for personal bots, across presets and general bots for the rest', async () => {
    const app = buildApp()
    await createBotStore().save(preset())
    await createBotStore().save(storedBot({ name: 'Market research' }))
    expect((await send(app, 'POST', '/api/bots', personal('Grill'))).status).toBe(200)
    const cases: Array<[Record<string, unknown>, string]> = [
      [personal(' grill '), 'You already have a bot called grill.'],
      [botFields({ kind: 'preset', name: 'market RESEARCH', projects: [] }), 'A general bot called market RESEARCH already exists.'],
      [botFields({ kind: 'general', name: 'Biz Preset' }), 'A preset called Biz Preset already exists.'],
      [botFields({ kind: 'preset', name: 'shikidan' }), 'A preset called shikidan already exists.'],
    ]
    for (const [body, error] of cases) {
      const refused = await send(app, 'POST', '/api/bots', body)
      expect(refused.status, error).toBe(400)
      expect(await refused.json()).toEqual({ error, field: 'name' })
    }
    expect((await send(app, 'POST', '/api/bots', personal('Biz preset'))).status).toBe(200)
    expect((await send(app, 'PUT', '/api/bots/reader', botFields({ name: 'Market research' }))).status).toBe(200)
    const renamed = await send(app, 'PUT', '/api/bots/reader', botFields({ name: 'Biz preset' }))
    expect(renamed.status).toBe(400)
    expect(await renamed.json()).toEqual({ error: 'A preset called Biz preset already exists.', field: 'name' })
  })

  test('a name held only by a hidden bot can be reused', async () => {
    const app = buildApp()
    await createBotStore().save(preset())
    await createBotStore().save(preset({ id: 'biz-two', name: 'Biz two' }))
    expect((await send(app, 'POST', '/api/bots', personal('Grill'))).status).toBe(200)
    expect((await send(app, 'DELETE', '/api/bots/biz')).status).toBe(200)
    expect((await send(app, 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'biz-two', name: 'grill', model: null }))).status).toBe(200)
    delete process.env.SKD_FAKE_ENGINES
    const full = { read: true, edit: true, web: false }
    await createConnectionStore(configDir).save({ id: 'gone-cli', name: 'Gone CLI', adapter: 'acp', command: 'shiki-test-missing-cli', args: [], models: [] })
    await createConnectionStore(configDir).save({ id: 'here-cli', name: 'Here CLI', adapter: 'acp', command: 'bun', args: [], models: [] })
    await createBotStore().save(storedBot({ id: 'asleep', name: 'Market', engine: 'gone-cli', model: null, tools: full }))
    expect((await send(app, 'POST', '/api/bots', botFields({ name: 'market', engine: 'here-cli', model: null, tools: full }))).status).toBe(200)
  })

  test('bots that already share a name can still be saved while their name stays the same', async () => {
    const app = buildApp()
    await createBotStore().save(storedBot({ id: 'twin-a', name: 'Twin' }))
    await createBotStore().save(storedBot({ id: 'twin-b', name: 'Twin' }))
    expect((await send(app, 'PUT', '/api/bots/twin-a', botFields({ name: 'twin', description: 'Edited' }))).status).toBe(200)
  })

  test('creating a personal bot makes it the bot picked next time; other kinds leave the pick alone', async () => {
    const app = buildApp()
    await createBotStore().save(preset())
    const { bot } = (await (await send(app, 'POST', '/api/bots', personal('Grill'))).json()) as { bot: Entry }
    expect((await send(app, 'POST', '/api/bots', botFields({ name: 'Another general' }))).status).toBe(200)
    const body = (await (await send(app, 'GET', '/api/bots')).json()) as { recent: string[]; lastBotId: string | null }
    expect(body.lastBotId).toBe(bot.id)
    expect(body.recent).toEqual([bot.id])
  })
})
