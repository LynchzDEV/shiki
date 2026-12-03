import { afterEach, describe, expect, test } from 'bun:test'

import { createBotStore, type Bot } from '../server/bots'
import type { JobRecord } from '../server/jobs'
import type { PageRow } from '../server/pages'
import { closeTeamApps, GROUP_SEED, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

const PASSWORDS: Record<string, string> = { aiko: 'long-password-1', mai: 'long-password-2', ravi: 'long-password-3', lena: 'long-password-5' }
const SALES_BOARD_HTML = '<!doctype html><title>Sales board</title><h1>Q3</h1>\n'

type Init = { cookie?: string; bearer?: string }
type Setup = TeamApp & { as(who: string): Promise<Init> }
type Shown = { page: PageRow; version: { id: string; strict: boolean }; html: string }

function botFixture(overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot {
  return {
    description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, apps: [], projects: [], roles: ['biz', 'po', 'dev'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  }
}

async function setup(): Promise<Setup> {
  const t = await teamApp({ seed: GROUP_SEED })
  const cookies = new Map<string, string>()
  const as = async (who: string) => ({ cookie: cookies.get(who) ?? cookies.set(who, await t.signIn(`${who}@kumo.co`, PASSWORDS[who]!)).get(who)! })
  return { ...t, as }
}

async function jobsOf(t: Setup, chat: string): Promise<JobRecord[]> {
  return t.team.listJobs().filter(job => job.id === chat || job.threadRoot === chat || job.chatId === chat)
}

async function idle(t: Setup, chat: string): Promise<void> {
  const deadline = Date.now() + 8000
  while ((await jobsOf(t, chat)).some((job) => job.status === 'running')) {
    if (Date.now() > deadline) throw new Error(`chat ${chat} stayed busy`)
    await Bun.sleep(25)
  }
}

async function pages(t: Setup, init: Init): Promise<PageRow[]> {
  return ((await (await t.call('GET', '/api/pages', init)).json()) as { pages: PageRow[] }).pages
}

async function rowOf(t: Setup, init: Init, chat: string, ready: (row: PageRow) => boolean = () => true): Promise<PageRow> {
  const deadline = Date.now() + 8000
  for (;;) {
    const row = (await pages(t, init)).find((candidate) => candidate.chat.id === chat && ready(candidate))
    if (row !== undefined) return row
    if (Date.now() > deadline) throw new Error(`no page for chat ${chat}`)
    await Bun.sleep(25)
  }
}

async function startChat(t: Setup, init: Init, prompt: string): Promise<string> {
  const started = await t.call('POST', '/api/jobs', { ...init, body: { purpose: 'chat', engine: 'claude', cwd: t.home, prompt } })
  expect(started.status).toBe(200)
  const { id } = await started.json() as { id: string }
  await idle(t, id)
  return id
}

describe('pages in team mode', () => {
  test('everyone sees only their own pages, admins and the CLI token included, and a deleted chat takes its pages along', async () => {
    const t = await setup()
    const mai = await t.as('mai')
    const lena = await t.as('lena')
    const maiChat = await startChat(t, mai, 'fixture:page')
    const lenaChat = await startChat(t, lena, 'fixture:page')
    const maiRow = await rowOf(t, mai, maiChat)
    await rowOf(t, lena, lenaChat)

    expect(maiRow.title).toBe('Sales board')
    expect((await pages(t, mai)).map((row) => row.chat.id)).toEqual([maiChat])
    const shown = await (await t.call('GET', `/api/pages/${maiRow.id}`, mai)).json() as Shown
    expect(shown.html).toBe(SALES_BOARD_HTML)
    const aikoChat = await startChat(t, await t.as('aiko'), 'fixture:page')
    await rowOf(t, await t.as('aiko'), aikoChat)
    for (const init of [await t.as('aiko'), { bearer: t.bearer }]) expect((await pages(t, init)).map((row) => row.chat.id)).toEqual([aikoChat])
    for (const init of [await t.as('aiko'), { bearer: t.bearer }]) {
      const hidden = await t.call('GET', `/api/pages/${maiRow.id}`, init)
      expect({ status: hidden.status, body: await hidden.json() }).toEqual({ status: 404, body: { error: 'page not found' } })
    }
    const refused = await t.call('GET', `/api/pages/${maiRow.id}`, lena)
    expect(refused.status).toBe(404)
    expect(await refused.json()).toEqual({ error: 'page not found' })

    expect((await t.call('POST', `/api/jobs/${maiChat}/reply`, { ...mai, body: { message: 'fixture:page' } })).status).toBe(200)
    await idle(t, maiChat)
    const revised = await rowOf(t, mai, maiChat, (row) => row.versions.length === 2)
    expect(revised.id).toBe(`${maiChat}.1`)
    expect((await pages(t, mai)).filter((row) => row.chat.id === maiChat)).toHaveLength(1)

    expect((await t.call('PATCH', `/api/jobs/${maiChat}`, { ...mai, body: { deleted: true } })).status).toBe(200)
    for (const init of [mai, await t.as('aiko')]) expect((await pages(t, init)).map((row) => row.chat.id)).not.toContain(maiChat)
    expect((await t.call('GET', `/api/pages/${maiRow.id}`, mai)).status).toBe(404)
  })

  test('an untitled page takes its chat title, and an unclosed last block of a finished turn counts', async () => {
    const t = await setup()
    const mai = await t.as('mai')
    const untitled = await startChat(t, mai, 'fixture:page-untitled')
    const deadline = Date.now() + 8000
    let seen: { title?: string; label?: string } = {}
    for (;;) {
      const row = (await pages(t, mai)).find((candidate) => candidate.chat.id === untitled)
      const label = (await jobsOf(t, untitled)).find((job) => job.id === untitled)?.label
      seen = { title: row?.title, label }
      if (row !== undefined && row.title === label) break
      if (Date.now() > deadline) throw new Error(`untitled row never matched its chat: ${JSON.stringify(seen)}`)
      await Bun.sleep(25)
    }
    const unclosed = await startChat(t, mai, 'fixture:page-unclosed')
    expect((await rowOf(t, mai, unclosed)).title).toBe('Draft board')
  })

  test('group pages are strict and readable by the group, and go with the group', async () => {
    const t = await setup()
    const store = createBotStore()
    await store.save(botFixture({ id: 'm', name: 'Market research' }))
    await store.save(botFixture({ id: 'b', name: 'Biz grill bot', look: { kind: 'kitsune', palette: 'peach' } }))
    const mai = await t.as('mai')
    const lena = await t.as('lena')
    const made = await t.call('POST', '/api/groups', { ...mai, body: { bots: ['m', 'b'], people: ['lena@kumo.co'], name: 'Q3 launch review' } })
    expect(made.status).toBe(201)
    const group = (await made.json() as { id: string }).id
    const started = await t.call('POST', `/api/groups/${group}/chats`, { ...mai, body: { message: '@Biz grill bot fixture:page' } })
    expect(started.status).toBe(201)
    const chat = (await started.json() as { chat: string }).chat
    await idle(t, chat)

    for (const init of [mai, lena]) {
      const row = await rowOf(t, init, chat)
      expect(row.versions.every((version) => version.strict)).toBe(true)
    }
    expect((await pages(t, await t.as('ravi'))).map((row) => row.chat.id)).not.toContain(chat)

    expect((await pages(t, await t.as('aiko'))).map((row) => row.chat.id)).not.toContain(chat)
    expect((await t.call('DELETE', `/api/groups/${group}`, mai)).status).toBe(200)
    for (const init of [mai, lena]) expect((await pages(t, init)).map((row) => row.chat.id)).not.toContain(chat)
  })
})
