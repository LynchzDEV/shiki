import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Bot, ResolvedBot, Role } from '../server/bots'
import { checkGroup, createGroupStore, defaultGroupName, type Group } from '../server/groups'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skd-groups-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const NAMES = ['Market research', 'Biz grill bot']
const resolved = (overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>, preset: Bot | null = null): ResolvedBot => ({
  description: '', kind: 'general', ownerId: 'o', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
  allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: false, web: true }, projects: [], roles: ['admin', 'biz', 'po', 'dev'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, preset, projectDetails: [], ...overrides,
})
const BOTS: Record<string, ResolvedBot> = {
  m: resolved({ id: 'm', name: 'Market research' }),
  b: resolved({ id: 'b', name: 'Biz grill bot' }),
  s: resolved({ id: 's', name: 'Super Dev' }),
  d: resolved({ id: 'd', name: 'Dev helper', roles: ['dev'] }),
  p: resolved({ id: 'p', name: 'Mo mine', kind: 'personal', ownerId: 'u-5', presetId: 'moni' }, resolved({ id: 'moni', name: 'moni', kind: 'preset', roles: ['biz'] })),
}
const PEOPLE: Record<string, { name: string; role: Role }> = {
  'u-1': { name: 'Aiko', role: 'admin' },
  'u-2': { name: 'Mai', role: 'biz' },
  'u-3': { name: 'Ravi', role: 'dev' },
}
const deps = { bot: async (id: string) => BOTS[id] ?? { unavailable: 'This bot is no longer available' }, person: async (id: string) => PEOPLE[id] ?? null, team: true }
const bizGroup = (fields: Partial<Pick<Group, 'bots' | 'lead' | 'people' | 'role'>> = {}): Pick<Group, 'bots' | 'lead' | 'people' | 'role'> => ({ bots: ['m', 'b'], lead: 'm', people: ['u-2'], role: 'biz', ...fields })

describe('defaultGroupName', () => {
  test('defaultGroupName joins two, three and more names', () => {
    expect(defaultGroupName(['Market research', 'Biz grill bot'])).toBe('Market research and Biz grill bot')
    expect(defaultGroupName(['Market research', 'Biz grill bot', 'Super Dev'])).toBe('Market research, Biz grill bot and Super Dev')
    expect(defaultGroupName(['A', 'B', 'C', 'D'])).toBe('A, B and 2 more')
  })
})

