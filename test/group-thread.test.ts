import { afterEach, describe, expect, test } from 'bun:test'

import { createBotStore, type Bot } from '../server/bots'
import type { Group } from '../server/groups'
import { buildHistory } from '../server/history'
import type { JobRecord } from '../server/jobs'
import { jobMessages } from '../server/threads'
import { setAccess } from '../server/tool-policy'
import { closeTeamApps, GROUP_SEED, teamApp, type TeamApp } from './support/team-app'

const PASSWORDS: Record<string, string> = { aiko: 'long-password-1', mai: 'long-password-2', ravi: 'long-password-3', ken: 'long-password-4', lena: 'long-password-5' }

afterEach(closeTeamApps)

function job(overrides: Partial<JobRecord> = {}): JobRecord {
  return { id: 'a', engine: 'claude', cwd: '/tmp', prompt: 'You are Market research in the group chat …packet', label: 'chat', status: 'done', startedAt: 1_000, endedAt: 2_000, pid: 1, exitCode: 0, sessionId: null, purpose: 'chat', threadRoot: 'a', ...overrides } as JobRecord
}

function botFixture(overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot {
  return {
    description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['biz', 'po', 'dev'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  }
}

type Setup = TeamApp & { as(who: string): Promise<string>; group: string }

async function setup(): Promise<Setup> {
  const t = await teamApp({ seed: GROUP_SEED })
  const store = createBotStore()
  await store.save(botFixture({ id: 'm', name: 'Market research' }))
  await store.save(botFixture({ id: 'b', name: 'Biz grill bot', look: { kind: 'kitsune', palette: 'peach' }, tools: { read: false, edit: false, web: true } }))
  await store.save(botFixture({ id: 's', name: 'Super Dev', look: { kind: 'hoshi', palette: 'lilac' } }))
  const cookies = new Map<string, string>()
  const as = async (who: string) => cookies.get(who) ?? cookies.set(who, await t.signIn(`${who}@kumo.co`, PASSWORDS[who]!)).get(who)!
  const made = await t.call('POST', '/api/groups', { cookie: await as('mai'), body: { bots: ['m', 'b', 's'], people: ['lena@kumo.co'], name: 'Q3 launch review' } })
  return { ...t, as, group: ((await made.json()) as { id: string }).id }
}

async function allJobs(t: TeamApp): Promise<JobRecord[]> {
  return ((await (await t.call('GET', '/api/jobs', { bearer: t.bearer })).json()) as { jobs: JobRecord[] }).jobs
}

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  const deadline = Date.now() + 12000
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await Bun.sleep(25)
  }
}

const idle = (t: TeamApp, chat: string) => until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') ? undefined : true, `${chat} to settle`)

async function openChat(t: Setup, message: string, who = 'mai'): Promise<string> {
  const response = await t.call('POST', `/api/groups/${t.group}/chats`, { cookie: await t.as(who), body: { message } })
  expect(response.status).toBe(201)
  const chat = ((await response.json()) as { chat: string }).chat
  await idle(t, chat)
  return chat
}

type Thread = { messages: Array<Record<string, unknown>>; group: Record<string, unknown> | null }
const threadOf = async (t: Setup, chat: string, who = 'mai') => (await (await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as(who) })).json()) as Thread

describe('group turn messages', () => {
  test("a group turn shows the person's message from said, not the packet", () => {
    const [first] = jobMessages(job({ speaker: 'm', said: { by: 'u-2', text: 'who renews in December?' } }), '')
    expect(first).toEqual({ role: 'user', kind: 'prompt', jobId: 'a', ts: 1_000, text: 'who renews in December?', by: 'u-2', web: false })
  })

  test("a later speaker's turn has no person row", () => {
    expect(jobMessages(job({ speaker: 'b' }), '').filter(message => message.kind === 'prompt')).toEqual([])
  })

  test('skipped bots come first', () => {
    const [first, second] = jobMessages(job({ speaker: 'm', skipped: ['s'], said: { by: null, text: 'hi' } }), '')
    expect(first).toEqual({ role: 'system', kind: 'skipped', jobId: 'a', bots: ['s'] })
    expect(second).toMatchObject({ kind: 'prompt', text: 'hi', by: null })
  })
})

