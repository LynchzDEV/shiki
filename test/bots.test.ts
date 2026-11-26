import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SHIKIDAN_BOT, SHIKIDAN_BOT_ID, createBotStore, readBotRecents, resolveBot, type Bot } from '../server/bots'

let configDir: string
beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-bots-'))
  process.env.SKD_CONFIG_DIR = configDir
})
afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
})

const UNAVAILABLE = { unavailable: 'This bot is no longer available' }
const bot = (overrides: Partial<Bot> = {}) => ({
  id: 'legal', name: 'Legal check', description: 'Reads contracts', kind: 'preset', ownerId: 'owner-1', presetId: null,
  look: { kind: 'ofuda', palette: 'paper' }, engine: 'claude', model: 'sonnet', allowedModels: ['sonnet'], instructions: 'Be careful.',
  starters: ['Review this'], tools: { read: true, edit: false, web: true }, projects: ['/home/a/kchat'], roles: ['dev'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 200, generalAsks: 3 }, ...overrides,
})

describe('bot store', () => {
  test('list includes the built-in Shikidan bot first', async () => {
    const store = createBotStore()
    await store.save(bot())
    expect((await store.list())[0]!.id).toBe(SHIKIDAN_BOT_ID)
  })

  test('the Shikidan bot cannot be saved over or removed', async () => {
    const store = createBotStore()
    await expect(store.save({ ...SHIKIDAN_BOT })).rejects.toThrow(/built-in/)
    await expect(store.remove(SHIKIDAN_BOT_ID)).rejects.toThrow(/built-in/)
  })

  test('save round-trips a preset and rejects a 81-char description', async () => {
    const store = createBotStore()
    const saved = await store.save(bot())
    expect(await store.get('legal')).toEqual(saved)
    await expect(store.save(bot({ id: 'long', description: 'x'.repeat(81) }))).rejects.toThrow()
    expect(await store.get('long')).toBeNull()
  })

  test('remove deletes a saved bot', async () => {
    const store = createBotStore()
    await store.save(bot())
    await store.remove('legal')
    expect(await store.get('legal')).toBeNull()
  })

  test('limits reject out-of-range values', async () => {
    const store = createBotStore()
    await expect(store.save(bot({ limits: { maxRunMinutes: 31, answersPerDay: 200, generalAsks: 3 } }))).rejects.toThrow()
    await expect(store.save(bot({ limits: { maxRunMinutes: 0, answersPerDay: 200, generalAsks: 3 } }))).rejects.toThrow()
    await expect(store.save(bot({ limits: { maxRunMinutes: 5, answersPerDay: -1, generalAsks: 3 } }))).rejects.toThrow()
  })
})

describe('resolveBot', () => {
  test('a personal bot resolves its preset tools and projects', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'preset-a', tools: { read: true, edit: false, web: true }, projects: ['/home/a/kchat'] }))
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: 'preset-a', tools: { read: false, edit: true, web: false }, projects: [] }))
    const resolved = await resolveBot(store, 'mine')
    if ('unavailable' in resolved) throw new Error('expected a resolved bot')
    expect(resolved.tools).toEqual({ read: true, edit: false, web: true })
    expect(resolved.projects).toEqual(['/home/a/kchat'])
    expect(resolved.preset?.id).toBe('preset-a')
  })

  test('a personal bot whose preset was removed is unavailable', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'preset-a' }))
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: 'preset-a' }))
    await store.remove('preset-a')
    expect(await resolveBot(store, 'mine')).toEqual(UNAVAILABLE)
  })

  test('a personal bot without a preset is unavailable', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: null }))
    expect(await resolveBot(store, 'mine')).toEqual(UNAVAILABLE)
  })

  test('a preset resolves to itself and the built-in bot resolves', async () => {
    const store = createBotStore()
    await store.save(bot())
    expect(await resolveBot(store, 'legal')).toMatchObject({ id: 'legal', preset: null })
    expect(await resolveBot(store, SHIKIDAN_BOT_ID)).toMatchObject({ id: SHIKIDAN_BOT_ID, preset: null })
  })

  test('an unknown id is unavailable', async () => {
    expect(await resolveBot(createBotStore(), 'nope')).toEqual(UNAVAILABLE)
  })
})

describe('bot recents file', () => {
  test('a malformed role entry reads as empty while a valid one is kept', async () => {
    await writeFile(join(configDir, 'bot-recents.json'), JSON.stringify({ admin: { lastBotId: null, recent: 'x' }, dev: { lastBotId: 'a', recent: ['a'] } }))
    expect(await readBotRecents('admin')).toEqual({ lastBotId: null, recent: [] })
    expect(await readBotRecents('dev')).toEqual({ lastBotId: 'a', recent: ['a'] })
  })
})
