import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Elysia } from 'elysia'

import { attentionKey, chatOfJob, createAttentionStore, type AttentionItem } from '../server/attention'
import type { Principal } from '../server/gate'
import type { JobRecord } from '../server/jobs'
import { attentionFor } from '../server/ownership'
import { historyRoutes } from '../server/routes/history'
import { PRIVATE_RUN_SAVE } from '../server/routes/studio'
import type { TerminalRecord } from '../server/terminals'
import { projectSlug } from '../server/transcripts'
import { writeConfig } from '../server/secrets'
import { initScratchGitRepo } from './support/scratch-git-repo'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)
setDefaultTimeout(20_000)

type Init = { cookie?: string; bearer?: string }
const NOT_FOUND = { error: 'job not found' }
const MARKER = 'ZEBRA-PRIVATE-42'

const aiko = (team: TeamApp) => team.signIn('aiko@kumo.co', 'long-password-1')
const mai = (team: TeamApp) => team.signIn('mai@kumo.co', 'long-password-2')
const ravi = (team: TeamApp) => team.signIn('ravi@kumo.co', 'long-password-3')
const kenji = (team: TeamApp) => team.signIn('kenji@kumo.co', 'long-password-4')

async function startChat(team: TeamApp, init: Init, prompt = MARKER): Promise<JobRecord> {
  const response = await team.call('POST', '/api/jobs', { ...init, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt, label: MARKER } })
  expect(response.status).toBe(200)
  return await response.json() as JobRecord
}

async function settled(team: TeamApp, id: string): Promise<void> {
  const deadline = Date.now() + 8000
  while (team.team.listJobs().some(job => (job.id === id || job.threadRoot === id || job.chatId === id) && job.status === 'running')) {
    if (Date.now() > deadline) throw new Error(`${id} still running`)
    await Bun.sleep(25)
  }
}

async function answer(response: Response): Promise<{ status: number; body: unknown }> {
  return { status: response.status, body: await response.json() }
}

async function gitRepo(team: TeamApp): Promise<string> {
  const repo = join(team.home, `repo-${crypto.randomUUID().slice(0, 8)}`)
  await mkdir(repo, { recursive: true })
  await initScratchGitRepo(repo)
  return repo
}

async function firstEvent(response: Response): Promise<string> {
  const reader = response.body!.getReader()
  const { value } = await reader.read()
  await reader.cancel()
  return new TextDecoder().decode(value)
}

async function startAgent(team: TeamApp, init: Init, fields: Record<string, unknown>): Promise<JobRecord> {
  const response = await team.call('POST', '/api/jobs', { ...init, body: { engine: 'claude', cwd: await gitRepo(team), prompt: 'look around', label: 'Agent', ...fields } })
  expect(response.status).toBe(200)
  return await response.json() as JobRecord
}