describe('thread payload', () => {
  test('the thread payload carries the group', async () => {
    const t = await setup()
    const chat = await openChat(t, '@Biz grill bot hi')
    const thread = await threadOf(t, chat)
    expect(thread.group).toMatchObject({ id: t.group, name: 'Q3 launch review', removed: false, owner: 'u-2', chats: 1, speakers: { [chat]: 'b' }, people: [{ id: 'u-2', name: 'Mai' }, { id: 'u-5', name: 'Lena' }] })
    expect((thread.group!.bots as Array<{ id: string; look: Bot['look']; awake: boolean }>).map(bot => [bot.id, bot.look.kind, bot.awake])).toEqual([['m', 'kumo', true], ['b', 'kitsune', true], ['s', 'hoshi', true]])
    expect(thread.messages[0]).toMatchObject({ kind: 'prompt', text: '@Biz grill bot hi', by: 'u-2' })
  })

  test('group turns carry strictPreview, and one-bot chats do not', async () => {
    const t = await setup()
    const chat = await openChat(t, '@Biz grill bot hi')
    const assistant = (await threadOf(t, chat)).messages.filter(message => message.role === 'assistant')
    expect(assistant.length).toBeGreaterThan(0)
    expect(assistant.every(message => message.strictPreview === true)).toBe(true)
    const own = (await (await t.call('POST', '/api/jobs', { cookie: await t.as('mai'), body: { purpose: 'chat', engine: 'claude', cwd: t.home, prompt: 'hi' } })).json()) as JobRecord
    await idle(t, own.id)
    const plain = (await threadOf(t, own.id)) as Thread
    const plainAssistant = plain.messages.filter(message => message.role === 'assistant')
    expect(plainAssistant.length).toBeGreaterThan(0)
    expect(plainAssistant.every(message => message.strictPreview === false)).toBe(true)
    expect(plain.group).toBeNull()
  })

  test('a deleted group reads as removed, keeping its bots asleep and its people', async () => {
    const t = await setup()
    const chat = await openChat(t, '@Biz grill bot hi')
    expect((await t.call('DELETE', `/api/groups/${t.group}`, { cookie: await t.as('mai') })).status).toBe(200)
    const thread = await threadOf(t, chat)
    expect(thread.group).toMatchObject({ id: t.group, name: 'Removed group', removed: true, people: [{ id: 'u-2', name: 'Mai' }, { id: 'u-5', name: 'Lena' }], speakers: { [chat]: 'b' } })
    expect((thread.group!.bots as Array<{ id: string; awake: boolean }>).map(bot => [bot.id, bot.awake])).toEqual([['m', false], ['b', false], ['s', false]])
  })

  test('export names the sender and the speaker', async () => {
    const t = await setup()
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { lead: 'b' } })).status).toBe(200)
    const chat = await openChat(t, 'who renews in December?')
    const packet = t.team.getJob(chat)!.prompt
    const exported = await (await t.call('GET', `/api/jobs/${chat}/export.md`, { cookie: await t.as('lena') })).text()
    expect(exported).toContain('## Mai\n\nwho renews in December?')
    expect(exported).toContain('## Biz grill bot')
    expect(exported).not.toContain(packet.split('\n')[0]!)
    expect(exported).not.toContain('## You')
  })
})

describe('history', () => {
  const group: Group = { id: 'g-000000000001', name: 'Q3 launch review', bots: ['m', 'b', 's'], lead: 'm', people: ['u-2', 'u-5'], role: 'biz', owner: 'u-2', createdAt: 1, updatedAt: 1 }

  test('history marks group chats', () => {
    const root = job({ id: 'r', threadRoot: 'r', group: group.id, speaker: 'm', bot: 'm', status: 'running', said: { by: 'u-2', text: 'who renews in December?' }, groupAsk: { by: 'u-2', text: 'who renews in December?', at: 1_000 }, queueBots: [] })
    const [item] = buildHistory({ jobs: [root], terminals: [], ended: [], sessions: [], groups: [group] })
    expect(item).toMatchObject({ kind: 'chat', id: 'r', group: { id: group.id, name: 'Q3 launch review', bots: ['m', 'b', 's'], people: ['u-2', 'u-5'], answering: 'm', spoke: 'm', last: { from: 'u-2', text: 'who renews in December?' } } })
  })

  test('a one-bot chat has no group, and a removed group reads as removed', () => {
    const plain = job({ id: 'p', threadRoot: 'p' })
    const root = job({ id: 'r', threadRoot: 'r', group: group.id, speaker: 'b', said: { by: null, text: 'hi' } })
    const later = job({ id: 'l', threadRoot: 'r', speaker: 's', startedAt: 3_000 })
    const items = buildHistory({ jobs: [plain, root, later], terminals: [], ended: [], sessions: [], groups: [] })
    expect(items.find(item => item.id === 'p')).not.toHaveProperty('group')
    expect(items.find(item => item.id === 'r')).toMatchObject({ group: { id: group.id, name: 'Removed group', bots: ['b', 's'], people: [], answering: null, spoke: 's', last: { from: null, text: 'hi' } } })
  })

  test('group people see the chat in history, with waiting only for the asker', async () => {
    const t = await setup()
    await setAccess('biz', 'web', 'ask')
    const chat = await openChat(t, '@Market research hi')
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: '@Biz grill bot fixture:web-permission' } })).status).toBe(202)
    const itemFor = async (who: string) => ((await (await t.call('GET', '/api/history', { cookie: await t.as(who) })).json()) as { items: Array<{ id: string; waiting?: true; group?: unknown }> }).items.find(item => item.id === chat)
    const lenas = await until(async () => { const item = await itemFor('lena'); return item?.waiting === true ? item : undefined }, "Lena's waiting flag")
    expect(lenas.group).toMatchObject({ id: t.group })
    expect(await itemFor('mai')).not.toHaveProperty('waiting')
    expect(await itemFor('ken')).toBeUndefined()
    for (const turn of await allJobs(t)) if (turn.status === 'running') await t.call('POST', `/api/jobs/${turn.id}/kill`, { bearer: t.bearer })
  }, 20_000)
})
