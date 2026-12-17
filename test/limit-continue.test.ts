import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBotAsks } from '../server/bot-asks'
import { createBotStore, type Bot } from '../server/bots'
import { createChatFlusher } from '../server/chat-reports'
import { createChatQueue } from '../server/chat-queue'
import { createJobManager, readLogFile, type CreateJobParams, type JobManager, type JobRecord } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { readRedactedLog } from '../server/log-redaction'
import { writeConfig } from '../server/secrets'

const SESSION = '{"type":"system","subtype":"init","session_id":"sess-1"}'
const LIMITED = ['{"type":"assistant","message":{"content":[]},"error":"rate_limit"}', '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"You’ve hit your weekly limit"}']
const ANSWER = [SESSION, '{"type":"assistant","message":{"content":[{"type":"text","text":"Done on the next AI."}]}}', '{"type":"result","subtype":"success","result":"Done on the next AI."}']
const sh = (lines: string[], exit = 0, sleep = 0): ReturnType<EngineResolver> => ({ cmd: '/bin/sh', args: ['-c', `${sleep > 0 ? `sleep ${sleep}; ` : ''}${lines.map(line => `echo '${line}'`).join('; ')}; exit ${exit}`], env: {} })

let configDir: string
let scratch: string
const cleanup: Array<() => Promise<unknown>> = []

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-limit-continue-'))
  process.env.SKD_CONFIG_DIR = configDir
  scratch = await mkdtemp(join(homedir(), 'skd-limit-continue-'))
  await mkdir(join(scratch, 'home'), { recursive: true })
  await writeConfig({ chatHome: join(scratch, 'home') })
})

afterEach(async () => {
  for (const kill of cleanup.splice(0)) await kill()
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(scratch, { recursive: true, force: true })
})

const bot = (engines: string[], overrides: Partial<Bot> = {}): Bot => ({
  id: 'switcher', name: 'Mochi', description: '', kind: 'general', ownerId: 'o', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: engines[0]!, engines, model: null,
  allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})

type Behaviour = (params: EngineResolverParams) => ReturnType<EngineResolver>
type Harness = { manager: JobManager; flusher: ReturnType<typeof createChatFlusher>; queue: ReturnType<typeof createChatQueue>; calls: EngineResolverParams[]; armed: string[]; work: Promise<unknown>[]; resolver: EngineResolver }

async function harness(engines: string[], behaviour: Record<string, Behaviour>, options: { auto?: boolean } = {}): Promise<Harness> {
  await createBotStore().save(bot(engines))
  const calls: EngineResolverParams[] = []
  const armed: string[] = []
  const work: Promise<unknown>[] = []
  const resolver: EngineResolver = (params) => {
    calls.push(params)
    return (behaviour[params.claudeAccount === undefined ? params.engine : `claude:${params.claudeAccount}`] ?? (() => sh(ANSWER)))(params)
  }
  const queue = createChatQueue(join(configDir, 'chat-queue.json'))
  const holder: { flusher?: ReturnType<typeof createChatFlusher> } = {}
  const manager = createJobManager({
    onJobSettled: (record) => {
      if (options.auto === false || record.purpose !== 'chat') return
      work.push(record.limit === undefined ? holder.flusher!.kick(record.threadRoot) : holder.flusher!.continueAfterLimit(record))
    },
  })
  const flusher = createChatFlusher(manager, resolver, { queue, bootAt: 0, schedule: () => {}, logReader: async () => id => readLogFile(manager.logPath(id)), armAsk: id => armed.push(id) })
  holder.flusher = flusher
  cleanup.push(async () => { for (const job of manager.listJobs()) if (job.status === 'running') await manager.killJob(job.id).catch(() => {}) })
  return { manager, flusher, queue, calls, armed, work, resolver }
}

async function idle({ manager, work }: Harness): Promise<void> {
  const deadline = Date.now() + 10000
  for (;;) {
    await Promise.all(work.splice(0))
    if (manager.listJobs().every(job => job.status !== 'running') && work.length === 0) return
    if (Date.now() > deadline) throw new Error('jobs did not settle')
    await Bun.sleep(20)
  }
}

async function start(h: Harness, extra: Partial<CreateJobParams> = {}): Promise<JobRecord> {
  const created = await h.manager.createJob({ purpose: 'chat', bot: 'switcher', engine: 'claude', cwd: join(scratch, 'home'), prompt: 'Summarise the report', label: 'Report', ...extra }, h.resolver)
  if (!created.ok) throw new Error(created.error)
  return created.job
}

const turnsOf = (h: Harness, rootId: string): JobRecord[] => h.manager.listJobs().filter(job => job.threadRoot === rootId).sort((left, right) => left.startedAt - right.startedAt)
const limitedAs = (...accounts: string[]): Record<string, Behaviour> => Object.fromEntries(accounts.map(name => [name, () => sh(LIMITED, 1)]))

