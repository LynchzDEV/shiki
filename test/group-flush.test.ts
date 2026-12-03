import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBotStore, type Bot } from '../server/bots'
import { createChatFlusher, projectMemory, type ChatFlusher } from '../server/chat-reports'
import { createChatQueue, type ChatQueue } from '../server/chat-queue'
import { flushGroup, groupCast, lastSpeaker, speakerSession, startGroupChat, type GroupFlushDeps } from '../server/group-flush'
import { createGroupStore, type Group, type GroupStore } from '../server/groups'
import { createJobManager, readLogFile, type JobManager, type JobRecord } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { writeConfig } from '../server/secrets'
import { createClaudeAccounts } from '../server/claude-accounts'
import { codeAcrossCut, leakedRun } from './support/account-code'

let configDir: string
let scratch: string
let groups: GroupStore
let group: Group
let queue: ChatQueue
const cleanup: Array<() => Promise<unknown>> = []

const NAMES: Record<string, string> = { 'u-2': 'Mai', 'u-4': 'Ken', 'u-5': 'Lena' }
const IDS: Record<string, string> = { 'Market research': 'm', 'Biz grill bot': 'b', 'Super Dev': 's' }

function botFixture(overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot {
  return {
    description: '', kind: 'general', ownerId: 'o', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin', 'biz', 'po', 'dev'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  }
}

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-group-flush-'))
  process.env.SKD_CONFIG_DIR = configDir
  scratch = await realpath(await mkdtemp(join(homedir(), 'skd-group-flush-')))
  await mkdir(join(scratch, 'home'), { recursive: true })
  await writeConfig({ chatHome: join(scratch, 'home') })
  const store = createBotStore()
  await store.save(botFixture({ id: 'm', name: 'Market research' }))
  await store.save(botFixture({ id: 'b', name: 'Biz grill bot' }))
  await store.save(botFixture({ id: 's', name: 'Super Dev' }))
  groups = createGroupStore(configDir)
  group = await groups.create({ bots: ['m', 'b', 's'], people: ['u-4', 'u-5'] }, { userId: 'u-2', role: 'biz' }, ['Market research', 'Biz grill bot', 'Super Dev'])
  queue = createChatQueue(join(configDir, 'chat-queue.json'))
})

afterEach(async () => {
  for (const kill of cleanup.splice(0)) await kill()
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(scratch, { recursive: true, force: true })
})

type Engine = EngineResolver & { calls: EngineResolverParams[]; texts: Record<string, string>; release(index: number): Promise<void> }

function engine(): Engine {
  const calls: EngineResolverParams[] = []
  const counts: Record<string, number> = {}
  const texts: Record<string, string> = {}
  const resolver = ((params: EngineResolverParams) => {
    const id = IDS[params.botName ?? ''] ?? 'x'
    counts[id] = (counts[id] ?? 0) + 1
    const session = params.resumeSessionId ?? `sess-${id}-${counts[id]}`
    const release = join(scratch, `release-${calls.length}`)
    calls.push(params)
    const lines = [JSON.stringify({ type: 'system', subtype: 'init', session_id: session }), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: texts[id] ?? `Answer from ${id}` }] } })]
    return { cmd: '/bin/sh', args: ['-c', `echo '${lines[0]}'; while [ ! -e "$0" ]; do sleep 0.02; done; echo '${lines[1]}'`, release], env: {} }
  }) as Engine
  return Object.assign(resolver, { calls, texts, release: (index: number) => writeFile(join(scratch, `release-${index}`), '') })
}

function managerFor(now?: () => number): JobManager {
  const manager = createJobManager({ home: homedir(), groups, ...(now === undefined ? {} : { now }) })
  cleanup.push(async () => { for (const job of manager.listJobs()) if (job.status === 'running') await manager.killJob(job.id).catch(() => {}) })
  return manager
}

type Harness = { manager: JobManager; resolver: Engine; flusher: ChatFlusher; needs: string[]; deps: GroupFlushDeps }

