import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { askableBots, askingByChat, createBotAsks, type AskDeps } from '../server/bot-asks'
import { SHIKIDAN_BOT, createBotStore, readBotRecents, type Bot } from '../server/bots'
import { MENTION_ASK } from '../server/chat-profile'
import { createJobManager, type JobManager, type JobRecord, type OwnerRole } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { logEvent } from '../server/log-events'
import { readRedactedLog } from '../server/log-redaction'
import { writeConfig } from '../server/secrets'
import { decideTool } from '../server/tool-guard'
import { effectiveTools, readPolicy, setAccess, setReadProjects } from '../server/tool-policy'
import { seedProject } from './support/projects'
import { createClaudeAccounts } from '../server/claude-accounts'

const SESSION_LINE = '{"type":"system","subtype":"init","session_id":"sess-1"}'
const ANSWER_LINES = [SESSION_LINE, '{"type":"assistant","message":{"content":[{"type":"text","text":"Mostly yes."}]}}', '{"type":"result","subtype":"success","result":"Mostly yes."}']
const PERMISSION_LINE = JSON.stringify({ type: logEvent('permission_request'), requestId: 'req_1', toolName: 'WebSearch', title: 'Super Dev wants to search the web', input: { query: 'x' } })

let configDir: string
let scratch: string
let chatHomePath: string
let p1: string
let p2: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-bot-asks-config-'))
  process.env.SKD_CONFIG_DIR = configDir
  scratch = await realpath(await mkdtemp(join(homedir(), 'skd-bot-asks-')))
  chatHomePath = join(scratch, 'home')
  p1 = join(scratch, 'work', 'api')
  p2 = join(scratch, 'work', 'web')
  for (const folder of [chatHomePath, p1, p2]) await mkdir(folder, { recursive: true })
  await writeConfig({ chatHome: chatHomePath })
  await seedProject(configDir, { id: 'proj-api', name: 'api', repos: [p1] })
  await seedProject(configDir, { id: 'proj-web', name: 'web', repos: [p2] })
  const store = createBotStore()
  for (const bot of fixtures()) await store.save(bot)
})

afterEach(async () => {
  for (const kill of cleanup.splice(0)) await kill()
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(scratch, { recursive: true, force: true })
})

const cleanup: Array<() => Promise<unknown>> = []

