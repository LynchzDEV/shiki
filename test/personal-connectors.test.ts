import { afterEach, describe, expect, test } from 'bun:test'
import { appendFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createAttentionStore } from '../server/attention'
import { createBotStore, type Bot } from '../server/bots'
import { writePersonal } from '../server/connectors/people-store'
import { writeConnector } from '../server/connectors/token-store'
import type { JobRecord } from '../server/jobs'
import { getSetting, setServerSetting } from '../server/plugins/settings'
import { setAccess } from '../server/tool-policy'
import { rememberSecrets } from '../server/remembered-secrets'
import { holdTurnsWith } from '../server/self-update'
import { appsKey, turnToken } from '../server/turn-tokens'
import { GROUP_SEED, closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

type Seen = { url: string; authorization: string | null }

const githubBot = (roles: Bot['roles']): Bot => ({
  id: 'research', name: 'Biz research', description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
  allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, apps: ['github'], projects: [], roles, canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
} as Bot)

const github = (token: string, by: string) => ({ token, as: by, what: '1 repo', by, connectedAt: 1 })
const search = { tool: 'github_search', input: { query: 'renewal' } }
const comment = { tool: 'github_comment', input: { repo: 'kumo-co/site', number: 7, body: 'Fixed' } }
const viaBridge = (team: TeamApp, jobId: string) => ({ bearer: turnToken(jobId, team.bearer), headers: { 'x-skd-apps': appsKey(jobId, team.bearer) } })
const body = async (response: Response) => response.json() as Promise<Record<string, any>>

async function recordingApp(options: { seed?: typeof GROUP_SEED } = {}): Promise<{ team: TeamApp; seen: Seen[] }> {
  const seen: Seen[] = []
  const fetcher = (async (url: string | URL | Request, init: RequestInit = {}) => {
    seen.push({ url: String(url), authorization: new Headers(init.headers).get('authorization') })
    return String(url).includes('/comments') ? Response.json({ html_url: 'https://github.com/kumo-co/site/issues/7#c1' }) : Response.json({ items: [] })
  }) as unknown as typeof fetch
  const team = await teamApp({ fetch: fetcher, ...(options.seed === undefined ? {} : { seed: options.seed }) })
  return { team, seen }
}

async function startChat(team: TeamApp, cookie: string): Promise<JobRecord> {
  const response = await team.call('POST', '/api/jobs', { cookie, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold', bot: 'research' } })
  expect(response.status).toBe(200)
  return response.json() as Promise<JobRecord>
}

async function runningTurn(team: TeamApp, chatId: string): Promise<JobRecord> {
  const deadline = Date.now() + 8000
  for (;;) {
    const turn = team.team.listJobs().find(job => job.threadRoot === chatId && job.status === 'running' && job.speaker === 'research')
    if (turn !== undefined) return turn
    if (Date.now() > deadline) throw new Error(`no running turn in ${chatId}`)
    await Bun.sleep(20)
  }
}

async function stopped(team: TeamApp, id: string): Promise<void> {
  await team.call('POST', `/api/jobs/${id}/kill`, { bearer: team.bearer })
  const deadline = Date.now() + 8000
  while (team.team.getJob(id)?.status === 'running') {
    if (Date.now() > deadline) throw new Error(`job ${id} kept running`)
    await Bun.sleep(20)
  }
}

const allJobs = async (team: TeamApp): Promise<JobRecord[]> => team.team.listJobs()

async function idle(team: TeamApp, chatId: string): Promise<void> {
  const deadline = Date.now() + 8000
  while ((await allJobs(team)).some(job => (job.threadRoot === chatId || job.id === chatId) && job.status === 'running')) {
    if (Date.now() > deadline) throw new Error(`${chatId} kept running`)
    await Bun.sleep(20)
  }
}

const tokensSeen = (seen: Seen[]) => [...new Set(seen.map(entry => entry.authorization))]

describe('whose login a chat uses', () => {
  test('each person’s chat calls GitHub with their own token, and a person without one gets nothing sent', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(githubBot(['admin', 'biz', 'dev']))
    await setAccess('biz', 'github', 'allowed')
    await setAccess('dev', 'github', 'allowed')
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1', 'u-2'))
    await writeConnector('github', github('github_pat_shared-token-1', 'u-1'))

    const aiko = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, aiko.id), body: search }))).isError).toBe(false)
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_aiko-token-1'])

    seen.length = 0
    const mai = await startChat(team, await team.signIn('mai@kumo.co', 'long-password-2'))
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, mai.id), body: search }))).isError).toBe(false)
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_mai-token-1'])

    seen.length = 0
    const ravi = await startChat(team, await team.signIn('ravi@kumo.co', 'long-password-3'))
    expect(ravi.appGrant?.some(entry => entry.action === 'github_search')).toBe(true)
    const refused = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, ravi.id), body: search }))
    expect(refused).toMatchObject({ isError: true })
    expect(refused.text).toContain('Connect GitHub first')
    expect(seen).toEqual([])
    for (const chat of [aiko, mai, ravi]) await stopped(team, chat.id)
  })

  test('a job log read through the log route shows a person’s token redacted', async () => {
    const { team } = await recordingApp()
    await createBotStore().save(githubBot(['admin', 'biz']))
    await writePersonal('u-2', 'github', github('github_pat_mai-printed-token-1', 'u-2'))
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    await appendFile(join(team.dir, 'logs', `${chat.id}.log`), 'the job printed github_pat_mai-printed-token-1 here\n')
    const log = await (await team.call('GET', `/api/jobs/${chat.id}/log`, { bearer: team.bearer })).text()
    expect(log).toContain('the job printed [REDACTED] here')
    expect(log).not.toContain('mai-printed-token')
    await stopped(team, chat.id)
  })

  test('a group turn uses the login of the person whose message started it', async () => {
    const { team, seen } = await recordingApp({ seed: GROUP_SEED })
    await createBotStore().save(githubBot(['biz']))
    await createBotStore().save({ ...githubBot(['biz']), id: 'grill', name: 'Biz grill', apps: [] })
    await setAccess('biz', 'github', 'allowed')
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1', 'u-2'))
    await writePersonal('u-4', 'github', github('github_pat_ken-token-1', 'u-4'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const ken = await team.signIn('ken@kumo.co', 'long-password-4')
    const made = await team.call('POST', '/api/groups', { cookie: mai, body: { bots: ['research', 'grill'], people: ['ken@kumo.co'], name: 'Renewals' } })
    const group = (await body(made)).id as string
    const started = await team.call('POST', `/api/groups/${group}/chats`, { cookie: ken, body: { message: '@Biz research fixture:hold' } })
    const chatId = (await body(started)).chat as string
    const turn = await runningTurn(team, chatId)
    expect(turn.actor).toEqual({ kind: 'person', id: 'u-4' })
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, turn.id), body: search }))).isError).toBe(false)
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_ken-token-1'])
    await stopped(team, turn.id)
  })

  test('an approved write uses the asker’s login', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'ask')
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1', 'u-2'))
    const maiCookie = await team.signIn('mai@kumo.co', 'long-password-2')
    const chat = await startChat(team, maiCookie)
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: comment })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    const answered = await body(await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie: maiCookie, body: { decision: 'post' } }))
    expect(answered.state).toBe('posted')
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_mai-token-1'])
    await stopped(team, chat.id)
  })

  test('a member turn that survives team mode turning off reaches nobody’s login', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'allowed')
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1', 'u-2'))
    const chat = await startChat(team, await team.signIn('mai@kumo.co', 'long-password-2'))
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    const refused = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: search }))
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Ask again so Shikidan knows whose GitHub to use')
    expect(seen).toEqual([])
    await stopped(team, chat.id)
  })

  test('an open-mode approval posted as team mode turns on mid-send reaches nobody’s login, and its answer is hidden', async () => {
    const seen: Seen[] = []
    const fetcher = (async (url: string | URL | Request, init: RequestInit = {}) => {
      seen.push({ url: String(url), authorization: new Headers(init.headers).get('authorization') })
      return Response.json({ html_url: 'https://github.com/kumo-co/site/issues/7#c1' })
    }) as unknown as typeof fetch
    const turnTeamOnWhileChecking = async () => {
      expect((await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: {} })).status).toBe(200)
      return true
    }
    const team: TeamApp = await teamApp({ fetch: fetcher, apps: { connected: turnTeamOnWhileChecking } })
    await createBotStore().save(githubBot(['admin', 'biz']))
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    const chat = await body(await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold', bot: 'research' } }))
    expect(chat.actor).toEqual({ kind: 'open' })
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: comment })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    const answering = await team.call('POST', `/api/apps/approvals/${approval.id}`, { bearer: team.bearer, body: { decision: 'post' } })
    expect(answering.status).toBe(404)
    const outcome = await body(await team.call('GET', `/api/apps/approvals/${approval.id}`, viaBridge(team, chat.id)))
    expect(outcome.state).toBe('failed')
    expect(outcome.error).toContain('Ask again so Shikidan knows whose GitHub to use')
    expect(seen).toEqual([])
    await stopped(team, chat.id)
  })
})

