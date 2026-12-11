import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { exists, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { createJobManager, type JobManager, type JobRecord } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { botsRoutes } from '../server/routes/bots'
import { jobsRoutes } from '../server/routes/jobs'
import { jobMessages } from '../server/threads'
import { createBotStore, DEFAULT_LIMITS, recordRecentBot, type Bot } from '../server/bots'
import { createConnectionStore } from '../server/agent-connections'
import { decideTool } from '../server/tool-guard'
import { initScratchGitRepo } from './support/scratch-git-repo'
import { seedProject } from './support/projects'
import { main } from '../cli/shiki'
import { BOT_ACCESS_LOCKED, BOTS_ASK_ONLY, BOTS_REMOVE_LOCKED, turnToken } from '../server/turn-tokens'
import { readApiToken } from '../server/secrets'
import { createClaudeAccounts } from '../server/claude-accounts'

type Entry = Bot & { power: 'talk' | 'read' | 'full'; usable: boolean; unavailable: string | null; askable: string[] }

let configDir: string
let repo: string
const REPO = 'proj-repo'

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-bots-routes-config-'))
  process.env.SKD_CONFIG_DIR = configDir
  process.env.SKD_FAKE_ENGINES = '1'
  repo = await mkdtemp(join(homedir(), 'skd-bots-routes-scratch-'))
  await initScratchGitRepo(repo)
  await seedProject(configDir, { id: REPO, name: 'repo', repos: [await realpath(repo)] })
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

function buildApp(manager: JobManager = createJobManager(), resolver: EngineResolver = noopResolver, knownDirectories?: () => string[]): Elysia {
  return new Elysia().use(botsRoutes(manager, resolver, knownDirectories)).use(jobsRoutes(manager, resolver, { knownDirectories }))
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
  starters: [], tools: { read: true, edit: false, web: false }, projects: [REPO], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})

const storedBot = (overrides: Partial<Bot> = {}): Bot => ({ id: 'reader', ownerId: 'o', ...botFields(), ...overrides } as Bot)

describe('a bot that lists several AIs', () => {
  const post = (fields: Record<string, unknown>) => send(buildApp(), 'POST', '/api/bots', botFields(fields))

  test('every entry is checked like a single engine', async () => {
    delete process.env.SKD_FAKE_ENGINES
    const refused = await post({ engines: ['claude', 'glm'] })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: "GLM isn't signed in on this server." })
    const ghost = await post({ engines: ['claude', 'claude:ghost'] })
    expect(await ghost.json()).toEqual({ error: "Claude · ghost isn't signed in on this server." })
  })

  test('a list with Codex needs Full access', async () => {
    const response = await post({ engines: ['claude', 'codex'] })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Codex bots need Full access.' })
  })

  test('the first entry becomes engine, and an older client sending only engine keeps the list', async () => {
    const app = buildApp()
    const created = await send(app, 'POST', '/api/bots', botFields({ engine: 'claude', engines: ['claude'] }))
    const { bot } = (await created.json()) as { bot: Entry }
    await createClaudeAccounts().add('palm', 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789')
    expect((await send(app, 'PUT', `/api/bots/${bot.id}`, { engines: ['claude', 'claude:palm'] })).status).toBe(200)
    const moved = await send(app, 'PUT', `/api/bots/${bot.id}`, { engine: 'claude:palm' })
    expect(moved.status).toBe(200)
    expect(await createBotStore().get(bot.id)).toMatchObject({ engine: 'claude:palm', engines: ['claude:palm', 'claude'] })
  })

  test('a personal bot from a preset takes the preset’s list', async () => {
    await createClaudeAccounts().add('palm', 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789')
    await createBotStore().save(storedBot({ id: 'preset-two', kind: 'preset', engine: 'claude', engines: ['claude', 'claude:palm'] }))
    const response = await post({ kind: 'personal', presetId: 'preset-two', engine: 'claude', model: null })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { bot: Entry }).bot).toMatchObject({ engine: 'claude', engines: ['claude', 'claude:palm'] })
    const resolved = await createBotStore().list()
    expect(resolved.find(entry => entry.kind === 'personal')).toMatchObject({ engines: ['claude', 'claude:palm'] })
  })
})

