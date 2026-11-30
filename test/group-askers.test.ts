import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createAttentionStore, type AttentionItem, type AttentionStore } from '../server/attention'
import { createGroupStore, type Group } from '../server/groups'
import { askerCanUseGroup, attentionFor, canUseGroup, memberReadsJob, pingsServerOwner } from '../server/ownership'

import { createBotStore, type Bot } from '../server/bots'
import { gate, principalOf, type Principal } from '../server/gate'
import type { JobRecord } from '../server/jobs'
import { LIVE_TURNS_INVALID } from '../server/routes/jobs'
import { readApiToken } from '../server/secrets'
import { setAccess } from '../server/tool-policy'
import { groupAsker, groupRootOf } from '../server/threads'
import { turnToken } from '../server/turn-tokens'
import { closeTeamApps, GROUP_SEED, teamApp, type TeamApp } from './support/team-app'

const PASSWORDS: Record<string, string> = { aiko: 'long-password-1', mai: 'long-password-2', ravi: 'long-password-3', ken: 'long-password-4', lena: 'long-password-5' }
const apps: Setup[] = []
const scratches: string[] = []

afterEach(async () => {
  for (const t of apps.splice(0)) for (const job of await allJobs(t)) if (job.status === 'running') await t.call('POST', `/api/jobs/${job.id}/kill`, { bearer: t.bearer })
  await closeTeamApps()
  for (const scratch of scratches.splice(0)) await rm(scratch, { recursive: true, force: true })
})

function botFixture(overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot {
  return {
    description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['biz', 'po', 'dev'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  }
}

type Setup = TeamApp & { as(who: string): Promise<string>; group: string; attention: AttentionStore }

async function setup(): Promise<Setup> {
  const scratch = await mkdtemp(join(tmpdir(), 'skd-group-askers-'))
  scratches.push(scratch)
  const attention = createAttentionStore(join(scratch, 'attention.json'))
  const t = await teamApp({ seed: GROUP_SEED, attention })
  const store = createBotStore()
  await store.save(botFixture({ id: 'm', name: 'Market research' }))
  await store.save(botFixture({ id: 'b', name: 'Biz grill bot', tools: { read: false, edit: false, web: true } }))
  await store.save(botFixture({ id: 's', name: 'Super Dev' }))
  const cookies = new Map<string, string>()
  const as = async (who: string) => cookies.get(who) ?? cookies.set(who, await t.signIn(`${who}@kumo.co`, PASSWORDS[who]!)).get(who)!
  const made = await t.call('POST', '/api/groups', { cookie: await as('mai'), body: { bots: ['m', 'b', 's'], people: ['ken@kumo.co', 'lena@kumo.co'], name: 'Q3 launch review' } })
  const setupApp = { ...t, as, attention, group: ((await made.json()) as { id: string }).id }
  apps.push(setupApp)
  return setupApp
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

const spawned = (t: TeamApp, id: string) => until(async () => t.team.getJob(id)?.sessionId ? true : undefined, `${id} to start`)

async function startGroupChat(t: Setup, who: string, message: string): Promise<string> {
  const response = await t.call('POST', `/api/groups/${t.group}/chats`, { cookie: await t.as(who), body: { message } })
  expect(response.status).toBe(201)
  const chat = ((await response.json()) as { chat: string }).chat
  await spawned(t, chat)
  return chat
}

async function turnPrincipalOf(turn: string) {
  const request = new Request('http://127.0.0.1:7777/api/bots/ask', { method: 'POST', headers: { authorization: `Bearer ${turnToken(turn, await readApiToken())}` } })
  const set: { status?: number | string; headers: Record<string, string | number> } = { headers: {} }
  const refused = await gate({ request, set, route: '/api/bots/ask', server: null })
  return { refused, status: set.status, principal: refused === undefined ? principalOf(request) : null }
}

describe('group turn tokens', () => {
  test('a group turn token carries the group role', async () => {
    const t = await setup()
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: ['u-4', 'u-5', 'u-1'] } })).status).toBe(200)
    const chat = await startGroupChat(t, 'aiko', '@Market research fixture:hold')
    expect((await turnPrincipalOf(chat)).principal).toMatchObject({ via: 'turn', role: 'biz', chatId: chat })
    const own = await t.call('POST', '/api/jobs', { cookie: await t.as('aiko'), body: { purpose: 'chat', engine: 'claude', cwd: t.home, prompt: 'fixture:hold' } })
    const ownId = ((await own.json()) as JobRecord).id
    expect((await turnPrincipalOf(ownId)).principal).toMatchObject({ via: 'turn', role: 'admin', userId: 'u-1' })
  })

  test("a removed group's turn token is refused", async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research fixture:hold')
    expect((await t.call('DELETE', `/api/groups/${t.group}`, { cookie: await t.as('mai') })).status).toBe(200)
    expect(await turnPrincipalOf(chat)).toEqual({ refused: { error: 'This turn token is no longer valid.' }, status: 401, principal: null })
  })

  test('a one-bot turn follows its owner’s role change mid-turn', async () => {
    const t = await setup()
    const started = await t.call('POST', '/api/jobs', { cookie: await t.as('mai'), body: { purpose: 'chat', engine: 'claude', cwd: t.home, prompt: 'fixture:hold' } })
    const turn = ((await started.json()) as JobRecord).id
    expect((await turnPrincipalOf(turn)).principal).toMatchObject({ role: 'biz' })
    t.fake.users.set('u-2', { ...t.fake.users.get('u-2')!, role: 'dev' })
    t.team.users.drop('u-2')
    expect((await turnPrincipalOf(turn)).principal).toMatchObject({ role: 'dev' })
  })

  test("a group turn keeps the group's role when the chat's owner changes role", async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research fixture:hold')
    t.fake.users.set('u-2', { ...t.fake.users.get('u-2')!, role: 'dev' })
    t.team.users.drop('u-2')
    expect((await turnPrincipalOf(chat)).principal).toMatchObject({ role: 'biz' })
  })
})