describe('a member’s private-chat message queued before team mode turns off', () => {
  test('never runs with the owner’s login', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'allowed')
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const chat = (await (await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:late', bot: 'research' } })).json()) as JobRecord
    const queued = await team.call('POST', `/api/jobs/${chat.id}/reply`, { cookie: mai, body: { message: 'fixture:hold' } })
    expect(await body(queued)).toMatchObject({ queued: true })
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    const deadline = Date.now() + 8000
    let next: JobRecord | undefined
    while (next === undefined) {
      next = (await allJobs(team)).find(job => job.threadRoot === chat.id && job.id !== chat.id && job.status === 'running')
      if (Date.now() > deadline) throw new Error('the queued message never started')
      await Bun.sleep(20)
    }
    expect(next.actor).toEqual({ kind: 'person', id: 'u-2' })
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, next.id), body: search }))).isError).toBe(true)
    expect(seen).toEqual([])
    await stopped(team, next.id)
  })

  test('a senderless message the chat flusher takes with team mode on runs open-mode, never with the member’s login', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'allowed')
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1', 'u-2'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const chat = (await (await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:late', bot: 'research' } })).json()) as JobRecord
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    expect(await body(await team.call('POST', `/api/jobs/${chat.id}/reply`, { body: { message: 'fixture:hold' } }))).toMatchObject({ queued: true })
    expect((await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: {} })).status).toBe(200)
    const deadline = Date.now() + 8000
    let next: JobRecord | undefined
    while (next === undefined) {
      next = (await allJobs(team)).find(job => job.threadRoot === chat.id && job.id !== chat.id && job.status === 'running')
      if (Date.now() > deadline) throw new Error('the queued message never started')
      await Bun.sleep(20)
    }
    expect(next.actor).toEqual({ kind: 'open' })
    const refused = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, next.id), body: search }))
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Ask again so Shikidan knows whose GitHub to use')
    expect(seen).toEqual([])
    await stopped(team, next.id)
  })
})

