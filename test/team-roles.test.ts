import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBotStore, type Bot } from '../server/bots'
import { useTeam } from '../server/gate'
import { createJobManager, type JobManager, type JobRecord } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { readRedactedLog } from '../server/log-redaction'
import { writeConfig } from '../server/secrets'
import { createTeam, type Team } from '../server/team'
import { writeTeamMode } from '../server/team-mode'
import { turnToken } from '../server/turn-tokens'
import { fakeAuthPlugin, type FakeAuth } from './support/fake-auth-plugin'
import { initScratchGitRepo } from './support/scratch-git-repo'
import { closeTeamApps, teamApp, TEAM_SEED, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

const MAI = { email: 'mai@kumo.co', password: 'long-password-2' }
const RAVI = { email: 'ravi@kumo.co', password: 'long-password-3' }

const botBody = (name: string, extra: Record<string, unknown>) => ({
  name, description: '', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [], instructions: '',
  starters: [], projects: [], roles: [], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...extra,
})

async function makeBot(team: TeamApp, name: string, extra: Record<string, unknown>): Promise<string> {
  const response = await team.call('POST', '/api/bots', { bearer: team.bearer, body: botBody(name, extra) })
  expect(response.status).toBe(200)
  return ((await response.json()) as { bot: { id: string } }).bot.id
}

async function startChat(team: TeamApp, init: { cookie?: string; bearer?: string }, body: Record<string, unknown>): Promise<JobRecord> {
  const response = await team.call('POST', '/api/jobs', { ...init, body: { purpose: 'chat', engine: 'claude', prompt: 'hi', ...body } })
  expect(response.status).toBe(200)
  return await response.json() as JobRecord
}

async function settled(team: TeamApp, id: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const { jobs } = await (await team.call('GET', `/api/jobs?chat=${id}`, { bearer: team.bearer })).json() as { jobs: JobRecord[] }
    if (jobs.every(job => job.status !== 'running')) return
    await Bun.sleep(25)
  }
  throw new Error('chat still running')
}

const paramsFor = (team: TeamApp, jobPrompt: string) => team.resolved.filter(entry => entry.params.prompt?.includes(jobPrompt))

async function waitFor<T>(read: () => T | undefined, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error('timed out')
    await Bun.sleep(20)
  }
}

