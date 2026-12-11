import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveBotTurn } from '../server/bot-turn'
import { seedProject } from './support/projects'
import { DEFAULT_LIMITS, ROLES, SHIKIDAN_BOT, SHIKIDAN_BOT_ID, botSchema, botUsableBy, createBotStore, readBotRecents, readRemovedBots, readRoster, resolveBot, takesBotQuestions, updateRoster, type Bot } from '../server/bots'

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

describe('bot engines list', () => {
  test('a bot saved without engines loads with its engine as the only entry', async () => {
    const store = createBotStore()
    await mkdir(join(configDir, 'bots'), { recursive: true })
    await writeFile(join(configDir, 'bots', 'old.json'), JSON.stringify(bot({ id: 'old', engine: 'glm' })))
    expect(await store.get('old')).toMatchObject({ engine: 'glm', engines: ['glm'] })
  })

  test('engine always equals the first entry', async () => {
    const store = createBotStore()
    const saved = await store.save(bot({ engine: 'claude', engines: ['glm', 'claude'] }))
    expect(saved).toMatchObject({ engine: 'glm', engines: ['glm', 'claude'] })
    expect(await store.get('legal')).toMatchObject({ engine: 'glm', engines: ['glm', 'claude'] })
  })

  test('the schema rejects no entries, nine entries and duplicates', () => {
    const nine = Array.from({ length: 9 }, (_, index) => `e${index}`)
    expect(botSchema.safeParse(bot({ engines: [] })).success).toBe(false)
    expect(botSchema.safeParse(bot({ engines: nine })).success).toBe(false)
    const duplicate = botSchema.safeParse(bot({ engines: ['claude', 'claude'] }))
    expect(duplicate.success).toBe(false)
    expect(duplicate.error?.issues[0]?.message).toBe('Each AI can be listed once.')
    expect(botSchema.safeParse(bot({ engines: nine.slice(0, 8) })).success).toBe(true)
  })
})