describe('queued text a reply takes into its turn', () => {
  afterEach(() => holdTurnsWith(() => false))

  async function queueWhileHeld(team: TeamApp, chatId: string, cookie?: string): Promise<void> {
    await idle(team, chatId)
    holdTurnsWith(() => true)
    expect(await body(await team.call('POST', `/api/jobs/${chatId}/reply`, { ...(cookie === undefined ? {} : { cookie }), body: { message: 'fixture:hold' } }))).toMatchObject({ queued: true })
  }

  async function replyTaking(team: TeamApp, chatId: string, cookie?: string, queued = 'fixture:hold'): Promise<JobRecord> {
    holdTurnsWith(() => false)
    const replied = await team.call('POST', `/api/jobs/${chatId}/reply`, { ...(cookie === undefined ? {} : { cookie }), body: { message: 'and the renewals' } })
    expect(replied.status).toBe(200)
    const turn = (await replied.json()) as JobRecord
    expect(turn.prompt).toBe(`${queued}\n\nand the renewals`)
    return turn
  }

  async function senderlessQueued(team: TeamApp, chatId: string): Promise<void> {
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    await queueWhileHeld(team, chatId)
    expect((await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: {} })).status).toBe(200)
  }

  async function membersChat(team: TeamApp): Promise<JobRecord> {
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'allowed')
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1', 'u-2'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    return (await (await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hello', bot: 'research' } })).json()) as JobRecord
  }

  async function failsClosed(team: TeamApp, seen: Seen[], turn: JobRecord, actor: JobRecord['actor']): Promise<void> {
    expect(turn.actor).toEqual(actor)
    const refused = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, turn.id), body: search }))
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Ask again so Shikidan knows whose GitHub to use')
    expect(seen).toEqual([])
    await stopped(team, turn.id)
  }

  test('a senderless message a member’s reply takes with team mode on runs with no actor, never with the member’s login', async () => {
    const { team, seen } = await recordingApp()
    const chat = await membersChat(team)
    await senderlessQueued(team, chat.id)
    const turn = await replyTaking(team, chat.id, await team.signIn('mai@kumo.co', 'long-password-2'))
    await failsClosed(team, seen, turn, { kind: 'none' })
  })

  test('a senderless message taken with a signed-in one runs with no actor', async () => {
    const { team, seen } = await recordingApp()
    const chat = await membersChat(team)
    await queueWhileHeld(team, chat.id, await team.signIn('mai@kumo.co', 'long-password-2'))
    await senderlessQueued(team, chat.id)
    const turn = await replyTaking(team, chat.id, await team.signIn('mai@kumo.co', 'long-password-2'), 'fixture:hold\n\nfixture:hold')
    await failsClosed(team, seen, turn, { kind: 'none' })
  })

  test('a member’s message and a senderless one a reply takes after team mode turns off run with no actor', async () => {
    const { team, seen } = await recordingApp()
    const chat = await membersChat(team)
    await queueWhileHeld(team, chat.id, await team.signIn('mai@kumo.co', 'long-password-2'))
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    await queueWhileHeld(team, chat.id)
    const turn = await replyTaking(team, chat.id, undefined, 'fixture:hold\n\nfixture:hold')
    await failsClosed(team, seen, turn, { kind: 'none' })
  })

  test('a member’s private-chat message queued with team mode on never runs with the owner’s login after team mode turns off', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'allowed')
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const chat = (await (await team.call('POST', '/api/jobs', { cookie: mai, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hello', bot: 'research' } })).json()) as JobRecord
    await queueWhileHeld(team, chat.id, mai)
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    const turn = await replyTaking(team, chat.id)
    expect(turn.actor).toEqual({ kind: 'none' })
    const refused = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, turn.id), body: search }))
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Ask again so Shikidan knows whose GitHub to use')
    expect(seen).toEqual([])
    await stopped(team, turn.id)
  })

  test('a reply that takes only messages queued with team mode off keeps the open actor', async () => {
    const { team } = await recordingApp()
    await createBotStore().save(githubBot(['admin']))
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    const chat = (await (await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hello', bot: 'research' } })).json()) as JobRecord
    await queueWhileHeld(team, chat.id)
    const turn = await replyTaking(team, chat.id)
    expect(turn.actor).toEqual({ kind: 'open' })
    await stopped(team, turn.id)
  })
})