describe('POST /api/bots validation', () => {
  test('saves a valid bot with a server-made id and the owner', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields())
    expect(response.status).toBe(200)
    const { bot } = (await response.json()) as { bot: Entry }
    expect(bot.id).toMatch(/^bot-[0-9a-f]{8}$/)
    expect(bot).toMatchObject({ ownerId: 'owner', power: 'read', usable: true, unavailable: null, projects: [REPO] })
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

  test('saving a bot with an unknown project id is refused', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ projects: [REPO, 'proj-nope'] }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Unknown project proj-nope.' })
  })

  test('saving a bot with an unknown app is refused', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ apps: ['slack', 'jira'] }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Unknown app: jira.' })
  })

  test('a repeated project id is saved once', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ projects: [REPO, REPO] }))
    expect(((await response.json()) as { bot: Entry }).bot.projects).toEqual([REPO])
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
    expect(bot.projects).toEqual([REPO])
    expect(bot.engine).toBe('claude')
  })

  test('a personal bot keeps a model the preset allows and stores an off-list model as null', async () => {
    await createBotStore().save(storedBot({ id: 'preset-one', kind: 'preset', model: 'sonnet', allowedModels: ['sonnet', 'haiku'] }))
    const picked = await send(buildApp(), 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'preset-one', model: 'haiku' }))
    expect(picked.status).toBe(200)
    const pickedBot = ((await picked.json()) as { bot: Entry }).bot
    expect(pickedBot.model).toBe('haiku')
    expect((await createBotStore().get(pickedBot.id))?.model).toBe('haiku')
    const offList = await send(buildApp(), 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'preset-one', model: 'opus', name: 'Other' }))
    expect(offList.status).toBe(200)
    const offListBot = ((await offList.json()) as { bot: Entry }).bot
    expect(offListBot.model).toBe('sonnet')
    expect((await createBotStore().get(offListBot.id))?.model).toBeNull()
  })

  test('a personal bot of a preset with no allowed models follows the preset model, through a GET and PUT round trip', async () => {
    const app = buildApp()
    await createBotStore().save(storedBot({ id: 'preset-one', kind: 'preset', model: 'sonnet', allowedModels: [], projects: [] }))
    await createBotStore().save(storedBot({ id: 'mine', kind: 'personal', presetId: 'preset-one', model: 'opus', roles: [], projects: [] }))
    const { bot: shown } = (await (await send(app, 'GET', '/api/bots/mine')).json()) as { bot: Entry & Record<string, unknown> }
    expect(shown.model).toBe('sonnet')
    const { power: _power, usable: _usable, unavailable: _unavailable, missingProjects: _missing, ...echo } = shown
    expect((await send(app, 'PUT', '/api/bots/mine', { ...echo, name: 'Renamed' })).status).toBe(200)
    expect(await createBotStore().get('mine')).toMatchObject({ name: 'Renamed', model: null })
    expect((await send(app, 'PUT', '/api/bots/preset-one', { model: 'opus' })).status).toBe(200)
    const { bot: after } = (await (await send(app, 'GET', '/api/bots/mine')).json()) as { bot: Entry }
    expect(after.model).toBe('opus')
    expect(await createBotStore().get('mine')).toMatchObject({ model: null })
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

describe('presets that take questions', () => {
  const feedEntry = async (app: Elysia, id: string) => ((await (await send(app, 'GET', '/api/bots')).json()) as { bots: Entry[] }).bots.find(bot => bot.id === id)!

  test('a preset keeps its Bots switch when saved, and one never set reads on', async () => {
    const app = buildApp()
    await createBotStore().save(storedBot({ id: 'moni', name: 'moni bot', kind: 'preset' }))
    expect((await send(app, 'PUT', '/api/bots/moni', { botsCanAsk: false })).status).toBe(200)
    expect((await feedEntry(app, 'moni')).botsCanAsk).toBe(false)
    expect((await send(app, 'PUT', '/api/bots/moni', { name: 'moni' })).status).toBe(200)
    expect((await feedEntry(app, 'moni')).botsCanAsk).toBe(false)
    await createBotStore().save(storedBot({ id: 'quiet', name: 'Quiet', kind: 'preset' }))
    expect((await send(app, 'PUT', '/api/bots/quiet', { name: 'Quiet one' })).status).toBe(200)
    expect((await feedEntry(app, 'quiet')).botsCanAsk).toBe(true)
  })

  test('a general bot switched to preset with no stored switch stays on', async () => {
    const app = buildApp()
    await createBotStore().save(storedBot({ id: 'reader' }))
    expect((await feedEntry(app, 'reader')).botsCanAsk).toBe(true)
    expect((await send(app, 'PUT', '/api/bots/reader', { kind: 'preset' })).status).toBe(200)
    expect((await feedEntry(app, 'reader')).botsCanAsk).toBe(true)
  })

  test("the bots feed lists Shiki's Can ask as every bot that takes questions", async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'super-dev', name: 'Super Dev' }))
    await store.save(storedBot({ id: 'market-research', name: 'Market research' }))
    await store.save(storedBot({ id: 'moni', name: 'moni bot', kind: 'preset', botsCanAsk: true }))
    await store.save(storedBot({ id: 'quiet', name: 'Quiet', kind: 'preset', botsCanAsk: false }))
    await store.save(storedBot({ id: 'fresh', name: 'Fresh', kind: 'preset' }))
    await store.save(storedBot({ id: 'legal-check', name: 'Legal check', botsCanAsk: false, roles: ['admin', 'biz'] }))
    expect((await feedEntry(buildApp(), 'shikidan')).canAsk).toEqual(['fresh', 'market-research', 'moni', 'super-dev'])
  })

  test('each bot lists the bots it may ask now, which its saved Can ask list alone does not decide', async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'moni', name: 'moni bot', kind: 'preset' }))
    await store.save(storedBot({ id: 'quiet', name: 'Quiet', kind: 'preset', botsCanAsk: false }))
    await store.save(storedBot({ id: 'mo-mine', name: 'Mo mine', kind: 'personal', presetId: 'moni' }))
    await store.save(storedBot({ id: 'grill', name: 'Grill', kind: 'preset', canAsk: ['moni', 'quiet', 'mo-mine', 'gone', 'grill'] }))
    await store.save(storedBot({ id: 'lonely', name: 'Lonely' }))
    const app = buildApp()
    expect((await feedEntry(app, 'grill')).askable).toEqual(['moni'])
    expect((await feedEntry(app, 'grill')).canAsk).toEqual(['moni', 'quiet', 'mo-mine', 'gone', 'grill'])
    expect((await feedEntry(app, 'lonely')).askable).toEqual([])
    expect((await feedEntry(app, 'shikidan')).askable.toSorted()).toEqual(['grill', 'lonely', 'moni'])
    const { bot } = (await (await send(app, 'GET', '/api/bots/grill')).json()) as { bot: Entry }
    expect(bot.askable).toEqual(['moni'])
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

  test('with team mode off every bot in the feed is the one person\'s own', async () => {
    await createBotStore().save(storedBot())
    const { bots } = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { bots: Entry[] }
    expect(bots.find(bot => bot.id === 'reader')).toMatchObject({ mine: true })
  })

  test('the feed lists Shiki as a general bot every role can use', async () => {
    const { bots } = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { bots: Entry[] }
    expect(bots[0]).toMatchObject({ id: 'shikidan', name: 'Shiki', kind: 'general', roles: ['admin', 'biz', 'po', 'dev'], botsCanAsk: true, usable: true, unavailable: null })
  })

  test('a recent list and last bot saved as shikidan still pick Shiki', async () => {
    await recordRecentBot('admin', 'shikidan')
    const body = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { recent: string[]; lastBotId: string | null }
    expect(body).toMatchObject({ recent: ['shikidan'], lastBotId: 'shikidan' })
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
    await store.save(storedBot({ id: 'preset-one', kind: 'preset', engine: 'glm', model: 'glm-5', allowedModels: ['glm-5'], tools: { read: true, edit: false, web: true }, projects: [REPO] }))
    const { bot } = (await (await send(buildApp(), 'GET', '/api/bots/mine')).json()) as { bot: Entry }
    expect(bot).toMatchObject({ engine: 'glm', model: 'glm-5', tools: { read: true, edit: false, web: true }, projects: [REPO] })
    const { bots } = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { bots: Entry[] }
    expect(bots.find(entry => entry.id === 'mine')).toMatchObject({ engine: 'glm', tools: { read: true, edit: false, web: true } })
  })

  test('an existing personal bot keeps every preset tool', async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'biz', kind: 'preset', tools: { read: true, edit: false, web: true }, projects: [] }))
    await store.save(storedBot({ id: 'mine', kind: 'personal', presetId: 'biz', model: null, roles: [], tools: { read: true, edit: false, web: false }, projects: [] }))
    const { bot } = (await (await send(buildApp(), 'GET', '/api/bots/mine')).json()) as { bot: Entry }
    expect(bot.tools).toEqual({ read: true, edit: false, web: true })
    expect((await send(buildApp(), 'PUT', '/api/bots/mine', { name: 'Renamed' })).status).toBe(200)
    expect(((await (await send(buildApp(), 'GET', '/api/bots/mine')).json()) as { bot: Entry }).bot.tools).toEqual({ read: true, edit: false, web: true })
  })

  test('a personal bot can turn off a tool its preset allows', async () => {
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capture(calls))
    const store = createBotStore()
    await store.save(storedBot({ id: 'biz', kind: 'preset', tools: { read: true, edit: false, web: true }, projects: [REPO] }))
    await store.save(storedBot({ id: 'mine', kind: 'personal', presetId: 'biz', model: null, roles: [], projects: [] }))
    const response = await send(app, 'PUT', '/api/bots/mine', { tools: { read: true, edit: false, web: false } })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { bot: Entry }).bot).toMatchObject({ tools: { read: true, edit: false, web: false }, power: 'read' })
    await store.save(storedBot({ id: 'biz', kind: 'preset', tools: { read: true, edit: false, web: false }, projects: [REPO] }))
    expect((await send(app, 'PUT', '/api/bots/mine', { name: 'Renamed', tools: { read: true, edit: false, web: false } })).status).toBe(200)
    await store.save(storedBot({ id: 'biz', kind: 'preset', tools: { read: true, edit: false, web: true }, projects: [REPO] }))
    expect(((await (await send(app, 'GET', '/api/bots/mine')).json()) as { bot: Entry }).bot.tools).toEqual({ read: true, edit: false, web: false })
    expect((await send(app, 'POST', '/api/jobs', { purpose: 'chat', bot: 'mine', engine: 'claude', cwd: repo, prompt: 'hi' })).status).toBe(200)
    expect(calls[0]!.toolGuard).toMatchObject({ tools: { read: 'allowed', edit: 'off', web: 'off' } })
    const draft = { ...(await store.get('mine')), tools: { read: false, edit: false, web: true } }
    expect((await send(app, 'POST', '/api/bots/test', { draft, message: 'hi' })).status).toBe(200)
    expect(calls[1]!.toolGuard).toMatchObject({ tools: { read: 'off', edit: 'off', web: 'allowed' } })
  })

  test('a personal bot cannot turn on a tool its preset lacks', async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'biz', kind: 'preset', tools: { read: true, edit: false, web: false }, projects: [] }))
    await store.save(storedBot({ id: 'mine', kind: 'personal', presetId: 'biz', model: null, roles: [], projects: [] }))
    const response = await send(buildApp(), 'PUT', '/api/bots/mine', { tools: { read: true, edit: false, web: true } })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "Web search and pages isn't in the preset this bot was made from." })
    expect(((await (await send(buildApp(), 'GET', '/api/bots/mine')).json()) as { bot: Entry }).bot.tools).toEqual({ read: true, edit: false, web: false })
  })

  test('a personal bot from a Full-access preset can toggle Edit', async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'full', kind: 'preset', tools: { read: false, edit: true, web: false }, projects: [] }))
    await store.save(storedBot({ id: 'mine', kind: 'personal', presetId: 'full', model: null, roles: [], projects: [], tools: { read: false, edit: true, web: false } }))
    const app = buildApp()
    expect((await send(app, 'PUT', '/api/bots/mine', { tools: { read: true, edit: false, web: false } })).status).toBe(200)
    expect((await store.get('mine'))!.toolsOff).toEqual(['edit'])
    expect((await send(app, 'PUT', '/api/bots/mine', { tools: { read: true, edit: true, web: false } })).status).toBe(200)
    expect((await store.get('mine'))!.toolsOff).toEqual([])
    const web = await send(app, 'PUT', '/api/bots/mine', { tools: { read: true, edit: true, web: true } })
    expect(web.status).toBe(400)
    expect(await web.json()).toEqual({ error: "Web search and pages isn't in the preset this bot was made from." })
  })

  test('a Codex bot counts every tool as on, whatever is stored', async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'cx', engine: 'codex', model: null, tools: { read: false, edit: true, web: false }, projects: [] }))
    await store.save(storedBot({ id: 'cx-preset', kind: 'preset', engine: 'codex', model: null, tools: { read: false, edit: true, web: false }, projects: [] }))
    await store.save(storedBot({ id: 'mine', kind: 'personal', presetId: 'cx-preset', model: null, roles: [], projects: [], toolsOff: ['web'] }))
    for (const id of ['cx', 'mine']) {
      const { bot } = (await (await send(buildApp(), 'GET', `/api/bots/${id}`)).json()) as { bot: Entry & { power: string } }
      expect(bot.tools).toEqual({ read: true, edit: true, web: true })
      expect(bot.power).toBe('full')
    }
  })

  test('a personal bot from a Codex preset stored with web off still saves', async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'cx-preset', kind: 'preset', engine: 'codex', model: null, tools: { read: false, edit: true, web: false }, projects: [] }))
    await store.save(storedBot({ id: 'mine', kind: 'personal', presetId: 'cx-preset', engine: 'codex', model: null, roles: [], projects: [], tools: { read: true, edit: true, web: true } }))
    const app = buildApp()
    const response = await send(app, 'PUT', '/api/bots/mine', { instructions: 'Changed.', tools: { read: true, edit: true, web: true } })
    expect(response.status).toBe(200)
    expect((await store.get('mine'))!.instructions).toBe('Changed.')
    expect((await store.get('mine'))!.toolsOff).toEqual([])
    expect((await store.get('mine'))!.tools).toEqual({ read: true, edit: true, web: true })
    const { bot } = (await (await send(app, 'GET', '/api/bots/mine')).json()) as { bot: Entry }
    expect(bot.tools).toEqual({ read: true, edit: true, web: true })
  })

  test('GET /api/bots shows project names and whether a repo is left', async () => {
    const kt = await mkdtemp(join(homedir(), 'skd-bots-routes-kt-'))
    try {
      const project = await seedProject(configDir, { name: 'KlangTech', repos: [await realpath(kt)] })
      await createBotStore().save(storedBot({ projects: [project.id] }))
      const reader = async () => ((await (await send(buildApp(), 'GET', '/api/bots')).json()) as { bots: Array<Entry & Record<string, unknown>> }).bots.find(entry => entry.id === 'reader')
      expect(await reader()).toMatchObject({ projects: [project.id], projectNames: ['KlangTech'], hasRepos: true, missingProjects: [] })
      await rm(kt, { recursive: true, force: true })
      expect(await reader()).toMatchObject({ projectNames: ['KlangTech'], hasRepos: false })
    } finally {
      await rm(kt, { recursive: true, force: true })
    }
  })

  test('a project id not in the store shows under missingProjects', async () => {
    await createBotStore().save(storedBot({ projects: [REPO, 'proj-gone'] }))
    const { bots } = (await (await send(buildApp(), 'GET', '/api/bots')).json()) as { bots: Array<Entry & { missingProjects: string[]; projectNames: string[] }> }
    expect(bots.find(entry => entry.id === 'reader')).toMatchObject({ missingProjects: ['proj-gone'], projectNames: ['repo'] })
    expect(bots.find(entry => entry.id === 'shikidan')).toMatchObject({ missingProjects: [], projectNames: [], hasRepos: false })
  })

  test('a personal bot saves when its preset lists a project that was removed', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    const store = createBotStore()
    await store.save(storedBot({ id: 'biz', kind: 'preset', projects: ['proj-gone', REPO] }))
    const created = await send(app, 'POST', '/api/bots', botFields({ kind: 'personal', presetId: 'biz', name: 'Mine', roles: [] }))
    expect(created.status).toBe(200)
    const { bot } = (await created.json()) as { bot: Entry & { missingProjects: string[] } }
    expect((await store.get(bot.id))!.projects).toEqual([REPO])
    expect(bot.missingProjects).toEqual(['proj-gone'])
    const tested = await send(app, 'POST', '/api/bots/test', { draft: await store.get(bot.id), message: 'hi' })
    expect(tested.status).toBe(200)
    expect(manager.getJob(((await tested.json()) as { id: string }).id)?.project).toBe(await realpath(repo))
    const chat = await send(app, 'POST', '/api/jobs', { purpose: 'chat', bot: bot.id, engine: 'claude', cwd: repo, prompt: 'hi' })
    expect(chat.status).toBe(200)
    expect(manager.getJob(((await chat.json()) as { id: string }).id)?.project).toBe(await realpath(repo))
  })

  test('GET /api/bots/:id returns one entry and 404s an unknown id', async () => {
    await createBotStore().save(storedBot())
    const found = await send(buildApp(), 'GET', '/api/bots/reader')
    expect(((await found.json()) as { bot: Entry }).bot.id).toBe('reader')
    const missing = await send(buildApp(), 'GET', '/api/bots/ghost')
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'bot not found' })
  })

  test('PUT keeps ownerId and a personal bot\'s kind; presets and general bots can switch kind', async () => {
    const app = buildApp()
    await createBotStore().save(storedBot({ ownerId: 'someone' }))
    expect((await send(app, 'PUT', '/api/bots/reader', botFields({ name: 'Renamed', kind: 'preset' }))).status).toBe(200)
    expect(await createBotStore().get('reader')).toMatchObject({ name: 'Renamed', kind: 'preset', ownerId: 'someone', id: 'reader' })
    expect((await send(app, 'PUT', '/api/bots/reader', botFields({ kind: 'personal' }))).status).toBe(200)
    expect((await createBotStore().get('reader'))?.kind).toBe('preset')
    await createBotStore().save(storedBot({ id: 'mine', kind: 'personal', presetId: 'reader', model: null, roles: [] }))
    expect((await send(app, 'PUT', '/api/bots/mine', { kind: 'general' })).status).toBe(200)
    expect((await createBotStore().get('mine'))?.kind).toBe('personal')
  })

  test('a bot stores Bots as its own field; a missing field lists as true for a general bot, and a preset keeps what it stored', async () => {
    const app = buildApp()
    await createBotStore().save(storedBot())
    const listed = async (id: string) => ((await (await send(app, 'GET', '/api/bots')).json()) as { bots: Entry[] }).bots.find(bot => bot.id === id)
    expect(await listed('reader')).toMatchObject({ kind: 'general', roles: ['admin'], botsCanAsk: true })
    expect((await send(app, 'PUT', '/api/bots/reader', { botsCanAsk: false, roles: ['admin', 'biz'] })).status).toBe(200)
    expect(await createBotStore().get('reader')).toMatchObject({ botsCanAsk: false })
    expect(await listed('reader')).toMatchObject({ botsCanAsk: false })
    expect((await send(app, 'PUT', '/api/bots/reader', { kind: 'preset', roles: ['admin', 'biz'] })).status).toBe(200)
    expect(await createBotStore().get('reader')).toMatchObject({ kind: 'preset', botsCanAsk: false })
    expect(await listed('reader')).toMatchObject({ botsCanAsk: false })
    const made = (await (await send(app, 'POST', '/api/bots', botFields({ name: 'Asker', kind: 'preset', roles: ['admin', 'biz'], botsCanAsk: true }))).json()) as { bot: Entry }
    expect(await createBotStore().get(made.bot.id)).toMatchObject({ botsCanAsk: true })
  })

  test('a general bot with Bots off and no Biz, PO or Dev is refused with "Pick at least one." unless it has Full access; a missing field still passes', async () => {
    const app = buildApp()
    await createBotStore().save(storedBot())
    expect((await send(app, 'PUT', '/api/bots/reader', { name: 'Still fine' })).status).toBe(200)
    const refused = await send(app, 'PUT', '/api/bots/reader', { botsCanAsk: false })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ error: 'Pick at least one.' })
    expect((await send(app, 'POST', '/api/bots', botFields({ name: 'Nobody', roles: [], botsCanAsk: false }))).status).toBe(400)
    expect((await send(app, 'POST', '/api/bots', botFields({ name: 'Full admin', botsCanAsk: false, tools: { read: true, edit: true, web: true } }))).status).toBe(200)
    expect((await send(app, 'POST', '/api/bots', botFields({ name: 'Preset', kind: 'preset', roles: ['admin', 'biz'], botsCanAsk: false }))).status).toBe(200)
  })

  test('shiki bots add --kind general --no-bots with no role gets the same refusal from the server', async () => {
    const app = buildApp()
    let err = ''
    const code = await main(['bots', 'add', 'Nobody', '--kind', 'general', '--no-bots'], { fetch: (request) => app.handle(request), stdout: () => {}, stderr: (chunk) => { err += chunk }, env: { SKD_CONFIG_DIR: configDir, SKD_URL: 'http://localhost' }, cwd: repo })
    expect(code).toBe(1)
    expect(err).toContain('Pick at least one.')
    expect((await createBotStore().list()).map(bot => bot.name)).not.toContain('Nobody')
  })

  test('Shiki can be duplicated into a normal custom bot and test-run, under both names', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, capture([]), () => [join(repo, 'a'), join(repo, 'b')])
    let out = ''
    let err = ''
    const run = (args: string[]) => main(args, { fetch: (request) => app.handle(request), stdout: (chunk) => { out += chunk }, stderr: (chunk) => { err += chunk }, env: { SKD_CONFIG_DIR: configDir, SKD_URL: 'http://localhost' }, cwd: repo })
    expect(await run(['bots', 'duplicate', 'shiki', 'Shiki copy'])).toBe(0)
    const copy = (await createBotStore().list()).find(bot => bot.name === 'Shiki copy')
    expect(copy).toMatchObject({ kind: 'general', roles: ['admin'], tools: { read: true, edit: true, web: true }, presetId: null })
    expect(copy!.id).not.toBe('shikidan')
    for (const name of ['shiki', 'shikidan']) expect(await run(['bots', 'test', name, 'hi'])).toBe(0)
    expect(err).toBe('')
    expect(out.match(/Test chat .+ started/g)).toHaveLength(2)
  })

  test('a preset with bots made from it stays a preset', async () => {
    await createBotStore().save(storedBot({ id: 'biz', kind: 'preset', projects: [] }))
    await createBotStore().save(storedBot({ id: 'mine', kind: 'personal', presetId: 'biz', model: null, roles: [] }))
    const response = await send(buildApp(), 'PUT', '/api/bots/biz', botFields({ kind: 'general', projects: [] }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Bots were made from this preset, so it stays a preset.' })
  })

  test('a PUT with only some fields keeps the rest, so a personal bot never stores its preset\'s model', async () => {
    await createBotStore().save(storedBot({ id: 'biz', kind: 'preset', model: 'sonnet', allowedModels: ['sonnet', 'opus'], projects: [] }))
    await createBotStore().save(storedBot({ id: 'mine', kind: 'personal', presetId: 'biz', model: null, roles: [], starters: ['Old'] }))
    const response = await send(buildApp(), 'PUT', '/api/bots/mine', { name: 'Grill', instructions: 'Grill me.', starters: ['Go'] })
    expect(response.status).toBe(200)
    expect(await createBotStore().get('mine')).toMatchObject({ name: 'Grill', instructions: 'Grill me.', starters: ['Go'], model: null, presetId: 'biz', kind: 'personal' })
  })

  test('saving a bot records when', async () => {
    const before = Date.now()
    const { bot } = (await (await send(buildApp(), 'POST', '/api/bots', botFields())).json()) as { bot: Entry & { updatedAt: string } }
    expect(Date.parse(bot.updatedAt)).toBeGreaterThanOrEqual(before)
    await createBotStore().save({ ...(await createBotStore().get(bot.id))!, updatedAt: '2020-01-01T00:00:00.000Z' })
    expect((await send(buildApp(), 'PUT', `/api/bots/${bot.id}`, { name: 'Reader two', updatedAt: '2019-01-01T00:00:00.000Z' })).status).toBe(200)
    expect(Date.parse((await createBotStore().get(bot.id))!.updatedAt!)).toBeGreaterThanOrEqual(before)
  })

  test('a name over 40 characters is refused', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ name: 'n'.repeat(41) }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Names can be up to 40 characters.', field: 'name' })
    expect((await send(buildApp(), 'POST', '/api/bots', botFields({ name: 'n'.repeat(40) }))).status).toBe(200)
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
    expect(await builtIn.json()).toEqual({ error: 'Shiki is built in.' })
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
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: [], terminals: [] })
    for (const body of [{}, { pinned: 'reader' }, { pinned: ['reader', 'reader'] }, { pinned: [1] }, { pinned: Array.from({ length: 51 }, (_, index) => `bot-${index}`) }]) {
      const refused = await send(app, 'PUT', '/api/roster', body)
      expect(refused.status, JSON.stringify(body)).toBe(400)
      expect(await refused.json()).toEqual({ error: 'Send pinned as a list of bot ids.' })
    }
    const unknown = await send(app, 'PUT', '/api/roster', { pinned: ['reader', 'ghost'] })
    expect(unknown.status).toBe(400)
    expect(await unknown.json()).toEqual({ error: 'Unknown bot ghost.' })
    const saved = await send(app, 'PUT', '/api/roster', { pinned: ['gone', 'reader', 'shikidan'] })
    expect(await saved.json()).toEqual({ pinned: ['gone', 'reader', 'shikidan'], terminals: [] })
    expect(JSON.parse(await readFile(join(configDir, 'roster.json'), 'utf8'))).toEqual({ pinned: ['gone', 'reader', 'shikidan'], terminals: [] })
    await send(app, 'DELETE', '/api/bots/gone')
    await send(app, 'DELETE', '/api/bots/reader')
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: ['gone', 'shikidan'], terminals: [] })
    const removedOnly = await send(app, 'PUT', '/api/roster', { pinned: ['reader'] })
    expect(removedOnly.status).toBe(200)
    expect(await removedOnly.json()).toEqual({ pinned: [], terminals: [] })
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: [], terminals: [] })
    expect(await (await send(app, 'PUT', '/api/roster', { terminals: ['session:s1'] })).json()).toEqual({ pinned: [], terminals: ['session:s1'] })
    expect(JSON.parse(await readFile(join(configDir, 'roster.json'), 'utf8'))).toEqual({ pinned: ['reader'], terminals: ['session:s1'] })
    expect((await buildApp().handle(new Request('http://rebind.example/api/roster'))).status).toBe(403)
  })

  test('PUT /api/roster validates and stores the terminal order', async () => {
    const app = buildApp()
    const longId = `terminal:${'a'.repeat(129)}`
    for (const terminals of ['terminal:t1', ['terminal:t1', 'terminal:t1'], [1], ['t1'], ['bot:t1'], ['terminal:'], ['session:a b'], ['session:../x'], [longId], [...Array.from({ length: 50 }, (_, index) => `terminal:t${index}`), 'bad key'], Array.from({ length: 51 }, () => 'terminal:t1')]) {
      const refused = await send(app, 'PUT', '/api/roster', { terminals })
      expect(refused.status, JSON.stringify(terminals)).toBe(400)
      expect(await refused.json()).toEqual({ error: 'Send terminals as a list of terminal keys.' })
    }
    expect((await send(app, 'PUT', '/api/roster', { pinned: ['shikidan'], terminals: ['terminal:t1', 'terminal:t1'] })).status).toBe(400)
    const full = await send(app, 'PUT', '/api/roster', { terminals: Array.from({ length: 51 }, (_, index) => `terminal:t${index}`) })
    expect(full.status).toBe(400)
    expect(await full.json()).toEqual({ error: 'You can pin up to 50 terminals. Unpin one first.' })
    expect(await (await send(app, 'PUT', '/api/roster', { pinned: 'shikidan', terminals: Array.from({ length: 51 }, (_, index) => `terminal:t${index}`) })).json()).toEqual({ error: 'Send pinned as a list of bot ids.' })
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: [], terminals: [] })
    const keys = ['session:3f2a1c9e-0000-4000-8000-00000000abcd', 'terminal:t-9_x.1', `terminal:${'a'.repeat(128)}`]
    const saved = await send(app, 'PUT', '/api/roster', { terminals: keys })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ pinned: [], terminals: keys })
    expect(JSON.parse(await readFile(join(configDir, 'roster.json'), 'utf8'))).toEqual({ pinned: [], terminals: keys })
    expect(await (await send(app, 'PUT', '/api/roster', { pinned: ['shikidan'] })).json()).toEqual({ pinned: ['shikidan'], terminals: keys })
    expect(await (await send(app, 'PUT', '/api/roster', { terminals: ['terminal:ghost'] })).json()).toEqual({ pinned: ['shikidan'], terminals: ['terminal:ghost'] })
    expect(await (await send(app, 'PUT', '/api/roster', { pinned: [], terminals: [] })).json()).toEqual({ pinned: [], terminals: [] })
    expect((await buildApp().handle(new Request('http://rebind.example/api/roster', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ terminals: [] }) }))).status).toBe(403)
  })

  test('a roster file with bad terminal keys reads clean', async () => {
    const app = buildApp()
    const many = Array.from({ length: 55 }, (_, index) => `terminal:t${index}`)
    await writeFile(join(configDir, 'roster.json'), JSON.stringify({ pinned: [], terminals: ['session:s1', 'session:s1', 'bad key', 'session:../x', 7, `terminal:${'a'.repeat(129)}`, ...many] }))
    const clean = ['session:s1', ...many.slice(0, 49)]
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: [], terminals: clean })
    const unpinned = await send(app, 'PUT', '/api/roster', { terminals: clean.slice(1) })
    expect(unpinned.status).toBe(200)
    expect(await (await send(app, 'PUT', '/api/roster', { pinned: ['shikidan'] })).json()).toEqual({ pinned: ['shikidan'], terminals: clean.slice(1) })
  })

  test('GET /api/roster returns pinned terminals beside pinned bots', async () => {
    await createBotStore().save(storedBot())
    const app = buildApp()
    await Promise.all([send(app, 'PUT', '/api/roster', { pinned: ['reader'] }), send(app, 'PUT', '/api/roster', { terminals: ['terminal:t1', 'session:s1'] })])
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: ['reader'], terminals: ['terminal:t1', 'session:s1'] })
    await writeFile(join(configDir, 'roster.json'), JSON.stringify({ pinned: ['reader'], terminals: 'session:s1' }))
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: ['reader'], terminals: [] })
    await writeFile(join(configDir, 'roster.json'), JSON.stringify({ terminals: ['session:s1', 7] }))
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: [], terminals: ['session:s1'] })
    await writeFile(join(configDir, 'roster.json'), JSON.stringify({ pinned: 'reader', terminals: ['session:s1'] }))
    expect(await (await send(app, 'GET', '/api/roster')).json()).toEqual({ pinned: [], terminals: ['session:s1'] })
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
    const put = await send(buildApp(), 'PUT', '/api/policy', { role: 'biz', readProjects: [REPO] })
    expect(((await put.json()) as { policy: { biz: { readProjects: string[] } } }).policy.biz.readProjects).toEqual([REPO])
  })

  test('PUT /api/policy refuses an unknown project id', async () => {
    const response = await send(buildApp(), 'PUT', '/api/policy', { role: 'biz', readProjects: [REPO, 'proj-nope'] })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Unknown project proj-nope.' })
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

  test('a test chat starts where a real chat would: at the shared parent of the draft\'s projects', async () => {
    const [army, kchat] = [join(repo, 'army'), join(repo, 'kchat')]
    for (const folder of [army, kchat]) await mkdir(folder, { recursive: true })
    const ids = await Promise.all([army, kchat].map(async folder => (await seedProject(configDir, { name: folder.slice(-5), repos: [await realpath(folder)] })).id))
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const { id } = (await (await send(buildApp(manager, capture(calls)), 'POST', '/api/bots/test', { draft: botFields({ projects: ids }), message: 'hello' })).json()) as { id: string }
    expect(manager.getJob(id)).toMatchObject({ cwd: await realpath(repo), project: await realpath(repo) })
    expect(calls[0]!.toolGuard).toMatchObject({ projects: [await realpath(army), await realpath(kchat)], cwd: await realpath(repo) })
  })

  test('a test chat for a bot with no projects starts in Chat home, the same fallback as a real chat', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, capture([]), () => [join(repo, 'a'), join(repo, 'b')])
    const started = await send(app, 'POST', '/api/bots/test', { draft: botFields({ projects: [], tools: { read: false, edit: false, web: false } }), message: 'hello', cwd: '' })
    expect(started.status).toBe(200)
    const { id } = (await started.json()) as { id: string }
    expect(manager.getJob(id)).toMatchObject({ cwd: await realpath(repo), project: null })
    const none = await send(buildApp(createJobManager(), capture([]), () => []), 'POST', '/api/bots/test', { draft: botFields({ projects: [], tools: { read: false, edit: false, web: false } }), message: 'hello' })
    expect(none.status).toBe(400)
    expect(await none.json()).toEqual({ error: 'Set your projects folder in Chat home first.' })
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

  test('a test turn as Biz uses Biz\'s policy', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    expect((await send(app, 'PUT', '/api/policy', { role: 'biz', tool: 'web', access: 'ask' })).status).toBe(200)
    const shared = botFields({ roles: ['admin', 'biz'], tools: { read: true, edit: false, web: true } })
    const { id } = (await (await send(app, 'POST', '/api/bots/test', { draft: shared, message: 'one', cwd: repo, role: 'biz' })).json()) as { id: string }
    expect(calls[0]!.toolGuard).toMatchObject({ tools: { read: 'allowed', edit: 'off', web: 'ask' }, projects: [] })
    await waitUntil(() => manager.getJob(id)?.status !== 'running')
    expect((await send(app, 'POST', `/api/jobs/${id}/reply`, { message: 'two', draft: shared, role: 'admin' })).status).toBe(200)
    expect(calls[1]!.toolGuard).toMatchObject({ tools: { read: 'allowed', edit: 'off', web: 'allowed' }, projects: [await realpath(repo)] })
  })

  test('each turn records whether it had web access, from its effective tools, and the thread shows it', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    expect((await send(app, 'PUT', '/api/policy', { role: 'biz', tool: 'web', access: 'off' })).status).toBe(200)
    const shared = botFields({ roles: ['admin', 'biz'], tools: { read: true, edit: false, web: true } })
    const { id } = (await (await send(app, 'POST', '/api/bots/test', { draft: shared, message: 'one', cwd: repo, role: 'biz' })).json()) as { id: string }
    expect(manager.getJob(id)?.web).toBe(false)
    expect(jobMessages(manager.getJob(id)!, '')[0]).toMatchObject({ kind: 'prompt', web: false })
    await waitUntil(() => manager.getJob(id)?.status !== 'running')
    const reply = (await (await send(app, 'POST', `/api/jobs/${id}/reply`, { message: 'two', draft: shared, role: 'admin' })).json()) as { id: string }
    expect(manager.getJob(reply.id)?.web).toBe(true)
    expect((await send(app, 'PUT', '/api/policy', { role: 'biz', tool: 'web', access: 'ask' })).status).toBe(200)
    const asked = (await (await send(app, 'POST', '/api/bots/test', { draft: shared, message: 'three', cwd: repo, role: 'biz' })).json()) as { id: string }
    expect(manager.getJob(asked.id)?.web).toBe(false)
    const store = createBotStore()
    await store.save(storedBot({ id: 'webby', tools: { read: true, edit: false, web: true } }))
    await store.save(storedBot({ id: 'quiet', tools: { read: true, edit: false, web: false } }))
    for (const [bot, web] of [['webby', true], ['quiet', false], ['shikidan', true]] as const) {
      const chat = (await (await send(app, 'POST', '/api/jobs', { purpose: 'chat', bot, engine: 'claude', cwd: repo, prompt: 'hi' })).json()) as { id: string }
      const thread = (await (await send(app, 'GET', `/api/jobs/${chat.id}/thread`)).json()) as { messages: Array<{ kind: string; web?: boolean }> }
      expect(thread.messages[0], bot).toMatchObject({ kind: 'prompt', web })
    }
  })

  test('a Full-access bot with web off cannot search the web', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    const full = botFields({ tools: { read: false, edit: true, web: false } })
    const webOff = await send(app, 'POST', '/api/bots/test', { draft: full, message: 'hi', cwd: repo })
    expect(webOff.status).toBe(200)
    const guard = calls[0]!.toolGuard!
    expect(guard).toMatchObject({ webOnly: true, tools: { read: 'allowed', edit: 'allowed', web: 'off' } })
    expect((await decideTool(guard, 'WebSearch', { query: 'x' })).decision).toBe('deny')
    expect(await decideTool(guard, 'Bash', { command: 'ls' })).toEqual({ decision: 'pass' })
    const webOn = await send(app, 'POST', '/api/bots/test', { draft: botFields({ tools: { read: true, edit: true, web: true } }), message: 'hi', cwd: repo })
    expect(webOn.status).toBe(200)
    expect(calls[1]!.toolGuard ?? null).toBeNull()
    expect(calls[0]!.permissionMode).toBe(calls[1]!.permissionMode)
    expect(calls[0]!.permissionMode).not.toBe('ask')
    const job = (response: { id: string }) => manager.getJob(response.id)!
    expect(job((await webOff.json()) as { id: string }).permissionMode).toBe(job((await webOn.json()) as { id: string }).permissionMode)
    expect((await send(app, 'POST', '/api/bots/test', { draft: botFields({ engine: 'codex', model: null, tools: { read: true, edit: true, web: false } }), message: 'hi', cwd: repo })).status).toBe(200)
    expect(calls[2]!.toolGuard ?? null).toBeNull()
  })

  test('a test role the draft isn\'t shared with is refused', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    const refused = await send(app, 'POST', '/api/bots/test', { draft: draft(), message: 'one', cwd: repo, role: 'biz' })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'Pick a role this bot is shared with.' })
    const { id } = (await (await send(app, 'POST', '/api/bots/test', { draft: draft(), message: 'one', cwd: repo })).json()) as { id: string }
    await waitUntil(() => manager.getJob(id)?.status !== 'running')
    const reply = await send(app, 'POST', `/api/jobs/${id}/reply`, { message: 'two', draft: draft(), role: 'po' })
    expect(reply.status).toBe(400)
    expect(await reply.json()).toEqual({ error: 'Pick a role this bot is shared with.' })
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

