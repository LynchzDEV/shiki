import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'
import { createBotStore, type Bot } from '../server/bots'
import { createJobManager, type JobManager } from '../server/jobs'
import { createLookMaker } from '../server/look-maker'
import { shapeKind, type Shape } from '../server/look-shape'
import { MY_LOOKS_MAX, createLooksStore } from '../server/looks-store'
import { botsRoutes } from '../server/routes/bots'
import { createMakeLimit, looksRoutes, MAKES_PER_HOUR } from '../server/routes/looks'
import { readApiToken, writeConfig } from '../server/secrets'
import { turnToken } from '../server/turn-tokens'
import { GOOD_SHAPE, answering, shapeWith } from './support/looks'

let config: string, home: string, manager: JobManager
const roles = (engine: string) => ({ plan: { engine, model: null }, execute: { engine: 'claude', model: null }, review: { engine: 'codex', model: null } })
beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'skd-looks-routes-'))
  home = await mkdtemp(join(homedir(), 'skd-looks-routes-home-'))
  Object.assign(process.env, { SKD_CONFIG_DIR: config, SKD_FAKE_ENGINES: '1' })
  await writeConfig({ roles: roles('claude') })
  manager = createJobManager()
})
afterEach(async () => {
  for (const job of manager.listJobs()) if (job.status === 'running') await manager.killJob(job.id)
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_FAKE_ENGINES
  await chmod(join(config, 'looks'), 0o700).catch(() => undefined)
  await rm(config, { recursive: true, force: true }); await rm(home, { recursive: true, force: true })
})

const preset = (overrides: Partial<Bot> = {}): Bot => ({
  id: 'helper', name: 'Helper', description: '', kind: 'preset', ownerId: 'owner', presetId: null,
  look: { kind: 'mochi', palette: 'mint' }, engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [],
  tools: { read: false, edit: false, web: false }, apps: [], projects: [], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})

