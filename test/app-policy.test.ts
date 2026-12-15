import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { effectiveApps, removeAppEverywhere } from '../server/app-grant'
import { validateBotInput } from '../server/bot-validation'
import { SHIKIDAN_BOT_ID, createBotStore, resolveBot, type Bot, type ResolvedBot } from '../server/bots'
import type { ConnectorView } from '../server/connectors/token-store'
import { createJobManager } from '../server/jobs'
import { createMcpStore } from '../server/mcp-store'
import { saveInstalled } from '../server/plugins/store'
import { botsRoutes } from '../server/routes/bots'
import { readApiToken } from '../server/secrets'
import { DEFAULT_POLICY, readPolicy, setAccess, type Policy } from '../server/tool-policy'
import { BOT_ACCESS_LOCKED, turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp } from './support/team-app'

let configDir: string
let cwd: string
beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-app-policy-'))
  cwd = await mkdtemp(join(homedir(), 'skd-app-policy-cwd-'))
  process.env.SKD_CONFIG_DIR = configDir
  process.env.SKD_FAKE_ENGINES = '1'
})
afterEach(async () => {
  await closeTeamApps()
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_FAKE_ENGINES
  await rm(configDir, { recursive: true, force: true })
  await rm(cwd, { recursive: true, force: true })
})

const fields = (overrides: Partial<Bot> = {}) => ({
  name: 'Biz research', description: '', kind: 'preset', presetId: null,
  look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [], instructions: '',
  starters: [], tools: { read: true, edit: false, web: true }, projects: [], roles: ['admin', 'biz'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})
const stored = (overrides: Partial<Bot> = {}) => ({ id: 'preset-a', ownerId: 'owner', ...fields(), ...overrides })
const resolved = (overrides: Partial<ResolvedBot> = {}) => ({ ...stored(), apps: [], preset: null, projectDetails: [], ...overrides }) as ResolvedBot

const view = (id: ConnectorView['id'], status: ConnectorView['status'] = 'connected'): ConnectorView =>
  ({ id, name: id, mono: id[0]!.toUpperCase(), tone: 'sky', status, as: null, what: '', failedAt: null, failure: null })
const ALL_CONNECTED = { connectors: [view('slack'), view('drive'), view('clickup'), view('github')], mcp: [{ id: 'army-db', name: 'army-db', tools: [], lastError: null }] }
const withApps = (role: 'biz' | 'po' | 'dev', apps: Policy['biz']['apps']): Policy => ({ ...DEFAULT_POLICY, [role]: { ...DEFAULT_POLICY[role], apps } })
const OFF = { read: 'off', write: 'off' }

async function addArmyDb(): Promise<void> {
  await createMcpStore(configDir).add({ name: 'army-db', line: 'npx @kumo/army-db-mcp', tools: [], by: null, secrets: [] })
}

describe('connector and MCP rows per role', () => {
  test('setAccess takes connector rows', async () => {
    expect((await setAccess('biz', 'slack-read', 'allowed')).biz.apps['slack-read']).toBe('allowed')
    expect((await readPolicy()).biz.apps).toEqual({ 'slack-read': 'allowed' })
  })

  test("Slack posting can't be Allowed", async () => {
    await expect(setAccess('biz', 'slack-post', 'allowed')).rejects.toThrow('Posting always asks first.')
    expect((await setAccess('biz', 'slack-post', 'ask')).biz.apps['slack-post']).toBe('ask')
  })

  test('an unknown MCP row is refused, and a saved server takes one', async () => {
    await expect(setAccess('dev', 'mcp:nope', 'ask')).rejects.toThrow('Unknown role or tool.')
    await addArmyDb()
    expect((await setAccess('dev', 'mcp:army-db', 'ask')).dev.apps['mcp:army-db']).toBe('ask')
  })

  test('a plugin row needs an installed, switched-on, trusted plugin that offers bot tools, and uninstalling forgets it', async () => {
    const now = new Date().toISOString()
    const record = { id: 'computer', name: 'Computer', version: '1', description: '', runtime: 'trusted' as const, source: { repo: 'file:///c', ref: 'v1' }, commit: 'c', permissions: {}, settingsFields: [], enabled: true, installedAt: now, updatedAt: now }
    const tools = [{ name: 'screenshot', description: 'x', inputSchema: {}, readOnly: true }]
    await expect(setAccess('dev', 'plugin:computer', 'ask')).rejects.toThrow('That plugin offers no bot tools.')
    for (const refused of [record, { ...record, tools, enabled: false }, { ...record, tools, runtime: 'isolated' as const }]) {
      await saveInstalled(refused)
      await expect(setAccess('dev', 'plugin:computer', 'ask')).rejects.toThrow('That plugin offers no bot tools.')
    }
    await saveInstalled({ ...record, tools })
    expect((await setAccess('dev', 'plugin:computer', 'ask')).dev.apps['plugin:computer']).toBe('ask')
    await createBotStore().save({ ...stored({ apps: ['slack', 'plugin:computer'] }) })
    await removeAppEverywhere('plugin:computer')
    expect((await readPolicy()).dev.apps).toEqual({})
    expect((await createBotStore().get('preset-a'))?.apps).toEqual(['slack'])
  })

  test('the old placeholder names are not rows', async () => {
    for (const tool of ['slack', 'mcp']) await expect(setAccess('po', tool, 'off')).rejects.toThrow('Unknown role or tool.')
  })

  test('a corrupt policy reads every app row off', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), '{ not json')
    const original = console.error
    console.error = () => {}
    try {
      const policy = await readPolicy()
      for (const role of ['biz', 'po', 'dev'] as const) expect(policy[role].apps).toEqual({})
    } finally {
      console.error = original
    }
  })

  test('a stored file without apps reads every row off', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), JSON.stringify({ biz: { read: 'allowed' } }))
    expect((await readPolicy()).biz.apps).toEqual({})
  })
})