describe('chats record and use their owner', () => {
  test('a new chat records its owner', async () => {
    const team = await teamApp()
    const mai = await startChat(team, { cookie: await team.signIn(MAI.email, MAI.password) }, { cwd: team.home })
    const token = await startChat(team, { bearer: team.bearer }, { cwd: team.home })
    expect(mai.owner).toBe('u-2')
    expect(token.owner).toBe('u-1')
  })

  test('a chat started while team mode is off has no owner', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {}, { cwd: team.home })
    expect(chat.owner).toBeUndefined()
  })

  test("the token's chat turns run while the plugin is down", async () => {
    const team = await teamApp()
    const chat = await startChat(team, { bearer: team.bearer }, { cwd: team.home })
    await settled(team, chat.id)
    team.fake.fail(true)
    team.team.users.clear()
    const reply = await team.call('POST', `/api/jobs/${chat.id}/reply`, { bearer: team.bearer, body: { message: 'again' } })
    expect(reply.status).toBe(200)
  })

  test('the phase one role constant is gone', () => {
    const needle = ['PHASE1', 'ROLE'].join('_')
    expect(Bun.spawnSync(['git', 'grep', '-n', needle, '--', 'server', 'client', 'cli', 'test']).exitCode).toBe(1)
  })

  test('a biz chat runs with the biz guard', async () => {
    const team = await teamApp()
    const preset = { ...botBody('Writer', { kind: 'preset', roles: ['biz'], tools: { read: true, edit: true, web: true } }), id: 'writer', ownerId: 'owner' } as unknown as Bot
    await createBotStore().save(preset)
    await startChat(team, { cookie: await team.signIn(MAI.email, MAI.password) }, { bot: 'writer', prompt: 'biz guard check' })
    const [entry] = paramsFor(team, 'biz guard check')
    expect(entry!.params.edit).toBe(false)
    expect(entry!.params.toolGuard).not.toBeNull()
    expect(entry!.params.toolGuard).toBeDefined()
  })

  test('a biz Shiki chat is guarded and keeps no worktree', async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await team.signIn(MAI.email, MAI.password) }, { engine: 'glm', edit: true, worktree: true, cwd: team.home, prompt: 'shiki guard check' })
    const [entry] = paramsFor(team, 'shiki guard check')
    expect(entry!.params.engine).toBe('claude')
    expect(entry!.params.toolGuard).toBeTruthy()
    expect(chat.worktree ?? false).toBe(false)
  })

  test('a member turn loads no settings files', async () => {
    const team = await teamApp()
    await startChat(team, { cookie: await team.signIn(MAI.email, MAI.password) }, { cwd: team.home, prompt: 'member settings' })
    await startChat(team, { cookie: await team.signIn('aiko@kumo.co', 'long-password-1') }, { cwd: team.home, prompt: 'admin settings' })
    expect(paramsFor(team, 'member settings')[0]!.launch!.settingSources).toEqual([])
    expect(Object.hasOwn(paramsFor(team, 'admin settings')[0]!.launch!, 'settingSources')).toBe(false)
  })

  test('recent bots are kept per person', async () => {
    const team = await teamApp()
    const botA = await makeBot(team, 'Bot A', { kind: 'general', roles: ['biz', 'dev'], tools: { read: false, edit: false, web: false } })
    const botB = await makeBot(team, 'Bot B', { kind: 'general', roles: ['biz', 'dev'], tools: { read: false, edit: false, web: false } })
    const botC = await makeBot(team, 'Bot C', { kind: 'general', roles: ['biz', 'dev'], tools: { read: false, edit: false, web: false } })
    const mai = await team.signIn(MAI.email, MAI.password)
    const ravi = await team.signIn(RAVI.email, RAVI.password)
    await startChat(team, { cookie: mai }, { bot: botA })
    await startChat(team, { cookie: ravi }, { bot: botB })
    await startChat(team, { bearer: team.bearer }, { bot: botC })
    const lastOf = async (init: { cookie?: string; bearer?: string }) => ((await (await team.call('GET', '/api/bots', init)).json()) as { lastBotId: string | null }).lastBotId
    expect(await lastOf({ cookie: mai })).toBe(botA)
    expect(await lastOf({ cookie: ravi })).toBe(botB)
    expect(await lastOf({ bearer: team.bearer })).toBe(botC)
    const stored = JSON.parse(await readFile(join(team.dir, 'bot-recents.json'), 'utf8')) as Record<string, { lastBotId: string }>
    expect(stored.admin!.lastBotId).toBe(botC)
    expect(stored['u-2']!.lastBotId).toBe(botA)
  })

  test('pins are kept per person, and the first admin keeps the old pins', async () => {
    const team = await teamApp()
    const pinned = await makeBot(team, 'Pinned', { kind: 'general', roles: ['biz'], tools: { read: false, edit: false, web: false } })
    await writeFile(join(team.dir, 'roster.json'), JSON.stringify({ pinned: [pinned], terminals: [] }))
    const mai = await team.signIn(MAI.email, MAI.password)
    const rosterOf = async (init: { cookie?: string; bearer?: string }) => ((await (await team.call('GET', '/api/roster', init)).json()) as { pinned: string[] }).pinned
    expect(await rosterOf({ bearer: team.bearer })).toEqual([pinned])
    expect(await rosterOf({ cookie: mai })).toEqual([])
    expect((await team.call('PUT', '/api/roster', { cookie: mai, body: { pinned: [pinned] } })).status).toBe(200)
    const file = JSON.parse(await readFile(join(team.dir, 'roster.json'), 'utf8')) as { pinned: string[]; byUser: Record<string, { pinned: string[] }> }
    expect(file.pinned).toEqual([pinned])
    expect(file.byUser['u-2']!.pinned).toEqual([pinned])
    expect(await rosterOf({ cookie: mai })).toEqual([pinned])
  })

  test("a member's preset check uses their role", async () => {
    const team = await teamApp()
    const poOnly = await makeBot(team, 'PO helper', { kind: 'preset', roles: ['po'], tools: { read: false, edit: false, web: false } })
    const response = await team.call('POST', '/api/bots', { cookie: await team.signIn(MAI.email, MAI.password), body: botBody('Mine', { kind: 'personal', presetId: poOnly, tools: { read: false, edit: false, web: false } }) })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "This preset isn't shared with your role." })
  })

  test("a member's bots feed shows the tools of the member's role", async () => {
    const team = await teamApp()
    const id = await makeBot(team, 'Reader', { kind: 'general', roles: ['biz'], tools: { read: true, edit: false, web: false } })
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'biz', tool: 'read', access: 'off' } })
    const powerOf = async (init: { cookie?: string; bearer?: string }) => ((await (await team.call('GET', `/api/bots/${id}`, init)).json()) as { bot: { power: string } }).bot.power
    expect(await powerOf({ bearer: team.bearer })).toBe('read')
    expect(await powerOf({ cookie: await team.signIn(MAI.email, MAI.password) })).toBe('talk')
  })
})

