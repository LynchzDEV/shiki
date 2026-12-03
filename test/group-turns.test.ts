import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBotAsks } from '../server/bot-asks'
import { createBotStore, readBotRecents, type Bot } from '../server/bots'
import { chatRules } from '../server/chat-profile'
import { createGroupStore, type GroupStore } from '../server/groups'
import { GROUP_REMOVED, createJobManager, type CreateJobParams, type JobManager, type JobRecord, type OwnerRole } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { createClaudeAccounts } from '../server/claude-accounts'
import { readRedactedLog } from '../server/log-redaction'
import { writeConfig } from '../server/secrets'
import { setAccess, setReadProjects } from '../server/tool-policy'
import { seedProject } from './support/projects'

let configDir: string
let scratch: string
let chatHomePath: string
let groups: GroupStore
let groupId: string
const cleanup: Array<() => Promise<unknown>> = []
const tokenBefore = process.env.SKD_TOKEN

function botFixture(overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot {
  return {
    description: '', kind: 'general', ownerId: 'o', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: false, web: true }, projects: [], roles: ['biz', 'po', 'dev'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  }
}

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-group-turns-'))
  process.env.SKD_CONFIG_DIR = configDir
  scratch = await realpath(await mkdtemp(join(homedir(), 'skd-group-turns-')))
  chatHomePath = join(scratch, 'home')
  const repo = join(scratch, 'work', 'klangtech')
  for (const folder of [chatHomePath, repo]) await mkdir(folder, { recursive: true })
  await writeConfig({ chatHome: chatHomePath })
  await seedProject(configDir, { id: 'proj-k', name: 'KlangTech', repos: [repo] })
  await setAccess('biz', 'read', 'allowed')
  await setAccess('biz', 'web', 'allowed')
  await setReadProjects('biz', ['proj-k'])
  const store = createBotStore()
  await store.save(botFixture({ id: 'm', name: 'Market research', tools: { read: true, edit: true, web: true }, projects: ['proj-k'] }))
  await store.save(botFixture({ id: 'b', name: 'Biz grill bot', look: { kind: 'kitsune', palette: 'peach' }, canAsk: ['s'] }))
  await store.save(botFixture({ id: 's', name: 'Super Dev', look: { kind: 'hoshi', palette: 'lilac' } }))
  groups = createGroupStore(configDir)
  groupId = (await groups.create({ bots: ['m', 'b', 's'], people: ['u-5'] }, { userId: 'u-2', role: 'biz' }, ['Market research', 'Biz grill bot', 'Super Dev'])).id
})

afterEach(async () => {
  for (const kill of cleanup.splice(0)) await kill()
  if (tokenBefore === undefined) delete process.env.SKD_TOKEN
  else process.env.SKD_TOKEN = tokenBefore
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(scratch, { recursive: true, force: true })
})

const ROLES: Record<string, 'admin' | 'biz'> = { 'u-1': 'admin', 'u-2': 'biz', 'u-5': 'biz' }
const roles = (refuse: string | null = null): OwnerRole => async (owner) => owner === refuse ? { refused: "This chat's owner was removed." } : ROLES[owner ?? 'u-1'] ?? 'admin'

type Recorded = { calls: EngineResolverParams[]; envFile: string }
function recording(): EngineResolver & Recorded {
  const calls: EngineResolverParams[] = []
  const envFile = join(scratch, `env-${crypto.randomUUID()}`)
  const resolver = ((params: EngineResolverParams) => {
    calls.push(params)
    return { cmd: '/bin/sh', args: ['-c', 'env | grep ^SKD_ > "$0"; sleep 5', envFile], env: {} }
  }) as EngineResolver & Recorded
  return Object.assign(resolver, { calls, envFile })
}

function manager(ownerRole: OwnerRole = roles()): JobManager {
  const created = createJobManager({ home: homedir(), ownerRole, groups })
  cleanup.push(async () => { for (const job of created.listJobs()) if (job.status === 'running') await created.killJob(job.id).catch(() => {}) })
  return created
}