describe('the shared live stream', () => {
  test("people in the group stream its replies; nobody reads another chat's reply through their own chat", async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research @Biz grill bot fixture:hold')
    const biz = await until(async () => (await allJobs(t)).find(job => job.threadRoot === chat && job.speaker === 'b' && job.status === 'running'), 'Biz grill bot to answer alongside')
    const turns = `${chat}:0,${biz.id}:0`
    const lenas = await t.call('GET', `/api/jobs/${chat}/live?turns=${turns}`, { cookie: await t.as('lena') })
    expect([lenas.status, lenas.headers.get('content-type')]).toEqual([200, 'text/event-stream; charset=utf-8'])
    await lenas.body?.cancel()
    expect((await t.call('GET', `/api/jobs/${chat}/live?turns=${turns}`, { cookie: await t.as('ravi') })).status).toBe(404)
    const own = (await (await t.call('POST', '/api/jobs', { cookie: await t.as('ravi'), body: { purpose: 'chat', engine: 'claude', cwd: t.home, prompt: 'mine' } })).json()) as JobRecord
    const smuggled = await t.call('GET', `/api/jobs/${own.id}/live?turns=${own.id}:0,${biz.id}:0`, { cookie: await t.as('ravi') })
    expect([smuggled.status, await smuggled.json()]).toEqual([400, { error: LIVE_TURNS_INVALID }])
    await t.call('POST', `/api/jobs/${chat}/kill`, { cookie: await t.as('mai') })
  }, 20_000)
})

describe('job write routes', () => {
  test('POST /api/jobs and PATCH ignore group fields in the body', async () => {
    const t = await setup()
    const injected = { group: t.group, speaker: 'm', said: { by: 'u-4', text: 'x' }, groupAsk: { by: 'u-4', text: 'x', at: 1 }, queueBots: ['b'], skipped: ['s'] }
    for (const init of [{ bearer: t.bearer }, { cookie: await t.as('ravi') }]) {
      const made = await t.call('POST', '/api/jobs', { ...init, body: { purpose: 'chat', engine: 'claude', cwd: t.home, prompt: 'hi', ...injected } })
      expect(made.status).toBe(200)
      const record = t.team.getJob(((await made.json()) as JobRecord).id)!
      for (const key of Object.keys(injected)) expect(record).not.toHaveProperty(key)
      expect(record.chatRole).toBe('bearer' in init ? 'admin' : 'dev')
    }
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: ['u-4', 'u-5', 'u-1'] } })).status).toBe(200)
    const chat = await startGroupChat(t, 'mai', '@Market research @Biz grill bot fixture:hold')
    const before = t.team.getJob(chat)!
    const forged = { groupAsk: { by: 'u-5', text: 'y', at: 2 }, queueBots: ['s'] }
    expect((await t.call('PATCH', `/api/jobs/${chat}`, { cookie: await t.as('mai'), body: { pinned: true, ...forged } })).status).toBe(403)
    expect((await t.call('PATCH', `/api/jobs/${chat}`, { cookie: await t.as('aiko'), body: { pinned: true, ...forged } })).status).toBe(200)
    expect(t.team.getJob(chat)).toMatchObject({ pinned: true, groupAsk: before.groupAsk, queueBots: before.queueBots })
  })
})

async function settled(t: Setup, chat: string): Promise<void> {
  await until(async () => {
    const queue = ((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: unknown[] }).items
    const busy = (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') || queue.length > 0 || (t.team.getJob(chat)?.queueBots?.length ?? 0) > 0
    return busy ? undefined : true
  }, `${chat} to settle`)
}

const answered = (t: Setup, text: string) => until(async () => (await allJobs(t)).find(job => job.said?.text === text && job.status !== 'running')?.id, `the turn for "${text}"`)

describe('role isolation', () => {
  test('a root owner moved out of the group role reads nothing of the group chat', async () => {
    const t = await setup()
    const opened = await t.call('POST', `/api/groups/${t.group}/chats`, { cookie: await t.as('lena'), body: { message: '@Market research lena opens' } })
    const chat = ((await opened.json()) as { chat: string }).chat
    await settled(t, chat)
    const lena = await t.as('lena')
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: lena, body: { message: 'lena follows up' } })).status).toBe(202)
    const turn = await answered(t, 'lena follows up')
    await settled(t, chat)
    expect((await t.call('PUT', '/api/users/u-5/role', { bearer: t.bearer, body: { role: 'dev' } })).status).toBe(200)
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: 'KEN SECRET BIZ PLAN' } })).status).toBe(202)
    await answered(t, 'KEN SECRET BIZ PLAN')
    await settled(t, chat)
    const history = await t.call('GET', '/api/history', { cookie: lena })
    expect(history.status).toBe(200)
    const historyText = await history.text()
    expect(historyText).not.toContain(chat)
    expect(historyText).not.toContain('KEN SECRET BIZ PLAN')
    const jobs = await t.call('GET', '/api/jobs', { cookie: lena })
    expect(jobs.status).toBe(200)
    const jobsText = await jobs.text()
    expect(jobsText).not.toContain(chat)
    expect(jobsText).not.toContain('KEN SECRET BIZ PLAN')
    expect((await t.call('GET', `/api/jobs?chat=${chat}`, { cookie: lena })).status).toBe(200)
    expect(await (await t.call('GET', `/api/jobs?chat=${chat}`, { cookie: lena })).json()).toEqual({ jobs: [] })
    expect((await t.call('GET', `/api/bots/asks?chat=${chat}`, { cookie: lena })).status).toBe(404)
    expect((await t.call('GET', `/api/chat/files?root=${chat}`, { cookie: lena })).status).toBe(403)
    expect((await t.call('GET', `/api/jobs/${chat}/stream`, { cookie: lena })).status).toBe(404)
    expect((await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: lena })).status).toBe(404)
    expect((await t.call('POST', `/api/bots/ask`, { cookie: lena, body: { chat, bot: 's', question: 'peek' } })).status).toBe(403)
    expect((await t.call('GET', `/api/chat/files?root=${turn}`, { cookie: lena })).status).toBe(403)
    expect((await t.call('GET', `/api/bots/asks?chat=${turn}`, { cookie: lena })).status).toBe(404)
    expect((await t.call('POST', `/api/bots/ask`, { cookie: lena, body: { chat: turn, bot: 's', question: 'peek' } })).status).toBe(403)
    expect((await t.call('GET', `/api/jobs/${turn}/thread`, { cookie: lena })).status).toBe(404)
    expect(await (await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('ken') })).text()).toContain('KEN SECRET BIZ PLAN')
  }, 30_000)
})