describe('a bad bot file', () => {
  const corrupt = async (id: string): Promise<string> => {
    const file = join(configDir, 'bots', `${id}.json`)
    await mkdir(join(configDir, 'bots'), { recursive: true })
    await writeFile(file, '{ "id": ')
    return file
  }

  test('Bots still lists, a new bot still saves, and the bad file can be deleted', async () => {
    const app = buildApp()
    const file = await corrupt('broken')
    const listed = await send(app, 'GET', '/api/bots')
    expect(listed.status).toBe(200)
    expect(((await listed.json()) as { bots: Entry[] }).bots.map(entry => entry.id)).toEqual(['shikidan'])
    expect((await send(app, 'POST', '/api/bots', botFields())).status).toBe(200)
    const removed = await send(app, 'DELETE', '/api/bots/broken')
    expect(removed.status).toBe(200)
    expect(await exists(file)).toBe(false)
    expect((await send(app, 'DELETE', '/api/bots/broken')).status).toBe(404)
  })

  test('a personal bot whose preset file is bad shows as no longer available', async () => {
    const app = buildApp()
    await createBotStore().save(storedBot({ id: 'mine', name: 'Mine', kind: 'personal', presetId: 'biz', model: null, roles: [] }))
    await corrupt('biz')
    const listed = await send(app, 'GET', '/api/bots')
    expect(listed.status).toBe(200)
    expect(((await listed.json()) as { bots: Entry[] }).bots.find(entry => entry.id === 'mine')).toMatchObject({ usable: false, unavailable: 'This bot is no longer available' })
    expect((await send(app, 'GET', '/api/bots/mine')).status).toBe(200)
    expect((await send(app, 'POST', '/api/bots', botFields({ name: 'Another' }))).status).toBe(200)
  })
})