describe('turn tokens with team mode on', () => {
  test("an admin chat's turn token spawns an agent and renames its own chat with team mode on", async () => {
    const team = await teamApp()
    const repo = await realpath(await mkdtemp(join(homedir(), 'skd-team-roles-repo-')))
    try {
      await initScratchGitRepo(repo)
      const chat = await startChat(team, { cookie: await team.signIn('aiko@kumo.co', 'long-password-1') }, { cwd: team.home, prompt: 'fixture:slow' })
      const token = turnToken(chat.id, team.bearer)
      const agent = await team.call('POST', '/api/jobs', { bearer: token, body: { engine: 'claude', cwd: repo, prompt: 'look around', label: 'Look', chat: chat.id } })
      expect(agent.status).toBe(200)
      expect((await team.call('PATCH', `/api/jobs/${chat.id}`, { bearer: token, body: { label: 'Renamed' } })).status).toBe(200)
      await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })

  test('a member turn token can ask but cannot list jobs', async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await team.signIn(MAI.email, MAI.password) }, { cwd: team.home, prompt: 'fixture:slow' })
    const token = turnToken(chat.id, team.bearer)
    const ask = await team.call('POST', '/api/bots/ask', { bearer: token, body: { bot: 'nobody', question: 'hi' } })
    expect(ask.status).not.toBe(401)
    expect((await ask.json() as { error?: string }).error).not.toBe('Admins only.')
    const list = await team.call('GET', '/api/jobs', { bearer: token })
    expect(list.status).toBe(403)
    expect(await list.json()).toEqual({ error: 'Admins only.' })
    await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
  })

  test("a member's ask runs with the member's guard", async () => {
    const team = await teamApp()
    const superDev = await makeBot(team, 'Super Dev', { kind: 'general', roles: ['biz'], tools: { read: true, edit: false, web: false } })
    const bizGrill = await makeBot(team, 'Biz grill', { kind: 'preset', roles: ['biz'], tools: { read: false, edit: false, web: false }, canAsk: [superDev] })
    const chat = await startChat(team, { cookie: await team.signIn(MAI.email, MAI.password) }, { bot: bizGrill, prompt: 'fixture:slow' })
    const asked = await team.call('POST', '/api/bots/ask', { bearer: turnToken(chat.id, team.bearer), body: { bot: superDev, question: 'member ask question' } })
    expect(asked.status).toBe(200)
    const { thread } = await asked.json() as { thread: string }
    const entry = await waitFor(() => paramsFor(team, 'member ask question')[0])
    expect((entry.params.toolGuard as { tools: { edit: string } }).tools.edit).toBe('off')
    const jobs = ((await (await team.call('GET', `/api/jobs?chat=${thread}`, { bearer: team.bearer })).json()) as { jobs: JobRecord[] }).jobs
    expect(jobs.find(job => job.id === thread)?.owner).toBe('u-2')
    await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
  })
})