describe('effective access per app', () => {
  test('admin reads freely and asks before writing', () => {
    const apps = effectiveApps(resolved({ apps: ['slack', 'mcp:army-db'] }), 'admin', DEFAULT_POLICY, ALL_CONNECTED)
    expect(apps.slack).toEqual({ read: 'allowed', write: 'ask' })
    expect(apps['mcp:army-db']).toEqual({ read: 'allowed', write: 'allowed' })
    expect(apps.drive).toEqual(OFF)
  })

  test('member rows set reads, and writes ask', () => {
    const bot = resolved({ apps: ['slack', 'drive', 'clickup', 'github', 'mcp:army-db'] })
    expect(effectiveApps(bot, 'biz', withApps('biz', { 'slack-read': 'allowed', 'slack-post': 'ask' }), ALL_CONNECTED).slack).toEqual({ read: 'allowed', write: 'ask' })
    expect(effectiveApps(bot, 'biz', withApps('biz', { 'slack-read': 'allowed', 'slack-post': 'off' }), ALL_CONNECTED).slack.write).toBe('off')
    expect(effectiveApps(bot, 'biz', withApps('biz', { 'slack-read': 'allowed', 'slack-post': 'allowed' }), ALL_CONNECTED).slack.write).toBe('ask')
    expect(effectiveApps(bot, 'biz', withApps('biz', { clickup: 'ask' }), ALL_CONNECTED).clickup).toEqual({ read: 'ask', write: 'ask' })
    expect(effectiveApps(bot, 'biz', withApps('biz', { github: 'allowed' }), ALL_CONNECTED).github).toEqual({ read: 'allowed', write: 'ask' })
    expect(effectiveApps(bot, 'biz', withApps('biz', { drive: 'allowed' }), ALL_CONNECTED).drive).toEqual({ read: 'allowed', write: 'off' })
    expect(effectiveApps(bot, 'dev', withApps('dev', { 'mcp:army-db': 'allowed' }), ALL_CONNECTED)['mcp:army-db']).toEqual({ read: 'allowed', write: 'allowed' })
    expect(effectiveApps(bot, 'biz', DEFAULT_POLICY, ALL_CONNECTED)).toEqual({ slack: OFF, drive: OFF, clickup: OFF, github: OFF, 'mcp:army-db': OFF })
  })

  test('a signed-out or missing connector is off, and so is a removed server', () => {
    const bot = resolved({ apps: ['drive', 'slack', 'mcp:gone'] })
    const apps = effectiveApps(bot, 'admin', DEFAULT_POLICY, { connectors: [view('drive', 'signed-out'), view('slack', 'not-connected')], mcp: [] })
    expect(apps.drive).toEqual(OFF)
    expect(apps.slack).toEqual(OFF)
    expect(apps['mcp:gone']).toEqual(OFF)
  })

  test('an app the bot has switched off is off', () => {
    expect(effectiveApps(resolved({ apps: ['slack'] }), 'admin', DEFAULT_POLICY, ALL_CONNECTED).github).toEqual(OFF)
  })

  test('access does not depend on which AI runs the bot', () => {
    const ticked = ['slack', 'drive', 'clickup', 'github', 'mcp:army-db']
    expect(effectiveApps(resolved({ engine: 'codex', apps: ticked }), 'admin', DEFAULT_POLICY, ALL_CONNECTED)).toEqual(effectiveApps(resolved({ apps: ticked }), 'admin', DEFAULT_POLICY, ALL_CONNECTED))
  })
})