function harness(manager = managerFor(), resolver = engine()): Harness {
  const needs: string[] = []
  const name = async (id: string | null) => id === null ? 'Owner' : NAMES[id] ?? id
  const bots = createBotStore()
  const flusher = createChatFlusher(manager, resolver, {
    queue, bootAt: 0, schedule: () => {},
    logReader: async () => (id: string) => readLogFile(manager.logPath(id)),
    needsYou: async (_root, detail) => { needs.push(detail) },
    group: { groups, bots, knownDirectories: () => [], name },
  })
  const deps: GroupFlushDeps = { manager, resolver, queue, groups, bots, readLog: id => readLogFile(manager.logPath(id)), knownDirectories: () => [], name, wait: () => {} }
  return { manager, resolver, flusher, needs, deps }
}

async function settled(manager: JobManager, id: string): Promise<JobRecord> {
  const deadline = Date.now() + 5000
  for (;;) {
    const job = manager.getJob(id)
    if (job !== undefined && job.status !== 'running' && job.sessionId !== null) return job
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle`)
    await Bun.sleep(20)
  }
}

const turnsOf = (manager: JobManager, rootId: string) => manager.listJobs().filter(job => job.threadRoot === rootId).sort((left, right) => left.startedAt - right.startedAt)
const running = (manager: JobManager, rootId: string) => turnsOf(manager, rootId).filter(job => job.status === 'running')

async function finishRunning(h: Harness, rootId: string): Promise<JobRecord> {
  const turn = running(h.manager, rootId)[0]!
  await h.resolver.release(h.resolver.calls.length - 1)
  return settled(h.manager, turn.id)
}

async function finishAll(h: Harness, rootId: string): Promise<JobRecord[]> {
  const turns = running(h.manager, rootId)
  for (let index = 0; index < h.resolver.calls.length; index++) await h.resolver.release(index)
  return Promise.all(turns.map(turn => settled(h.manager, turn.id)))
}

async function openChat(h: Harness, text = 'hi', by: string | null = 'u-2'): Promise<string> {
  const started = await startGroupChat(group, { text, by }, h.deps)
  if (!started.ok) throw new Error(started.error)
  await finishRunning(h, started.chat)
  return started.chat
}

describe('chat queue', () => {
  test('takeOne takes the oldest message and keeps the rest', async () => {
    await queue.add('c', 'a', 'u-1')
    await queue.add('c', 'b', 'u-2')
    expect(await queue.takeOne('c')).toMatchObject({ text: 'a', by: 'u-1' })
    expect(queue.list('c').map(item => item.text)).toEqual(['b'])
    expect(await queue.takeOne('none')).toBeNull()
  })
})

describe('group flush', () => {
  test('a personal bot in the cast is asleep, even one usable by the role', async () => {
    await createBotStore().save(botFixture({ id: 'preset', name: 'Pricing preset', kind: 'preset', roles: ['biz'] }))
    await createBotStore().save(botFixture({ id: 'p', name: 'Mai own', kind: 'personal', ownerId: 'u-2', presetId: 'preset' }))
    const cast = await groupCast({ ...group, bots: ['m', 'p'] }, createBotStore())
    expect(cast.map(entry => [entry.id, entry.awake])).toEqual([['m', true], ['p', false]])
  })

  test('a mention of two bots starts both at once; the first carries the message', async () => {
    const h = harness()
    const chat = await openChat(h)
    await queue.add(chat, '@Market research @Biz grill bot compare', 'u-4')
    await h.flusher.kick(chat)
    const both = running(h.manager, chat)
    expect(both.map(job => job.speaker)).toEqual(['m', 'b'])
    expect(both[0]!.said).toEqual({ by: 'u-4', text: '@Market research @Biz grill bot compare' })
    expect(both[1]!.said).toBeUndefined()
    expect(both[1]!.parentJobId).toBe(both[0]!.id)
    expect(h.manager.getJob(chat)?.queueBots).toEqual([])
    await h.flusher.kick(chat)
    expect(running(h.manager, chat)).toHaveLength(2)
  })

  test('a queued group message with no recorded sender starts its speakers with no actor, and an open-mode one stays open', async () => {
    const h = harness()
    const chat = await openChat(h)
    await queue.add(chat, '@Market research @Biz grill bot compare')
    await h.flusher.kick(chat)
    expect(running(h.manager, chat).map(job => job.actor)).toEqual([{ kind: 'none' }, { kind: 'none' }])
    await finishAll(h, chat)
    await queue.add(chat, '@Market research @Biz grill bot and now?', null)
    await h.flusher.kick(chat)
    expect(running(h.manager, chat).map(job => job.actor)).toEqual([{ kind: 'open' }, { kind: 'open' }])
  })

  test('a speaker queued by an older build starts with the stored sender, or with no actor when the stored ask has none, and an open-mode start stays open', async () => {
    const h = harness()
    const chat = await openChat(h, '@Market research hi', null)
    expect(turnsOf(h.manager, chat).map(job => job.actor)).toEqual([{ kind: 'open' }])
    for (const [by, actor] of [[null, { kind: 'none' }], ['u-4', { kind: 'person', id: 'u-4' }]] as const) {
      await h.manager.updateJob(chat, { queueBots: ['b'], groupAsk: { by, text: 'saved by an older build', at: 1 } })
      await h.flusher.kick(chat)
      expect(running(h.manager, chat).map(job => job.actor)).toEqual([actor])
      await finishAll(h, chat)
    }
  })

  test("bots answering together don't see each other's answer that round, and do on their next turn", async () => {
    const h = harness()
    const chat = await openChat(h)
    h.resolver.texts.m = 'Two of three charge for it.'
    h.resolver.texts.b = 'That is a trap.'
    await queue.add(chat, '@Market research @Biz grill bot compare', 'u-4')
    await h.flusher.kick(chat)
    const second = h.resolver.calls.at(-1)!.prompt
    expect(second).toContain('<answer from="Market research">Answer from m</answer>')
    expect(second).not.toContain('Two of three charge for it.')
    expect(second.split('@Market research @Biz grill bot compare')).toHaveLength(2)
    expect(second).toContain('Answer this message from Ken:\n<message from="Ken">@Market research @Biz grill bot compare</message>')
    await finishAll(h, chat)
    await queue.add(chat, '@Biz grill bot @Market research and now?', 'u-4')
    await h.flusher.kick(chat)
    const [toBiz, toMarket] = h.resolver.calls.slice(-2).map(call => call.prompt)
    expect(toBiz).toContain('<answer from="Market research">Two of three charge for it.</answer>')
    expect(toMarket).toContain('<answer from="Biz grill bot">That is a trap.</answer>')
    expect(toMarket!.split('<answer from="Biz grill bot">')).toHaveLength(2)
  })

  test('a follow-up without a mention goes to the last speaker, and each speaker resumes its own session', async () => {
    const h = harness()
    const chat = await openChat(h)
    await queue.add(chat, '@Market research @Biz grill bot compare', 'u-4')
    await h.flusher.kick(chat)
    const [toMarket, toBiz] = h.resolver.calls.slice(-2)
    expect(toMarket!.resumeSessionId).toBe('sess-m-1')
    expect(toBiz!.resumeSessionId).toBeUndefined()
    await finishAll(h, chat)
    await queue.add(chat, 'and for enterprise?', 'u-4')
    await h.flusher.kick(chat)
    expect(running(h.manager, chat).map(job => job.speaker)).toEqual(['b'])
    expect(h.resolver.calls.at(-1)!.resumeSessionId).toBe('sess-b-1')
  })

  test('bots started in the same millisecond still hand an unaddressed follow-up to the last one named', async () => {
    const h = harness(managerFor(() => 1_800_000_000_000))
    const chat = await openChat(h)
    await queue.add(chat, '@Market research @Biz grill bot compare', 'u-4')
    await h.flusher.kick(chat)
    await finishAll(h, chat)
    await queue.add(chat, 'and for enterprise?', 'u-4')
    await h.flusher.kick(chat)
    expect(running(h.manager, chat).map(job => job.speaker)).toEqual(['b'])
  })

  test('a later bot that cannot start says so, and the others keep answering', async () => {
    const h = harness()
    const chat = await openChat(h)
    const refusingBiz: JobManager = { ...h.manager, createJob: async (params, resolver) => params.speaker === 'b' ? { ok: false, status: 409, error: 'Biz grill bot has no projects folder.' } : h.manager.createJob(params, resolver) }
    const partly = harness(refusingBiz, h.resolver)
    await queue.add(chat, '@Market research @Biz grill bot @Super Dev go', 'u-4')
    await partly.flusher.kick(chat)
    expect(running(h.manager, chat).map(job => job.speaker)).toEqual(['m', 's'])
    expect(partly.needs).toEqual(['Needs you: Biz grill bot has no projects folder.'])
  })

  test('queued messages from two people are answered one at a time', async () => {
    const h = harness()
    const chat = await openChat(h)
    await queue.add(chat, 'q1', 'u-4')
    await queue.add(chat, 'q2', 'u-5')
    await h.flusher.kick(chat)
    expect(running(h.manager, chat)[0]!.said?.by).toBe('u-4')
    expect(queue.list(chat).map(item => item.text)).toEqual(['q2'])
    await h.flusher.kick(chat)
    expect(running(h.manager, chat)).toHaveLength(1)
    await finishRunning(h, chat)
    await h.flusher.kick(chat)
    expect(running(h.manager, chat)[0]!.said).toEqual({ by: 'u-5', text: 'q2' })
  })

  test('a removed bot is skipped with a line', async () => {
    const h = harness()
    const chat = await openChat(h)
    await createBotStore().remove('s')
    await queue.add(chat, '@Super Dev @Market research hi', 'u-4')
    await h.flusher.kick(chat)
    expect(running(h.manager, chat)[0]).toMatchObject({ speaker: 'm', skipped: ['s'] })
  })

  test('nobody awake drops the message and says so', async () => {
    const h = harness()
    const chat = await openChat(h)
    for (const id of ['m', 'b', 's']) await createBotStore().remove(id)
    await queue.add(chat, 'anyone?', 'u-4')
    await h.flusher.kick(chat)
    expect(running(h.manager, chat)).toHaveLength(0)
    expect(queue.list(chat)).toHaveLength(0)
    expect(h.needs).toEqual(['Needs you: no bot in Market research, Biz grill bot and Super Dev could answer'])
  })

  test('a group chat titled from a long first line comes out with [REDACTED] when its cut lands in a code', async () => {
    const code = 'sk-ant-oat01-TESTgrouptitle0123456789abcdef'
    await createClaudeAccounts(configDir).add('palm', code)
    const h = harness()
    const started = await startGroupChat(group, { text: codeAcrossCut(60, code), by: 'u-2' }, h.deps)
    if (!started.ok) throw new Error(started.error)
    const label = h.manager.getJob(started.chat)!.label
    expect(label).toContain('[REDACTED]')
    expect(leakedRun(label, code, 4)).toBeUndefined()
  })

  test('startGroupChat makes the root and starts the rest with it', async () => {
    const h = harness()
    const updates: string[] = []
    const watched: JobManager = { ...h.manager, updateJob: async (id, patch) => { updates.push(id); return h.manager.updateJob(id, patch) } }
    const started = await startGroupChat(group, { text: '@Biz grill bot @Super Dev go', by: 'u-2' }, { ...h.deps, manager: watched })
    if (!started.ok) throw new Error(started.error)
    expect(h.manager.getJob(started.chat)).toMatchObject({ group: group.id, speaker: 'b', bot: 'b', queueBots: [], label: '@Biz grill bot @Super Dev go', owner: 'u-2', said: { by: 'u-2', text: '@Biz grill bot @Super Dev go' } })
    const rest = running(h.manager, started.chat).filter(job => job.id !== started.chat)
    expect(rest.map(job => [job.speaker, job.said, job.parentJobId])).toEqual([['s', undefined, started.chat]])
    expect(updates).toEqual([])
  })

  test('startGroupChat with every bot asleep is refused', async () => {
    const h = harness()
    for (const id of ['m', 'b', 's']) await createBotStore().remove(id)
    expect(await startGroupChat(group, { text: 'hi', by: 'u-2' }, h.deps)).toEqual({ ok: false, status: 409, error: 'No bot in this group can answer right now.' })
  })

  test('a round queued by an older build skips a bot dropped since', async () => {
    const h = harness()
    const chat = await openChat(h)
    await h.manager.updateJob(chat, { queueBots: ['b', 's'] })
    group = await groups.update(group.id, { bots: ['m', 's'] })
    await h.flusher.kick(chat)
    expect(running(h.manager, chat)[0]).toMatchObject({ speaker: 's', skipped: ['b'] })
  })

  test('a failed start puts the message back', async () => {
    const h = harness()
    const chat = await openChat(h)
    const refusing: JobManager = { ...h.manager, createJob: async () => ({ ok: false, status: 409, error: 'Set your projects folder in Chat home first.' }) }
    const before = h.manager.getJob(chat)!
    const failing = harness(refusing, h.resolver)
    await queue.add(chat, 'hi', 'u-4')
    await failing.flusher.kick(chat)
    expect(queue.list(chat).map(item => item.text)).toEqual(['hi'])
    expect(h.manager.getJob(chat)?.queueBots).toEqual(before.queueBots)
    expect(h.manager.getJob(chat)?.groupAsk).toEqual(before.groupAsk)
    expect(failing.needs).toEqual(['Needs you: Set your projects folder in Chat home first.'])
  })

  test('a failed later speaker keeps the round', async () => {
    const h = harness()
    const chat = await openChat(h)
    await h.manager.updateJob(chat, { queueBots: ['b', 's'] })
    const refusing: JobManager = { ...h.manager, createJob: async () => ({ ok: false, status: 409, error: 'nope' }) }
    await harness(refusing, h.resolver).flusher.kick(chat)
    expect(h.manager.getJob(chat)?.queueBots).toEqual(['b', 's'])
  })

  test('a round queued on a group deleted since is cleared on the next flush', async () => {
    const h = harness()
    const chat = await openChat(h)
    await h.manager.updateJob(chat, { queueBots: ['b'] })
    await queue.add(chat, 'later', 'u-4')
    await groups.remove(group.id)
    expect(await flushGroup(h.manager.getJob(chat)!, h.deps)).toBe('idle')
    expect(queue.list(chat)).toEqual([])
    expect(h.manager.getJob(chat)?.queueBots).toEqual([])
  })

  test('a round whose group is deleted as its next speaker starts is cleared, not kept', async () => {
    const h = harness()
    const chat = await openChat(h)
    await h.manager.updateJob(chat, { queueBots: ['b'] })
    await queue.add(chat, 'later', 'u-4')
    let reads = 0
    const racing: GroupStore = { ...groups, get: async id => (reads += 1) > 1 ? null : await groups.get(id) }
    expect(await flushGroup(h.manager.getJob(chat)!, { ...h.deps, groups: racing })).toBe('idle')
    expect(queue.list(chat)).toEqual([])
    expect(h.manager.getJob(chat)?.queueBots).toEqual([])
    expect(running(h.manager, chat).filter(job => job.stoppedAt === undefined)).toEqual([])
  })

  test('a restart mid-round finishes the round', async () => {
    const h = harness()
    const chat = await openChat(h)
    await h.manager.updateJob(chat, { queueBots: ['b'] })
    await h.flusher.recoverAll()
    expect(running(h.manager, chat)[0]?.speaker).toBe('b')
  })

  test('speakerSession and lastSpeaker read the chain', () => {
    const turn = (fields: Partial<JobRecord>): JobRecord => ({ status: 'done', sessionId: null, ...fields }) as JobRecord
    const chain = [turn({ speaker: 'm', sessionId: 'sess-m-1' }), turn({ speaker: 'b', sessionId: 'sess-b-1' }), turn({ speaker: 'm', sessionId: '' }), turn({ speaker: 's', status: 'running' })]
    expect(speakerSession(chain, 'm')).toBe('sess-m-1')
    expect(speakerSession(chain, 's')).toBeNull()
    expect(lastSpeaker(chain)).toBe('m')
  })
})

describe('projectMemory', () => {
  test('projectMemory leaves group chats out', async () => {
    const root = { id: 'g', purpose: 'chat', threadRoot: 'g', project: '/p', bot: 'm', group: 'g-000000000001', label: 'Group', startedAt: 1, status: 'done' } as JobRecord
    expect(await projectMemory([root], '/p', 'x', async () => '', 'm')).toBe('')
  })
})