async function drain(response: Response, ms: number, stopAt?: string): Promise<{ text: string; ended: boolean }> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const stop = Date.now() + ms
  while (Date.now() < stop) {
    const next = await Promise.race([reader.read(), Bun.sleep(Math.max(1, stop - Date.now())).then(() => null)])
    if (next === null) break
    if (next.done) return { text, ended: true }
    text += decoder.decode(next.value)
    if (stopAt !== undefined && text.includes(stopAt)) break
  }
  await reader.cancel()
  return { text, ended: false }
}

describe('open streams', () => {
  const streamAfter = async (change: (t: Setup) => Promise<void>, ms = 4500) => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research fixture:late')
    const stream = await t.call('GET', `/api/jobs/${chat}/stream`, { cookie: await t.as('lena') })
    expect(stream.status).toBe(200)
    await change(t)
    const read = await drain(stream, ms, 'LATE BIZ OUTPUT')
    return { ended: read.ended, sawLate: read.text.includes('LATE BIZ OUTPUT') }
  }

  test('a person taken out of the group loses their open stream at once', async () => {
    expect(await streamAfter(async t => { expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: ['ken@kumo.co'] } })).status).toBe(200) })).toEqual({ ended: true, sawLate: false })
  }, 20_000)

  test("deleting the group ends its people's open streams", async () => {
    expect(await streamAfter(async t => { expect((await t.call('DELETE', `/api/groups/${t.group}`, { cookie: await t.as('mai') })).status).toBe(200) })).toEqual({ ended: true, sawLate: false })
  }, 20_000)

  test("a group edit that keeps a person leaves their stream open", async () => {
    expect(await streamAfter(async t => { expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { name: 'Renamed' } })).status).toBe(200) }, 12_000)).toMatchObject({ sawLate: true })
  }, 20_000)
})