describe('group store', () => {
  test('create gives a g- id, the first bot as lead and the owner first', async () => {
    const group = await createGroupStore(dir).create({ bots: ['m', 'b'] }, { userId: 'u-2', role: 'biz' }, NAMES)
    expect(group.id).toMatch(/^g-[0-9a-f]{12}$/)
    expect(group.lead).toBe('m')
    expect(group.people).toEqual(['u-2'])
    expect(group.owner).toBe('u-2')
    expect(group.role).toBe('biz')
    expect(group.name).toBe('Market research and Biz grill bot')
    expect(await access(join(dir, 'groups', `${group.id}.json`)).then(() => true)).toBe(true)
  })

  test('create in solo mode has no owner and no people', async () => {
    const group = await createGroupStore(dir).create({ bots: ['m', 'b'], people: ['u-5'] }, { userId: null, role: 'admin' }, NAMES)
    expect(group.owner).toBeNull()
    expect(group.people).toEqual([])
  })

  test('update keeps role and owner', async () => {
    const store = createGroupStore(dir)
    const { id } = await store.create({ bots: ['m', 'b'] }, { userId: 'u-2', role: 'biz' }, NAMES)
    expect((await store.update(id, { role: 'dev', owner: 'u-3' } as never)).role).toBe('biz')
    expect((await store.get(id))?.owner).toBe('u-2')
    expect((await store.update(id, { name: '  Q3 launch review ' })).name).toBe('Q3 launch review')
  })

  test('dropping the lead from the bots makes the next bot in cast order lead', async () => {
    const store = createGroupStore(dir)
    const { id } = await store.create({ bots: ['m', 'b', 's'] }, { userId: 'u-2', role: 'biz' }, NAMES)
    expect((await store.update(id, { bots: ['b', 's'] })).lead).toBe('b')
    await store.update(id, { bots: ['m', 'b', 's'], lead: 'b' })
    expect((await store.update(id, { bots: ['m', 's'] })).lead).toBe('s')
    await store.update(id, { bots: ['m', 'b', 's'], lead: 's' })
    expect((await store.update(id, { bots: ['m', 'b'] })).lead).toBe('m')
  })

  test('a group name refuses control, format and line-break characters', async () => {
    const store = createGroupStore(dir)
    for (const name of ['evil\u001b]0;pwned\u0007name', 'tab\there', 'zero\u200bwidth', 'line\u2028break', 'para\u2029break', 'new\nline']) {
      await expect(store.create({ bots: ['m', 'b'], name }, { userId: 'u-2', role: 'biz' }, NAMES)).rejects.toThrow('A group name must be one line, with no control characters.')
    }
    const { id } = await store.create({ bots: ['m', 'b'], name: 'Q3 · launch – review 🚀' }, { userId: 'u-2', role: 'biz' }, NAMES)
    await expect(store.update(id, { name: 'bad\u0007bell' })).rejects.toThrow('A group name must be one line, with no control characters.')
    expect((await store.get(id))?.name).toBe('Q3 · launch – review 🚀')
  })

  test('remove marks the group deleted and keeps its record', async () => {
    const store = createGroupStore(dir)
    const { id } = await store.create({ bots: ['m', 'b'], people: ['u-5'] }, { userId: 'u-2', role: 'biz' }, NAMES)
    await store.remove(id)
    expect(await store.get(id)).toBeNull()
    expect(await store.list()).toEqual([])
    expect(await store.getAny(id)).toMatchObject({ id, name: 'Market research and Biz grill bot', role: 'biz', owner: 'u-2', people: ['u-2', 'u-5'], deletedAt: expect.any(Number) })
    expect((await store.listAny()).map(group => group.id)).toEqual([id])
    await expect(store.update(id, { name: 'back' })).rejects.toThrow('That group was removed.')
  })

  test('a file that does not parse is skipped and named once', async () => {
    const store = createGroupStore(dir)
    const kept = await store.create({ bots: ['m', 'b'] }, { userId: 'u-2', role: 'biz' }, NAMES)
    await writeFile(join(dir, 'groups', 'g-000000000000.json'), '{ "id": ')
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      expect((await store.list()).map(group => group.id)).toEqual([kept.id])
    } finally {
      console.error = original
    }
    expect(logged).toHaveLength(1)
    expect(String(logged[0]?.[0])).toContain('g-000000000000.json')
  })

  test('get refuses ids that are not group ids', async () => {
    expect(await createGroupStore(dir).get('../bots/x')).toBeNull()
  })
})

describe('checkGroup', () => {
  test('checkGroup refuses one bot', async () => {
    expect(await checkGroup(bizGroup({ bots: ['m'] }), deps)).toBe('Pick two or more bots.')
  })
  test('checkGroup refuses nine bots', async () => {
    expect(await checkGroup(bizGroup({ bots: ['m', 'b', 's', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6'] }), deps)).toBe('A group holds up to 8 bots.')
  })
  test("checkGroup refuses a bot the role can't use", async () => {
    expect(await checkGroup(bizGroup({ bots: ['m', 'd'] }), deps)).toBe('Biz can’t use Dev helper.')
  })
  test('checkGroup refuses a removed bot by name', async () => {
    const withRemoved = { ...deps, bot: async (id: string) => BOTS[id] ?? { unavailable: 'This bot is no longer available', name: 'Old helper' } }
    expect(await checkGroup(bizGroup({ bots: ['m', 'gone'] }), withRemoved)).toBe('Biz can’t use Old helper.')
  })
  test('checkGroup refuses a personal bot', async () => {
    expect(await checkGroup(bizGroup({ bots: ['m', 'p'] }), deps)).toBe('A personal bot can’t join a group.')
  })
  test('checkGroup refuses a person of another role', async () => {
    expect(await checkGroup(bizGroup({ people: ['u-2', 'u-3'] }), deps)).toBe('Ravi is Dev; this group is Biz.')
  })
  test('checkGroup lets an admin join any group', async () => {
    expect(await checkGroup(bizGroup({ people: ['u-2', 'u-1'] }), deps)).toBeNull()
  })
  test('checkGroup refuses an unknown person', async () => {
    expect(await checkGroup(bizGroup({ people: ['u-2', 'u-9'] }), deps)).toBe('That person isn’t on this Shikidan.')
  })
  test('checkGroup refuses people in solo mode', async () => {
    expect(await checkGroup(bizGroup({ people: ['u-2'], role: 'admin' }), { ...deps, team: false })).toBe('People join groups in team mode.')
  })
  test('checkGroup refuses a lead outside the bots', async () => {
    expect(await checkGroup(bizGroup({ lead: 's' }), deps)).toBe('The lead must be one of the group’s bots.')
  })
})