describe('a bot chat turn that hits Claude’s usage limit', () => {
  test('carries on by itself on the next AI with the same message, even when it was the first turn with no session', async () => {
    const h = await harness(['claude', 'claude:palm', 'glm'], limitedAs('claude'))
    const root = await start(h)
    await idle(h)
    const turns = turnsOf(h, root.id)
    expect(turns.map(turn => [turn.ranOn, turn.status])).toEqual([['claude', 'failed'], ['claude:palm', 'done']])
    expect(turns[0]!.limit).toEqual({})
    expect(turns[1]).toMatchObject({ cutOff: root.id, prevTurnId: root.id, parentJobId: root.id, prompt: 'Summarise the report', purpose: 'chat', threadRoot: root.id })
    expect(h.calls.map(call => call.resumeSessionId ?? null)).toEqual([null, null])
  })

  test('a second limit on the continuation moves on to the third AI, and the AIs already tried are not asked again', async () => {
    const h = await harness(['claude', 'claude:palm', 'glm'], limitedAs('claude', 'claude:palm'))
    const root = await start(h)
    await idle(h)
    const turns = turnsOf(h, root.id)
    expect(turns.map(turn => [turn.ranOn, turn.status, turn.cutOff])).toEqual([['claude', 'failed', undefined], ['claude:palm', 'failed', root.id], ['glm', 'done', turns[1]!.id]])
  })

  test('with every AI on the list tried, no new turn starts and the limit stays as the result', async () => {
    const h = await harness(['claude', 'claude:palm'], limitedAs('claude', 'claude:palm'))
    const root = await start(h)
    await idle(h)
    expect(turnsOf(h, root.id).map(turn => [turn.ranOn, turn.status])).toEqual([['claude', 'failed'], ['claude:palm', 'failed']])
  })

  test('a bot with one AI never switches', async () => {
    const h = await harness(['claude'], limitedAs('claude'))
    const root = await start(h)
    await idle(h)
    expect(turnsOf(h, root.id)).toHaveLength(1)
  })

  test('a reply on a chat that already has an answer continues from its session', async () => {
    const h = await harness(['claude', 'claude:palm'], { claude: (params) => params.resumeSessionId === undefined ? sh(ANSWER) : sh(LIMITED, 1) })
    const root = await start(h)
    await idle(h)
    const reply = await h.manager.createJob({ purpose: 'chat', engine: 'claude', cwd: root.cwd, prompt: 'And the appendix?', label: root.label, parentJobId: root.id, threadRoot: root.id, prevTurnId: root.id, resumeSessionId: 'sess-1' }, h.resolver)
    expect(reply.ok).toBe(true)
    await idle(h)
    const turns = turnsOf(h, root.id)
    expect(turns.map(turn => [turn.prompt, turn.ranOn, turn.status])).toEqual([['Summarise the report', 'claude', 'done'], ['And the appendix?', 'claude', 'failed'], ['And the appendix?', 'claude:palm', 'done']])
    expect(turns[2]).toMatchObject({ cutOff: turns[1]!.id, prevTurnId: turns[1]!.id })
  })

  test.each([
    ['stopped', { stoppedAt: 5 }],
    ['ended as an ask that ran out of time', { askEnded: 'limit' }],
  ])('does not carry on when it was %s', async (_name, patch) => {
    const h = await harness(['claude', 'claude:palm'], limitedAs('claude'), { auto: false })
    const root = await start(h)
    await idle(h)
    await h.manager.updateJob(root.id, patch as Parameters<JobManager['updateJob']>[1])
    await h.flusher.continueAfterLimit(h.manager.getJob(root.id)!)
    expect(turnsOf(h, root.id)).toHaveLength(1)
  })

  test('does not carry on in a group chat', async () => {
    const h = await harness(['claude', 'claude:palm'], limitedAs('claude'), { auto: false })
    const root = await start(h)
    await idle(h)
    ;(h.manager.getJob(root.id) as { group?: string }).group = 'group-1'
    await h.flusher.continueAfterLimit(h.manager.getJob(root.id)!)
    expect(turnsOf(h, root.id)).toHaveLength(1)
  })

  test('does not carry on when a newer turn already follows it', async () => {
    const h = await harness(['claude', 'claude:palm'], limitedAs('claude'), { auto: false })
    const root = await start(h)
    await idle(h)
    const later = await h.manager.createJob({ purpose: 'chat', engine: 'claude', cwd: root.cwd, prompt: 'Try again', label: root.label, parentJobId: root.id, threadRoot: root.id, prevTurnId: root.id, ai: 'claude:palm' }, h.resolver)
    expect(later).toMatchObject({ ok: true })
    await idle(h)
    await h.flusher.continueAfterLimit(h.manager.getJob(root.id)!)
    expect(turnsOf(h, root.id)).toHaveLength(2)
  })

  test('a message queued meanwhile goes out as its own turn after the continuation', async () => {
    const h = await harness(['claude', 'claude:palm'], { claude: () => sh(LIMITED, 1, 0.3) })
    const root = await start(h)
    await h.queue.add(root.id, 'Also check the totals')
    await idle(h)
    const turns = turnsOf(h, root.id)
    expect(turns.map(turn => [turn.prompt, turn.ranOn, turn.status])).toEqual([['Summarise the report', 'claude', 'failed'], ['Summarise the report', 'claude:palm', 'done'], ['Also check the totals', 'claude:palm', 'done']])
    expect(turns[2]).toMatchObject({ prevTurnId: turns[1]!.id })
    expect(turns[2]!.cutOff).toBeUndefined()
    expect(h.queue.list(root.id)).toEqual([])
  })
})