function buildApp(...answers: unknown[]) {
  const { calls, resolver } = answering(...(answers.length === 0 ? [GOOD_SHAPE] : answers))
  const limit = createMakeLimit()
  const app = new Elysia().use(botsRoutes(manager, resolver)).use(looksRoutes({ manager, maker: createLookMaker({ manager, resolver, home, pollMs: 5 }), limit }))
  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await app.handle(new Request(`http://localhost${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
    return { status: response.status, body: await response.json() as Record<string, unknown> }
  }
  return { calls, limit, send }
}

const lookOf = async (id = 'helper') => (await createBotStore().get(id))!.look

describe('making a character', () => {
  test('returns a preview and saves nothing', async () => {
    await createBotStore().save(preset())
    const { send } = buildApp()
    const made = await send('POST', '/api/looks/make', { description: 'a round cat', botId: 'helper' })
    expect(made.status).toBe(200)
    expect(made.body).toEqual({ kind: shapeKind(GOOD_SHAPE as Shape), shape: GOOD_SHAPE })
    expect((await send('GET', '/api/looks')).body).toEqual({ looks: [] })
    expect(await lookOf()).toEqual({ kind: 'mochi', palette: 'mint' })
  })

  test('two bad answers give the plain error', async () => {
    const { send } = buildApp('<svg onload=alert(1)>', { ...GOOD_SHAPE, d: 'M10 10L200 10Z' })
    expect(await send('POST', '/api/looks/make', { description: 'a cat' })).toEqual({ status: 422, body: { error: 'Couldn’t make that one, try other words.' } })
  })

  test('needs a description', async () => {
    const { send, calls } = buildApp()
    expect((await send('POST', '/api/looks/make', { description: '  ' })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  test(`the make after ${MAKES_PER_HOUR} in an hour is refused`, async () => {
    const { send, calls } = buildApp()
    for (let index = 0; index < MAKES_PER_HOUR; index++) expect((await send('POST', '/api/looks/make', { description: `cat ${index}` })).status).toBe(200)
    expect(await send('POST', '/api/looks/make', { description: 'one more' })).toEqual({ status: 429, body: { error: `You’ve made ${MAKES_PER_HOUR} characters this hour. Try again later.` } })
    expect(calls).toHaveLength(MAKES_PER_HOUR)
  }, 30000)

  test('the limit frees up after an hour', () => {
    const clock = { now: 0 }
    const limit = createMakeLimit(2, () => clock.now)
    expect([limit.take('a'), limit.take('a'), limit.take('a'), limit.take('b')]).toEqual([true, true, false, true])
    clock.now = 60 * 60 * 1000
    expect(limit.take('a')).toBe(true)
  })

  test('a plan role on Codex is refused before any job or count', async () => {
    await writeConfig({ roles: roles('codex') })
    const { send, calls, limit } = buildApp()
    expect((await send('POST', '/api/looks/make', { description: 'a cat' })).status).toBe(409)
    expect(calls).toHaveLength(0)
    expect(manager.listJobs()).toHaveLength(0)
    expect(limit.count('admin')).toBe(0)
  })

  test('Shiki is refused for making and using', async () => {
    const { send, calls } = buildApp()
    expect(await send('POST', '/api/looks/make', { description: 'a cat', botId: 'shikidan' })).toEqual({ status: 403, body: { error: 'Shiki’s look can’t be changed.' } })
    expect((await send('POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat', botId: 'shikidan' })).status).toBe(403)
    expect(calls).toHaveLength(0)
    expect((await send('GET', '/api/looks')).body).toEqual({ looks: [] })
  })

  test('a bot turn is refused', async () => {
    const { send } = buildApp()
    const headers = { authorization: `Bearer ${turnToken(crypto.randomUUID(), await readApiToken())}` }
    expect((await send('POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat' }, headers)).status).toBe(403)
    expect((await send('POST', '/api/looks/make', { description: 'a cat' }, headers)).status).toBe(403)
    await createLooksStore().add('admin', GOOD_SHAPE as Shape, 'a private note')
    expect(await send('GET', '/api/looks', undefined, headers)).toEqual({ status: 403, body: { error: 'Only people make characters.' } })
  })
})

describe('using a character', () => {
  const kind = shapeKind(GOOD_SHAPE as Shape)

  test('Use this saves it on the bot and in My characters, and every reader of the bot gets the shape', async () => {
    await createBotStore().save(preset())
    const { send } = buildApp()
    const used = await send('POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a round cat', botId: 'helper' })
    expect(used.status).toBe(200)
    expect(used.body.kind).toBe(kind)
    expect(await lookOf()).toEqual({ kind, palette: 'mint', shape: GOOD_SHAPE } as never)
    const listed = (await send('GET', '/api/looks')).body.looks as Array<{ kind: string; prompt: string }>
    expect(listed.map(entry => [entry.kind, entry.prompt])).toEqual([[kind, 'a round cat']])
    const bots = (await send('GET', '/api/bots')).body.bots as Bot[]
    expect(bots.find(bot => bot.id === 'helper')!.look.shape).toEqual(GOOD_SHAPE as never)
  })

  test('refuses a shape that does not check out', async () => {
    const { send } = buildApp()
    expect((await send('POST', '/api/looks', { shape: { ...GOOD_SHAPE, d: '"><script>' }, prompt: 'x' })).status).toBe(400)
  })

  test(`a ${MY_LOOKS_MAX + 1}th character is refused, one already there is fine`, async () => {
    const looks = createLooksStore()
    for (let index = 0; index < MY_LOOKS_MAX; index++) await looks.add('admin', shapeWith(5 + index * 0.25) as Shape, `look ${index}`)
    const { send } = buildApp()
    expect(await send('POST', '/api/looks', { shape: shapeWith(15.5), prompt: 'one more' })).toEqual({ status: 409, body: { error: `You have ${MY_LOOKS_MAX} characters. Remove one first.` } })
    expect((await send('POST', '/api/looks', { shape: shapeWith(5), prompt: 'again' })).status).toBe(200)
  })

  test('removing it from My characters keeps the bot drawing it', async () => {
    await createBotStore().save(preset())
    const { send } = buildApp()
    await send('POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat', botId: 'helper' })
    expect((await send('DELETE', `/api/looks/${kind}`)).body).toEqual({ ok: true })
    expect((await send('DELETE', `/api/looks/${kind}`)).status).toBe(404)
    expect((await lookOf()).shape).toEqual(GOOD_SHAPE as never)
  })

  test('a bot save that fails leaves My characters alone', async () => {
    await createBotStore().save(preset({ projects: ['proj-gone'] }))
    const { send } = buildApp()
    expect((await send('POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat', botId: 'helper' })).status).toBe(400)
    expect((await send('GET', '/api/looks')).body).toEqual({ looks: [] })
  })

  test('a list write that fails after the bot save keeps the bot, and a repeat adds it once', async () => {
    await createBotStore().save(preset())
    await mkdir(join(config, 'looks'), { recursive: true })
    await chmod(join(config, 'looks'), 0o500)
    const { send } = buildApp()
    const body = { shape: GOOD_SHAPE, prompt: 'a cat', botId: 'helper' }
    expect(await send('POST', '/api/looks', body)).toEqual({ status: 500, body: { error: 'Saved on the bot, but not added to My characters.' } })
    expect((await lookOf()).shape).toEqual(GOOD_SHAPE as never)
    await chmod(join(config, 'looks'), 0o700)
    expect((await send('POST', '/api/looks', body)).status).toBe(200)
    expect(((await send('GET', '/api/looks')).body.looks as unknown[])).toHaveLength(1)
  })
})

describe('bot saves with a custom character', () => {
  const kind = shapeKind(GOOD_SHAPE as Shape)

  test('a c- kind from My characters gets its shape filled in; an unknown one is refused', async () => {
    await createBotStore().save(preset())
    await createLooksStore().add('admin', GOOD_SHAPE as Shape, 'a cat')
    const { send } = buildApp()
    expect((await send('PUT', '/api/bots/helper', { look: { kind, palette: 'sky' } })).status).toBe(200)
    expect(await lookOf()).toEqual({ kind, palette: 'sky', shape: GOOD_SHAPE } as never)
    expect(await send('PUT', '/api/bots/helper', { look: { kind: 'c-0000000000000000', palette: 'sky' } })).toEqual({ status: 400, body: { error: 'Unknown character.' } })
  })

  test('a colour-only change keeps the shape even after it left My characters', async () => {
    await createBotStore().save(preset())
    const { send } = buildApp()
    await send('POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat', botId: 'helper' })
    await send('DELETE', `/api/looks/${kind}`)
    expect((await send('PUT', '/api/bots/helper', { look: { kind, palette: 'peach' } })).status).toBe(200)
    expect(await lookOf()).toEqual({ kind, palette: 'peach', shape: GOOD_SHAPE } as never)
  })

  test('going back to a built-in character drops the shape, even a stray one', async () => {
    await createBotStore().save(preset())
    const { send } = buildApp()
    await send('POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat', botId: 'helper' })
    expect((await send('PUT', '/api/bots/helper', { look: { kind: 'usagi', palette: 'mint', shape: GOOD_SHAPE } })).status).toBe(200)
    expect(await lookOf()).toEqual({ kind: 'usagi', palette: 'mint' })
  })

  test('a personal bot keeps its tool and app switches through Use this and a look-only PUT', async () => {
    await createBotStore().save(preset({ id: 'biz', name: 'Biz', roles: ['admin', 'biz'], tools: { read: true, edit: false, web: false } }))
    await createBotStore().save(preset({ id: 'mine', name: 'Mine', kind: 'personal', presetId: 'biz', roles: [], tools: { read: true, edit: false, web: false }, toolsOff: [] }))
    const { send } = buildApp()
    const before = (await send('GET', '/api/bots/mine')).body.bot as Bot
    await createBotStore().save(preset({ id: 'biz', name: 'Biz', roles: ['admin', 'biz'], tools: { read: true, edit: false, web: true }, apps: ['slack'] }))
    const after = (await send('GET', '/api/bots/mine')).body.bot as Bot
    expect((await send('POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat', botId: 'mine' })).status).toBe(200)
    const used = (await send('GET', '/api/bots/mine')).body.bot as Bot
    expect({ tools: used.tools, apps: used.apps }).toEqual({ tools: after.tools, apps: after.apps })
    expect(used.look.kind).toBe(kind)
    expect((await send('PUT', '/api/bots/mine', { look: { kind: 'kumo', palette: 'sky' } })).status).toBe(200)
    const put = (await send('GET', '/api/bots/mine')).body.bot as Bot
    expect({ tools: put.tools, apps: put.apps }).toEqual({ tools: after.tools, apps: after.apps })
    expect(before.tools.web).toBe(false)
  })
})
