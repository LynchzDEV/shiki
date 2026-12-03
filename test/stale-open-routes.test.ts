import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { attentionKey, createAttentionStore } from '../server/attention'
import type { JobRecord } from '../server/jobs'
import { PAGE_NOT_FOUND } from '../server/pages'
import { admitNextAsOpen, answer, gitRepo, NOT_FOUND, pageId, saveBot, settled, signIn, startChat } from './support/stale-open'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

setDefaultTimeout(30_000)

let team: TeamApp
let scratch: string
let maiChat: JobRecord
let aikoChat: JobRecord
let run: string
let page: string
let group: string
let terminal: string

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'skd-stale-open-'))
  const attention = createAttentionStore(join(scratch, 'attention.json'))
  team = await teamApp({ attention })
  const asMai = { cookie: await signIn(team, 'mai') }
  const asAiko = { cookie: await signIn(team, 'aiko') }
  for (const id of ['one', 'two', 'three']) await saveBot(id)
  maiChat = await startChat(team, asMai, { prompt: 'fixture:page' })
  expect((await startChat(team, asMai, { bot: 'three' })).bot).toBe('three')
  attention.raise({ key: attentionKey.permission(maiChat.id, 'r1'), kind: 'permission', title: 't', detail: 'x', command: 'ls', chatId: maiChat.id, jobId: maiChat.id, requestId: 'r1' })
  aikoChat = await startChat(team, asAiko)
  const started = await team.call('POST', '/api/studio/runs', { bearer: team.bearer, body: { cwd: await gitRepo(team), request: 'look', label: 'Okapi run', chat: aikoChat.id } })
  expect(started.status).toBe(200)
  run = (await started.json() as { id: string }).id
  page = await pageId(team, asMai, maiChat.id)
  group = (await (await team.call('POST', '/api/groups', { ...asMai, body: { bots: ['one', 'two'], name: 'Pair' } })).json() as { id: string }).id
  const groupChat = (await (await team.call('POST', `/api/groups/${group}/chats`, { ...asMai, body: { message: 'hello' } })).json() as { chat: string }).chat
  await settled(team, groupChat)
  expect((await team.call('DELETE', '/api/bots/three', asAiko)).status).toBe(200)
  expect((await team.call('PUT', '/api/roster', { ...asAiko, body: { pinned: ['three'] } })).status).toBe(200)
  terminal = ((await (await team.call('POST', '/api/terminals', { ...asAiko, body: { engine: 'claude', cwd: team.home } })).json()) as { id: string }).id
})

afterAll(async () => {
  await team.call('DELETE', `/api/terminals/${terminal}`, { bearer: team.bearer })
  await closeTeamApps()
  await rm(scratch, { recursive: true, force: true })
})

const stale = (method: string, path: string, body?: unknown) => {
  admitNextAsOpen(team.team)
  return team.call(method, path, body === undefined ? {} : { body })
}

describe('a request let in while team mode was off reads nothing once it is on', () => {
  for (const path of ['thread', 'stream', 'log', 'export.md', 'activity', 'commands', 'queue', 'live']) {
    test(`a chat's ${path}`, async () => {
      expect(await answer(await stale('GET', `/api/jobs/${maiChat.id}/${path}`))).toEqual({ status: 404, body: NOT_FOUND })
    })
  }

  test("a chat's project files", async () => {
    expect(await answer(await stale('GET', `/api/chat/files?root=${maiChat.id}`))).toEqual({ status: 404, body: NOT_FOUND })
  })

  test("a chat's bot asks", async () => {
    expect((await stale('GET', `/api/bots/asks?chat=${maiChat.id}`)).status).toBe(404)
  })

  for (const [path, of] of [['/api/jobs', 'chat'], ['/api/history', 'chat'], ['/api/pages', 'chat'], ['/api/attention', 'chat'], ['/api/studio/runs', 'run']] as const) {
    test(`the list at ${path}`, async () => {
      expect((await (await stale('GET', path)).text()).includes(of === 'run' ? run : maiChat.id)).toBe(false)
    })
  }

  test('a page', async () => {
    expect(await answer(await stale('GET', `/api/pages/${page}`))).toEqual({ status: 404, body: { error: PAGE_NOT_FOUND } })
  })

  test('a run', async () => {
    expect(await answer(await stale('GET', `/api/studio/runs/${run}`))).toEqual({ status: 404, body: { error: 'Run not found' } })
  })

  test('a run started from a chat', async () => {
    expect(await answer(await stale('POST', '/api/studio/runs', { cwd: await gitRepo(team), request: 'look', label: 'Stale run', chat: aikoChat.id }))).toEqual({ status: 404, body: NOT_FOUND })
  })

  test('an agent started from a chat', async () => {
    expect(await answer(await stale('POST', '/api/jobs', { engine: 'claude', cwd: await gitRepo(team), prompt: 'look', label: 'Agent', chat: maiChat.id }))).toEqual({ status: 404, body: NOT_FOUND })
  })

  test("a group's chat count", async () => {
    expect(((await (await stale('GET', '/api/groups')).json()) as { groups: Array<{ chats: number }> }).groups.map(shown => shown.chats)).toEqual([0])
  })

  test('a new group chat', async () => {
    expect((await stale('POST', `/api/groups/${group}/chats`, { message: 'again' })).status).toBe(404)
  })

  test('a bot ask from a chat', async () => {
    expect(await answer(await stale('POST', '/api/bots/ask', { bot: 'one', question: 'q', chat: maiChat.id }))).toEqual({ status: 404, body: NOT_FOUND })
  })

  test('a terminal in the list', async () => {
    const listed = ((await (await stale('GET', '/api/terminals')).json()) as { sessions: Array<{ id: string; private?: boolean }> }).sessions
    expect(listed.find(entry => entry.id === terminal)?.private).toBe(true)
  })

  test("a terminal's transcript", async () => {
    expect((await stale('GET', `/api/terminals/${terminal}/thread`)).status).toBe(404)
  })

  test('a removed bot pinned for its chats', async () => {
    expect(((await (await stale('GET', '/api/roster')).json()) as { pinned: string[] }).pinned).toEqual([])
  })
})