describe('bot store', () => {
  test('list skips and logs bot files it cannot parse, and get answers null for them', async () => {
    const store = createBotStore()
    await store.save(bot())
    await writeFile(join(configDir, 'bots', 'broken.json'), '{ "id": ')
    await writeFile(join(configDir, 'bots', 'odd.json'), JSON.stringify({ id: 'odd', name: '' }))
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      expect((await store.list()).map(entry => entry.id)).toEqual([SHIKIDAN_BOT_ID, 'legal'])
      expect(await store.get('broken')).toBeNull()
    } finally {
      console.error = original
    }
    expect(logged.map(args => String(args[0])).filter(line => line.includes('broken.json'))).not.toHaveLength(0)
    expect(logged.map(args => String(args[0])).filter(line => line.includes('odd.json'))).toHaveLength(1)
    expect(await store.stored('broken')).toBe(true)
    expect(await store.stored('never-made')).toBe(false)
  })

  test('list includes the built-in Shiki bot first', async () => {
    const store = createBotStore()
    await store.save(bot())
    expect((await store.list())[0]!.id).toBe(SHIKIDAN_BOT_ID)
  })

  test('Shiki cannot be saved over or removed', async () => {
    const store = createBotStore()
    await expect(store.save({ ...SHIKIDAN_BOT })).rejects.toThrow('Shiki is built in and can’t be changed')
    await expect(store.remove(SHIKIDAN_BOT_ID)).rejects.toThrow('Shiki is built in and can’t be removed')
  })

  test('the built-in bot is Shiki, a valid general bot every role can use, still under the id shikidan', async () => {
    expect(SHIKIDAN_BOT).toMatchObject({ id: 'shikidan', name: 'Shiki', kind: 'general', roles: ['admin', 'biz', 'po', 'dev'], botsCanAsk: true, description: 'Knows all of Shikidan. Makes bots, finds problems, explains anything.', look: { kind: 'mochi', palette: 'lilac' } })
    expect(botSchema.parse(SHIKIDAN_BOT)).toEqual(SHIKIDAN_BOT)
    const shiki = await resolveBot(createBotStore(), SHIKIDAN_BOT_ID)
    if ('unavailable' in shiki) throw new Error('unresolved')
    for (const role of ROLES) expect(botUsableBy(shiki, role)).toBe(true)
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

  test('deleting a bot keeps its name and look', async () => {
    const store = createBotStore()
    await store.save(bot())
    await store.save(bot({ id: 'helper', name: 'Helper', look: { kind: 'kumo', palette: 'mint' } }))
    await store.remove('legal')
    await store.remove('helper')
    expect(await readRemovedBots(configDir)).toEqual({ legal: { name: 'Legal check', look: { kind: 'ofuda', palette: 'paper' }, removedAt: expect.any(String) }, helper: { name: 'Helper', look: { kind: 'kumo', palette: 'mint' }, removedAt: expect.any(String) } })
    expect((await stat(join(configDir, 'bots-removed.json'))).mode & 0o777).toBe(0o600)
    expect((await store.list()).map(entry => entry.id)).toEqual([SHIKIDAN_BOT_ID])
    await store.remove('never-saved')
    expect(Object.keys(await readRemovedBots(configDir))).toEqual(['legal', 'helper'])
  })

  test('bots removed at the same time all keep their name and look', async () => {
    const store = createBotStore()
    const ids = ['one', 'two', 'three', 'four']
    for (const id of ids) await store.save(bot({ id, name: id }))
    await Promise.all(ids.map(id => store.remove(id)))
    expect(Object.keys(await readRemovedBots(configDir)).sort()).toEqual([...ids].sort())
  })

  test('removing a bot moves a corrupt bots-removed.json aside instead of overwriting it', async () => {
    const store = createBotStore()
    await store.save(bot())
    await writeFile(join(configDir, 'bots-removed.json'), '{ "old": { "name": "Old"')
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      await store.remove('legal')
    } finally {
      console.error = original
    }
    expect(Object.keys(await readRemovedBots(configDir))).toEqual(['legal'])
    const aside = (await readdir(configDir)).filter(name => /^bots-removed\.json\.bad-\d+$/.test(name))
    expect(aside).toHaveLength(1)
    expect(await readFile(join(configDir, aside[0]!), 'utf8')).toBe('{ "old": { "name": "Old"')
    expect(logged).toHaveLength(1)
    expect(String(logged[0]![0])).toContain(aside[0]!)
  })

  test('removing a bot keeps entries it cannot read in bots-removed.json', async () => {
    const store = createBotStore()
    await store.save(bot())
    await writeFile(join(configDir, 'bots-removed.json'), JSON.stringify({ later: { name: 3, look: 'from a newer version' } }))
    await store.remove('legal')
    expect(Object.keys(JSON.parse(await readFile(join(configDir, 'bots-removed.json'), 'utf8')) as object)).toEqual(['later', 'legal'])
  })

  test('a removed bot records when it was removed', async () => {
    const store = createBotStore()
    await store.save(bot())
    const before = Date.now()
    await store.remove('legal')
    const removedAt = (await readRemovedBots(configDir)).legal?.removedAt ?? ''
    expect(new Date(removedAt).toISOString()).toBe(removedAt)
    expect(Date.parse(removedAt)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(removedAt)).toBeLessThanOrEqual(Date.now())
    await writeFile(join(configDir, 'bots-removed.json'), JSON.stringify({ old: { name: 'Old', look: { kind: 'kumo', palette: 'mint' } } }))
    expect(await readRemovedBots(configDir)).toEqual({ old: { name: 'Old', look: { kind: 'kumo', palette: 'mint' } } })
  })

  test('removed bots read as none when the file is missing or malformed, and a bad entry is dropped', async () => {
    expect(await readRemovedBots(configDir)).toEqual({})
    await writeFile(join(configDir, 'bots-removed.json'), '{nope')
    expect(await readRemovedBots(configDir)).toEqual({})
    await writeFile(join(configDir, 'bots-removed.json'), '[]')
    expect(await readRemovedBots(configDir)).toEqual({})
    await writeFile(join(configDir, 'bots-removed.json'), JSON.stringify({ ok: { name: 'Ok', look: { kind: 'kumo', palette: 'mint' } }, bad: { name: 3 } }))
    expect(await readRemovedBots(configDir)).toEqual({ ok: { name: 'Ok', look: { kind: 'kumo', palette: 'mint' } } })
  })

  test('the roster keeps the pinned ids in order and reads a missing or malformed file as no pins', async () => {
    expect(await readRoster(configDir)).toEqual({ pinned: [], terminals: [] })
    expect(await updateRoster({ pinned: ['b', 'a'] }, configDir)).toEqual({ pinned: ['b', 'a'], terminals: [] })
    expect(JSON.parse(await readFile(join(configDir, 'roster.json'), 'utf8'))).toEqual({ pinned: ['b', 'a'], terminals: [] })
    expect((await stat(join(configDir, 'roster.json'))).mode & 0o777).toBe(0o600)
    expect(await updateRoster({ terminals: ['terminal:t1'] }, configDir)).toEqual({ pinned: ['b', 'a'], terminals: ['terminal:t1'] })
    expect(await readRoster(configDir)).toEqual({ pinned: ['b', 'a'], terminals: ['terminal:t1'] })
    for (const bad of ['{nope', '[]', '{"pinned":"a"}', '{"pinned":[1]}', '{"terminals":{}}']) {
      await writeFile(join(configDir, 'roster.json'), bad)
      expect(await readRoster(configDir), bad).toEqual({ pinned: [], terminals: [] })
    }
  })

  test('limits reject out-of-range values', async () => {
    const store = createBotStore()
    await expect(store.save(bot({ limits: { maxRunMinutes: 31, answersPerDay: 200, generalAsks: 3 } }))).rejects.toThrow()
    await expect(store.save(bot({ limits: { maxRunMinutes: 0, answersPerDay: 200, generalAsks: 3 } }))).rejects.toThrow()
    await expect(store.save(bot({ limits: { maxRunMinutes: 5, answersPerDay: -1, generalAsks: 3 } }))).rejects.toThrow()
  })
})