function botFixture(overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot {
  return {
    description: '', kind: 'general', ownerId: 'o', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: [], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  }
}

function fixtures(): Bot[] {
  return [
    botFixture({ id: 'biz-grill', name: 'Biz grill', kind: 'preset', roles: ['biz'], canAsk: ['super-dev', 'moni', 'shikidan', 'legal-check', 'mo-mine'] }),
    botFixture({ id: 'super-dev', name: 'Super Dev', description: 'Answers technical questions', tools: { read: true, edit: false, web: false }, projects: ['proj-api', 'proj-web'], roles: ['biz'] }),
    botFixture({ id: 'market-research', name: 'Market research' }),
    botFixture({ id: 'legal-check', name: 'Legal check', botsCanAsk: false, roles: ['biz'] }),
    botFixture({ id: 'moni', name: 'moni bot', kind: 'preset', botsCanAsk: true }),
    botFixture({ id: 'quiet', name: 'Quiet', kind: 'preset', botsCanAsk: false }),
    botFixture({ id: 'mo-mine', name: 'Mo mine', kind: 'personal', presetId: 'moni' }),
  ]
}

const answering = (calls: EngineResolverParams[] = []): EngineResolver => (params) => {
  calls.push(params)
  return { cmd: '/bin/sh', args: ['-c', ANSWER_LINES.map(line => `echo '${line}'`).join('; ')], env: {} }
}
const slow = (calls: EngineResolverParams[] = []): EngineResolver => (params) => {
  calls.push(params)
  return { cmd: '/bin/sh', args: ['-c', `echo '${SESSION_LINE}'; sleep 5`], env: {} }
}
const askingPermission = (calls: EngineResolverParams[] = []): EngineResolver => (params) => {
  calls.push(params)
  return { cmd: '/bin/sh', args: ['-c', `echo '${SESSION_LINE}'; echo '${PERMISSION_LINE}'; sleep 5`], env: {} }
}

type Setup = { manager: JobManager; asks: ReturnType<typeof createBotAsks>; deps: AskDeps }

function setup(resolver: EngineResolver, extra: Partial<AskDeps> = {}, ownerRole: OwnerRole = async () => 'admin'): Setup {
  const manager = createJobManager({ ownerRole })
  cleanup.push(async () => { for (const job of manager.listJobs()) if (job.status === 'running') await manager.killJob(job.id).catch(() => {}) })
  const deps: AskDeps = { dir: configDir, manager, resolver, knownDirectories: () => [], ownerRole, readLog: (id) => readRedactedLog(manager.logPath(id), { ended: manager.getJob(id)?.status !== 'running' }), ...extra }
  return { manager, asks: createBotAsks(deps), deps }
}

async function chatRoot(manager: JobManager, extra: Record<string, unknown> = {}): Promise<JobRecord> {
  const created = await manager.createJob({ purpose: 'chat', bot: 'biz-grill', engine: 'claude', cwd: chatHomePath, prompt: 'Grill my pitch', label: 'Q3 pitch', ...extra }, slow())
  if (!created.ok) throw new Error(created.error)
  return created.job
}

async function settled(manager: JobManager, id: string, timeoutMs = 8000): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const job = manager.getJob(id)
    if (job !== undefined && job.status !== 'running') return job
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle`)
    await Bun.sleep(20)
  }
}

const memberRole: OwnerRole = async (owner) => owner === 'u-2' ? 'biz' : 'admin'
const askRoots = (manager: JobManager, chatId: string) => manager.listJobs().filter(job => job.askChat === chatId && job.threadRoot === job.id)

describe('allowed and refused', () => {
  test('a Talk only bot may ask a bot in its Can ask list', async () => {
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls))
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'Can it import 40k rows?' })
    if (!result.ok) throw new Error(result.error)
    expect(manager.getJob(result.thread)).toMatchObject({ bot: 'super-dev', askedBy: 'biz-grill', askChat: root.id, label: 'Asked Super Dev', cwd: join(scratch, 'work') })
    expect(manager.getJob(result.turn)).toMatchObject({ askTurn: root.id })
    expect(calls[0]!.permissionMode).toBe('ask')
    expect(calls[0]!.neverAlways).toBe(true)
  })

  test('asking a bot outside Can ask is refused', async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'market-research', question: 'q' }))
      .toEqual({ ok: false, status: 403, error: "Market research isn't in Biz grill's Can ask list. Only a person can add it, in Biz grill's settings." })
    expect(askRoots(manager, root.id)).toHaveLength(0)
  })

  test('a preset with Bots on can be asked', async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'moni', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(manager.getJob(result.thread)?.bot).toBe('moni')
  })

  test("a preset takes questions unless its Bots box is off", async () => {
    await createBotStore().save(botFixture({ id: 'fresh', name: 'Fresh', kind: 'preset' }))
    await createBotStore().save(botFixture({ ...fixtures()[0]!, canAsk: ['quiet', 'fresh'] }))
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'quiet', question: 'q' })).toEqual({ ok: false, status: 403, error: "Quiet doesn't take questions from other bots." })
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'fresh', question: 'q' })).toMatchObject({ ok: true })
  })

  test("a general bot with Bots off can't be asked", async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'legal-check', question: 'q' })).toEqual({ ok: false, status: 403, error: "Legal check doesn't take questions from other bots." })
  })

  test("a personal bot can't be asked", async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'mo-mine', question: 'q' })).toEqual({ ok: false, status: 403, error: "There's no bot called mo-mine." })
  })

  test("a Codex bot that isn't Full access can't be asked, because Codex can't limit its tools", async () => {
    const store = createBotStore()
    await store.save(botFixture({ id: 'codex-reader', name: 'Codex reader', engine: 'codex', tools: { read: true, edit: false, web: false }, roles: ['biz'] }))
    await store.save(botFixture({ ...fixtures()[0]!, canAsk: ['codex-reader'] }))
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'codex-reader', question: 'q' }))
      .toEqual({ ok: false, status: 403, error: "Codex reader runs on Codex, which can't limit its tools, so other bots can't ask it." })
    expect(askRoots(manager, root.id)).toHaveLength(0)
  })

  test("a Full access Codex bot can be asked from an admin's chat only", async () => {
    const store = createBotStore()
    await store.save(botFixture({ id: 'codex-ops', name: 'Codex ops', engine: 'codex', tools: { read: true, edit: true, web: true } }))
    await store.save(botFixture({ ...fixtures()[0]!, canAsk: ['codex-ops'] }))
    const { manager, asks } = setup(answering(), {}, memberRole)
    const adminChat = await chatRoot(manager)
    const asked = await asks.startAsk({ chatId: adminChat.id, askTurn: adminChat.id, targetId: 'codex-ops', question: 'q' })
    if (!asked.ok) throw new Error(asked.error)
    const memberChat = await chatRoot(manager, { owner: 'u-2' })
    expect(await asks.startAsk({ chatId: memberChat.id, askTurn: memberChat.id, targetId: 'codex-ops', question: 'q' }))
      .toEqual({ ok: false, status: 403, error: "Codex ops runs on Codex, which can't limit its tools, so other bots can't ask it." })
    const asker = { ...(await store.get('biz-grill'))!, preset: null }
    expect((await askableBots(configDir, asker, 'admin')).map(bot => bot.id)).toEqual(['codex-ops'])
    expect(await askableBots(configDir, asker, 'biz')).toEqual([])
  })

  test('an unknown bot is refused', async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'nope', question: 'q' })).toEqual({ ok: false, status: 403, error: "There's no bot called nope." })
  })
})

describe('where asks can start', () => {
  test("an ask can't start from a bot-to-bot thread or a test chat", async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    const first = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!first.ok) throw new Error(first.error)
    await settled(manager, first.turn)
    expect(await asks.startAsk({ chatId: first.thread, askTurn: null, targetId: 'moni', question: 'q' })).toEqual({ ok: false, status: 404, error: 'chat not found' })
    const testChat = await chatRoot(manager, { ephemeral: true })
    expect(await asks.startAsk({ chatId: testChat.id, askTurn: null, targetId: 'super-dev', question: 'q' })).toEqual({ ok: false, status: 404, error: 'chat not found' })
    expect(manager.listJobs().filter(job => job.askChat === first.thread || job.askChat === testChat.id)).toHaveLength(0)
  })

  test("asking a bot doesn't put it in the owner's recent bots", async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    await settled(manager, result.turn)
    expect((await readBotRecents('admin')).recent).toEqual(['biz-grill'])
  })
})

describe('owner and role', () => {
  test("a member's ask runs with the member's role", async () => {
    await setAccess('biz', 'read', 'allowed')
    await setAccess('biz', 'web', 'ask')
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls), {}, memberRole)
    const root = await chatRoot(manager, { owner: 'u-2' })
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(manager.getJob(result.thread)).toMatchObject({ owner: 'u-2', chatRole: 'biz' })
    expect(manager.getJob(result.turn)).toMatchObject({ owner: 'u-2', chatRole: 'biz' })
    const superDev = fixtures()[1]!
    expect(calls[0]!.toolGuard!.tools).toEqual(effectiveTools({ ...superDev, preset: null }, 'biz', await readPolicy()))
    expect(calls[0]!.toolGuard!.tools.edit).toBe('off')
  })

  test('an asked bot that reads files is told its projects, and its guard opens only their repos', async () => {
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls))
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(calls[0]!.coreRules).toContain('## Projects')
    expect(calls[0]!.coreRules).toContain(`- api\n  - api: ${p1}`)
    expect(calls[0]!.coreRules).toContain(`- web\n  - web: ${p2}`)
    expect(calls[0]!.toolGuard!.projects).toEqual([p1, p2])
    expect(await decideTool(calls[0]!.toolGuard!, 'Read', { file_path: join(p1, 'README.md') })).toEqual({ decision: 'allow' })
    expect((await decideTool(calls[0]!.toolGuard!, 'Read', { file_path: join(configDir, 'secrets.json') })).decision).toBe('deny')
  })

  test("a member's ask names only the projects the member's role may read, and opens only their repos", async () => {
    await setAccess('biz', 'read', 'allowed')
    await setReadProjects('biz', ['proj-api'])
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls), {}, memberRole)
    const root = await chatRoot(manager, { owner: 'u-2' })
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(calls[0]!.coreRules).toContain(`  - api: ${p1}`)
    expect(calls[0]!.coreRules).not.toContain(p2)
    expect(calls[0]!.toolGuard!.projects).toEqual([p1])
    expect((await decideTool(calls[0]!.toolGuard!, 'Read', { file_path: join(p2, 'README.md') })).decision).toBe('deny')
    expect(await decideTool(calls[0]!.toolGuard!, 'Read', { file_path: join(p1, 'README.md') })).toEqual({ decision: 'allow' })
  })

  test("an Asks first tool inside a member's ask waits for the person's OK", async () => {
    await setAccess('biz', 'web', 'ask')
    await createBotStore().save(botFixture({ ...fixtures()[1]!, tools: { read: true, edit: false, web: true } }))
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls), {}, memberRole)
    const root = await chatRoot(manager, { owner: 'u-2' })
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(await decideTool(calls[0]!.toolGuard!, 'WebSearch', { query: 'x' })).toEqual({ decision: 'ask' })
  })

  test("a member's chat is refused a bot not shared with the member's role", async () => {
    await createBotStore().save(botFixture({ ...fixtures()[1]!, roles: ['po'] }))
    const { manager, asks } = setup(answering(), {}, memberRole)
    const root = await chatRoot(manager, { owner: 'u-2' })
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })).toEqual({ ok: false, status: 403, error: 'Super Dev is no longer shared with Biz.' })
  })
})

describe('Shiki', () => {
  test('Shiki may ask every bot that takes questions from bots', async () => {
    const shiki = { ...SHIKIDAN_BOT, preset: null }
    const ids = (await askableBots(configDir, shiki, 'admin')).map(bot => bot.id)
    const storeOrder = (await createBotStore().list()).map(bot => bot.id)
    expect(ids).toEqual(storeOrder.filter(id => ['market-research', 'moni', 'super-dev', 'biz-grill'].includes(id)))
    for (const id of ['legal-check', 'quiet', 'mo-mine', 'shikidan']) expect(ids).not.toContain(id)
  })

  test('a Shiki chat is told to use ask_bot only while some bot can be asked', async () => {
    const launchedWith = async (): Promise<string> => {
      const calls: EngineResolverParams[] = []
      const created = await setup(answering()).manager.createJob({ purpose: 'chat', bot: 'shikidan', engine: 'claude', cwd: chatHomePath, prompt: 'message moni bot', label: 'reach moni' }, slow(calls))
      if (!created.ok) throw new Error(created.error)
      return calls[0]!.coreRules ?? ''
    }
    const some = await launchedWith()
    expect(some).toContain('ask it with the ask_bot tool')
    expect(some).toContain(MENTION_ASK)
    for (const id of ['market-research', 'moni', 'super-dev', 'biz-grill']) await createBotStore().remove(id)
    const nobody = await launchedWith()
    expect(nobody).toContain('No bots can be asked from this chat.')
    expect(nobody).not.toContain('ask it with the ask_bot tool')
    expect(nobody).not.toContain(MENTION_ASK)
  })

  test('Shiki can be asked and starts in Chat home, following the Claude settings like the asking chat', async () => {
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls))
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'shikidan', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(manager.getJob(result.thread)?.cwd).toBe(chatHomePath)
    expect(calls[0]?.permissionMode).toBeUndefined()
  })

  test('an asked bot with full tools never asks when an admin chat owner chose never-ask', async () => {
    await writeConfig({ chatCommandPrompts: 'never-ask' })
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls))
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'shikidan', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(calls[0]?.permissionMode).toBe('bypass')
  })

  test('an asked bot with limited tools still asks under never-ask', async () => {
    await writeConfig({ chatCommandPrompts: 'never-ask' })
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls))
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(calls[0]?.permissionMode).toBe('ask')
  })
})

describe('threads and limits', () => {
  test('asking the same bot again from the same chat continues its thread', async () => {
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls))
    const root = await chatRoot(manager)
    const first = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q1' })
    if (!first.ok) throw new Error(first.error)
    await settled(manager, first.turn)
    const second = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q2' })
    if (!second.ok) throw new Error(second.error)
    expect(second.thread).toBe(first.thread)
    expect(calls[1]!.resumeSessionId).toBe('sess-1')
  })

  test('another chat gets its own thread', async () => {
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls))
    const [one, two] = [await chatRoot(manager), await chatRoot(manager)]
    const first = await asks.startAsk({ chatId: one.id, askTurn: one.id, targetId: 'super-dev', question: 'q1' })
    if (!first.ok) throw new Error(first.error)
    await settled(manager, first.turn)
    const second = await asks.startAsk({ chatId: two.id, askTurn: two.id, targetId: 'super-dev', question: 'q2' })
    if (!second.ok) throw new Error(second.error)
    expect(second.thread).not.toBe(first.thread)
    expect(calls[1]!.resumeSessionId).toBeUndefined()
  })

  test('a bot on a Claude account answers on it and keeps its thread, even after moving to another account', async () => {
    await createClaudeAccounts().add('palm', 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789')
    await createClaudeAccounts().add('mac', 'sk-ant-oat01-zyxwvutsrqponmlkjihgfedcba9876543210')
    await createBotStore().save(botFixture({ ...fixtures()[1]!, engine: 'claude:palm' }))
    const calls: EngineResolverParams[] = []
    const { manager, asks } = setup(answering(calls))
    const root = await chatRoot(manager)
    const first = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q1' })
    if (!first.ok) throw new Error(first.error)
    await settled(manager, first.turn)
    expect(calls[0]).toMatchObject({ engine: 'claude', claudeAccount: 'palm' })
    await createBotStore().save(botFixture({ ...fixtures()[1]!, engine: 'claude:mac' }))
    const second = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q2' })
    if (!second.ok) throw new Error(second.error)
    expect(second.thread).toBe(first.thread)
    expect(calls[1]).toMatchObject({ engine: 'claude', claudeAccount: 'mac', resumeSessionId: 'sess-1' })
  })

  test('a bot whose engine changed gets a new thread', async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    const first = await asks.startAsk({ chatId: root.id, askTurn: null, targetId: 'super-dev', question: 'q1' })
    if (!first.ok) throw new Error(first.error)
    await settled(manager, first.turn)
    await createBotStore().save(botFixture({ ...fixtures()[1]!, engine: 'glm' }))
    const second = await asks.startAsk({ chatId: root.id, askTurn: null, targetId: 'super-dev', question: 'q2' })
    if (!second.ok) throw new Error(second.error)
    expect(second.thread).not.toBe(first.thread)
  })

  test('a second question while the first is running waits', async () => {
    const { manager, asks } = setup(slow())
    const root = await chatRoot(manager)
    expect((await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q1' })).ok).toBe(true)
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q2' })).toEqual({ ok: false, status: 409, error: "Wait for Super Dev's answer first." })
  })

  test('two asks sent at once to the same bot make one thread', async () => {
    const { manager, asks } = setup(slow())
    const root = await chatRoot(manager)
    const results = await Promise.all([
      asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q1' }),
      asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q2' }),
    ])
    expect(results.filter(result => result.ok)).toHaveLength(1)
    expect(results.find(result => !result.ok)).toEqual({ ok: false, status: 409, error: "Wait for Super Dev's answer first." })
    expect(askRoots(manager, root.id)).toHaveLength(1)
  })

  test('the questions-per-answer limit is enforced', async () => {
    const limited = (generalAsks: number) => createBotStore().save(botFixture({ ...fixtures()[0]!, limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks } }))
    const { manager, asks } = setup(slow())
    await limited(1)
    const one = await chatRoot(manager)
    expect((await asks.startAsk({ chatId: one.id, askTurn: one.id, targetId: 'super-dev', question: 'q' })).ok).toBe(true)
    expect(await asks.startAsk({ chatId: one.id, askTurn: one.id, targetId: 'moni', question: 'q' })).toEqual({ ok: false, status: 429, error: 'Biz grill already asked 1 question in this answer, its limit.' })
    await limited(2)
    const two = await chatRoot(manager)
    expect((await asks.startAsk({ chatId: two.id, askTurn: two.id, targetId: 'super-dev', question: 'q' })).ok).toBe(true)
    expect((await asks.startAsk({ chatId: two.id, askTurn: two.id, targetId: 'moni', question: 'q' })).ok).toBe(true)
    expect(await asks.startAsk({ chatId: two.id, askTurn: two.id, targetId: 'shikidan', question: 'q' })).toEqual({ ok: false, status: 429, error: 'Biz grill already asked 2 questions in this answer, its limit.' })
    await limited(0)
    const none = await chatRoot(manager)
    expect(await asks.startAsk({ chatId: none.id, askTurn: none.id, targetId: 'super-dev', question: 'q' })).toEqual({ ok: false, status: 429, error: "Biz grill can't ask other bots: its limit is 0." })
  })
})

describe('status and stopping', () => {
  test('askStatus gives the answer once the turn is done', async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    await settled(manager, result.turn)
    expect(await asks.askStatus(result.turn)).toEqual({ status: 'done', name: 'Super Dev', answer: 'Mostly yes.', error: '', limit: false })
    expect(await asks.askStatus(root.id)).toBeNull()
  })

  test('askStatus answers with the text after the last tool call when there is no result', async () => {
    const text = (value: string) => `{"type":"assistant","message":{"content":[{"type":"text","text":"${value}"}]}}`
    const toolUse = '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/x"}}]}}'
    const lines = [SESSION_LINE, text('Part one.'), toolUse, text('Part two.'), text('Part three.')]
    const { manager, asks } = setup(() => ({ cmd: '/bin/sh', args: ['-c', lines.map(line => `echo '${line}'`).join('; ')], env: {} }))
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    await settled(manager, result.turn)
    expect((await asks.askStatus(result.turn))?.answer).toBe('Part two.\n\nPart three.')
  })

  test('a stopped ask says so', async () => {
    const { manager, asks } = setup(slow())
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    await manager.killJob(result.turn)
    await settled(manager, result.turn)
    expect(await asks.askStatus(result.turn)).toMatchObject({ status: 'stopped', limit: false })
  })

  test('an ask past its longest answer time is stopped', async () => {
    let clock = Date.now()
    const { manager, asks } = setup(slow(), { now: () => clock, schedule: (run, ms) => { clock += ms; run() } })
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    const ended = await settled(manager, result.turn)
    expect(ended.askEnded).toBe('limit')
    expect(await asks.askStatus(result.turn)).toMatchObject({ status: 'stopped', limit: true })
  })

  test("an ask waiting for the person's OK is not stopped by its answer time", async () => {
    const scheduled: number[] = []
    const holder: { manager?: JobManager } = {}
    const permissionShown = async () => {
      const manager = holder.manager!
      const turn = manager.listJobs().find(job => job.askChat !== undefined && job.status === 'running')!
      const deadline = Date.now() + 3000
      while (!(await readFile(manager.logPath(turn.id), 'utf8').catch(() => '')).includes('req_1')) {
        if (Date.now() > deadline) throw new Error('no permission line')
        await Bun.sleep(20)
      }
    }
    let clock = Date.now()
    const built = setup(askingPermission(), {
      now: () => clock,
      schedule: (run, ms) => {
        scheduled.push(ms)
        if (scheduled.length === 1) void permissionShown().then(() => { clock += ms + 1; run() })
      },
    })
    holder.manager = built.manager
    const root = await chatRoot(built.manager)
    const result = await built.asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    const deadline = Date.now() + 3000
    while (scheduled.length < 2) {
      if (Date.now() > deadline) throw new Error('no re-arm')
      await Bun.sleep(20)
    }
    expect(scheduled[1]).toBe(60_000)
    expect((await built.asks.askStatus(result.turn))?.status).toBe('running')
  })

  describe('time spent waiting for the OK', () => {
    const T0 = 1_800_000_000_000
    const permissionLine = (type: 'request' | 'resolved', at: number) => JSON.stringify(type === 'request'
      ? { type: logEvent('permission_request'), requestId: 'req_1', toolName: 'Bash', title: 'Super Dev wants to run a command', input: { command: 'ls' }, at }
      : { type: logEvent('permission_resolved'), requestId: 'req_1', decision: 'allow_once', at })
    const scripted = (lines: string[], tail: string): EngineResolver => () => ({ cmd: '/bin/sh', args: ['-c', `${lines.map(line => `echo '${line}'`).join('; ')}; ${tail}`], env: {} })
    const runAtDeadline = (marker: string, extraMs = 1) => {
      const scheduled: number[] = []
      const clock = { at: T0 }
      const holder: { manager?: JobManager } = {}
      const schedule = (run: () => void, ms: number) => {
        scheduled.push(ms)
        if (scheduled.length > 1) return
        void (async () => {
          const turn = holder.manager!.listJobs().find(job => job.askChat !== undefined)!
          while (!(await readFile(holder.manager!.logPath(turn.id), 'utf8').catch(() => '')).includes(marker)) await Bun.sleep(20)
          clock.at = turn.askDeadline! + extraMs
          run()
        })()
      }
      return { scheduled, clock, holder, schedule }
    }

    test('an OK given just before the old deadline lets the answer finish', async () => {
      const lines = [SESSION_LINE, permissionLine('request', T0 + 30_000), permissionLine('resolved', T0 + 290_000)]
      const run = runAtDeadline('permission_resolved')
      const built = setup(scripted(lines, `sleep 1; ${ANSWER_LINES.map(line => `echo '${line}'`).join('; ')}`), { now: () => run.clock.at, schedule: run.schedule })
      run.holder.manager = built.manager
      const root = await chatRoot(built.manager)
      const result = await built.asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
      if (!result.ok) throw new Error(result.error)
      const ended = await settled(built.manager, result.turn)
      expect(ended.askEnded).toBeUndefined()
      expect(run.scheduled[1]).toBe(260_000 - 1)
      expect(await built.asks.askStatus(result.turn)).toEqual({ status: 'done', name: 'Super Dev', answer: 'Mostly yes.', error: '', limit: false })
    })

    test('waiting counts for 30 minutes at most, even with the card still open', async () => {
      const run = runAtDeadline('permission_request', 30 * 60_000)
      const built = setup(scripted([SESSION_LINE, permissionLine('request', T0 + 30_000)], 'sleep 5'), { now: () => run.clock.at, schedule: run.schedule })
      run.holder.manager = built.manager
      const root = await chatRoot(built.manager)
      const result = await built.asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
      if (!result.ok) throw new Error(result.error)
      expect((await settled(built.manager, result.turn)).askEnded).toBe('limit')
    })

    test('a card opened just before the deadline is checked at most once a second', async () => {
      const deadline = T0 + 5 * 60_000
      const run = runAtDeadline('permission_request')
      const schedule = (task: () => void, ms: number) => {
        run.schedule(task, ms)
        if (run.scheduled.length === 1 || run.clock.at >= deadline + 5_000) return
        run.clock.at += ms
        setTimeout(task, 0)
      }
      const built = setup(scripted([SESSION_LINE, permissionLine('request', deadline - 5)], 'sleep 1'), { now: () => run.clock.at, schedule })
      run.holder.manager = built.manager
      const root = await chatRoot(built.manager)
      const result = await built.asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
      if (!result.ok) throw new Error(result.error)
      await settled(built.manager, result.turn)
      const rearms = run.scheduled.slice(1)
      expect(rearms.length).toBeGreaterThan(1)
      expect(Math.min(...rearms)).toBeGreaterThanOrEqual(1000)
    })
  })

  test('the answer time survives a restart', async () => {
    const before = setup(slow(), { schedule: () => {}, now: () => Date.now() - 10 * 60_000 })
    const root = await chatRoot(before.manager)
    const result = await before.asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    const after = createBotAsks({ ...before.deps, schedule: (run) => run(), now: Date.now })
    after.rearm()
    expect((await settled(before.manager, result.turn)).askEnded).toBe('limit')
  })

  test('stopping the asking turn stops its asks', async () => {
    const { manager, asks } = setup(slow())
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    await asks.stopAsksOf(root.id)
    expect((await settled(manager, result.turn)).stoppedAt).toBeNumber()
  })

  test("unsharing a bot mid-answer ends its answer with the design's message", async () => {
    const { manager, asks } = setup(slow(), {}, memberRole)
    const root = await chatRoot(manager, { owner: 'u-2' })
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    await createBotStore().save(botFixture({ ...fixtures()[1]!, roles: ['po'] }))
    await asks.endAsksTo('super-dev')
    await settled(manager, result.turn)
    expect(await asks.askStatus(result.turn)).toMatchObject({ status: 'failed', error: 'Super Dev is no longer shared with Biz.' })
  })

  test('asksOfChat lists each ask of a chat, oldest first', async () => {
    const { manager, asks } = setup(answering())
    const root = await chatRoot(manager)
    const first = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q1' })
    if (!first.ok) throw new Error(first.error)
    await settled(manager, first.turn)
    const second = await asks.startAsk({ chatId: root.id, askTurn: null, targetId: 'moni', question: 'q2' })
    if (!second.ok) throw new Error(second.error)
    await settled(manager, second.turn)
    expect(await asks.asksOfChat(root.id)).toMatchObject([
      { thread: first.thread, turn: first.turn, bot: 'super-dev', question: 'q1', askedIn: root.id, status: 'done', permissions: [] },
      { thread: second.thread, turn: second.turn, bot: 'moni', question: 'q2', askedIn: null, status: 'done', permissions: [] },
    ])
    expect((await asks.asksOfChat(root.id))[0]!.cwd).toBe(manager.getJob(first.turn)!.cwd)
  })

  test('askingByChat maps a chat to the bot it is asking while the answer runs', async () => {
    const { manager, asks } = setup(slow())
    const root = await chatRoot(manager)
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'super-dev', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(askingByChat(manager.listJobs()).get(root.id)).toBe('super-dev')
  })
})