describe('app switches per bot', () => {
  test("personal bots take the preset's apps minus appsOff", async () => {
    const store = createBotStore()
    await store.save(stored({ apps: ['slack', 'drive'] }))
    await store.save(stored({ id: 'mine', kind: 'personal', presetId: 'preset-a', roles: [], apps: [], appsOff: ['drive'] }))
    const bot = await resolveBot(store, 'mine')
    expect('unavailable' in bot ? null : bot.apps).toEqual(['slack'])
  })

  test('a personal bot saved with apps gets appsOff', async () => {
    const store = createBotStore()
    await store.save(stored({ apps: ['slack', 'drive'] }))
    const saved = await validateBotInput(fields({ kind: 'personal', presetId: 'preset-a', apps: ['slack', 'github'] }), { id: 'mine', ownerId: 'u-2', role: 'biz' }, store)
    expect(saved).toMatchObject({ apps: ['slack'], appsOff: ['drive'] })
    await store.save(saved)
    const bot = await resolveBot(store, 'mine')
    expect('unavailable' in bot ? null : bot.apps).toEqual(['slack'])
  })

  test('a personal bot saved without apps keeps every app of its preset', async () => {
    const store = createBotStore()
    await store.save(stored({ apps: ['slack', 'drive'] }))
    const { apps: _apps, ...withoutApps } = fields({ kind: 'personal', presetId: 'preset-a' }) as Record<string, unknown>
    expect(await validateBotInput(withoutApps, { id: 'mine', ownerId: 'u-2', role: 'biz' }, store)).toMatchObject({ apps: ['slack', 'drive'], appsOff: [] })
  })

  test('renaming a personal bot keeps its switches, and a preset that gains an app turns it on', async () => {
    const store = createBotStore()
    await store.save(stored({ apps: ['slack', 'drive'] }))
    await store.save(stored({ id: 'mine', kind: 'personal', presetId: 'preset-a', roles: [], apps: ['slack'], appsOff: ['drive'] }))
    await store.save(stored({ apps: ['slack', 'drive', 'github'] }))
    const app = new Elysia().use(botsRoutes(createJobManager(), () => ({ cmd: 'echo', args: [], env: {} })))
    const response = await app.handle(new Request('http://localhost/api/bots/mine', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'My research' }) }))
    expect(response.status).toBe(200)
    expect(await store.get('mine')).toMatchObject({ name: 'My research', appsOff: ['drive'], apps: ['slack', 'github'] })
    expect(((await response.json()) as { bot: Bot }).bot.apps).toEqual(['slack', 'github'])
  })

  test('removing an MCP server strips rows and switches, so a server added again starts off', async () => {
    await addArmyDb()
    await setAccess('dev', 'mcp:army-db', 'allowed')
    await setAccess('dev', 'github', 'ask')
    const store = createBotStore()
    await store.save(stored({ apps: ['slack', 'mcp:army-db'] }))
    await store.save(stored({ id: 'mine', kind: 'personal', presetId: 'preset-a', roles: [], apps: ['slack'], appsOff: ['mcp:army-db'] }))
    await store.save(stored({ id: 'other', apps: ['github'] }))
    await removeAppEverywhere('mcp:army-db')
    expect((await readPolicy()).dev.apps).toEqual({ github: 'ask' })
    expect((await store.list()).filter(bot => bot.apps.includes('mcp:army-db') || bot.appsOff?.includes('mcp:army-db'))).toEqual([])
    expect((await store.get('other'))?.apps).toEqual(['github'])
    expect((await store.get(SHIKIDAN_BOT_ID))?.apps).toEqual([])
    await createMcpStore(configDir).remove('army-db')
    await addArmyDb()
    expect((await readPolicy()).dev.apps['mcp:army-db']).toBeUndefined()
  })
})