describe('takesBotQuestions', () => {
  test('preset and general bots take questions from bots unless their Bots box is off; personal bots never do', () => {
    for (const kind of ['preset', 'general'] as const) {
      expect([takesBotQuestions({ kind }), takesBotQuestions({ kind, botsCanAsk: true }), takesBotQuestions({ kind, botsCanAsk: false })]).toEqual([true, true, false])
    }
    expect([takesBotQuestions({ kind: 'personal' }), takesBotQuestions({ kind: 'personal', botsCanAsk: true })]).toEqual([false, false])
  })
})

describe('resolveBot', () => {
  test('a bot resolves its project ids to repo folders', async () => {
    const repo = await mkdtemp(join(homedir(), 'skd-bots-repo-'))
    try {
      const project = await seedProject(configDir, { name: 'KlangTech', repos: [repo] })
      const store = createBotStore()
      await store.save(bot({ projects: [project.id] }))
      const resolved = await resolveBot(store, 'legal')
      if ('unavailable' in resolved) throw new Error('expected a resolved bot')
      expect(resolved.projectDetails.map(entry => entry.repos)).toEqual([[await realpath(repo)]])
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })

  test('an unknown project id resolves to no folders', async () => {
    const store = createBotStore()
    await store.save(bot({ projects: ['proj-nope'] }))
    const resolved = await resolveBot(store, 'legal')
    if ('unavailable' in resolved) throw new Error('expected a resolved bot')
    expect(resolved.projectDetails).toEqual([])
  })

  test('a personal bot resolves its preset tools and projects', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'preset-a', tools: { read: true, edit: false, web: true }, projects: ['proj-kchat'] }))
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: 'preset-a', tools: { read: false, edit: true, web: false }, projects: [] }))
    const resolved = await resolveBot(store, 'mine')
    if ('unavailable' in resolved) throw new Error('expected a resolved bot')
    expect(resolved.tools).toEqual({ read: true, edit: false, web: true })
    expect(resolved.projects).toEqual(['proj-kchat'])
    expect(resolved.preset?.id).toBe('preset-a')
  })

  test("a personal bot with empty instructions uses the preset's", async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'preset-a', instructions: 'Grill the pitch.' }))
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: 'preset-a', instructions: '  ' }))
    await store.save(bot({ id: 'own', kind: 'personal', presetId: 'preset-a', instructions: 'Be kind.' }))
    await store.save(bot({ id: 'preset-a', instructions: 'Grill harder.' }))
    const [mine, own] = await Promise.all([resolveBot(store, 'mine'), resolveBot(store, 'own')])
    if ('unavailable' in mine || 'unavailable' in own) throw new Error('expected resolved bots')
    expect(mine.instructions).toBe('Grill harder.')
    expect(own.instructions).toBe('Be kind.')
  })

  test('a personal bot follows its preset engine, also after the preset changes', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'preset-a', engine: 'claude' }))
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: 'preset-a', engine: 'claude' }))
    await store.save(bot({ id: 'preset-a', engine: 'glm' }))
    const resolved = await resolveBot(store, 'mine')
    if ('unavailable' in resolved) throw new Error('expected a resolved bot')
    expect(resolved.engine).toBe('glm')
  })

  test('a personal bot keeps its model only while the preset allows it', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'preset-a', engine: 'claude', model: 'sonnet', allowedModels: ['sonnet', 'opus'] }))
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: 'preset-a', engine: 'claude', model: 'opus' }))
    const before = await resolveBot(store, 'mine')
    await store.save(bot({ id: 'preset-a', engine: 'glm', model: 'glm-5', allowedModels: ['glm-5'] }))
    const after = await resolveBot(store, 'mine')
    expect([before, after].map(entry => 'unavailable' in entry ? null : entry.model)).toEqual(['opus', 'glm-5'])
  })

  test('a personal bot follows the preset model when the preset allows no list, whatever it stored', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'preset-a', model: 'sonnet', allowedModels: [] }))
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: 'preset-a', model: 'opus' }))
    const resolved = await resolveBot(store, 'mine')
    expect('unavailable' in resolved ? null : resolved.model).toBe('sonnet')
  })

  test('a personal bot whose preset was removed is unavailable', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'preset-a' }))
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: 'preset-a' }))
    await store.remove('preset-a')
    expect(await resolveBot(store, 'mine')).toEqual(UNAVAILABLE)
  })

  test('a personal bot made from Blank resolves to its own settings', async () => {
    const store = createBotStore()
    await store.save(bot({ id: 'mine', kind: 'personal', presetId: null, model: 'opus', instructions: 'Mine.', limits: { maxRunMinutes: 30, answersPerDay: 0, generalAsks: 10 } }))
    expect(await resolveBot(store, 'mine')).toMatchObject({ id: 'mine', preset: null, model: 'opus', instructions: 'Mine.', limits: DEFAULT_LIMITS })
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

describe('resolveBotTurn with a draft', () => {
  test('a draft turn under the built-in id still gets a guard', async () => {
    const draft = bot({ id: SHIKIDAN_BOT_ID, kind: 'general', roles: ['admin'] })
    const turn = await resolveBotTurn(configDir, SHIKIDAN_BOT_ID, configDir, draft, 'admin')
    expect(turn?.builtIn).toBe(false)
    expect(turn?.guard).not.toBeNull()
  })

  test('a bad tool-policy.json leaves a member bot with every tool off and the built-in bot working', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), '{ broken')
    const member = await resolveBotTurn(configDir, 'legal', configDir, bot({ kind: 'general', roles: ['admin', 'dev'] }), 'dev')
    expect(member?.guard?.tools).toEqual({ read: 'off', edit: 'off', web: 'off' })
    expect(await resolveBotTurn(configDir, SHIKIDAN_BOT_ID, configDir, undefined, 'admin')).toMatchObject({ builtIn: true, guard: null })
  })

  test('the built-in bot without a draft has no guard for Admin, and the guard their role allows for a member', async () => {
    const turn = await resolveBotTurn(configDir, SHIKIDAN_BOT_ID, configDir, undefined, 'admin')
    expect(turn).toMatchObject({ builtIn: true, guard: null })
    const biz = await resolveBotTurn(configDir, SHIKIDAN_BOT_ID, configDir, undefined, 'biz')
    expect(biz).toMatchObject({ builtIn: true, guard: { botName: 'Shiki', tools: { read: 'allowed', edit: 'off', web: 'allowed' } } })
  })

  test('a Shiki turn reads its instructions from the app guide at turn time', async () => {
    const guide = await readFile(join(import.meta.dir, '..', 'skills', 'shikidan', 'SKILL.md'), 'utf8')
    const instructions = (await resolveBotTurn(configDir, SHIKIDAN_BOT_ID, configDir, undefined, 'admin'))!.bot.instructions
    expect(instructions).toStartWith('Help people use the app')
    expect(instructions).toContain('# Shikidan: setup and everyday use')
    expect(instructions).toContain(guide.slice(guide.indexOf('## 1. Is it up?'), guide.indexOf('## 2.')))
    expect(instructions).not.toContain('name: shikidan')
    expect(SHIKIDAN_BOT.instructions).toBe('')
    expect(instructions).toContain('posts an **Approve card** in the chat: the server answers 202, and nothing changes until the owner clicks Approve')
    expect(instructions).toContain("From a bot's turn you can't open, list or change terminals either; tell the owner to do it in the app.")
  })
})