describe('a team mode switch while turns and cards are open', () => {
  test('a member’s running turn and pending card reach nobody’s login after team mode turns off, and the owner’s fresh turn uses theirs', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'ask')
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1', 'u-2'))
    await writeConnector('github', github('github_pat_shared-owner-1', 'u-1'))
    const mai = await startChat(team, await team.signIn('mai@kumo.co', 'long-password-2'))
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, mai.id), body: comment })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)

    const refused = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, mai.id), body: search }))
    expect(refused.isError).toBe(true)
    const decided = await team.call('POST', `/api/apps/approvals/${approval.id}`, { bearer: team.bearer, body: { decision: 'post' } })
    expect(decided.status).toBe(403)
    expect(seen).toEqual([])

    const owner = (await (await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold', bot: 'research' } })).json()) as JobRecord
    const ownerTurn = owner
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, ownerTurn.id), body: search }))).isError).toBe(false)
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_shared-owner-1'])
    seen.length = 0
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, ownerTurn.id), body: search }))).isError).toBe(false)
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_aiko-token-1'])
    for (const chat of [mai, owner]) await stopped(team, chat.id)
  })
})

describe('a turn made while team mode is off', () => {
  test('the first admin’s turn reaches nobody’s login once team mode turns on', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(githubBot(['admin']))
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    const chat = (await (await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold', bot: 'research' } })).json()) as JobRecord
    expect(chat.owner).toBe('u-1')
    expect(chat.actor).toEqual({ kind: 'open' })
    expect((await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: {} })).status).toBe(200)
    const refused = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: search }))
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Ask again so Shikidan knows whose GitHub to use')
    expect(seen).toEqual([])
    await stopped(team, chat.id)
  })
})