describe('member job lists', () => {
  test('using a group needs the group role live, not only a place in its people', async () => {
    const t = await setup()
    const group = (await createGroupStore().get(t.group))!
    const lena = (role: 'biz' | 'dev') => ({ via: 'session', userId: 'u-5', role, sessionId: 's' }) as Principal
    const chat = { id: 'r', threadRoot: 'r', purpose: 'chat', status: 'running', owner: 'u-2', group: t.group, said: { by: 'u-5', text: 'x' } } as JobRecord
    const card = { key: 'k', kind: 'permission', title: 't', detail: 'd', command: null, chatId: 'r', jobId: 'r' } as AttentionItem
    expect([canUseGroup(lena('biz'), group), canUseGroup(lena('dev'), group)]).toEqual([true, false])
    expect(attentionFor(lena('biz'), [card], () => chat, 'u-1', () => group)).toHaveLength(1)
    expect(attentionFor(lena('dev'), [card], () => chat, 'u-1', () => group)).toEqual([])
    expect(attentionFor(lena('biz'), [card], () => chat, 'u-1', () => ({ ...group, deletedAt: 1 }))).toEqual([])
  })

  test('ask threads inside a group chat follow the group rule, not the ask root owner', async () => {
    const t = await setup()
    const group = (await createGroupStore().get(t.group))!
    const record = (fields: Partial<JobRecord>) => ({ purpose: 'chat', status: 'done', ...fields }) as JobRecord
    const jobs = [record({ id: 'r', threadRoot: 'r', owner: 'u-5', group: t.group }), record({ id: 'a', threadRoot: 'a', owner: 'u-5', askChat: 'r', askTurn: 'r' }), record({ id: 'a2', threadRoot: 'a' })]
    const getJob = (id: string) => jobs.find(job => job.id === id)
    const person = (userId: string, role: 'biz' | 'dev') => ({ via: 'session', userId, role, sessionId: 's' }) as Principal
    const reads = (principal: Principal, groupOf: (id: string) => Group | null = () => group) => jobs.map(job => memberReadsJob(principal, job, getJob, groupOf))
    expect(reads(person('u-5', 'biz'))).toEqual([true, true, true])
    expect(reads(person('u-5', 'dev'))).toEqual([false, false, false])
    expect(reads(person('u-3', 'biz'))).toEqual([false, false, false])
    expect(reads(person('u-5', 'biz'), () => null)).toEqual([false, false, false])
  })

  test('an agent attached to a group chat belongs to the group: members never see it, and its asker is the turn that started it', async () => {
    const t = await setup()
    const group = (await createGroupStore().get(t.group))!
    const record = (fields: Partial<JobRecord>) => ({ status: 'running', ...fields }) as JobRecord
    const root = record({ id: 'r', purpose: 'chat', threadRoot: 'r', owner: 'u-2', group: t.group, said: { by: 'u-2', text: 'a' }, groupAsk: { by: 'u-5', text: 'b', at: 1 } })
    const kens = record({ id: 'k', purpose: 'chat', threadRoot: 'r', said: { by: 'u-4', text: 'c' } })
    const aikos = record({ id: 'a', purpose: 'chat', threadRoot: 'r', said: { by: 'u-1', text: 'd' } })
    const elsewhere = record({ id: 'o', purpose: 'chat', threadRoot: 'o', owner: 'u-4' })
    const agent = record({ id: 'g', threadRoot: 'g', chatId: 'r', chatTurn: 'k' })
    const reply = record({ id: 'g2', threadRoot: 'g', chatId: 'r', chatTurn: 'k' })
    const aikosAgent = record({ id: 'h', threadRoot: 'h', chatId: 'r', chatTurn: 'a' })
    const stray = record({ id: 'x', threadRoot: 'x', chatId: 'r', chatTurn: 'o' })
    const jobs = [root, kens, aikos, elsewhere, agent, reply, aikosAgent, stray]
    const getJob = (id: string) => jobs.find(job => job.id === id)
    expect([agent, reply, stray].map(job => groupRootOf(job, getJob)?.id)).toEqual(['r', 'r', 'r'])
    expect([agent, reply, aikosAgent, stray].map(job => groupAsker(job, root, getJob))).toEqual(['u-4', 'u-4', 'u-1', null])
    const ken = { via: 'session', userId: 'u-4', role: 'biz', sessionId: 's' } as Principal
    expect([kens, agent, reply].map(job => memberReadsJob(ken, job, getJob, () => group))).toEqual([true, false, false])
    expect([agent, aikosAgent].map(job => pingsServerOwner(job, getJob))).toEqual([false, true])
  })

  test("an agent attached to a group chat answers to the group: members get 404, and an admin outside it can't reply", async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research hi')
    const repo = join(t.home, 'agent-repo')
    await mkdir(repo, { recursive: true })
    Bun.spawnSync(['git', 'init', '-q', repo])
    const started = await t.call('POST', '/api/jobs', { bearer: t.bearer, body: { engine: 'claude', cwd: repo, prompt: 'look around', label: 'Agent' } })
    const agent = (await started.json()) as JobRecord
    // the API refuses agents in group chats, so the record is attached by hand
    Object.assign(t.team.getJob(agent.id)!, { chatId: chat })
    expect((await t.call('GET', `/api/jobs/${agent.id}/log`, { cookie: await t.as('ken') })).status).toBe(404)
    const aikos = await t.call('POST', `/api/jobs/${agent.id}/reply`, { cookie: await t.as('aiko'), body: { message: 'go on' } })
    expect({ status: aikos.status, body: await aikos.json() }).toEqual({ status: 403, body: { error: 'Only people in this group can write here.' } })
  })
})

describe('notify ping', () => {
  test('the ping for a group turn follows the asker, not the root owner', async () => {
    await setup()
    const record = (fields: Partial<JobRecord>) => ({ purpose: 'chat', status: 'running', ...fields }) as JobRecord
    const aikosRoot = record({ id: 'r1', threadRoot: 'r1', owner: 'u-1', group: 'g-000000000001', speaker: 'm', said: { by: 'u-4', text: 'x' }, groupAsk: { by: 'u-4', text: 'x', at: 1 } })
    const maisRoot = record({ id: 'r2', threadRoot: 'r2', owner: 'u-2', group: 'g-000000000001', speaker: 'm', said: { by: 'u-1', text: 'y' }, groupAsk: { by: 'u-1', text: 'y', at: 1 } })
    const later = record({ id: 't2', threadRoot: 'r2', speaker: 'b' })
    const askRoot = record({ id: 'a1', threadRoot: 'a1', askChat: 'r2', askTurn: 'r2' })
    const jobs = [aikosRoot, maisRoot, later, askRoot]
    const getJob = (id: string) => jobs.find(job => job.id === id)
    expect(jobs.map(job => pingsServerOwner(job, getJob))).toEqual([false, true, true, true])
  })
})

describe('asks', () => {
  test("group people read the asks made in the group's thread", async () => {
    const t = await setup()
    await createBotStore().save(botFixture({ id: 'b', name: 'Biz grill bot', canAsk: ['s'] }))
    const chat = await startGroupChat(t, 'mai', '@Biz grill bot fixture:hold')
    const asked = await t.call('POST', '/api/bots/ask', { headers: { authorization: `Bearer ${turnToken(chat, await readApiToken())}` }, body: { bot: 's', question: 'fixture:hold' } })
    expect(asked.status).toBe(200)
    const { turn } = (await asked.json()) as { turn: string }
    const list = async (who: string) => t.call('GET', `/api/bots/asks?chat=${chat}`, { cookie: await t.as(who) })
    const lenas = await list('lena')
    expect(lenas.status).toBe(200)
    expect(((await lenas.json()) as { asks: unknown[] }).asks).toHaveLength(1)
    expect((await list('ravi')).status).toBe(404)
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: ['u-5'] } })).status).toBe(200)
    expect((await list('ken')).status).toBe(404)
    expect((await t.call('GET', `/api/bots/asks/${turn}`, { cookie: await t.as('ken') })).status).toBe(404)
    expect((await t.call('GET', `/api/bots/asks/${turn}`, { cookie: await t.as('lena') })).status).toBe(200)
    expect((await t.call('GET', `/api/bots/asks/${turn}`, { cookie: await t.as('ravi') })).status).toBe(404)
  })
})