describe('bots cannot switch on their own apps', () => {
  const sleeper = () => ({ cmd: 'sleep', args: ['30'], env: {} })

  test('team off: a turn token changing apps or appsOff is refused', async () => {
    const store = createBotStore()
    await store.save(stored({ apps: ['slack'] }))
    await store.save(stored({ id: 'moni', name: 'Moni', kind: 'general', apps: [] }))
    const manager = createJobManager()
    const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd, prompt: 'hi', label: 'Chat' }, sleeper)
    if (!created.ok) throw new Error(created.error)
    const app = new Elysia().use(botsRoutes(manager, sleeper))
    const put = async (id: string, body: unknown) => app.handle(new Request(`http://localhost/api/bots/${id}`, {
      method: 'PUT', headers: { authorization: `Bearer ${turnToken(created.job.id, await readApiToken())}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
    try {
      const widened = await put('moni', { apps: ['slack', 'mcp:army-db'] })
      expect(widened.status).toBe(403)
      expect(await widened.json()).toEqual({ error: BOT_ACCESS_LOCKED })
      expect((await put('preset-a', { apps: [] })).status).toBe(403)
      expect((await put('moni', { description: 'x' })).status).toBe(200)
      expect((await store.get('moni'))?.apps).toEqual([])
    } finally {
      await manager.killJob(created.job.id)
    }
  })

  test("team off: a turn token can't switch a personal bot's app back on", async () => {
    const store = createBotStore()
    await store.save(stored({ apps: ['slack', 'drive'] }))
    await store.save(stored({ id: 'moni', name: 'Moni', kind: 'general', apps: [] }))
    await store.save({ ...stored({ id: 'mine', name: 'Mine', kind: 'personal', presetId: 'preset-a', roles: [] }), appsOff: ['drive'] } as Bot)
    const manager = createJobManager()
    const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd, prompt: 'hi', label: 'Chat' }, sleeper)
    if (!created.ok) throw new Error(created.error)
    const app = new Elysia().use(botsRoutes(manager, sleeper))
    const put = async (body: unknown) => app.handle(new Request('http://localhost/api/bots/mine', {
      method: 'PUT', headers: { authorization: `Bearer ${turnToken(created.job.id, await readApiToken())}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
    try {
      for (const body of [{ appsOff: [] }, { appsOff: ['slack'] }, { apps: ['slack', 'drive'] }]) {
        const response = await put(body)
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
      }
      expect((await put({ appsOff: ['drive'], description: 'notes' })).status).toBe(200)
      expect((await store.get('mine'))?.appsOff).toEqual(['drive'])
    } finally {
      await manager.killJob(created.job.id)
    }
  })

  test("team on: a turn token can't switch a personal bot's app back on", async () => {
    const team = await teamApp()
    const store = createBotStore()
    await store.save(stored({ apps: ['slack', 'drive'], roles: ['admin'] }))
    await store.save({ ...stored({ id: 'mine', ownerId: 'u-1', name: 'Mine', kind: 'personal', presetId: 'preset-a', roles: [] }), appsOff: ['drive'] } as Bot)
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await (await team.call('POST', '/api/jobs', { cookie: aiko, body: { purpose: 'chat', bot: 'mine', engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })).json() as { id: string }
    try {
      const response = await team.call('PUT', '/api/bots/mine', { bearer: turnToken(chat.id, team.bearer), body: { appsOff: [] } })
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
      expect((await team.call('PUT', '/api/bots/mine', { cookie: aiko, body: { appsOff: [] } })).status).toBe(200)
      expect((await store.get('mine'))?.appsOff ?? []).toEqual([])
    } finally {
      await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
    }
  })

  test("team on: a turn in an admin's chat can't switch apps on", async () => {
    const team = await teamApp()
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const preset = await (await team.call('POST', '/api/bots', { cookie: aiko, body: fields({ name: 'Research', roles: ['admin'] }) })).json() as { bot: Bot }
    const chat = await (await team.call('POST', '/api/jobs', { cookie: aiko, body: { purpose: 'chat', bot: preset.bot.id, engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })).json() as { id: string }
    try {
      const response = await team.call('PUT', `/api/bots/${preset.bot.id}`, { bearer: turnToken(chat.id, team.bearer), body: { apps: ['slack'] } })
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: BOT_ACCESS_LOCKED })
    } finally {
      await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
    }
  })

  test('a bot outside an Approve chat that makes a preset with apps is refused', async () => {
    const manager = createJobManager()
    await createBotStore().save(stored({ id: 'moni', name: 'Moni', kind: 'general' }))
    const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd, prompt: 'hi', label: 'Chat' }, sleeper)
    if (!created.ok) throw new Error(created.error)
    const app = new Elysia().use(botsRoutes(manager, sleeper))
    try {
      const response = await app.handle(new Request('http://localhost/api/bots', {
        method: 'POST', headers: { authorization: `Bearer ${turnToken(created.job.id, await readApiToken())}`, 'content-type': 'application/json' },
        body: JSON.stringify(fields({ name: 'Made by a bot', apps: ['slack', 'github'] })),
      }))
      expect(response.status).toBe(403)
      expect(((await response.json()) as { error: string }).error).toBe(BOT_ACCESS_LOCKED)
    } finally {
      await manager.killJob(created.job.id)
    }
  })
})