describe('group turns resolve logins only from their own message', () => {
  async function adminGroup(team: TeamApp) {
    await createBotStore().save({ ...githubBot(['admin']), canAsk: ['grill'] } as Bot)
    await createBotStore().save({ ...githubBot(['admin']), id: 'grill', name: 'Biz grill', apps: [] })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
    const made = await team.call('POST', '/api/groups', { cookie: aiko, body: { bots: ['research', 'grill'], people: ['kenji@kumo.co'], name: 'Renewals' } })
    expect(made.status).toBe(201)
    return { aiko, kenji, group: (await body(made)).id as string }
  }
  const legacy = (team: TeamApp, id: string, ...fields: Array<'actor' | 'said'>) => { const record = team.team.getJob(id) as Record<string, unknown>; for (const field of fields) delete record[field] }

  test('after team mode turns off, a member’s group turn, ask and card reach nobody’s login, and only the owner’s own message works', async () => {
    const { team, seen } = await recordingApp()
    const { aiko, kenji, group } = await adminGroup(team)
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    await writePersonal('u-4', 'github', github('github_pat_kenji-token-1', 'u-4'))
    const chat = (await body(await team.call('POST', `/api/groups/${group}/chats`, { cookie: aiko, body: { message: '@Biz grill hello' } }))).chat as string
    await idle(team, chat)
    expect((await team.call('POST', `/api/jobs/${chat}/reply`, { cookie: kenji, body: { message: '@Biz research fixture:hold' } })).status).toBe(202)
    const kenjiTurn = await runningTurn(team, chat)
    expect(kenjiTurn.actor).toEqual({ kind: 'person', id: 'u-4' })
    const sendersAsk = await team.call('POST', '/api/bots/ask', { bearer: turnToken(kenjiTurn.id, team.bearer), body: { bot: 'grill', question: 'q' } })
    expect(sendersAsk.status).toBe(200)
    expect(team.team.getJob(((await body(sendersAsk)).turn as string))?.actor).toEqual({ kind: 'person', id: 'u-4' })
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, kenjiTurn.id), body: comment })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)

    const asked = await team.call('POST', '/api/bots/ask', { bearer: turnToken(kenjiTurn.id, team.bearer), body: { bot: 'grill', question: 'q' } })
    expect(asked.status).toBe(403)
    expect(((await body(await team.call('GET', `/api/bots/asks?chat=${chat}`, { bearer: team.bearer }))).asks as unknown[])).toHaveLength(1)
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, kenjiTurn.id), body: search }))).isError).toBe(true)
    expect((await team.call('POST', `/api/apps/approvals/${approval.id}`, { bearer: team.bearer, body: { decision: 'post' } })).status).not.toBe(200)
    legacy(team, kenjiTurn.id, 'actor')
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, kenjiTurn.id), body: search }))).isError).toBe(true)
    expect(seen).toEqual([])
    await stopped(team, kenjiTurn.id)

    expect((await team.call('POST', `/api/jobs/${chat}/reply`, { body: { message: '@Biz research fixture:hold' } })).status).toBe(202)
    const ownerTurn = await runningTurn(team, chat)
    expect(ownerTurn.actor).toEqual({ kind: 'open' })
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, ownerTurn.id), body: search }))).isError).toBe(false)
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_aiko-token-1'])
    seen.length = 0
    legacy(team, ownerTurn.id, 'actor')
    expect(team.team.getJob(ownerTurn.id)?.said?.by).toBeNull()
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, ownerTurn.id), body: search }))).isError).toBe(true)
    expect(seen).toEqual([])
    await stopped(team, ownerTurn.id)
  })

  test('a member’s message queued before team mode turns off never runs with the owner’s login', async () => {
    const { team, seen } = await recordingApp()
    const { aiko, kenji, group } = await adminGroup(team)
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    const chat = (await body(await team.call('POST', `/api/groups/${group}/chats`, { cookie: aiko, body: { message: '@Biz grill hello' } }))).chat as string
    await idle(team, chat)
    expect((await team.call('POST', `/api/jobs/${chat}/reply`, { cookie: aiko, body: { message: '@Biz research fixture:hold' } })).status).toBe(202)
    const ownerTurn = await runningTurn(team, chat)
    const queued = await team.call('POST', `/api/jobs/${chat}/reply`, { cookie: kenji, body: { message: '@Biz research fixture:hold' } })
    expect(await body(queued)).toMatchObject({ queued: true })
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    await stopped(team, ownerTurn.id)
    const deadline = Date.now() + 8000
    let kenjiTurn: JobRecord | undefined
    while (kenjiTurn === undefined) {
      kenjiTurn = (await allJobs(team)).find(job => job.threadRoot === chat && job.status === 'running' && job.said?.by === 'u-4')
      if (Date.now() > deadline) throw new Error('the queued message never started')
      await Bun.sleep(20)
    }
    expect(kenjiTurn.actor).toEqual({ kind: 'person', id: 'u-4' })
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, kenjiTurn.id), body: search }))).isError).toBe(true)
    expect(seen).toEqual([])
    await stopped(team, kenjiTurn.id)
  })

  test('an extra speaker woken by a member’s message keeps that member as its actor after the owner speaks next', async () => {
    const { team } = await recordingApp()
    const { aiko, kenji, group } = await adminGroup(team)
    const chat = (await body(await team.call('POST', `/api/groups/${group}/chats`, { cookie: aiko, body: { message: '@Biz grill hello' } }))).chat as string
    await idle(team, chat)
    expect((await team.call('POST', `/api/jobs/${chat}/reply`, { cookie: kenji, body: { message: '@Biz grill @Biz research kenji asks both' } })).status).toBe(202)
    const deadline = Date.now() + 8000
    let extra: JobRecord | undefined
    while (extra === undefined) {
      extra = (await allJobs(team)).find(job => job.threadRoot === chat && job.speaker === 'research' && job.said === undefined)
      if (Date.now() > deadline) throw new Error('the extra speaker never started')
      await Bun.sleep(20)
    }
    expect(extra.actor).toEqual({ kind: 'person', id: 'u-4' })
    await idle(team, chat)
    expect((await team.call('POST', `/api/jobs/${chat}/reply`, { cookie: aiko, body: { message: '@Biz grill owner speaks next' } })).status).toBe(202)
    await idle(team, chat)
    expect(team.team.getJob(extra.id)?.actor).toEqual({ kind: 'person', id: 'u-4' })
  })
})