describe('characters', () => {
  test('all nine characters parse, and the server, CLI and client lists agree', async () => {
    const { BOT_CHARACTERS } = await import('../server/bots')
    const { CHARACTERS: cliCharacters } = await import('../cli/commands/bots')
    const { CHARACTERS: clientCharacters } = await import('../client/bot-fields')
    const names = BOT_CHARACTERS.map(([kind]) => kind)
    expect(names.toSorted()).toEqual(['daruma', 'hoshi', 'kitsune', 'kumo', 'mochi', 'ofuda', 'onigiri', 'tama', 'usagi'])
    expect([...cliCharacters].toSorted()).toEqual(names.toSorted())
    expect([...clientCharacters].toSorted()).toEqual(names.toSorted())
    for (const kind of names) expect(botSchema.safeParse(bot({ look: { kind, palette: 'mint' } })).success).toBe(true)
  })

  test('old bots and removed-bot records with the first six characters still parse', async () => {
    const store = createBotStore()
    for (const kind of ['mochi', 'kitsune', 'kumo', 'ofuda', 'hoshi', 'tama']) await store.save(bot({ id: kind, name: kind, look: { kind, palette: 'sky' } as Bot['look'] }))
    await writeFile(join(configDir, 'bots-removed.json'), JSON.stringify({ gone: { name: 'Gone', look: { kind: 'tama', palette: 'peach' } } }))
    expect((await store.list()).length).toBe(7)
    expect((await readRemovedBots(configDir)).gone?.look).toEqual({ kind: 'tama', palette: 'peach' })
  })
})