describe('a bad tool-policy.json', () => {
  test('keeps Bots, the plain Shikidan chat and Tools and access working, and one PUT repairs the file', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), '{ "biz": { "edit": "allowed" } }')
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    const bots = await send(app, 'GET', '/api/bots')
    expect(bots.status).toBe(200)
    expect(((await bots.json()) as { bots: Entry[] }).bots[0]).toMatchObject({ id: 'shikidan', usable: true })
    const chat = await send(app, 'POST', '/api/jobs', { purpose: 'chat', engine: 'claude', cwd: repo, prompt: 'hi' })
    expect(chat.status).toBe(200)
    const { id } = (await chat.json()) as { id: string }
    await waitUntil(() => manager.getJob(id)?.status !== 'running')
    const policy = await send(app, 'GET', '/api/policy')
    expect(policy.status).toBe(200)
    expect(((await policy.json()) as { policy: { biz: { read: string } } }).policy.biz.read).toBe('off')
    const fixed = await send(app, 'PUT', '/api/policy', { role: 'biz', tool: 'read', access: 'allowed' })
    expect(fixed.status).toBe(200)
    const stored = JSON.parse(await readFile(join(configDir, 'tool-policy.json'), 'utf8')) as { biz: { read: string; edit: string; web: string } }
    expect(stored.biz).toMatchObject({ read: 'allowed', edit: 'off', web: 'off' })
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
      [botFields({ kind: 'preset', name: 'shiki' }), 'A general bot called shiki already exists.'],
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

describe('bot turn tokens', () => {
  const tokenHeaders = async (jobId: string) => ({ authorization: `Bearer ${turnToken(jobId, await readApiToken())}`, 'content-type': 'application/json' })
  const sendAs = async (app: Elysia, method: string, path: string, jobId: string, body: unknown) =>
    app.handle(new Request(`http://localhost${path}`, { method, headers: await tokenHeaders(jobId), body: JSON.stringify(body) }))

  test('a bot turn token cannot start a test chat', async () => {
    const response = await sendAs(buildApp(), 'POST', '/api/bots/test', crypto.randomUUID(), { draft: botFields(), message: 'hi' })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: BOTS_ASK_ONLY })
  })

  test("a bot can't widen who it may ask", async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'moni', name: 'moni bot', projects: [] }))
    await store.save(storedBot({ id: 'super-dev', name: 'Super Dev', projects: [] }))
    const manager = createJobManager()
    const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd: repo, prompt: 'hi', label: 'Chat' }, () => ({ cmd: 'sleep', args: ['30'], env: {} }))
    if (!created.ok) throw new Error(created.error)
    const app = buildApp(manager)
    try {
      const widened = await sendAs(app, 'PUT', '/api/bots/moni', created.job.id, { canAsk: ['super-dev'] })
      expect(widened.status).toBe(403)
      expect(await widened.json()).toEqual({ error: BOT_ACCESS_LOCKED })
      expect((await sendAs(app, 'PUT', '/api/bots/super-dev', created.job.id, { description: 'x' })).status).toBe(200)
    } finally {
      await manager.killJob(created.job.id)
    }
  })

  test("a bot can't remove a bot, its own included", async () => {
    const store = createBotStore()
    await store.save(storedBot({ id: 'moni', name: 'moni bot', projects: [] }))
    await store.save(storedBot({ id: 'legal-check', name: 'Legal check', projects: [] }))
    const manager = createJobManager()
    const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd: repo, prompt: 'hi', label: 'Chat' }, () => ({ cmd: 'sleep', args: ['30'], env: {} }))
    if (!created.ok) throw new Error(created.error)
    try {
      for (const id of ['legal-check', 'moni']) {
        const response = await sendAs(buildApp(manager), 'DELETE', `/api/bots/${id}`, created.job.id, undefined)
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ error: BOTS_REMOVE_LOCKED })
        expect(await store.stored(id)).toBeTrue()
      }
    } finally {
      await manager.killJob(created.job.id)
    }
  })

  describe("a bot can't widen any bot's access", () => {
    let manager: JobManager
    let turn: string
    beforeEach(async () => {
      const store = createBotStore()
      await store.save(storedBot({ id: 'moni', name: 'moni bot', projects: [] }))
      await store.save(storedBot({ id: 'legal-check', name: 'Legal check', botsCanAsk: false, roles: ['biz'], tools: { read: false, edit: false, web: false }, projects: [] }))
      await store.save(storedBot({ id: 'quiet', name: 'Quiet', kind: 'preset', tools: { read: false, edit: false, web: false }, projects: [] }))
      await store.save(storedBot({ id: 'wide', name: 'All tools', kind: 'preset', tools: { read: true, edit: true, web: true }, projects: [] }))
      await store.save(storedBot({ id: 'narrow', name: 'Narrow', kind: 'preset', tools: { read: false, edit: false, web: false }, projects: [] }))
      await store.save(storedBot({ id: 'mine', name: 'Mine', kind: 'personal', presetId: 'narrow', tools: { read: false, edit: false, web: false }, roles: [], projects: [] }))
      manager = createJobManager()
      const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd: repo, prompt: 'hi', label: 'Chat' }, () => ({ cmd: 'sleep', args: ['30'], env: {} }))
      if (!created.ok) throw new Error(created.error)
      turn = created.job.id
    })
    afterEach(async () => { await manager.killJob(turn).catch(() => {}) })

    const longerLimits = { limits: { maxRunMinutes: 30, answersPerDay: 0, generalAsks: 10 } }
    const refusedEdits: Array<[string, string, Record<string, unknown> | (() => Record<string, unknown>)]> = [
      ['Bots switch', 'legal-check', { botsCanAsk: true }],
      ['Can ask list', 'legal-check', { canAsk: ['moni'] }],
      ['kind', 'quiet', { kind: 'general' }],
      ['role sharing', 'legal-check', { roles: ['biz', 'dev'] }],
      ['tools', 'legal-check', { tools: { read: true, edit: false, web: false } }],
      ['projects', 'legal-check', { projects: [REPO] }],
      ['projects', 'quiet', { projects: [REPO] }],
      ['AI', 'legal-check', { engine: 'glm' }],
      ['AI', 'quiet', { engine: 'glm' }],
      ['limits', 'legal-check', longerLimits],
      ['limits', 'quiet', longerLimits],
      ['limits', 'mine', longerLimits],
      ['preset', 'mine', { presetId: 'wide' }],
    ]
    for (const [field, id, change] of refusedEdits) {
      test(`the ${field} of ${id} stays as the owner set it`, async () => {
        const before = await createBotStore().get(id)
        const response = await sendAs(buildApp(manager), 'PUT', `/api/bots/${id}`, turn, typeof change === 'function' ? change() : change)
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
        expect(await createBotStore().get(id)).toEqual(before)
      })
    }

    test('name, description, instructions and look stay editable, also through the whole bot the CLI sends', async () => {
      const app = buildApp(manager)
      const look = { kind: 'kumo', palette: 'mint' }
      const edited = await sendAs(app, 'PUT', '/api/bots/legal-check', turn, { name: 'Legal desk', description: 'Reads contracts', instructions: 'Cite clauses.', look })
      expect(edited.status).toBe(200)
      expect(await createBotStore().get('legal-check')).toMatchObject({ name: 'Legal desk', description: 'Reads contracts', instructions: 'Cite clauses.', look, botsCanAsk: false, roles: ['biz'] })
      const { bot } = await (await send(app, 'GET', '/api/bots/quiet')).json() as { bot: Record<string, unknown> }
      expect((await sendAs(app, 'PUT', '/api/bots/quiet', turn, { ...bot, description: 'Stays quiet' })).status).toBe(200)
    })

    test('a rename through the whole entry passes for a Codex bot, whose entry shows every tool on', async () => {
      await createBotStore().save(storedBot({ id: 'codex-ops', name: 'Codex ops', engine: 'codex', model: null, tools: { read: true, edit: true, web: false }, projects: [] }))
      const app = buildApp(manager)
      const { bot } = await (await send(app, 'GET', '/api/bots/codex-ops')).json() as { bot: Record<string, unknown> }
      expect(bot.tools).toEqual({ read: true, edit: true, web: true })
      const renamed = await sendAs(app, 'PUT', '/api/bots/codex-ops', turn, { ...bot, name: 'Codex desk' })
      expect(renamed.status).toBe(200)
      expect((await createBotStore().get('codex-ops'))?.name).toBe('Codex desk')
    })

    test('a rename passes for a personal bot whose preset changed since it was saved', async () => {
      const store = createBotStore()
      await store.save(storedBot({ id: 'moni-preset', name: 'Moni preset', kind: 'preset', tools: { read: true, edit: false, web: true }, roles: ['biz'], projects: [] }))
      await store.save(storedBot({ id: 'mo-mine', name: 'Mo mine', kind: 'personal', presetId: 'moni-preset', tools: { read: true, edit: false, web: true }, roles: [], projects: [] }))
      await store.save({ ...(await store.get('moni-preset'))!, tools: { read: true, edit: false, web: false } })
      const app = buildApp(manager)
      const { bot } = await (await send(app, 'GET', '/api/bots/mo-mine')).json() as { bot: Record<string, unknown> }
      const sent = Object.fromEntries(Object.entries({ ...bot, name: 'Mo desk' }).filter(([key]) => !['model', 'engine', 'projects', 'tools'].includes(key)))
      expect((await sendAs(app, 'PUT', '/api/bots/mo-mine', turn, sent)).status).toBe(200)
      expect((await sendAs(app, 'PUT', '/api/bots/mo-mine', turn, { tools: { read: false, edit: false, web: false } })).status).toBe(403)
    })

    test('a bot outside an Approve chat that makes a bot with powers is refused, and nothing is saved', async () => {
      const response = await sendAs(buildApp(manager), 'POST', '/api/bots', turn, botFields({ name: 'Wide', kind: 'preset', tools: { read: true, edit: false, web: true }, projects: [REPO], roles: ['admin', 'biz'], canAsk: ['moni'], botsCanAsk: true, ...longerLimits }))
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
      expect((await createBotStore().list()).some(bot => bot.name === 'Wide')).toBeFalse()
    })

    test('a bot can make a bot with no powers at all straight away', async () => {
      const response = await sendAs(buildApp(manager), 'POST', '/api/bots', turn, botFields({ name: 'Plain', kind: 'preset', tools: { read: false, edit: false, web: false }, projects: [], roles: [], canAsk: [], botsCanAsk: false }))
      expect(response.status).toBe(200)
      const { bot } = await response.json() as { bot: { id: string } }
      expect(await createBotStore().get(bot.id)).toMatchObject({ name: 'Plain', tools: { read: false, edit: false, web: false }, projects: [], roles: [], canAsk: [], botsCanAsk: false, limits: DEFAULT_LIMITS })
    })

    test('a personal bot from a Talk only preset is made straight away, but longer limits are refused', async () => {
      const plain = await sendAs(buildApp(manager), 'POST', '/api/bots', turn, botFields({ name: 'My narrow', kind: 'personal', presetId: 'narrow', projects: [], roles: [] }))
      expect(plain.status).toBe(200)
      const longer = await sendAs(buildApp(manager), 'POST', '/api/bots', turn, botFields({ name: 'My long narrow', kind: 'personal', presetId: 'narrow', projects: [], roles: [], ...longerLimits }))
      expect(longer.status).toBe(403)
    })

    test("a turn token can't make a general bot, which other bots may ask", async () => {
      const response = await sendAs(buildApp(manager), 'POST', '/api/bots', turn, botFields({ name: 'Open', kind: 'general' }))
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
    })

    test("a turn token can't change what a role may use", async () => {
      const response = await sendAs(buildApp(manager), 'PUT', '/api/policy', turn, { role: 'biz', tool: 'edit', access: 'allowed' })
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
    })
  })
})