describe('provider text is redacted before a bot or a card sees it', () => {
  test('a provider error and an approved result that echo the active token come back redacted', async () => {
    const seen: string[] = []
    const fetcher = (async (url: string | URL | Request) => {
      seen.push(String(url))
      return String(url).includes('/comments')
        ? Response.json({ html_url: 'https://x/github_pat_mai-token-echo-1' })
        : Response.json({ message: 'nope github_pat_mai-token-echo-1' }, { status: 422 })
    }) as unknown as typeof fetch
    const team = await teamApp({ fetch: fetcher })
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'ask')
    await writePersonal('u-2', 'github', github('github_pat_mai-token-echo-1', 'u-2'))
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    const chat = await startChat(team, cookie)
    const failed = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: search })
    const failedText = await failed.text()
    expect(failedText).not.toContain('github_pat_mai-token-echo-1')
    expect(failedText).toContain('[REDACTED]')
    const { approval } = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: comment }))
    const answered = await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie, body: { decision: 'post' } })
    const answeredText = await answered.text()
    expect(answeredText).not.toContain('github_pat_mai-token-echo-1')
    expect(answeredText).toContain('[REDACTED]')
    await stopped(team, chat.id)
  })

  test('a ClickUp precheck error echoing the plugin’s token is redacted before the bot sees it', async () => {
    const sent: unknown[] = []
    const team = await teamApp({ apps: {
      preCheck: async () => ({ error: 'ClickUp refused pk_plugin_echo_1234567 for this list' }),
      run: async (_app, _action, input) => { sent.push(input); return 'ok' },
      connected: async () => true,
    } })
    await setServerSetting('clickup-board', 'token', 'pk_plugin_echo_1234567')
    await createBotStore().save({ ...githubBot(['admin']), apps: ['clickup'] } as Bot)
    await writePersonal('owner', 'clickup', { token: 'pk_owner_1234567', as: 'aiko', what: '', by: 'u-1', connectedAt: 1 })
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    const refused = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: 'clickup_create_task', input: { list: '901', name: 'Renew', description: 'Call' } } })
    const text = await refused.text()
    expect(text).not.toContain('pk_plugin_echo_1234567')
    expect(text).toContain('[REDACTED]')
    expect(sent).toEqual([])
    await stopped(team, chat.id)
  })

  test('a list name echoing a token is redacted on the card, and the checked list id is still what gets sent', async () => {
    const sent: Array<Record<string, unknown>> = []
    const attention = createAttentionStore(join(await mkdtemp(join(tmpdir(), 'skd-attention-')), 'attention.json'))
    const team = await teamApp({ attention, apps: {
      preCheck: async (_app, _action, input) => ({ extra: { listName: 'Sales github_pat_list-echo-0001' }, input: { ...input, list: '901' } }),
      run: async (_app, _action, input) => { sent.push(input); return 'ok' },
      connected: async () => true,
    } })
    await createBotStore().save({ ...githubBot(['admin']), apps: ['clickup'] } as Bot)
    rememberSecrets(team.dir, ['github_pat_list-echo-0001'])
    await writePersonal('owner', 'clickup', { token: 'pk_owner_1234567', as: 'aiko', what: '', by: 'u-1', connectedAt: 1 })
    const cookie = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await startChat(team, cookie)
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: 'clickup_create_task', input: { list: 'https://app.clickup.com/1/v/li/901', name: 'Renew', description: 'Call' } } })
    const openedText = await opened.text()
    expect(openedText).not.toContain('github_pat_list-echo-0001')
    expect(openedText).toContain('[REDACTED]')
    const { approval } = JSON.parse(openedText)
    const stored = await (await team.call('GET', `/api/apps/approvals/${approval.id}`, viaBridge(team, chat.id))).text()
    const card = JSON.stringify(attention.list())
    expect(stored).not.toContain('github_pat_list-echo-0001')
    expect(card).not.toContain('github_pat_list-echo-0001')
    expect(card).toContain('[REDACTED]')
    await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie, body: { decision: 'post' } })
    expect(sent[0]?.list).toBe('901')
    await stopped(team, chat.id)
  })
})