describe('nobody reads another person’s chat, admins included', () => {
  test("an admin gets 404 on another person's chat and never sees it listed", async () => {
    const team = await teamApp()
    const maiChat = await startChat(team, { cookie: await mai(team) })
    const aikoChat = await startChat(team, { cookie: await aiko(team) })
    await settled(team, maiChat.id)
    await settled(team, aikoChat.id)
    const asKenji = { cookie: await kenji(team) }
    for (const chat of [maiChat, aikoChat]) {
      for (const path of ['thread', 'stream', 'log', 'export.md', 'activity', 'commands', 'queue', 'live']) {
        expect({ path, ...(await answer(await team.call('GET', `/api/jobs/${chat.id}/${path}`, asKenji))) }).toEqual({ path, status: 404, body: NOT_FOUND })
      }
      expect(await answer(await team.call('GET', `/api/chat/files?root=${chat.id}`, asKenji))).toEqual({ status: 404, body: NOT_FOUND })
      expect((await team.call('GET', `/api/bots/asks?chat=${chat.id}`, asKenji)).status).toBe(404)
      expect((await team.call('GET', `/api/outcomes?chat=${chat.id}`, asKenji)).status).toBe(404)
    }
    for (const path of ['/api/jobs', '/api/history', '/api/pages', '/api/attention', '/api/studio/runs', '/api/meta']) {
      expect({ path, leaked: (await (await team.call('GET', path, asKenji)).text()).includes(MARKER) }).toEqual({ path, leaked: false })
    }
    expect((await team.call('GET', `/api/jobs/${aikoChat.id}/thread`, { bearer: team.bearer })).status).toBe(200)
    expect((await team.call('GET', `/api/jobs/${maiChat.id}/thread`, { bearer: team.bearer })).status).toBe(404)
    const listed = (await (await team.call('GET', '/api/jobs', { bearer: team.bearer })).json() as { jobs: JobRecord[] }).jobs.map(job => job.id)
    expect(listed).toContain(aikoChat.id)
    expect(listed).not.toContain(maiChat.id)
  })

  test('writes into another person’s chat look exactly like writes into no chat', async () => {
    const team = await teamApp()
    const maiChat = await startChat(team, { cookie: await mai(team) })
    await settled(team, maiChat.id)
    const asKenji = { cookie: await kenji(team) }
    const writes: Array<[string, string, unknown]> = [
      ['POST', 'reply', { message: 'hi' }],
      ['PATCH', '', { label: 'mine' }],
      ['POST', 'permission', { requestId: 'r', decision: 'deny' }],
      ['POST', 'undo', { toolUseId: 't' }],
    ]
    for (const [method, path, body] of writes) {
      const foreign = await answer(await team.call(method, `/api/jobs/${maiChat.id}${path === '' ? '' : `/${path}`}`, { ...asKenji, body }))
      expect({ path, ...foreign }).toEqual({ path, status: 404, body: path === '' || path === 'undo' ? foreign.body : NOT_FOUND })
      expect(foreign.status).toBe(404)
    }
    expect(team.team.getJob(maiChat.id)?.label).toBe(MARKER)
  })

  test('a private chat id answers byte for byte like a missing id, before the request itself is checked', async () => {
    const team = await teamApp()
    const aikoChat = await startChat(team, { cookie: await aiko(team) })
    await settled(team, aikoChat.id)
    const hiddenAnswer = { status: 404, text: JSON.stringify(NOT_FOUND) }
    const asks: Array<[string, string, unknown]> = [
      ['GET', '/log', undefined],
      ['GET', '/export.md', undefined],
      ['PATCH', '', { label: 'mine' }],
      ['POST', '/reply', { message: '' }],
      ['POST', '/reply', undefined],
    ]
    for (const init of [{ cookie: await kenji(team) }, { cookie: await mai(team) }]) {
      for (const [method, path, body] of asks) {
        const asked = async (id: string) => {
          const response = await team.call(method, `/api/jobs/${id}${path}`, { ...init, body })
          return { method, path, status: response.status, text: await response.text() }
        }
        expect(await asked('no-such-job')).toEqual({ method, path, ...hiddenAnswer })
        expect(await asked(aikoChat.id)).toEqual({ method, path, ...hiddenAnswer })
      }
    }
    expect(team.team.getJob(aikoChat.id)?.label).toBe(MARKER)
  })

  test('agents, reviews, asks and missing sources follow the chat they came from', async () => {
    const team = await teamApp()
    const aikoCookie = await aiko(team)
    const asKenji = { cookie: await kenji(team) }
    const chat = await startChat(team, { cookie: aikoCookie })
    await settled(team, chat.id)
    const agent = await startAgent(team, { cookie: aikoCookie }, { chat: chat.id })
    await settled(team, agent.id)
    const review = await startAgent(team, { cookie: aikoCookie }, { reviewOf: agent.id })
    await settled(team, review.id)
    Object.assign(team.team.getJob(review.id)!, { chatId: undefined })
    const standalone = await startAgent(team, asKenji, {})
    await settled(team, standalone.id)
    for (const job of [agent, review]) {
      expect((await team.call('GET', `/api/jobs/${job.id}/log`, asKenji)).status).toBe(404)
      expect((await team.call('GET', `/api/jobs/${job.id}/stream`, asKenji)).status).toBe(404)
      expect((await team.call('GET', `/api/jobs/${job.id}/log`, { cookie: aikoCookie })).status).toBe(200)
      expect(await answer(await team.call('POST', `/api/jobs/${job.id}/land`, asKenji))).toEqual({ status: 404, body: NOT_FOUND })
      expect(await answer(await team.call('POST', `/api/jobs/${job.id}/reviewed`, asKenji))).toEqual({ status: 404, body: NOT_FOUND })
    }
    const kenjiList = (await (await team.call('GET', '/api/jobs', asKenji)).json() as { jobs: JobRecord[] }).jobs.map(job => job.id)
    expect(kenjiList).toContain(standalone.id)
    expect(kenjiList).not.toContain(agent.id)
    expect(kenjiList).not.toContain(review.id)
    expect((await team.call('GET', `/api/jobs/${standalone.id}/log`, { cookie: aikoCookie })).status).toBe(200)

    Object.assign(team.team.getJob(agent.id)!, { chatId: 'gone-chat' })
    for (const init of [asKenji, { cookie: aikoCookie }]) expect((await team.call('GET', `/api/jobs/${agent.id}/log`, init)).status).toBe(404)
  })

  test('a review that records both a chat and a review target is read only by someone who reads both', async () => {
    const team = await teamApp()
    const aikoCookie = await aiko(team)
    const asKenji = { cookie: await kenji(team) }
    const chats = [await startChat(team, asKenji), await startChat(team, asKenji), await startChat(team, { cookie: aikoCookie })]
    for (const chat of chats) await settled(team, chat.id)
    const [kenjiChat, kenjiOther, aikoChat] = chats as [JobRecord, JobRecord, JobRecord]
    const aikoAgent = await startAgent(team, { cookie: aikoCookie }, { chat: aikoChat.id })
    const kenjiAgent = await startAgent(team, asKenji, { chat: kenjiOther.id })
    const review = await startAgent(team, asKenji, { chat: kenjiChat.id, reviewOf: kenjiAgent.id })
    for (const job of [aikoAgent, kenjiAgent, review]) await settled(team, job.id)
    const read = async (id: string, path: string) => {
      const response = await team.call('GET', `/api/jobs/${id}/${path}`, asKenji)
      return { path, status: response.status, text: await response.text() }
    }
    const listed = async () => (await (await team.call('GET', '/api/jobs', asKenji)).json() as { jobs: JobRecord[] }).jobs.map(job => job.id)
    for (const path of ['log', 'activity']) expect((await read(review.id, path)).status).toBe(200)
    expect(await listed()).toContain(review.id)
    for (const reviewOf of [aikoAgent.id, 'gone-job']) {
      Object.assign(team.team.getJob(review.id)!, { reviewOf })
      for (const path of ['log', 'activity']) expect({ reviewOf, ...(await read(review.id, path)) }).toEqual({ reviewOf, ...(await read('no-such-job', path)) })
      expect({ reviewOf, listed: (await listed()).includes(review.id) }).toEqual({ reviewOf, listed: false })
    }
  })

  test("an admin stops another person's turn by id and learns nothing from the answer", async () => {
    const team = await teamApp()
    const maiCookie = await mai(team)
    const asKenji = { cookie: await kenji(team) }
    const running = await startChat(team, { cookie: maiCookie }, 'fixture:slow')
    const finished = await startChat(team, { cookie: maiCookie })
    await settled(team, finished.id)
    const answers = await Promise.all([running.id, finished.id, 'no-such-job'].map(async id => answer(await team.call('POST', `/api/jobs/${id}/kill`, asKenji))))
    expect(answers).toEqual([{ status: 200, body: { ok: true } }, { status: 200, body: { ok: true } }, { status: 200, body: { ok: true } }])
    await settled(team, running.id)
    expect(team.team.getJob(running.id)?.status).not.toBe('running')
    expect((await team.call('POST', `/api/jobs/${finished.id}/kill`, { cookie: await team.signIn('lena@kumo.co', 'long-password-5') })).status).toBe(404)
  })

  test('the machine’s own Claude Code sessions belong to the owner only', async () => {
    const team = await teamApp()
    expect((await team.call('GET', '/api/sessions/external', { cookie: await kenji(team) })).status).toBe(404)
    expect((await team.call('GET', '/api/sessions/external', { bearer: team.bearer })).status).toBe(200)
  })

  test('team mode off still sees everything', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {})
    await settled(team, chat.id)
    expect((await team.call('GET', `/api/jobs/${chat.id}/thread`)).status).toBe(200)
    expect((await team.call('GET', '/api/sessions/external')).status).toBe(200)
  })
})