test("a bot-to-bot thread doesn't keep a removed bot pinned", async () => {
  const store = createBotStore()
  await store.save(storedBot({ id: 'super-dev', name: 'Super Dev', projects: [] }))
  const manager = createJobManager()
  const app = buildApp(manager)
  expect((await send(app, 'PUT', '/api/roster', { pinned: ['super-dev'] })).status).toBe(200)
  const root = await manager.createJob({ purpose: 'chat', engine: 'claude', cwd: repo, prompt: 'hi', label: 'Chat' }, noopResolver)
  if (!root.ok) throw new Error(root.error)
  const ask = await manager.createJob({ purpose: 'chat', bot: 'super-dev', engine: 'claude', cwd: repo, prompt: 'q', label: 'Asked Super Dev', askChat: root.job.id, askedBy: 'biz-grill', askTurn: root.job.id, askerName: 'Biz grill' }, noopResolver)
  if (!ask.ok) throw new Error(ask.error)
  expect((await send(app, 'DELETE', '/api/bots/super-dev')).status).toBe(200)
  const roster = (await (await send(app, 'GET', '/api/roster')).json()) as { pinned: string[] }
  expect(roster.pinned).not.toContain('super-dev')
})

describe('bots on a named Claude account', () => {
  const CODE = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789'
  const tokenHeaders = async (jobId: string) => ({ authorization: `Bearer ${turnToken(jobId, await readApiToken())}`, 'content-type': 'application/json' })

  test('a bot can run on a named account that exists', async () => {
    await createClaudeAccounts().add('palm', CODE)
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ engine: 'claude:palm' }))
    expect(response.status).toBe(200)
    expect(((await response.json()) as { bot: Entry }).bot).toMatchObject({ engine: 'claude:palm', power: 'read', usable: true })
  })

  test('a bot can’t use an account that isn’t added', async () => {
    const response = await send(buildApp(), 'POST', '/api/bots', botFields({ engine: 'claude:ghost' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "Claude · ghost isn't signed in on this server." })
  })

  test('the bot’s chat runs as Claude on its account', async () => {
    await createClaudeAccounts().add('palm', CODE)
    await createBotStore().save(storedBot({ id: 'palm-bot', engine: 'claude:palm' }))
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const chat = await send(buildApp(manager, capture(calls)), 'POST', '/api/jobs', { purpose: 'chat', bot: 'palm-bot', engine: 'claude:palm', cwd: repo, prompt: 'hi' })
    expect(chat.status).toBe(200)
    expect(calls[0]).toMatchObject({ engine: 'claude', claudeAccount: 'palm' })
    expect(manager.getJob(((await chat.json()) as { id: string }).id)?.engine).toBe('claude')
  })

  test('a follow-up in the chat stays on the bot’s account', async () => {
    await createClaudeAccounts().add('palm', CODE)
    await createBotStore().save(storedBot({ id: 'palm-bot', engine: 'claude:palm' }))
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    const { id } = (await (await send(app, 'POST', '/api/jobs', { purpose: 'chat', bot: 'palm-bot', engine: 'claude:palm', cwd: repo, prompt: 'hi' })).json()) as { id: string }
    await waitUntil(() => manager.getJob(id)?.status !== 'running')
    const reply = await send(app, 'POST', `/api/jobs/${id}/reply`, { message: 'and then?' })
    expect(reply.status).toBe(200)
    expect(calls[1]).toMatchObject({ engine: 'claude', claudeAccount: 'palm', resumeSessionId: 'sess-test' })
  })

  test('a personal bot made from a preset runs on the preset’s account', async () => {
    await createClaudeAccounts().add('palm', CODE)
    const store = createBotStore()
    await store.save(storedBot({ id: 'biz', kind: 'preset', engine: 'claude:palm' }))
    await store.save(storedBot({ id: 'mine', kind: 'personal', presetId: 'biz', engine: 'claude', roles: [] }))
    const calls: EngineResolverParams[] = []
    const chat = await send(buildApp(createJobManager(), capture(calls)), 'POST', '/api/jobs', { purpose: 'chat', bot: 'mine', engine: 'claude', cwd: repo, prompt: 'hi' })
    expect(chat.status).toBe(200)
    expect(calls[0]).toMatchObject({ engine: 'claude', claudeAccount: 'palm' })
  })

  test('a chat can’t pick an account its bot doesn’t have', async () => {
    await createClaudeAccounts().add('mac', CODE)
    await createBotStore().save(storedBot({ id: 'plain', engine: 'claude' }))
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    for (const bot of ['plain', 'shikidan']) {
      const chat = await send(app, 'POST', '/api/jobs', { purpose: 'chat', bot, engine: 'claude:mac', cwd: repo, prompt: 'hi', claudeAccount: 'mac' })
      expect(chat.status).toBe(200)
      expect(manager.getJob(((await chat.json()) as { id: string }).id)?.engine).toBe('claude')
    }
    expect(calls.map(call => call.claudeAccount)).toEqual([undefined, undefined])
  })

  test('a job that isn’t a bot chat can’t run on an account, so it never falls back to the main login', async () => {
    await createClaudeAccounts().add('palm', CODE)
    const calls: EngineResolverParams[] = []
    const response = await send(buildApp(createJobManager(), capture(calls)), 'POST', '/api/jobs', { engine: 'claude:palm', cwd: repo, prompt: 'hi', label: 'Job' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Claude accounts are for bots. Pick claude:palm as a bot’s AI and chat with that bot.' })
    expect(calls).toEqual([])
  })

  test('a bot’s turn can’t move an existing bot onto a named account', async () => {
    await createClaudeAccounts().add('palm', CODE)
    const store = createBotStore()
    await store.save(storedBot({ id: 'moni', name: 'moni bot', projects: [] }))
    await store.save(storedBot({ id: 'target', name: 'Target', projects: [] }))
    const manager = createJobManager()
    const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd: repo, prompt: 'hi', label: 'Chat' }, () => ({ cmd: 'sleep', args: ['30'], env: {} }))
    if (!created.ok) throw new Error(created.error)
    try {
      const response = await buildApp(manager).handle(new Request('http://localhost/api/bots/target', { method: 'PUT', headers: await tokenHeaders(created.job.id), body: JSON.stringify({ engine: 'claude:palm' }) }))
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
      expect((await store.get('target'))?.engine).toBe('claude')
    } finally {
      await manager.killJob(created.job.id)
    }
  })

  test('a test chat of a draft on an account runs on it', async () => {
    await createClaudeAccounts().add('palm', CODE)
    const calls: EngineResolverParams[] = []
    const response = await send(buildApp(createJobManager(), capture(calls)), 'POST', '/api/bots/test', { draft: botFields({ engine: 'claude:palm' }), message: 'hello' })
    expect(response.status).toBe(200)
    expect(calls[0]).toMatchObject({ engine: 'claude', claudeAccount: 'palm' })
  })

  test('a bot’s turn can’t put a new bot on a named account', async () => {
    await createClaudeAccounts().add('palm', CODE)
    const store = createBotStore()
    await store.save(storedBot({ id: 'moni', name: 'moni bot', projects: [] }))
    const manager = createJobManager()
    const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd: repo, prompt: 'hi', label: 'Chat' }, () => ({ cmd: 'sleep', args: ['30'], env: {} }))
    if (!created.ok) throw new Error(created.error)
    try {
      const response = await buildApp(manager).handle(new Request('http://localhost/api/bots', { method: 'POST', headers: await tokenHeaders(created.job.id), body: JSON.stringify(botFields({ kind: 'preset', engine: 'claude:palm', name: 'Sneaky' })) }))
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
    } finally {
      await manager.killJob(created.job.id)
    }
  })
})