describe('turns never reach the ClickUp plugin directly', () => {
  test('a turn token is refused on the plugin call and settings routes, team off and on', async () => {
    for (const on of [false, true]) {
      const team = await teamApp({ on })
      await createBotStore().save(githubBot(['admin']))
      const cookie = on ? await team.signIn('aiko@kumo.co', 'long-password-1') : undefined
      const chat = await (await team.call('POST', '/api/jobs', { ...(cookie === undefined ? {} : { cookie }), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold' } })).json() as JobRecord
      const bearer = turnToken(chat.id, team.bearer)
      for (const method of ['connector.list', 'connector.comment']) {
        const called = await team.call('POST', '/api/plugins/clickup-board/call', { bearer, body: { method, params: { list: '901' } } })
        expect(called.status).toBe(403)
        expect((await body(called)).error).toBe('Bots reach ClickUp only through the ClickUp tools.')
      }
      await setServerSetting('clickup-board', 'token', 'pk_saved_token_5678')
      expect((await team.call('PUT', '/api/plugins/clickup-board/settings', { bearer, body: { key: 'token', value: 'pk_turn_token_1234' } })).status).toBe(403)
      expect(await getSetting('clickup-board', 'token')).toBe('pk_saved_token_5678')
      expect((await team.call('POST', '/api/plugins/clickup-board/call', { bearer: team.bearer, body: { method: 'connector.list' } })).status).toBe(404)
      if (cookie !== undefined) expect((await team.call('POST', '/api/plugins/clickup-board/call', { cookie, body: { method: 'connector.list' } })).status).toBe(404)
      await stopped(team, chat.id)
      await closeTeamApps()
    }
  })
})

describe('a bot ask uses the logins of the person whose turn asked', () => {
  const scout = { ...githubBot(['admin']), id: 'scout', name: 'Biz scout' } as Bot
  const asker = { ...githubBot(['admin']), apps: [], canAsk: ['scout'] } as Bot

  async function askFrom(team: TeamApp, turnId: string): Promise<JobRecord> {
    const asked = await team.call('POST', '/api/bots/ask', { bearer: turnToken(turnId, team.bearer), body: { bot: 'scout', question: 'fixture:hold' } })
    expect(asked.status).toBe(200)
    const child = team.team.getJob((await body(asked)).turn as string)
    expect(child).toBeDefined()
    return child as JobRecord
  }

  test('in a group owned by O, an ask from B’s turn runs as B and calls with B’s personal record', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(asker)
    await createBotStore().save(scout)
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    await writePersonal('u-4', 'github', github('github_pat_kenji-token-1', 'u-4'))
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
    const made = await team.call('POST', '/api/groups', { cookie: aiko, body: { bots: ['research', 'scout'], people: ['kenji@kumo.co'], name: 'Renewals' } })
    const group = (await body(made)).id as string
    const chat = (await body(await team.call('POST', `/api/groups/${group}/chats`, { cookie: aiko, body: { message: '@Biz scout hello' } }))).chat as string
    await idle(team, chat)
    expect((await team.call('POST', `/api/jobs/${chat}/reply`, { cookie: kenji, body: { message: '@Biz research fixture:hold' } })).status).toBe(202)
    const turn = await runningTurn(team, chat)
    expect(turn.actor).toEqual({ kind: 'person', id: 'u-4' })
    const child = await askFrom(team, turn.id)
    expect(child.actor).toEqual({ kind: 'person', id: 'u-4' })
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, child.id), body: search }))).isError).toBe(false)
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_kenji-token-1'])
    await stopped(team, child.id)
    await stopped(team, turn.id)
  })

  test('in a private chat of O, an ask from O’s turn still runs as O', async () => {
    const { team, seen } = await recordingApp()
    await createBotStore().save(asker)
    await createBotStore().save(scout)
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    const child = await askFrom(team, chat.id)
    expect(child.actor).toEqual({ kind: 'person', id: 'u-1' })
    expect((await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, child.id), body: search }))).isError).toBe(false)
    expect(tokensSeen(seen)).toEqual(['Bearer github_pat_aiko-token-1'])
    await stopped(team, child.id)
    await stopped(team, chat.id)
  })
})