describe('stop', () => {
  test('stop is open to group people and admins', async () => {
    const t = await setup()
    const first = await startGroupChat(t, 'mai', '@Market research fixture:hold')
    expect((await t.call('POST', `/api/jobs/${first}/kill`, { cookie: await t.as('lena') })).status).toBe(200)
    const second = await startGroupChat(t, 'mai', '@Market research fixture:hold')
    expect((await t.call('POST', `/api/jobs/${second}/kill`, { cookie: await t.as('ravi') })).status).toBe(404)
    expect((await t.call('POST', `/api/jobs/${second}/kill`, { cookie: await t.as('aiko') })).status).toBe(200)
  })

  test("a root owner taken out of the group can't stop its turns", async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'lena', '@Market research fixture:hold')
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: ['ken@kumo.co'] } })).status).toBe(200)
    expect(await (await t.call('POST', `/api/jobs/${chat}/kill`, { cookie: await t.as('lena') })).json()).toEqual({ error: 'Only people in this group can write here.' })
    expect(t.team.getJob(chat)?.status).toBe('running')
    expect((await t.call('POST', `/api/jobs/${chat}/kill`, { cookie: await t.as('ken') })).status).toBe(200)
  }, 20_000)

  test('stop clears a round queued by an older build whose next speaker can not start, so later messages flow', async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'ken', '@Market research fixture:hold')
    await until(async () => t.team.getJob(chat)?.pid ? true : undefined, 'the first turn to run')
    Object.assign(t.team.getJob(chat)!, { queueBots: ['b'] })
    t.fake.users.delete('u-4')
    t.team.users.drop('u-4')
    process.kill(t.team.getJob(chat)!.pid!, 'SIGKILL')
    await until(async () => t.team.getJob(chat)?.status === 'running' ? undefined : true, 'the first turn to end')
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') ? undefined : true, 'the round to stall')
    await until(async () => t.team.getJob(chat)?.queueBots?.[0] === 'b' ? true : undefined, 'the round to hold Biz grill bot')
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: '@Super Dev lena question' } })).status).toBe(202)
    expect(await (await t.call('POST', `/api/jobs/${chat}/kill`, { cookie: await t.as('ravi') })).json()).toEqual({ error: 'job not found' })
    expect(await (await t.call('POST', `/api/jobs/${chat}/kill`, { cookie: await t.as('mai') })).json()).toEqual({ ok: true })
    expect(t.team.getJob(chat)?.queueBots).toEqual([])
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.said?.text === '@Super Dev lena question') ? true : undefined, "Lena's message to be answered")
  }, 30_000)

  test('stop ends every bot answering at once', async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research @Biz grill bot fixture:hold')
    const biz = await until(async () => (await allJobs(t)).find(job => job.threadRoot === chat && job.speaker === 'b' && job.status === 'running'), 'Biz grill bot to answer alongside')
    expect(t.team.getJob(chat)?.status).toBe('running')
    expect(t.team.getJob(chat)?.queueBots).toEqual([])
    expect((await t.call('POST', `/api/jobs/${chat}/kill`, { cookie: await t.as('ken') })).status).toBe(200)
    expect([typeof t.team.getJob(chat)?.stoppedAt, typeof t.team.getJob(biz.id)?.stoppedAt]).toEqual(['number', 'number'])
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') ? undefined : true, 'the stop to settle')
    await Bun.sleep(300)
    expect((await allJobs(t)).filter(job => job.threadRoot === chat).map(job => job.speaker).sort()).toEqual(['b', 'm'])
  })
})