describe('custom characters on a bot', () => {
  const shape = { d: 'M10 10L90 10L50 90Z', f: [50, 50] as [number, number], e: 10, es: 1, spec: [40, 30] as [number, number], parts: [] }

  test('a c- kind parses with its own shape, and only with a matching one', async () => {
    const { shapeKind } = await import('../server/look-shape')
    const kind = shapeKind(shape)
    expect(botSchema.safeParse(bot({ look: { kind, palette: 'mint', shape } as Bot['look'] })).success).toBe(true)
    expect(botSchema.safeParse(bot({ look: { kind, palette: 'mint' } as Bot['look'] })).success).toBe(false)
    expect(botSchema.safeParse(bot({ look: { kind: 'c-0000000000000000', palette: 'mint', shape } as Bot['look'] })).success).toBe(false)
    expect(botSchema.safeParse(bot({ look: { kind: 'mochi', palette: 'mint', shape } as Bot['look'] })).success).toBe(false)
    expect(botSchema.safeParse(bot({ look: { kind, palette: 'mint', shape: { ...shape, d: '<script>' } } as Bot['look'] })).success).toBe(false)
  })

  test('a removed bot keeps its custom shape', async () => {
    const { shapeKind } = await import('../server/look-shape')
    const look = { kind: shapeKind(shape), palette: 'mint', shape } as Bot['look']
    const store = createBotStore()
    await store.save(bot({ look }))
    await store.remove('legal')
    expect((await readRemovedBots(configDir)).legal?.look).toEqual(look)
  })
})