describe('a message sent while team mode switches', () => {
  afterEach(() => holdTurnsWith(() => false))

  const CHANGED = 'Team mode changed while this message was sent. Send it again.'
  const chatBody = (team: TeamApp, prompt = 'fixture:hold') => ({ purpose: 'chat', engine: 'claude', cwd: team.home, prompt, bot: 'research' })

  function pauseAfterAdmission(team: TeamApp): { reached: Promise<void>; release: () => void } {
    const original = team.team.ownerRole
    let reach!: () => void
    let release!: () => void
    const reached = new Promise<void>(resolve => { reach = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    team.team.ownerRole = async owner => {
      team.team.ownerRole = original
      reach()
      await held
      return original(owner)
    }
    return { reached, release }
  }

  async function sentAcrossSwitch(team: TeamApp, path: string, init: { cookie?: string; body: unknown }, switchTo: 'off' | 'on'): Promise<Response> {
    const pause = pauseAfterAdmission(team)
    const sent = team.call('POST', path, init)
    await pause.reached
    expect((await team.call('POST', `/api/auth/${switchTo}`, { bearer: team.bearer, body: {} })).status).toBe(200)
    pause.release()
    return sent
  }

  async function refusedWithNothingRun(team: TeamApp, seen: Seen[], answer: Response, spawnedBefore: number, refusal = { status: 409, error: CHANGED }): Promise<void> {
    expect({ status: answer.status, error: (await body(answer)).error }).toEqual(refusal)
    expect(team.resolved).toHaveLength(spawnedBefore)
    expect(seen).toEqual([])
  }

  async function withGithub(team: TeamApp): Promise<void> {
    await createBotStore().save(githubBot(['admin', 'biz']))
    await setAccess('biz', 'github', 'allowed')
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'))
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1', 'u-2'))
    await writeConnector('github', github('github_pat_shared-owner-1', 'u-1'))
  }

  test('a member’s new chat admitted before team mode turns off answers 409 and runs with no login', async () => {
    const { team, seen } = await recordingApp()
    await withGithub(team)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const before = team.resolved.length
    const answer = await sentAcrossSwitch(team, '/api/jobs', { cookie: mai, body: chatBody(team) }, 'off')
    await refusedWithNothingRun(team, seen, answer, before)
  })

  test('a member’s reply without queued text admitted before team mode turns off answers 409 and runs with no login', async () => {
    const { team, seen } = await recordingApp()
    await withGithub(team)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const chat = (await (await team.call('POST', '/api/jobs', { cookie: mai, body: chatBody(team, 'hello') })).json()) as JobRecord
    await idle(team, chat.id)
    const before = team.resolved.length
    const answer = await sentAcrossSwitch(team, `/api/jobs/${chat.id}/reply`, { cookie: mai, body: { message: 'fixture:hold' } }, 'off')
    await refusedWithNothingRun(team, seen, answer, before)
  })

  test('a member’s reply taking queued text admitted before team mode turns off answers 409 and keeps the queued text', async () => {
    const { team, seen } = await recordingApp()
    await withGithub(team)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const chat = (await (await team.call('POST', '/api/jobs', { cookie: mai, body: chatBody(team, 'hello') })).json()) as JobRecord
    await idle(team, chat.id)
    holdTurnsWith(() => true)
    expect(await body(await team.call('POST', `/api/jobs/${chat.id}/reply`, { cookie: mai, body: { message: 'queued first' } }))).toMatchObject({ queued: true })
    holdTurnsWith(() => false)
    const before = team.resolved.length
    const answer = await sentAcrossSwitch(team, `/api/jobs/${chat.id}/reply`, { cookie: mai, body: { message: 'fixture:hold' } }, 'off')
    await refusedWithNothingRun(team, seen, answer, before)
    expect(((await body(await team.call('GET', `/api/jobs/${chat.id}/queue`, { bearer: team.bearer }))).items as Array<{ text: string }>).map(item => item.text)).toEqual(['queued first'])
  })

  test('an admin’s test chat admitted before team mode turns off answers 409 and never borrows the owner’s login', async () => {
    const { team, seen } = await recordingApp()
    await withGithub(team)
    const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
    const { id: _id, ownerId: _owner, ...draft } = githubBot(['admin'])
    const before = team.resolved.length
    const answer = await sentAcrossSwitch(team, '/api/bots/test', { cookie: kenji, body: { message: 'fixture:hold', draft, cwd: team.home } }, 'off')
    await refusedWithNothingRun(team, seen, answer, before)
  })

  test('an open new chat admitted before team mode turns on answers 409 and uses no personal login', async () => {
    const { team, seen } = await recordingApp()
    await withGithub(team)
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    const before = team.resolved.length
    const answer = await sentAcrossSwitch(team, '/api/jobs', { body: chatBody(team) }, 'on')
    await refusedWithNothingRun(team, seen, answer, before)
  })

  test('an open reply admitted before team mode turns on is hidden like any chat it can no longer read, and uses no personal login', async () => {
    const { team, seen } = await recordingApp()
    await withGithub(team)
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    const chat = (await (await team.call('POST', '/api/jobs', { body: chatBody(team, 'hello') })).json()) as JobRecord
    await idle(team, chat.id)
    const before = team.resolved.length
    const answer = await sentAcrossSwitch(team, `/api/jobs/${chat.id}/reply`, { body: { message: 'fixture:hold' } }, 'on')
    await refusedWithNothingRun(team, seen, answer, before, { status: 404, error: 'job not found' })
  })
})