describe('delete races', () => {
  const survivors = async (t: Setup, group: string) => (await allJobs(t)).filter(job => groupOfJob(t, job) === group && job.status === 'running' && job.stoppedAt === undefined)
  const groupOfJob = (t: Setup, job: JobRecord) => t.team.getJob(job.threadRoot ?? job.id)?.group

  test('no new chat started while its group is deleted keeps running', async () => {
    const t = await setup()
    const [mai, ken] = [await t.as('mai'), await t.as('ken')]
    const left: string[] = []
    for (let round = 0; round < 24; round += 1) {
      const made = await t.call('POST', '/api/groups', { cookie: mai, body: { bots: ['m', 's'], people: ['ken@kumo.co'], name: `race ${round}` } })
      const group = ((await made.json()) as { id: string }).id
      await Promise.all([
        t.call('POST', `/api/groups/${group}/chats`, { cookie: ken, body: { message: '@Super Dev fixture:hold' } }),
        Bun.sleep(round % 5).then(() => t.call('DELETE', `/api/groups/${group}`, { cookie: mai })),
      ])
      for (const job of await survivors(t, group)) left.push(`${round}:${job.id}`)
    }
    expect(left).toEqual([])
  }, 90_000)

  test('no reply racing its group delete starts a turn that keeps running, and nothing stays queued', async () => {
    const t = await setup()
    const [mai, ken] = [await t.as('mai'), await t.as('ken')]
    const left: string[] = []
    for (let round = 0; round < 16; round += 1) {
      const made = await t.call('POST', '/api/groups', { cookie: mai, body: { bots: ['m', 'b', 's'], people: ['ken@kumo.co'], name: `race ${round}` } })
      const group = ((await made.json()) as { id: string }).id
      const opened = await t.call('POST', `/api/groups/${group}/chats`, { cookie: mai, body: { message: '@Market research hi' } })
      const chat = ((await opened.json()) as { chat: string }).chat
      await settled(t, chat)
      await Promise.all([
        t.call('POST', `/api/jobs/${chat}/reply`, { cookie: ken, body: { message: '@Super Dev fixture:hold race' } }),
        Bun.sleep(round % 6).then(() => t.call('DELETE', `/api/groups/${group}`, { cookie: mai })),
      ])
      await Bun.sleep(700)
      for (const job of await survivors(t, group)) left.push(`${round}:turn`)
      const queued = ((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: unknown[] }).items
      if (queued.length > 0 || (t.team.getJob(chat)?.queueBots?.length ?? 0) > 0) left.push(`${round}:queue`)
    }
    expect(left).toEqual([])
  }, 90_000)

  test("a turn's asker can use the group only while in its people, holding its role and still in Shikidan", async () => {
    const t = await setup()
    const group = async () => (await createGroupStore().get(t.group))!
    expect(await Promise.all([null, 'u-2', 'u-4', 'u-5', 'u-3'].map(async id => askerCanUseGroup(id, await group())))).toEqual([true, true, true, true, false])
    expect((await t.call('PUT', '/api/users/u-4/role', { bearer: t.bearer, body: { role: 'dev' } })).status).toBe(200)
    expect((await t.call('DELETE', '/api/users/u-5', { bearer: t.bearer })).status).toBe(200)
    expect(await Promise.all(['u-2', 'u-4', 'u-5'].map(async id => askerCanUseGroup(id, await group())))).toEqual([true, false, false])
  })

  test("no reply racing its asker's removal from the group starts a turn that keeps running", async () => {
    const t = await setup()
    const [mai, ken] = [await t.as('mai'), await t.as('ken')]
    const left: string[] = []
    for (let round = 0; round < 30; round += 1) {
      const made = await t.call('POST', '/api/groups', { cookie: mai, body: { bots: ['m', 's'], people: ['ken@kumo.co', 'lena@kumo.co'], name: `leave ${round}` } })
      const group = ((await made.json()) as { id: string }).id
      const opened = await t.call('POST', `/api/groups/${group}/chats`, { cookie: mai, body: { message: '@Market research hi' } })
      const chat = ((await opened.json()) as { chat: string }).chat
      await settled(t, chat)
      await Promise.all([
        t.call('POST', `/api/jobs/${chat}/reply`, { cookie: ken, body: { message: '@Super Dev fixture:hold ken' } }),
        Bun.sleep(round % 6).then(() => t.call('PUT', `/api/groups/${group}`, { cookie: mai, body: { people: ['lena@kumo.co'] } })),
      ])
      await Bun.sleep(700)
      for (const job of await survivors(t, group)) if (job.said?.by === 'u-4') left.push(`${round}:turn`)
      const queued = ((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: Array<{ by?: string }> }).items
      if (queued.some(item => item.by === 'u-4')) left.push(`${round}:queue`)
    }
    expect(left).toEqual([])
  }, 120_000)
})