describe('the job manager resolves every turn through the owner', () => {
  let dir: string
  let home: string
  let fake: FakeAuth
  let team: Team
  let manager: JobManager
  const calls: EngineResolverParams[] = []
  const tokenEcho: EngineResolver = (params) => { calls.push(params); return { cmd: '/bin/sh', args: ['-c', 'echo "token=${#SKD_TOKEN}"'], env: {} } }

  async function setUp(): Promise<void> {
    dir = await mkdtemp(join(tmpdir(), 'skd-team-roles-'))
    home = await realpath(await mkdtemp(join(homedir(), 'skd-team-roles-home-')))
    process.env.SKD_CONFIG_DIR = dir
    calls.length = 0
    await mkdir(join(home, 'chat'))
    await writeConfig({ chatHome: join(home, 'chat') })
    fake = fakeAuthPlugin(TEAM_SEED)
    await writeTeamMode({ on: true, plugin: 'auth', firstAdmin: 'u-1' }, 'cli', dir)
    team = await createTeam({ dir, plugin: fake.deps, getJob: id => manager.getJob(id) })
    useTeam(team)
    manager = createJobManager({ ownerRole: team.ownerRole })
  }

  afterEach(async () => {
    if (dir === undefined) return
    useTeam(null)
    delete process.env.SKD_CONFIG_DIR
    await rm(dir, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  })

  const chat = (extra: Record<string, unknown>) => manager.createJob({ purpose: 'chat', engine: 'claude', cwd: join(home, 'chat'), prompt: 'hi', label: 'Chat', ...extra } as Parameters<JobManager['createJob']>[0], tokenEcho)

  test('an agent report turn in a biz chat runs with the biz guard', async () => {
    await setUp()
    const root = await chat({ owner: 'u-2' })
    if (!root.ok) throw new Error(root.error)
    const report = await chat({ threadRoot: root.job.id, source: 'agent', prompt: 'agent report' })
    expect(report.ok).toBe(true)
    const params = calls.find(call => call.prompt === 'agent report')!
    expect((params.toolGuard as { tools: { edit: string } }).tools.edit).toBe('off')
  })

  test('a member turn gets no API token', async () => {
    await setUp()
    const root = await chat({ owner: 'u-2' })
    if (!root.ok) throw new Error(root.error)
    await waitFor(() => manager.getJob(root.job.id)?.status !== 'running' ? true : undefined)
    expect(await readRedactedLog(manager.logPath(root.job.id))).toContain('token=0')
  })

  test("a turn in a removed person's chat is refused", async () => {
    await setUp()
    const root = await chat({ owner: 'u-2' })
    if (!root.ok) throw new Error(root.error)
    fake.users.delete('u-2')
    team.users.drop('u-2')
    expect(await chat({ threadRoot: root.job.id, prompt: 'again' })).toEqual({ ok: false, status: 409, error: "This chat's owner was removed." })
  })

  test("a member's test chat runs as the member even when it asks for Admin", async () => {
    await setUp()
    const draft = { ...botBody('Draft', { kind: 'general', roles: ['admin', 'biz'], tools: { read: true, edit: false, web: false } }), id: 'draft', ownerId: 'owner' } as unknown as Bot
    const test = await chat({ owner: 'u-2', ephemeral: true, draftBot: draft, testRole: 'admin', bot: 'draft', prompt: 'test chat role' })
    expect(test.ok).toBe(true)
    expect(calls.find(call => call.prompt === 'test chat role')!.toolGuard).toBeTruthy()
  })
})