describe('attention follows the job it names', () => {
  test("an admin's attention never carries a review whose log is private, even when the review names the admin's own chat", async () => {
    const scratch = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'skd-own-attention-'))
    try {
      const attention = createAttentionStore(join(scratch, 'attention.json'))
      const team = await teamApp({ attention })
      const aikoCookie = await aiko(team)
      const asKenji = { cookie: await kenji(team) }
      const chats = [await startChat(team, asKenji), await startChat(team, asKenji), await startChat(team, { cookie: aikoCookie })]
      for (const chat of chats) await settled(team, chat.id)
      const [kenjiChat, kenjiOther, aikoChat] = chats as [JobRecord, JobRecord, JobRecord]
      const aikoAgent = await startAgent(team, { cookie: aikoCookie }, { chat: aikoChat.id })
      const kenjiAgent = await startAgent(team, asKenji, { chat: kenjiOther.id })
      const review = await startAgent(team, asKenji, { chat: kenjiChat.id, reviewOf: kenjiAgent.id })
      for (const job of [aikoAgent, kenjiAgent, review]) await settled(team, job.id)
      Object.assign(team.team.getJob(review.id)!, { reviewOf: aikoAgent.id })
      expect((await team.call('GET', `/api/jobs/${review.id}/log`, asKenji)).status).toBe(404)
      const raise = (job: JobRecord, title: string, command: string) => attention.raise({ key: attentionKey.permission(job.id, 'r1'), kind: 'permission', title, detail: 'x', command, chatId: chatOfJob(job), jobId: job.id, requestId: 'r1' })
      await raise(team.team.getJob(review.id)!, 'OKAPI-REVIEW-TITLE', 'cat OKAPI-REVIEW-COMMAND')
      await raise(team.team.getJob(kenjiChat.id)!, 'OWN-CHAT-TITLE', 'ls')
      expect(attention.list().filter(item => item.requestId === 'r1').map(item => [item.jobId, item.chatId])).toEqual([[review.id, kenjiChat.id], [kenjiChat.id, kenjiChat.id]])
      const listed = await (await team.call('GET', '/api/attention', asKenji)).text()
      const streamed = await firstEvent(await team.call('GET', '/api/attention/stream', asKenji))
      for (const [route, text] of [['list', listed], ['stream', streamed]] as const) {
        expect({ route, own: text.includes('OWN-CHAT-TITLE'), title: text.includes('OKAPI-REVIEW-TITLE'), command: text.includes('OKAPI-REVIEW-COMMAND') }).toEqual({ route, own: true, title: false, command: false })
      }
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  test('a member still sees the attention for their own chat, and only theirs', async () => {
    const team = await teamApp()
    const maiChat = await startChat(team, { cookie: await mai(team) })
    await settled(team, maiChat.id)
    const chat = team.team.getJob(maiChat.id)!
    const item: AttentionItem = { key: attentionKey.permission(chat.id, 'r1'), kind: 'permission', title: 'x', detail: 'x', command: null, chatId: chatOfJob(chat), jobId: chat.id, requestId: 'r1', createdAt: 1 }
    const member = (userId: string): Principal => ({ via: 'session', role: 'biz', userId, user: null, sessionId: null, turn: null, chatId: null })
    const seen = (userId: string) => attentionFor(member(userId), [item], id => team.team.getJob(id)).length
    expect([seen('u-2'), seen('u-5')]).toEqual([1, 0])
  })
})

describe('project memory follows who can read each agent', () => {
  test("a chat's project memory lists only the agents its owner can read", async () => {
    const team = await teamApp()
    const aikoCookie = await aiko(team)
    const asKenji = { cookie: await kenji(team) }
    const repo = await gitRepo(team)
    const chats = [await startChat(team, asKenji), await startChat(team, asKenji), await startChat(team, { cookie: aikoCookie }), await startChat(team, { cookie: aikoCookie })]
    for (const chat of chats) await settled(team, chat.id)
    const [kenjiChat, kenjiHere, aikoChat, aikoHere] = chats as [JobRecord, JobRecord, JobRecord, JobRecord]
    const agents = [await startAgent(team, asKenji, { chat: kenjiChat.id, cwd: repo, label: 'KENJI-AGENT' }), await startAgent(team, { cookie: aikoCookie }, { chat: aikoChat.id, cwd: repo, label: 'OKAPI-AIKO-AGENT' })]
    for (const agent of agents) await settled(team, agent.id)
    const memoryOf = async (chat: JobRecord, init: Init) => {
      Object.assign(team.team.getJob(chat.id)!, { project: repo })
      const before = team.resolved.length
      expect((await team.call('POST', `/api/jobs/${chat.id}/reply`, { ...init, body: { message: 'go on' } })).status).toBe(200)
      await settled(team, chat.id)
      return team.resolved.slice(before).map(entry => entry.params.coreRules ?? '').join('\n')
    }
    const kenjiMemory = await memoryOf(kenjiHere, asKenji)
    const aikoMemory = await memoryOf(aikoHere, { cookie: aikoCookie })
    expect({ own: kenjiMemory.includes('agent KENJI-AGENT'), other: kenjiMemory.includes('OKAPI-AIKO-AGENT') }).toEqual({ own: true, other: false })
    expect({ own: aikoMemory.includes('agent OKAPI-AIKO-AGENT'), other: aikoMemory.includes('KENJI-AGENT') }).toEqual({ own: true, other: false })
  })
})

describe('History marks a chat waiting only for what its viewer can read', () => {
  test("a private review's permission item never marks the admin's own chat as waiting", async () => {
    const scratch = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'skd-own-waiting-'))
    try {
      const attention = createAttentionStore(join(scratch, 'attention.json'))
      const team = await teamApp({ attention })
      const aikoCookie = await aiko(team)
      const asKenji = { cookie: await kenji(team) }
      const chats = [await startChat(team, asKenji), await startChat(team, asKenji), await startChat(team, { cookie: aikoCookie })]
      for (const chat of chats) await settled(team, chat.id)
      const [kenjiChat, kenjiOther, aikoChat] = chats as [JobRecord, JobRecord, JobRecord]
      const aikoAgent = await startAgent(team, { cookie: aikoCookie }, { chat: aikoChat.id })
      const kenjiAgent = await startAgent(team, asKenji, { chat: kenjiOther.id })
      const review = await startAgent(team, asKenji, { chat: kenjiChat.id, reviewOf: kenjiAgent.id })
      for (const job of [aikoAgent, kenjiAgent, review]) await settled(team, job.id)
      Object.assign(team.team.getJob(review.id)!, { reviewOf: aikoAgent.id })
      const raise = (job: JobRecord) => attention.raise({ key: attentionKey.permission(job.id, 'r1'), kind: 'permission', title: 't', detail: 'x', command: 'ls', chatId: chatOfJob(job), jobId: job.id, requestId: 'r1' })
      const waiting = async () => ((await (await team.call('GET', '/api/history', asKenji)).json()) as { items: Array<{ id: string; waiting?: true }> }).items.find(item => item.id === kenjiChat.id)?.waiting
      await raise(team.team.getJob(review.id)!)
      expect(await waiting()).toBeUndefined()
      await raise(team.team.getJob(kenjiChat.id)!)
      expect(await waiting()).toBe(true)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
})

describe('team mode never works out a Chat home from chat folders', () => {
  test("a private chat folder becomes nobody's Chat home, not even its owner's", async () => {
    const team = await teamApp()
    const aikoCookie = await aiko(team)
    const folder = join(team.home, 'OKAPI-PRIVATE-FOLDER')
    await mkdir(folder)
    await writeFile(join(folder, 'OKAPI-NOTES.md'), 'x')
    const started = await team.call('POST', '/api/jobs', { cookie: aikoCookie, body: { purpose: 'chat', engine: 'claude', cwd: folder, prompt: MARKER, label: MARKER } })
    expect(started.status).toBe(200)
    await settled(team, (await started.json() as JobRecord).id)
    await writeConfig({ chatHome: null })
    const asKenji = { cookie: await kenji(team) }
    expect(await answer(await team.call('GET', '/api/chat/home', asKenji))).toEqual({ status: 200, body: { ok: false, reason: 'none' } })
    expect(await answer(await team.call('GET', '/api/projects/repos', asKenji))).toEqual({ status: 200, body: { home: null, repos: [], truncated: false } })
    expect(await (await team.call('GET', '/api/chat/files?root=', asKenji)).text()).not.toContain('OKAPI')
    expect(await answer(await team.call('GET', '/api/chat/home', { cookie: aikoCookie }))).toEqual({ status: 200, body: { ok: false, reason: 'none' } })
  })
})

describe('history reads the terminal list once', () => {
  test('a terminal opened while history is being answered never shows its title, folder or session to someone else', async () => {
    const team = await teamApp()
    const aikoChat = await startChat(team, { cookie: await aiko(team) })
    await settled(team, aikoChat.id)
    const late: TerminalRecord = { id: 'late-terminal', engine: 'claude', cwd: join(team.home, 'OKAPI-FOLDER'), pid: 1, createdAt: Date.now(), title: 'OKAPI-TITLE', sessionId: 'OKAPI-SESSION', owner: 'u-1', sourceChat: aikoChat.id }
    let calls = 0
    const history = new Elysia().use(historyRoutes({
      manager: { listJobs: () => team.team.listJobs(), getJob: id => team.team.getJob(id) },
      registry: { list: () => ++calls < 3 ? [] : [late], ended: () => [] },
    }))
    const response = await history.handle(new Request('http://127.0.0.1:7777/api/history', { headers: { cookie: await kenji(team) } }))
    expect(response.status).toBe(200)
    const text = await response.text()
    for (const secret of ['OKAPI-TITLE', 'OKAPI-FOLDER', 'OKAPI-SESSION']) expect({ secret, leaked: text.includes(secret) }).toEqual({ secret, leaked: false })
    expect(calls).toBe(1)
  })
})

describe('chat file lists hide chats the same way for everyone', () => {
  test('a member gets the same 404 for another person’s chat and for a missing one', async () => {
    const team = await teamApp()
    const aikoChat = await startChat(team, { cookie: await aiko(team) })
    await settled(team, aikoChat.id)
    const asMai = { cookie: await mai(team) }
    const files = async (root: string) => {
      const response = await team.call('GET', `/api/chat/files?root=${root}`, asMai)
      return { status: response.status, text: await response.text() }
    }
    const missing = await files('no-such-job')
    expect(missing).toEqual({ status: 404, text: JSON.stringify(NOT_FOUND) })
    expect(await files(aikoChat.id)).toEqual(missing)
  })
})

describe('Studio runs follow the chat that started them', () => {
  test("another person's run answers 404 everywhere but stop, and stop says nothing", async () => {
    const team = await teamApp()
    const aikoCookie = await aiko(team)
    const asKenji = { cookie: await kenji(team) }
    const chat = await startChat(team, { cookie: aikoCookie })
    await settled(team, chat.id)
    const started = await team.call('POST', '/api/studio/runs', { bearer: team.bearer, body: { cwd: await gitRepo(team), request: MARKER, label: MARKER, chat: chat.id } })
    expect(started.status).toBe(200)
    const run = await started.json() as { id: string; status: string }
    for (const path of ['', '/steps/plan']) expect((await team.call('GET', `/api/studio/runs/${run.id}${path}`, asKenji)).status).toBe(404)
    expect(await answer(await team.call('GET', `/api/studio/runs/${run.id}`, asKenji))).toEqual(await answer(await team.call('GET', '/api/studio/runs/no-such-run', asKenji)))
    expect(await (await team.call('GET', '/api/studio/runs', asKenji)).text()).not.toContain(run.id)
    expect(await firstEvent(await team.call('GET', `/api/studio/events?chat=${chat.id}`, asKenji))).not.toContain(run.id)
    expect(await firstEvent(await team.call('GET', `/api/studio/events?chat=${chat.id}`, { cookie: aikoCookie }))).toContain(run.id)
    expect(await answer(await team.call('POST', `/api/studio/runs/${run.id}/approve`, { ...asKenji, body: {} }))).toEqual({ status: 404, body: { error: 'Run not found' } })
    expect(await answer(await team.call('POST', `/api/studio/runs/${run.id}/stop`, asKenji))).toEqual({ status: 200, body: { ok: true } })
    expect(await answer(await team.call('POST', '/api/studio/runs/no-such-run/stop', asKenji))).toEqual({ status: 200, body: { ok: true } })
    expect((await (await team.call('GET', `/api/studio/runs/${run.id}`, { cookie: aikoCookie })).json() as { status: string }).status).toBe('stopped')
    const second = await (await team.call('POST', '/api/studio/runs', { bearer: team.bearer, body: { cwd: await gitRepo(team), request: MARKER, label: MARKER, chat: chat.id } })).json() as { id: string }
    const own = await answer(await team.call('POST', `/api/studio/runs/${second.id}/stop`, { cookie: aikoCookie }))
    expect({ status: own.status, id: (own.body as { id: string }).id }).toEqual({ status: 200, id: second.id })
  })

  test('a run started from a chat can’t be saved as a shared workflow, and a run from no chat still can', async () => {
    const team = await teamApp()
    const aikoCookie = await aiko(team)
    const browser = { cookie: aikoCookie, headers: { 'sec-fetch-site': 'same-origin' } }
    const chat = await startChat(team, { cookie: aikoCookie })
    await settled(team, chat.id)
    const fromChat = await (await team.call('POST', '/api/studio/runs', { bearer: team.bearer, body: { cwd: await gitRepo(team), request: MARKER, label: MARKER, chat: chat.id } })).json() as { id: string }
    expect(await answer(await team.call('POST', `/api/studio/runs/${fromChat.id}/save`, browser))).toEqual({ status: 409, body: { error: PRIVATE_RUN_SAVE } })
    expect(await (await team.call('GET', '/api/studio/workflows', { bearer: team.bearer })).text()).not.toContain(MARKER)
    const loose = await (await team.call('POST', '/api/studio/runs', { bearer: team.bearer, body: { cwd: await gitRepo(team), request: 'plain', label: 'Plain run' } })).json() as { id: string }
    expect((await team.call('POST', `/api/studio/runs/${loose.id}/save`, browser)).status).toBe(200)
    const sessionId = crypto.randomUUID()
    Object.assign(team.team.getJob(chat.id)!, { sessionId })
    const terminals = await Promise.all([{}, { resumeSessionId: sessionId }].map(async extra => (await (await team.call('POST', '/api/terminals', { bearer: team.bearer, body: { engine: 'claude', cwd: team.home, ...extra } })).json() as { id: string }).id))
    try {
      const saved = await Promise.all(terminals.map(async (terminalId, index) => {
        const run = await (await team.call('POST', '/api/studio/runs', { bearer: team.bearer, body: { cwd: await gitRepo(team), request: 'from a terminal', label: `Terminal run ${index}`, terminalId } })).json() as { id: string }
        return (await team.call('POST', `/api/studio/runs/${run.id}/save`, browser)).status
      }))
      expect(saved).toEqual([200, 409])
    } finally {
      for (const id of terminals) await team.call('DELETE', `/api/terminals/${id}`, { bearer: team.bearer })
    }
  })

  test("stopping a person's work also stops a run started from a terminal that resumed their chat", async () => {
    const team = await teamApp()
    const asKenji = { cookie: await kenji(team) }
    const chat = await startChat(team, asKenji)
    await settled(team, chat.id)
    const sessionId = crypto.randomUUID()
    Object.assign(team.team.getJob(chat.id)!, { sessionId })
    const { id: terminalId } = await (await team.call('POST', '/api/terminals', { ...asKenji, body: { engine: 'claude', cwd: team.home, resumeSessionId: sessionId } })).json() as { id: string }
    try {
      const run = await (await team.call('POST', '/api/studio/runs', { ...asKenji, body: { cwd: await gitRepo(team), request: MARKER, label: MARKER, terminalId } })).json() as { id: string; sourceChat?: string }
      expect(run.sourceChat).toBe(chat.id)
      const kenjiRow = async () => ((await (await team.call('GET', '/api/users', { bearer: team.bearer })).json()) as { users: Array<{ id: string; running: number }> }).users.find(user => user.id === 'u-4')!
      expect((await kenjiRow()).running).toBeGreaterThanOrEqual(1)
      const stopped = await answer(await team.call('POST', '/api/users/u-4/stop-turns', { bearer: team.bearer }))
      expect(stopped.status).toBe(200)
      expect((stopped.body as { stopped: number }).stopped).toBeGreaterThanOrEqual(1)
      expect((await (await team.call('GET', `/api/studio/runs/${run.id}`, asKenji)).json() as { status: string }).status).toBe('stopped')
    } finally {
      await team.call('DELETE', `/api/terminals/${terminalId}`, { bearer: team.bearer })
    }
  })

  test('with team mode off, a run may name a chat and a terminal from another chat, as before', async () => {
    const team = await teamApp({ on: false })
    const first = await startChat(team, {})
    await settled(team, first.id)
    const second = await startChat(team, {})
    await settled(team, second.id)
    const sessionId = crypto.randomUUID()
    Object.assign(team.team.getJob(first.id)!, { sessionId })
    const opened = await team.call('POST', '/api/terminals', { body: { engine: 'claude', cwd: team.home, resumeSessionId: sessionId } })
    expect(opened.status).toBe(200)
    const { id } = await opened.json() as { id: string }
    try {
      const started = await team.call('POST', '/api/studio/runs', { body: { cwd: await gitRepo(team), request: 'x', label: 'x', chat: second.id, terminalId: id } })
      expect(started.status).toBe(200)
    } finally {
      await team.call('DELETE', `/api/terminals/${id}`)
    }
  })

  test("a run can't borrow another person's private terminal", async () => {
    const team = await teamApp()
    const asKenji = { cookie: await kenji(team) }
    const kenjiChat = await startChat(team, asKenji)
    await settled(team, kenjiChat.id)
    const aikoChat = await startChat(team, { cookie: await aiko(team) })
    await settled(team, aikoChat.id)
    const sessionId = crypto.randomUUID()
    Object.assign(team.team.getJob(aikoChat.id)!, { sessionId })
    const terminal = await team.call('POST', '/api/terminals', { bearer: team.bearer, body: { engine: 'claude', cwd: team.home, resumeSessionId: sessionId } })
    expect(terminal.status).toBe(200)
    const { id } = await terminal.json() as { id: string }
    try {
      const body = (terminalId: string) => ({ cwd: team.home, request: 'x', label: 'x', chat: kenjiChat.id, terminalId })
      const borrowed = await answer(await team.call('POST', '/api/studio/runs', { ...asKenji, body: body(id) }))
      const unknown = await answer(await team.call('POST', '/api/studio/runs', { ...asKenji, body: body('no-such-terminal') }))
      expect(borrowed).toEqual({ status: 404, body: { error: 'terminal not found' } })
      expect(unknown).toEqual(borrowed)
    } finally {
      await team.call('DELETE', `/api/terminals/${id}`, { bearer: team.bearer })
    }
  })
})

describe('terminals that resume a chat follow that chat', () => {
  test("an agent can't name another person's private terminal, and a job tied to one never shows its session", async () => {
    const team = await teamApp()
    const asKenji = { cookie: await kenji(team) }
    const kenjiChat = await startChat(team, asKenji)
    await settled(team, kenjiChat.id)
    const aikoChat = await startChat(team, { cookie: await aiko(team) })
    await settled(team, aikoChat.id)
    const sessionId = crypto.randomUUID()
    Object.assign(team.team.getJob(aikoChat.id)!, { sessionId })
    const opened = await team.call('POST', '/api/terminals', { bearer: team.bearer, body: { engine: 'claude', cwd: team.home, resumeSessionId: sessionId } })
    const { id } = await opened.json() as { id: string }
    try {
      const named = await answer(await team.call('POST', '/api/jobs', { ...asKenji, body: { engine: 'claude', cwd: await gitRepo(team), prompt: 'x', label: 'x', chatId: kenjiChat.id, terminalId: id } }))
      const unknown = await answer(await team.call('POST', '/api/jobs', { ...asKenji, body: { engine: 'claude', cwd: await gitRepo(team), prompt: 'x', label: 'x', chatId: kenjiChat.id, terminalId: 'no-such-terminal' } }))
      expect(named).toEqual({ status: 404, body: NOT_FOUND })
      expect(unknown).toEqual(named)
      const agent = await startAgent(team, asKenji, { chatId: kenjiChat.id })
      Object.assign(team.team.getJob(agent.id)!, { terminalId: id })
      const listed = await (await team.call('GET', '/api/jobs', asKenji)).text()
      expect(listed).not.toContain(agent.id)
      expect(listed).not.toContain(sessionId)
    } finally {
      await team.call('DELETE', `/api/terminals/${id}`, { bearer: team.bearer })
    }
  })

  test("an admin sees a private row, can stop it, but can't read or resume it", async () => {
    const team = await teamApp()
    const asKenji = { cookie: await kenji(team) }
    const aikoCookie = await aiko(team)
    const chat = await startChat(team, { cookie: aikoCookie })
    await settled(team, chat.id)
    const sessionId = crypto.randomUUID()
    Object.assign(team.team.getJob(chat.id)!, { sessionId })
    const opened = await team.call('POST', '/api/terminals', { cookie: aikoCookie, body: { engine: 'claude', cwd: team.home, resumeSessionId: sessionId, title: MARKER } })
    expect(opened.status).toBe(200)
    const { id, sourceChat } = await opened.json() as { id: string; sourceChat?: string }
    expect(sourceChat).toBe(chat.id)
    const listed = (await (await team.call('GET', '/api/terminals', asKenji)).json() as { sessions: Array<Record<string, unknown>> }).sessions.find(row => row.id === id)
    expect(listed).toEqual({ id, owner: 'u-1', engine: 'claude', createdAt: expect.any(Number), private: true })
    const history = await (await team.call('GET', '/api/history', asKenji)).text()
    expect(history).not.toContain(MARKER)
    expect(history).not.toContain(sessionId)
    expect((await team.call('GET', `/api/terminals/${id}/thread`, asKenji)).status).toBe(404)
    expect((await team.call('PATCH', `/api/terminals/${id}`, { ...asKenji, body: { title: 'peek' } })).status).toBe(404)
    expect((await team.call('GET', `/api/terminals/${id}/thread`, { cookie: aikoCookie })).status).toBe(200)
    const resumed = await answer(await team.call('POST', '/api/terminals', { ...asKenji, body: { engine: 'claude', cwd: team.home, resumeSessionId: sessionId } }))
    const unknown = await answer(await team.call('POST', '/api/terminals', { ...asKenji, body: { engine: 'claude', cwd: team.home, resumeSessionId: crypto.randomUUID() } }))
    expect(resumed).toEqual({ status: 404, body: { error: 'session not found' } })
    expect(unknown).toEqual(resumed)
    expect((await team.call('GET', `/api/outcomes?terminal=${id}`, asKenji)).status).toBe(404)
    expect(await answer(await team.call('GET', `/api/outcomes?terminal=${id}`, asKenji))).toEqual(await answer(await team.call('GET', '/api/outcomes?terminal=no-such-terminal', asKenji)))
    expect((await team.call('DELETE', `/api/terminals/${id}`, asKenji)).status).toBe(200)
  })

  test('the session picker hides chats the caller cannot read and machine sessions from everyone but the owner', async () => {
    const config = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'skd-claude-'))
    const previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = config
    try {
      const team = await teamApp()
      await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
      const chat = await startChat(team, { cookie: await aiko(team) })
      await settled(team, chat.id)
      const chatSession = crypto.randomUUID()
      const machineSession = crypto.randomUUID()
      Object.assign(team.team.getJob(chat.id)!, { sessionId: chatSession })
      const folder = join(config, 'projects', projectSlug(team.home))
      await mkdir(folder, { recursive: true })
      for (const id of [chatSession, machineSession]) await writeFile(join(folder, `${id}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: `${MARKER} ${id}` } })}\n`)
      const ids = async (init: Init) => ((await (await team.call('GET', `/api/terminals/sessions?cwd=${encodeURIComponent(team.home)}`, init)).json()) as { sessions: Array<{ id: string }> }).sessions.map(session => session.id).sort()
      expect(await ids({ bearer: team.bearer })).toEqual([chatSession, machineSession].sort())
      expect(await ids({ cookie: await kenji(team) })).toEqual([])
      expect(await ids({ cookie: await ravi(team) })).toEqual([])
      expect((await team.call('GET', `/api/terminals/sessions?cwd=${encodeURIComponent(team.home)}`, { cookie: await mai(team) })).status).toBe(403)
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = previous
      await rm(config, { recursive: true, force: true })
    }
  })
})