describe('a bot-ask turn that hits Claude’s usage limit', () => {
  const asked = async (h: Harness): Promise<JobRecord> => {
    const chat = await start(h, { bot: 'switcher', prompt: 'Grill my pitch', label: 'Pitch' })
    await idle(h)
    return start(h, { prompt: 'Is the pitch sound?', label: 'Asked Mochi', askChat: chat.id, askerName: 'Grill', askDeadline: Date.now() + 60_000, askedBy: 'switcher' })
  }

  test('carries on by itself on the next AI inside the ask thread, with the ask’s own deadline', async () => {
    const h = await harness(['claude', 'claude:palm', 'glm'], { claude: (params) => params.prompt.includes('Is the pitch sound?') ? sh(LIMITED, 1) : sh(ANSWER) })
    const ask = await asked(h)
    await idle(h)
    const turns = turnsOf(h, ask.id)
    expect(turns.map(turn => [turn.ranOn, turn.status])).toEqual([['claude', 'failed'], ['claude:palm', 'done']])
    expect(turns[1]).toMatchObject({ askChat: ask.askChat, askDeadline: ask.askDeadline, cutOff: ask.id, prompt: 'Is the pitch sound?' })
    expect(h.armed).toEqual([turns[1]!.id])
  })

  test('the asking bot polling the original ask turn reads the continuation, running and then its answer', async () => {
    const h = await harness(['claude', 'claude:palm'], { claude: (params) => params.prompt.includes('Is the pitch sound?') ? sh(LIMITED, 1) : sh(ANSWER), 'claude:palm': () => sh(ANSWER, 0, 0.4) })
    const ask = await asked(h)
    const asks = createBotAsks({ dir: configDir, manager: h.manager, resolver: h.resolver, knownDirectories: () => [], ownerRole: async () => 'admin', readLog: id => readRedactedLog(h.manager.logPath(id), { ended: h.manager.getJob(id)?.status !== 'running' }) })
    for (const deadline = Date.now() + 5000; (await asks.askStatus(ask.id))?.status !== 'running'; ) {
      if (Date.now() > deadline) throw new Error('the continuation never started')
      await Bun.sleep(10)
    }
    await idle(h)
    expect(await asks.askStatus(ask.id)).toMatchObject({ status: 'done', answer: 'Done on the next AI.', error: '' })
  })

  const limitedAsk = async (engines: string[]) => {
    const h = await harness(engines, { claude: (params) => params.prompt.includes('Is the pitch sound?') ? sh(LIMITED, 1) : sh(ANSWER) }, { auto: false })
    const ask = await asked(h)
    await idle(h)
    const statusAfter = async (elapsedMs: number) => (await createBotAsks({ dir: configDir, manager: h.manager, resolver: h.resolver, knownDirectories: () => [], ownerRole: async () => 'admin', now: () => Date.now() + elapsedMs, readLog: id => readRedactedLog(h.manager.logPath(id), { ended: h.manager.getJob(id)?.status !== 'running' }) }).askStatus(ask.id))?.status
    return statusAfter
  }

  test('between the limit and the continuation starting, the asking bot still reads running, so it does not give up', async () => {
    const statusAfter = await limitedAsk(['claude', 'claude:palm'])
    expect(await statusAfter(0)).toBe('running')
    expect(await statusAfter(31_000)).toBe('failed')
  })

  test('with no other AI to switch to, the asking bot reads failed at once', async () => {
    expect(await (await limitedAsk(['claude']))(0)).toBe('failed')
  })
})

describe('a new turn after a limit', () => {
  const RESET = Math.floor(Date.now() / 1000) + 3600
  const rejected = `{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":${RESET},"rateLimitType":"seven_day","overageStatus":"rejected"}}`
  const reply = (h: Harness, root: JobRecord, extra: Partial<CreateJobParams> = {}) => h.manager.createJob({ purpose: 'chat', engine: 'claude', cwd: root.cwd, prompt: 'Next question', label: root.label, parentJobId: root.id, threadRoot: root.id, prevTurnId: root.id, ...extra }, h.resolver)

  test('skips the AI still at its limit unless a person picks it by name', async () => {
    const h = await harness(['claude', 'claude:palm'], { claude: () => sh([rejected, ...LIMITED], 1) }, { auto: false })
    const root = await start(h)
    await idle(h)
    expect(h.manager.getJob(root.id)!.limit).toEqual({ resetsAt: RESET * 1000 })
    const plain = await reply(h, root)
    const named = await reply(h, root, { ai: 'claude' })
    expect([plain, named].map(created => created.ok ? created.job.ranOn : created)).toEqual(['claude:palm', 'claude'])
  })
})