function groupRoot(fields: Partial<CreateJobParams> = {}): CreateJobParams {
  return {
    purpose: 'chat', group: groupId, bot: 'm', speaker: 'm', said: { by: 'u-2', text: 'hi' }, queueBots: ['b'], groupAsk: { by: 'u-2', text: 'hi', at: 1 },
    prompt: 'packet', engine: 'claude', cwd: chatHomePath, label: 'hi', owner: 'u-2', ...fields,
  }
}

async function started(jobs: JobManager, params: CreateJobParams, resolver: EngineResolver): Promise<JobRecord> {
  const created = await jobs.createJob(params, resolver)
  if (!created.ok) throw new Error(created.error)
  return created.job
}

async function envLines(file: string): Promise<string[]> {
  const deadline = Date.now() + 5000
  for (;;) {
    const text = await readFile(file, 'utf8').catch(() => null)
    if (text !== null && text.includes('SKD_JOB_ID=')) return text.split('\n').filter(line => line !== '')
    if (Date.now() > deadline) throw new Error('the turn wrote no env')
    await Bun.sleep(20)
  }
}

describe('group turns', () => {
  test('never-ask applies to unguarded admin group turns', async () => {
    await writeConfig({ chatCommandPrompts: 'never-ask' })
    const admins = await groups.create({ bots: ['m', 'b'] }, { userId: 'u-1', role: 'admin' }, ['Market research', 'Biz grill bot'])
    const jobs = manager()
    const resolver = recording()
    const root = await started(jobs, groupRoot({ group: admins.id, owner: 'u-1', said: { by: 'u-1', text: 'hi' } }), resolver)
    await started(jobs, {
      purpose: 'chat', threadRoot: root.id, speaker: 'm', said: { by: 'u-1', text: 'again' },
      prompt: 'packet', engine: 'claude', cwd: chatHomePath, label: 'hi',
    }, resolver)
    expect(resolver.calls.map(call => call.permissionMode)).toEqual(['bypass', 'bypass'])
  })

  test('never-ask leaves member-role group turns in ask mode', async () => {
    await writeConfig({ chatCommandPrompts: 'never-ask' })
    const jobs = manager()
    const resolver = recording()
    const root = await started(jobs, groupRoot(), resolver)
    await started(jobs, {
      purpose: 'chat', threadRoot: root.id, speaker: 'b', said: { by: 'u-5', text: 'again' },
      prompt: 'packet', engine: 'claude', cwd: chatHomePath, label: 'hi', permissionMode: 'bypass',
    }, resolver)
    expect(resolver.calls.map(call => call.permissionMode)).toEqual(['ask', 'ask'])
  })

  test('a group root records group, speaker and said', async () => {
    const root = await started(manager(), groupRoot(), recording())
    expect(root).toMatchObject({ group: groupId, speaker: 'm', said: { by: 'u-2', text: 'hi' }, bot: 'm', queueBots: ['b'], groupAsk: { by: 'u-2', text: 'hi', at: 1 } })
  })

  test('a thread turn resolves its speaker, not the root bot', async () => {
    const jobs = manager()
    const root = await started(jobs, groupRoot(), recording())
    const resolver = recording()
    await started(jobs, { purpose: 'chat', threadRoot: root.id, speaker: 's', prompt: 'packet', engine: 'claude', cwd: chatHomePath, label: 'hi' }, resolver)
    expect(resolver.calls[0]!.botName).toBe('Super Dev')
  })

  test('each speaker runs on its own Claude account', async () => {
    await createClaudeAccounts().add('palm', 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789')
    await createBotStore().save(botFixture({ id: 's', name: 'Super Dev', look: { kind: 'hoshi', palette: 'lilac' }, engine: 'claude:palm' }))
    const jobs = manager()
    const root = await started(jobs, groupRoot(), recording())
    const resolver = recording()
    const turn = await started(jobs, { purpose: 'chat', threadRoot: root.id, speaker: 's', prompt: 'packet', engine: 'claude:palm', cwd: chatHomePath, label: 'hi' }, resolver)
    expect(resolver.calls[0]).toMatchObject({ engine: 'claude', claudeAccount: 'palm', botName: 'Super Dev' })
    expect(turn.engine).toBe('claude')
  })

  test('a speaker outside the group is refused', async () => {
    expect(await manager().createJob(groupRoot({ speaker: 'zz' }), recording())).toEqual({ ok: false, status: 409, error: 'That bot isn’t in this group.' })
  })

  test('a removed group refuses its turns', async () => {
    const jobs = manager()
    const root = await started(jobs, groupRoot(), recording())
    await groups.remove(groupId)
    expect(await jobs.createJob({ purpose: 'chat', threadRoot: root.id, speaker: 'b', prompt: 'p', engine: 'claude', cwd: chatHomePath, label: 'hi' }, recording()))
      .toEqual({ ok: false, status: 409, error: 'This group was deleted.' })
  })

  test('group turns get no API token', async () => {
    process.env.SKD_TOKEN = 'skd-server-token-must-not-leak'
    const admins = (await groups.create({ bots: ['m', 'b'] }, { userId: 'u-1', role: 'admin' }, ['Market research', 'Biz grill bot'])).id
    const resolver = recording()
    const root = await started(manager(), groupRoot({ group: admins, owner: 'u-1', said: { by: 'u-1', text: 'hi' }, groupAsk: { by: 'u-1', text: 'hi', at: 1 } }), resolver)
    expect(resolver.calls[0]!.toolGuard).toBeUndefined()
    const lines = await envLines(resolver.envFile)
    expect(lines).toContain(`SKD_CHAT_ID=${root.id}`)
    expect(lines.filter(line => /^SKD_(TOKEN|URL|CONFIG_DIR)=/.test(line))).toEqual([])
  })

  test('group turns carry group rules, not chat rules', async () => {
    const resolver = recording()
    const root = await started(manager(), groupRoot(), resolver)
    const rules = resolver.calls[0]!.coreRules ?? ''
    expect(rules).toContain('You can’t start agents or workflows from a group chat.')
    expect(rules).toContain('You are Market research, a bot in Shikidan, in a group chat with other bots.')
    const firstChatLine = chatRules({ chatId: root.id, home: chatHomePath, project: null, repos: [], edit: false, memory: '' }).split('\n')[0]!
    expect(rules).not.toContain(firstChatLine)
  })

  test('a guarded group bot is told its projects', async () => {
    const resolver = recording()
    await started(manager(), groupRoot(), resolver)
    const rules = resolver.calls[0]!.coreRules ?? ''
    expect(rules).toContain('## Projects')
    expect(rules).toContain('- KlangTech')
    expect(rules.indexOf('## Projects')).toBeLessThan(rules.indexOf('Answer only what you are asked.'))
  })

  test('group turns run with the group role', async () => {
    const resolver = recording()
    const root = await started(manager(), groupRoot(), resolver)
    expect(resolver.calls[0]!.toolGuard).not.toBeNull()
    expect(resolver.calls[0]!.toolGuard?.tools.edit).toBe('off')
    expect(root.chatRole).toBe('biz')
  })

  test("a group turn reads no one's drops, not even its asker's", async () => {
    const resolver = recording()
    const jobs = manager()
    const root = await started(jobs, groupRoot({ speaker: 'b', bot: 'b', said: { by: 'u-5', text: 'hi' }, groupAsk: { by: 'u-5', text: 'hi', at: 1 } }), resolver)
    expect(resolver.calls[0]!.toolGuard?.drops).toBeUndefined()
    const asked = recording()
    const asks = createBotAsks({ dir: configDir, manager: jobs, resolver: asked, knownDirectories: () => [], ownerRole: roles(), readLog: id => readRedactedLog(jobs.logPath(id), { ended: jobs.getJob(id)?.status !== 'running' }), groups })
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 's', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(asked.calls[0]!.toolGuard?.drops).toBeUndefined()
  })

  test("an admin's chat in a biz group runs as biz", async () => {
    const resolver = recording()
    const root = await started(manager(), groupRoot({ owner: 'u-1', said: { by: 'u-1', text: 'hi' }, groupAsk: { by: 'u-1', text: 'hi', at: 1 } }), resolver)
    expect(root.chatRole).toBe('biz')
    expect(resolver.calls[0]!.settingSources).toEqual([])
  })

  test('group turns never offer Allow always and take no saved allow rules', async () => {
    const admins = (await groups.create({ bots: ['m', 'b'] }, { userId: 'u-1', role: 'admin' }, ['Market research', 'Biz grill bot'])).id
    const jobs = manager()
    const root = await started(jobs, groupRoot({ group: admins, owner: 'u-1' }), recording())
    await jobs.updateJob(root.id, { allowRules: ['Bash(rm:*)'] })
    const resolver = recording()
    await started(jobs, { purpose: 'chat', threadRoot: root.id, speaker: 'b', prompt: 'p', engine: 'claude', cwd: chatHomePath, label: 'hi', said: { by: 'u-1', text: 'go' } }, resolver)
    expect(resolver.calls[0]!.neverAlways).toBe(true)
    expect(resolver.calls[0]!.allowedTools).toBeUndefined()
    const unguarded = recording()
    await started(jobs, { purpose: 'chat', threadRoot: root.id, speaker: 'm', bot: 'm', prompt: 'p', engine: 'claude', cwd: chatHomePath, label: 'hi', said: { by: 'u-1', text: 'go on' } }, unguarded)
    expect(unguarded.calls[0]!.toolGuard).toBeUndefined()
    expect(unguarded.calls[0]!.allowedTools).toBeUndefined()
  })

  test("an admin-started chat in a biz group asks as biz", async () => {
    const jobs = manager()
    const root = await started(jobs, groupRoot({ owner: 'u-1', speaker: 'b', bot: 'b', said: { by: 'u-1', text: 'hi' } }), recording())
    const resolver = recording()
    const asks = createBotAsks({ dir: configDir, manager: jobs, resolver, knownDirectories: () => [], ownerRole: roles(), readLog: id => readRedactedLog(jobs.logPath(id), { ended: jobs.getJob(id)?.status !== 'running' }), groups })
    const result = await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 's', question: 'q' })
    if (!result.ok) throw new Error(result.error)
    expect(jobs.getJob(result.turn)?.chatRole).toBe('biz')
    expect(resolver.calls[0]!.toolGuard).not.toBeNull()
    expect(resolver.calls[0]!.coreRules).toContain('Biz grill bot, another bot in Shikidan, is asking you')
  })

  test('an ask whose group is deleted while it starts is killed, not left to the asker cascade', async () => {
    const jobs = manager()
    const root = await started(jobs, groupRoot({ speaker: 'b', bot: 'b', said: { by: 'u-5', text: 'hi' } }), recording())
    let deleted = false
    const resolver = ((params: EngineResolverParams) => { deleted = true; return recording()(params) }) as EngineResolver
    const racing: GroupStore = { ...groups, get: async id => deleted ? null : await groups.get(id) }
    const asks = createBotAsks({ dir: configDir, manager: jobs, resolver, knownDirectories: () => [], ownerRole: roles(), readLog: id => readRedactedLog(jobs.logPath(id), { ended: jobs.getJob(id)?.status !== 'running' }), groups: racing })
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 's', question: 'q' })).toEqual({ ok: false, status: 409, error: GROUP_REMOVED })
    const asked = jobs.listJobs().find(job => job.askChat === root.id)!
    expect(asked.status === 'running' && asked.stoppedAt === undefined).toBe(false)
  })

  test("a biz group can't ask a Codex bot, which only admin chats may ask", async () => {
    const store = createBotStore()
    await store.save(botFixture({ id: 'c', name: 'Codex helper', engine: 'codex', tools: { read: true, edit: true, web: true }, roles: ['admin', 'biz', 'po', 'dev'] }))
    await store.save(botFixture({ id: 'b', name: 'Biz grill bot', look: { kind: 'kitsune', palette: 'peach' }, canAsk: ['s', 'c'] }))
    const jobs = manager()
    const root = await started(jobs, groupRoot({ owner: 'u-1', speaker: 'b', bot: 'b', said: { by: 'u-1', text: 'hi' } }), recording())
    const asks = createBotAsks({ dir: configDir, manager: jobs, resolver: recording(), knownDirectories: () => [], ownerRole: roles(), readLog: id => readRedactedLog(jobs.logPath(id), { ended: jobs.getJob(id)?.status !== 'running' }), groups })
    expect(await asks.startAsk({ chatId: root.id, askTurn: root.id, targetId: 'c', question: 'q' })).toMatchObject({ ok: false, error: "Codex helper runs on Codex, which can't limit its tools, so other bots can't ask it." })
  })

  test('a group ask needs a turn', async () => {
    const jobs = manager()
    const root = await started(jobs, groupRoot(), recording())
    const asks = createBotAsks({ dir: configDir, manager: jobs, resolver: recording(), knownDirectories: () => [], ownerRole: roles(), readLog: id => readRedactedLog(jobs.logPath(id), { ended: jobs.getJob(id)?.status !== 'running' }), groups })
    expect(await asks.startAsk({ chatId: root.id, askTurn: null, targetId: 's', question: 'q' })).toEqual({ ok: false, status: 409, error: "Ask from a bot's turn in a group chat." })
  })

  test("the asker's refusal stops a group turn, the root owner's doesn't", async () => {
    const root = await started(manager(), groupRoot({ owner: 'u-1', said: { by: 'u-1', text: 'hi' } }), recording())
    const ownerGone = manager(roles('u-1'))
    expect((await ownerGone.createJob({ purpose: 'chat', threadRoot: root.id, speaker: 'b', said: { by: 'u-5', text: 'next' }, prompt: 'p', engine: 'claude', cwd: chatHomePath, label: 'hi' }, recording())).ok).toBe(true)
    const askerGone = manager(roles('u-5'))
    expect(await askerGone.createJob({ purpose: 'chat', threadRoot: root.id, speaker: 'b', said: { by: 'u-5', text: 'next' }, prompt: 'p', engine: 'claude', cwd: chatHomePath, label: 'hi' }, recording()))
      .toEqual({ ok: false, status: 409, error: "This chat's owner was removed." })
  })

  test('a Codex speaker gets no ask line', async () => {
    await createBotStore().save(botFixture({ id: 's', name: 'Super Dev', engine: 'codex', canAsk: ['m'] }))
    const resolver = recording()
    await started(manager(), groupRoot({ speaker: 's', bot: 's', engine: 'codex' }), resolver)
    expect(resolver.calls[0]!.coreRules).not.toContain('ask_bot')
  })

  test('a bridge speaker with bots to ask gets the ask line', async () => {
    const resolver = recording()
    await started(manager(), groupRoot({ speaker: 'b', bot: 'b' }), resolver)
    expect(resolver.calls[0]!.coreRules).toContain('To ask another bot, use the ask_bot tool.')
  })

  test("group roots don't record recent bots", async () => {
    const before = await readBotRecents('admin')
    await started(manager(), groupRoot(), recording())
    expect(await readBotRecents('admin')).toEqual(before)
  })
})