describe('askers', () => {
  test('only the asker answers a permission card, and only the asker sees it', async () => {
    const t = await setup()
    await setAccess('biz', 'web', 'ask')
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: ['u-4', 'u-5', 'u-1'] } })).status).toBe(200)
    const chat = await startGroupChat(t, 'mai', '@Market research hi')
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') ? undefined : true, 'the first turn')
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: '@Biz grill bot fixture:web-permission' } })).status).toBe(202)
    const card = await until(async () => {
      const thread = (await (await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('ken') })).json()) as { messages: Array<{ kind: string; jobId: string; requestId: string }> }
      return thread.messages.find(message => message.kind === 'permission')
    }, 'the permission card')
    expect(t.team.getJob(card.jobId)).toMatchObject({ speaker: 'b', said: { by: 'u-4' } })
    const item = await until(async () => t.attention.list().find(entry => entry.kind === 'permission'), 'the attention item')
    const group = await createGroupStore().get(t.group)
    const seen = (userId: string) => attentionFor({ via: 'session', role: 'biz', userId, user: null, sessionId: null, turn: null, chatId: null }, [item], t.team.getJob, 'u-1', () => group).length
    expect([seen('u-4'), seen('u-2'), seen('u-5')]).toEqual([1, 0, 0])
    const aikos = ((await (await t.call('GET', '/api/attention', { cookie: await t.as('aiko') })).json()) as { items: Array<{ kind: string }> }).items
    expect(aikos.filter(entry => entry.kind === 'permission')).toEqual([])
    const body = { requestId: card.requestId, decision: 'allow_once' }
    const mais = await t.call('POST', `/api/jobs/${card.jobId}/permission`, { cookie: await t.as('mai'), body })
    expect({ status: mais.status, body: await mais.json() }).toEqual({ status: 403, body: { error: 'Only Ken can answer this.' } })
    expect((await t.call('POST', `/api/jobs/${card.jobId}/permission`, { cookie: await t.as('aiko'), body })).status).toBe(403)
    expect((await t.call('POST', `/api/jobs/${card.jobId}/permission`, { cookie: await t.as('ken'), body })).status).toBe(200)
  })

  test("removing the chat's owner leaves the turns others asked", async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research hi')
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') ? undefined : true, 'the first turn')
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: '@Market research fixture:hold' } })).status).toBe(202)
    const kens = await until(async () => (await allJobs(t)).find(job => job.threadRoot === chat && job.said?.by === 'u-4' && job.status === 'running'), "Ken's turn")
    await spawned(t, kens.id)
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: 'lena asks' } })
    expect((await t.call('DELETE', '/api/users/u-2', { bearer: t.bearer })).status).toBe(200)
    expect(t.team.getJob(kens.id)).toMatchObject({ status: 'running' })
    expect(t.team.getJob(kens.id)).not.toHaveProperty('stoppedAt')
    expect((await t.call('POST', `/api/jobs/${kens.id}/kill`, { cookie: await t.as('ken') })).status).toBe(200)
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.said?.text === 'lena asks') ? true : undefined, "Lena's message")
  }, 20_000)

  test('a role change drops queued messages only in the groups the new role loses', async () => {
    const t = await setup()
    const bizChat = await startGroupChat(t, 'mai', '@Market research fixture:hold')
    expect((await t.call('POST', `/api/jobs/${bizChat}/reply`, { cookie: await t.as('ken'), body: { message: 'ken in biz' } })).status).toBe(202)
    const texts = async (chat: string) => ((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: Array<{ text: string }> }).items.map(item => item.text)
    expect((await t.call('PUT', '/api/users/u-4/role', { bearer: t.bearer, body: { role: 'admin' } })).status).toBe(200)
    expect(await texts(bizChat)).toEqual(['ken in biz'])
    const made = await t.call('POST', '/api/groups', { cookie: await t.as('ken'), body: { bots: ['m', 'b'], name: 'Admins' } })
    expect(made.status).toBe(201)
    const admins = ((await made.json()) as { id: string }).id
    expect((await t.call('PUT', `/api/groups/${admins}`, { cookie: await t.as('ken'), body: { people: ['aiko@kumo.co'] } })).status).toBe(200)
    const adminChat = ((await (await t.call('POST', `/api/groups/${admins}/chats`, { cookie: await t.as('aiko'), body: { message: '@Market research fixture:hold' } })).json()) as { chat: string }).chat
    await spawned(t, adminChat)
    expect((await t.call('POST', `/api/jobs/${adminChat}/reply`, { cookie: await t.as('ken'), body: { message: 'ken in admins' } })).status).toBe(202)
    expect((await t.call('PUT', '/api/users/u-4/role', { bearer: t.bearer, body: { role: 'biz' } })).status).toBe(200)
    expect(await texts(adminChat)).toEqual([])
    expect(await texts(bizChat)).toEqual(['ken in biz'])
  }, 30_000)

  test('a person moved out of the group role loses their queued messages', async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research fixture:hold')
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: 'lena asks' } })
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: 'ken asks' } })
    expect((await t.call('PUT', '/api/users/u-5/role', { bearer: t.bearer, body: { role: 'dev' } })).status).toBe(200)
    const queued = ((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: Array<{ text: string }> }).items
    expect(queued.map(item => item.text)).toEqual(['ken asks'])
    expect((await t.call('POST', `/api/jobs/${chat}/kill`, { cookie: await t.as('mai') })).status).toBe(200)
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.said?.text === 'ken asks') ? true : undefined, "Ken's message")
    expect((await allJobs(t)).filter(job => job.said?.text === 'lena asks')).toEqual([])
  }, 20_000)

  test('a person taken out of the group loses their queued messages there', async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research fixture:hold')
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: 'lena asks' } })
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: 'ken asks' } })
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: ['ken@kumo.co'] } })).status).toBe(200)
    const queued = ((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: Array<{ text: string }> }).items
    expect(queued.map(item => item.text)).toEqual(['ken asks'])
  }, 20_000)

  test('deleting a group stops its turns and clears its queue, so no card waits on nobody', async () => {
    const t = await setup()
    await setAccess('biz', 'web', 'ask')
    const chat = await startGroupChat(t, 'mai', '@Biz grill bot @Market research fixture:web-permission')
    const card = await until(async () => {
      const thread = (await (await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('mai') })).json()) as { messages: Array<{ kind: string; jobId: string }> }
      return thread.messages.find(message => message.kind === 'permission')
    }, 'the permission card')
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: 'lena asks' } })).status).toBe(202)
    expect((await t.call('DELETE', `/api/groups/${t.group}`, { cookie: await t.as('mai') })).status).toBe(200)
    expect(typeof t.team.getJob(card.jobId)?.stoppedAt).toBe('number')
    expect(t.team.getJob(chat)?.queueBots).toEqual([])
    expect(((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: unknown[] }).items).toEqual([])
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') ? undefined : true, 'the turns to end')
    expect((await allJobs(t)).filter(job => job.threadRoot === chat).map(job => job.speaker).sort()).toEqual(['b', 'm'])
  }, 20_000)

  const kenWaitsOnACard = async (t: Setup): Promise<{ chat: string; turn: string }> => {
    await setAccess('biz', 'web', 'ask')
    const chat = await startGroupChat(t, 'mai', '@Market research hi')
    await settled(t, chat)
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: '@Biz grill bot @Super Dev fixture:web-permission' } })).status).toBe(202)
    const card = await until(async () => {
      const thread = (await (await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('mai') })).json()) as { messages: Array<{ kind: string; jobId: string }> }
      return thread.messages.find(message => message.kind === 'permission')
    }, 'the permission card')
    return { chat, turn: card.jobId }
  }

  test('a person taken out of the group loses the turns they asked there', async () => {
    const t = await setup()
    const { chat, turn } = await kenWaitsOnACard(t)
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: ['ken@kumo.co'] } })).status).toBe(200)
    expect(t.team.getJob(turn)?.stoppedAt).toBeUndefined()
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: await t.as('mai'), body: { people: [] } })).status).toBe(200)
    expect(typeof t.team.getJob(turn)?.stoppedAt).toBe('number')
    expect(t.team.getJob(chat)?.queueBots).toEqual([])
  }, 20_000)

  test('a person moved out of the group role loses the turns they asked there', async () => {
    const t = await setup()
    const { chat, turn } = await kenWaitsOnACard(t)
    expect((await t.call('PUT', '/api/users/u-5/role', { bearer: t.bearer, body: { role: 'dev' } })).status).toBe(200)
    expect(t.team.getJob(turn)?.stoppedAt).toBeUndefined()
    expect((await t.call('PUT', '/api/users/u-4/role', { bearer: t.bearer, body: { role: 'dev' } })).status).toBe(200)
    expect(typeof t.team.getJob(turn)?.stoppedAt).toBe('number')
    expect(t.team.getJob(chat)?.queueBots).toEqual([])
  }, 20_000)

  test('removing a person stops only what they asked', async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research hi')
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') ? undefined : true, 'the first turn')
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: '@Market research @Biz grill bot fixture:hold' } })).status).toBe(202)
    const kens = await until(async () => (await allJobs(t)).find(job => job.threadRoot === chat && job.said?.by === 'u-4' && job.status === 'running'), "Ken's turn")
    await spawned(t, kens.id)
    const kensBiz = await until(async () => (await allJobs(t)).find(job => job.threadRoot === chat && job.speaker === 'b' && job.status === 'running'), "Biz grill bot answering Ken alongside")
    expect(t.team.getJob(chat)?.queueBots).toEqual([])
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: 'lena asks' } })
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: 'ken asks again' } })
    expect((await t.call('DELETE', '/api/users/u-4', { bearer: t.bearer })).status).toBe(200)
    expect(t.team.getJob(kens.id)?.stoppedAt).toBeNumber()
    expect(t.team.getJob(kensBiz.id)?.stoppedAt).toBeNumber()
    expect(t.team.getJob(chat)?.queueBots).toEqual([])
    const queued = ((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: Array<{ text: string }> }).items
    expect(queued.map(item => item.text)).not.toContain('ken asks again')
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.said?.text === 'lena asks') ? true : undefined, "Lena's message")
    const turns = (await allJobs(t)).filter(job => job.threadRoot === chat)
    expect(turns.filter(job => job.said?.text === 'ken asks again' || (job.speaker === 'b' && job.id !== kensBiz.id && job.said?.text !== 'lena asks'))).toEqual([])
  })

  test("a removal the plugin can't confirm still stops what that person asked in groups", async () => {
    const t = await setup()
    const chat = await startGroupChat(t, 'mai', '@Market research hi')
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running') ? undefined : true, 'the first turn')
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: '@Market research fixture:hold' } })).status).toBe(202)
    const kens = await until(async () => (await allJobs(t)).find(job => job.threadRoot === chat && job.said?.by === 'u-4' && job.status === 'running'), "Ken's turn")
    await spawned(t, kens.id)
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: 'lena asks' } })
    await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: 'ken asks again' } })
    t.fake.loseAnswers(['users.remove'])
    t.fake.after('users.remove', () => t.fake.fail(true))
    expect((await t.call('DELETE', '/api/users/u-4', { bearer: t.bearer })).status).toBe(503)
    t.fake.fail(false)
    expect(t.team.getJob(kens.id)?.stoppedAt).toBeNumber()
    const queued = ((await (await t.call('GET', `/api/jobs/${chat}/queue`, { bearer: t.bearer })).json()) as { items: Array<{ text: string }> }).items
    expect(queued.map(item => item.text)).not.toContain('ken asks again')
    await until(async () => (await allJobs(t)).some(job => job.threadRoot === chat && job.said?.text === 'lena asks') ? true : undefined, "Lena's message")
  })
})

describe('removal scope', () => {
  test('losing one group ends only that person’s turns there: their turn in another group and others’ turns in it go on', async () => {
    const t = await setup()
    await setAccess('biz', 'web', 'ask')
    const mai = await t.as('mai')
    const second = ((await (await t.call('POST', '/api/groups', { cookie: mai, body: { bots: ['m', 'b', 's'], people: ['ken@kumo.co', 'lena@kumo.co'], name: 'Second' } })).json()) as { id: string }).id
    const open = async (group: string, who: string) => ((await (await t.call('POST', `/api/groups/${group}/chats`, { cookie: await t.as(who), body: { message: '@Biz grill bot fixture:web-permission' } })).json()) as { chat: string }).chat
    const kenHere = await open(t.group, 'ken')
    const kenThere = await open(second, 'ken')
    const lenaHere = await open(t.group, 'lena')
    await Promise.all([kenHere, kenThere, lenaHere].map(id => spawned(t, id)))
    expect((await t.call('PUT', `/api/groups/${t.group}`, { cookie: mai, body: { people: ['lena@kumo.co'] } })).status).toBe(200)
    await until(async () => t.team.getJob(kenHere)?.status !== 'running' ? true : undefined, "Ken's turn in the group he left to end")
    expect([t.team.getJob(kenThere)?.status, t.team.getJob(kenThere)?.stoppedAt]).toEqual(['running', undefined])
    expect([t.team.getJob(lenaHere)?.status, t.team.getJob(lenaHere)?.stoppedAt]).toEqual(['running', undefined])
  }, 30_000)
})
