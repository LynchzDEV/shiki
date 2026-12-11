import { afterEach, describe, expect, test } from 'bun:test'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { createBotStore, type Bot } from '../server/bots'
import { allowMember } from '../server/gate'
import { createGroupStore } from '../server/groups'
import type { JobRecord } from '../server/jobs'
import { closeTeamApps, GROUP_SEED, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

const PASSWORDS: Record<string, string> = { aiko: 'long-password-1', mai: 'long-password-2', ravi: 'long-password-3', ken: 'long-password-4', lena: 'long-password-5' }

function botFixture(overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot {
  return {
    description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['biz', 'po', 'dev'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  }
}

type Setup = TeamApp & { as(who: string): Promise<string> }

async function setup(options: { on?: boolean } = {}): Promise<Setup> {
  const t = await teamApp({ seed: GROUP_SEED, ...options })
  const store = createBotStore()
  await store.save(botFixture({ id: 'm', name: 'Market research' }))
  await store.save(botFixture({ id: 'b', name: 'Biz grill bot', look: { kind: 'kitsune', palette: 'peach' } }))
  await store.save(botFixture({ id: 's', name: 'Super Dev', look: { kind: 'hoshi', palette: 'lilac' } }))
  const cookies = new Map<string, string>()
  const as = async (who: string) => cookies.get(who) ?? cookies.set(who, await t.signIn(`${who}@kumo.co`, PASSWORDS[who]!)).get(who)!
  return { ...t, as }
}

const json = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })

async function makeGroup(t: Setup, who = 'mai', body: Record<string, unknown> = { bots: ['m', 'b', 's'], people: ['lena@kumo.co'], name: 'Q3 launch review' }): Promise<string> {
  const made = await json(await t.call('POST', '/api/groups', { cookie: who === 'open' ? undefined : await t.as(who), body }))
  if (made.status !== 201) throw new Error(JSON.stringify(made))
  return made.body.id as string
}

async function idle(t: Setup, chat: string): Promise<void> {
  const deadline = Date.now() + 8000
  for (;;) {
    const running = t.team.getJob(chat) !== undefined && (await allJobs(t)).some(job => job.threadRoot === chat && job.status === 'running')
    if (!running) return
    if (Date.now() > deadline) throw new Error(`chat ${chat} stayed busy`)
    await Bun.sleep(25)
  }
}

async function allJobs(t: Setup): Promise<JobRecord[]> {
  return t.team.listJobs()
}

async function openChat(t: Setup, group: string, who = 'mai', message = '@Biz grill bot hi'): Promise<string> {
  const started = await json(await t.call('POST', `/api/groups/${group}/chats`, { cookie: who === 'open' ? undefined : await t.as(who), body: { message } }))
  if (started.status !== 201) throw new Error(JSON.stringify(started))
  await idle(t, started.body.chat as string)
  return started.body.chat as string
}

describe('group routes', () => {
  test("POST /api/groups makes a group for the caller's role", async () => {
    const t = await setup()
    const made = await json(await t.call('POST', '/api/groups', { cookie: await t.as('mai'), body: { bots: ['m', 'b'] } }))
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ role: 'biz', people: ['u-2'], owner: 'u-2', name: 'Market research and Biz grill bot', lead: 'm', canEdit: true })
    expect((made.body.botViews as Array<{ id: string; awake: boolean }>).map(bot => [bot.id, bot.awake])).toEqual([['m', true], ['b', true]])
  })

  test('POST /api/groups takes people by email', async () => {
    const t = await setup()
    const made = await json(await t.call('POST', '/api/groups', { cookie: await t.as('mai'), body: { bots: ['m', 'b'], people: ['lena@kumo.co'] } }))
    expect(made.body.people).toEqual(['u-2', 'u-5'])
    expect(made.body.peopleNames).toEqual({ 'u-2': 'Mai Tan', 'u-5': 'Lena Park' })
  })

  test('POST /api/groups refuses a Dev person in a Biz group', async () => {
    const t = await setup()
    expect(await json(await t.call('POST', '/api/groups', { cookie: await t.as('mai'), body: { bots: ['m', 'b'], people: ['u-3'] } })))
      .toEqual({ status: 400, body: { error: 'Ravi is Dev; this group is Biz.' } })
  })

  test("GET /api/groups lists only the caller's groups, and admins see all", async () => {
    const t = await setup()
    const id = await makeGroup(t)
    const mai = await json(await t.call('GET', '/api/groups', { cookie: await t.as('mai') }))
    expect((mai.body.groups as Array<{ id: string }>).map(group => group.id)).toEqual([id])
    expect((mai.body.peopleChoices as Array<{ id: string }>).map(person => person.id).sort()).toEqual(['u-1', 'u-4', 'u-5'])
    expect((await json(await t.call('GET', '/api/groups', { cookie: await t.as('ravi') }))).body.groups).toEqual([])
    const aiko = await json(await t.call('GET', '/api/groups', { cookie: await t.as('aiko') }))
    expect(aiko.body.groups).toMatchObject([{ id, canEdit: true }])
  })

  test("PUT /api/groups/:id by a person who isn't the owner is 403", async () => {
    const t = await setup()
    const id = await makeGroup(t)
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('lena'), body: { name: 'Mine now' } })))
      .toEqual({ status: 403, body: { error: 'Only Mai can change this group.' } })
  })

  test('PUT /api/groups/:id checks the edited group', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { lead: 'zz' } })))
      .toEqual({ status: 400, body: { error: 'The lead must be one of the group’s bots.' } })
    const renamed = await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { name: 'Q4', bots: ['m', 'b'], lead: 'b' } }))
    expect(renamed.body).toMatchObject({ name: 'Q4', bots: ['m', 'b'], lead: 'b', role: 'biz' })
  })

  test('PUT /api/groups/:id checks only the bots it adds; asleep or removed bots already in the group stay', async () => {
    const t = await setup()
    await createBotStore().save(botFixture({ id: 'x', name: 'New helper' }))
    const id = await makeGroup(t)
    await createBotStore().save(botFixture({ id: 'b', name: 'Biz grill bot', roles: ['dev'] }))
    await createBotStore().remove('s')
    const added = await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { bots: ['m', 'b', 's', 'x'] } }))
    expect(added).toMatchObject({ status: 200, body: { bots: ['m', 'b', 's', 'x'] } })
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { bots: ['m', 'b', 's', 'x', 'b'] } }))).toMatchObject({ status: 200 })
    await createBotStore().save(botFixture({ id: 'y', name: 'Dev only', roles: ['dev'] }))
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { bots: ['m', 'b', 's', 'x', 'y'] } })))
      .toEqual({ status: 400, body: { error: 'Biz can’t use Dev only.' } })
  })

  test('PUT /api/groups/:id takes as lead only an awake bot the group can use; an asleep lead doesn’t block other edits', async () => {
    const t = await setup()
    await createBotStore().save(botFixture({ id: 'x', name: 'New helper' }))
    const id = await makeGroup(t)
    await createBotStore().save(botFixture({ id: 'b', name: 'Biz grill bot', roles: ['dev'] }))
    await createBotStore().remove('s')
    const lead = async (bot: string) => json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { lead: bot } }))
    expect(await lead('b')).toEqual({ status: 400, body: { error: 'Biz can’t use Biz grill bot.' } })
    expect((await lead('s')).status).toBe(400)
    expect(await lead('m')).toMatchObject({ status: 200, body: { lead: 'm' } })
    await createBotStore().save(botFixture({ id: 'm', name: 'Market research', roles: ['dev'] }))
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { bots: ['m', 'b', 's', 'x'] } }))).toMatchObject({ status: 200, body: { lead: 'm' } })
  })

  test('PUT /api/groups/:id that drops the lead without naming one makes the next awake kept bot lead', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    await createBotStore().save(botFixture({ id: 'b', name: 'Biz grill bot', roles: ['dev'] }))
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { bots: ['b', 's'] } }))).toMatchObject({ status: 200, body: { bots: ['b', 's'], lead: 's' } })
    expect((await createGroupStore().get(id))?.lead).toBe('s')
  })

  test('PUT /api/groups/:id that drops the lead while every kept bot is asleep makes an added awake bot lead', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    await createBotStore().save(botFixture({ id: 'x', name: 'New helper' }))
    await createBotStore().save(botFixture({ id: 'b', name: 'Biz grill bot', roles: ['dev'] }))
    await createBotStore().remove('s')
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { bots: ['b', 's', 'x'] } }))).toMatchObject({ status: 200, body: { bots: ['b', 's', 'x'], lead: 'x' } })
  })

  test('POST /api/groups/:id/chats with the lead asleep starts the next awake bot in cast order', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    await createBotStore().remove('m')
    const started = await json(await t.call('POST', `/api/groups/${id}/chats`, { cookie: await t.as('mai'), body: { message: 'hi' } }))
    expect(started.status).toBe(201)
    expect(t.team.getJob(started.body.chat as string)).toMatchObject({ speaker: 'b' })
  })

  test('POST /api/groups/:id/chats starts the first speaker', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    const started = await json(await t.call('POST', `/api/groups/${id}/chats`, { cookie: await t.as('mai'), body: { message: '@Biz grill bot hi' } }))
    expect(started.status).toBe(201)
    expect(t.team.getJob(started.body.chat as string)).toMatchObject({ group: id, speaker: 'b', owner: 'u-2' })
    expect((await t.call('GET', `/api/jobs/${started.body.chat}/thread`, { cookie: await t.as('mai') })).status).toBe(200)
  })

  test('POST /api/groups/:id/chats with every bot asleep is 409', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    for (const bot of ['m', 'b', 's']) await createBotStore().remove(bot)
    expect(await json(await t.call('POST', `/api/groups/${id}/chats`, { cookie: await t.as('mai'), body: { message: 'hi' } })))
      .toEqual({ status: 409, body: { error: 'No bot in this group can answer right now.' } })
  })

  test('a reply with no mention in a chat whose last speaker fell asleep goes to the lead', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    await createBotStore().save(botFixture({ id: 'b', name: 'Biz grill bot', roles: ['dev'] }))
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('mai'), body: { message: 'and for enterprise?' } })).status).toBe(202)
    const deadline = Date.now() + 8000
    let answered: JobRecord | undefined
    while ((answered = (await allJobs(t)).find(job => job.threadRoot === chat && job.said?.text === 'and for enterprise?')) === undefined) {
      if (Date.now() > deadline) throw new Error('the flusher never took the reply')
      await Bun.sleep(25)
    }
    expect(answered.speaker).toBe('m')
  })

  test('a reply in a group is always queued', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    const reply = await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: 'and for enterprise?' } }))
    expect(reply.status).toBe(202)
    expect(reply.body).toMatchObject({ queued: true, item: { by: 'u-5', text: 'and for enterprise?' } })
    const deadline = Date.now() + 8000
    while (!(await allJobs(t)).some(job => job.threadRoot === chat && job.said?.by === 'u-5')) {
      if (Date.now() > deadline) throw new Error('the flusher never took the reply')
      await Bun.sleep(25)
    }
  })

  test("a reply is queued even when the chat's first turn can't resume", async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t), 'mai', '@Biz grill bot fixture:no-resume')
    expect(t.team.getJob(chat)?.resumeSupported).toBe(false)
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('mai'), body: { message: 'still there?' } })).status).toBe(202)
  })

  test('only the sender or an admin removes a queued message', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    const started = await json(await t.call('POST', `/api/groups/${id}/chats`, { cookie: await t.as('mai'), body: { message: '@Biz grill bot fixture:hold' } }))
    const chat = started.body.chat as string
    const queue = async (who: string, message: string) => ((await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as(who), body: { message } }))).body.item as { id: string }).id
    try {
      const first = await queue('lena', 'one')
      const second = await queue('lena', 'two')
      expect(await json(await t.call('DELETE', `/api/jobs/${chat}/queue/${first}`, { cookie: await t.as('mai') }))).toEqual({ status: 403, body: { error: 'Only the person who sent it can remove it.' } })
      expect((await t.call('DELETE', `/api/jobs/${chat}/queue/${first}`, { cookie: await t.as('ken') })).status).toBe(404)
      expect((await t.call('DELETE', `/api/jobs/${chat}/queue/${first}`, { cookie: await t.as('lena') })).status).toBe(200)
      expect((await t.call('DELETE', `/api/jobs/${chat}/queue/${second}`, { cookie: await t.as('aiko') })).status).toBe(404)
      expect((await t.call('DELETE', `/api/jobs/${chat}/queue/${second}`, { cookie: await t.as('lena') })).status).toBe(200)
      expect((await json(await t.call('GET', `/api/jobs/${chat}/queue`, { cookie: await t.as('mai') }))).body.items).toEqual([])
    } finally {
      await t.call('POST', `/api/jobs/${chat}/kill`, { bearer: t.bearer })
    }
  })

  test("group people list the group chat's project files, and others get 403", async () => {
    const t = await setup()
    const project = join(t.home, 'site')
    await mkdir(join(project, '.git'), { recursive: true })
    await writeFile(join(project, 'index.html'), '<p>hi</p>')
    const made = await json(await t.call('POST', '/api/projects', { bearer: t.bearer, body: { name: 'Site', description: '', repos: [project] } }))
    const projectId = (made.body.project as { id: string }).id
    expect((await t.call('PUT', '/api/policy', { bearer: t.bearer, body: { role: 'biz', readProjects: [projectId] } })).status).toBe(200)
    await createBotStore().save(botFixture({ id: 'm', name: 'Market research', projects: [projectId] }))
    const chat = await openChat(t, await makeGroup(t), 'mai', 'hello')
    expect(t.team.getJob(chat)?.project).toBe(project)
    const lenas = await json(await t.call('GET', `/api/chat/files?root=${chat}`, { cookie: await t.as('lena') }))
    expect(lenas.status).toBe(200)
    expect((lenas.body.files as Array<string | { path: string }>).map(file => typeof file === 'string' ? file : file.path)).toContain('index.html')
    expect((await t.call('GET', `/api/chat/files?root=${chat}`, { cookie: await t.as('ken') })).status).toBe(404)
    expect((await t.call('GET', `/api/chat/files?root=${chat}`, { cookie: await t.as('ravi') })).status).toBe(404)
  })

  test("an admin outside the group can't find its chat", async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('aiko'), body: { message: 'hi' } })))
      .toEqual({ status: 404, body: { error: 'job not found' } })
    expect((await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('aiko') })).status).toBe(404)
  })

  test('a group chat is hidden from people outside it', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    expect((await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('ravi') })).status).toBe(404)
    expect((await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('lena') })).status).toBe(200)
    expect((await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('ken') })).status).toBe(404)
  })

  test('group people list the chat turns', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    const lena = (await (await t.call('GET', `/api/jobs?chat=${chat}`, { cookie: await t.as('lena') })).json()) as { jobs: JobRecord[] }
    expect(lena.jobs.map(job => job.id)).toContain(chat)
    const ken = (await (await t.call('GET', `/api/jobs?chat=${chat}`, { cookie: await t.as('ken') })).json()) as { jobs: JobRecord[] }
    expect(ken.jobs).toEqual([])
  })

  test('edit and regenerate are refused in group chats', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('mai'), body: { message: 'again', from: { turnId: chat, mode: 'replace' } } })))
      .toEqual({ status: 409, body: { error: 'Group chats can’t edit or regenerate messages.' } })
  })

  test('continue on another AI is refused in group chats', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('mai'), body: { continueFrom: chat, ai: 'glm' } })))
      .toEqual({ status: 409, body: { error: 'Group chats can’t continue a reply on another AI.' } })
  })

  test("POST /api/jobs ignores a group's threadRoot", async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    const before = (await allJobs(t)).filter(job => job.threadRoot === chat).length
    const made = await json(await t.call('POST', '/api/jobs', { cookie: await t.as('mai'), body: { purpose: 'chat', prompt: 'hi', threadRoot: chat, forkSession: true } }))
    expect(made.status).toBe(200)
    expect(made.body.threadRoot).toBe(made.body.id)
    expect(made.body.group).toBeUndefined()
    expect((await allJobs(t)).filter(job => job.threadRoot === chat)).toHaveLength(before)
  })

  test('images are refused in group chats', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('mai'), body: { message: 'look', images: ['/tmp/a.png'] } })))
      .toEqual({ status: 409, body: { error: 'Group chats can’t take images yet.' } })
    expect((await json(await t.call('GET', `/api/jobs/${chat}/queue`, { cookie: await t.as('mai') }))).body.items).toEqual([])
  })

  test('a person whose role changed loses the group', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    const cookie = await t.as('lena')
    t.fake.users.set('u-5', { ...t.fake.users.get('u-5')!, role: 'dev' })
    t.team.users.drop('u-5')
    expect((await t.call('GET', `/api/jobs/${chat}/thread`, { cookie })).status).toBe(404)
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie, body: { message: 'hi' } })))
      .toEqual({ status: 404, body: { error: 'job not found' } })
  })

  test('a demoted admin loses an admin group', async () => {
    const t = await setup()
    const id = await makeGroup(t, 'aiko', { bots: ['m', 'b'] })
    const cookie = await t.as('aiko')
    expect((await t.call('GET', `/api/groups/${id}`, { cookie })).status).toBe(200)
    t.fake.users.set('u-1', { ...t.fake.users.get('u-1')!, role: 'biz' })
    t.team.users.drop('u-1')
    expect((await t.call('GET', `/api/groups/${id}`, { cookie })).status).toBe(404)
  })

  test('only the group owner deletes a group chat', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t))
    expect(await json(await t.call('PATCH', `/api/jobs/${chat}`, { cookie: await t.as('lena'), body: { deleted: true } })))
      .toEqual({ status: 403, body: { error: 'Only Mai can change this group.' } })
    expect((await t.call('PATCH', `/api/jobs/${chat}`, { cookie: await t.as('lena'), body: { pinned: true } })).status).toBe(200)
    expect((await t.call('PATCH', `/api/jobs/${chat}`, { cookie: await t.as('mai'), body: { deleted: true } })).status).toBe(200)
  })

  test('admins edit any group, and an owner edits only while holding its role', async () => {
    const t = await setup()
    const id = await makeGroup(t, 'mai', { bots: ['m', 'b', 's'], people: ['lena@kumo.co', 'ken@kumo.co'], name: 'Q3 launch review' })
    const aiko = await t.as('aiko')
    expect((await t.call('PUT', `/api/groups/${id}`, { cookie: aiko, body: { name: 'Q3' } })).status).toBe(200)
    expect((await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('ken'), body: { name: 'Mine' } })).status).toBe(403)
    expect((await t.call('PUT', '/api/users/u-2/role', { bearer: t.bearer, body: { role: 'dev' } })).status).toBe(200)
    expect((await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { name: 'Back' } })).status).toBe(404)
    expect((await t.call('PUT', `/api/groups/${id}`, { cookie: aiko, body: { name: 'Q3 again' } })).status).toBe(200)
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: aiko, body: { people: ['ken@kumo.co'] } }))).toMatchObject({ status: 200, body: { people: ['u-2', 'u-4'] } })
    expect((await t.call('DELETE', `/api/groups/${id}`, { cookie: aiko })).status).toBe(200)
  })

  test('admins edit a group whose owner was removed', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    const cookie = await t.as('aiko')
    t.fake.users.delete('u-2')
    t.team.users.drop('u-2')
    expect((await t.call('PUT', `/api/groups/${id}`, { cookie, body: { name: 'Q3' } })).status).toBe(200)
    expect((await t.call('DELETE', `/api/groups/${id}`, { cookie })).status).toBe(200)
  })

  test('allowMember has the group rows', () => {
    expect(allowMember('/api/groups', 'GET', 'biz')).toBe(true)
    expect(allowMember('/api/groups', 'POST', 'po')).toBe(true)
    expect(allowMember('/api/groups/:id', 'PUT', 'dev')).toBe(true)
    expect(allowMember('/api/groups/:id/chats', 'POST', 'biz')).toBe(true)
    expect(allowMember('/api/groups/:id', 'DELETE', 'dev')).toBe(true)
    expect(allowMember('/api/groups/:id/secret', 'GET', 'biz')).toBe(false)
  })

  test('team off: the open principal makes groups', async () => {
    const t = await setup({ on: false })
    const made = await json(await t.call('POST', '/api/groups', { body: { bots: ['m', 'b'] } }))
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ owner: null, people: [], role: 'admin' })
    expect(await json(await t.call('POST', '/api/groups', { body: { bots: ['m', 'b'], people: ['u-2'] } })))
      .toEqual({ status: 400, body: { error: 'People join groups in team mode.' } })
  })

  test('team off: the open principal edits and deletes', async () => {
    const t = await setup({ on: false })
    const id = await makeGroup(t, 'open', { bots: ['m', 'b'] })
    expect((await t.call('PUT', `/api/groups/${id}`, { body: { name: 'Q3' } })).status).toBe(200)
    const chat = await openChat(t, id, 'open', 'hello')
    expect(t.team.getJob(chat)?.said).toEqual({ by: null, text: 'hello' })
    expect((await t.call('PATCH', `/api/jobs/${chat}`, { body: { deleted: true } })).status).toBe(200)
    expect((await t.call('DELETE', `/api/groups/${id}`)).status).toBe(200)
  })

  test("team off: nobody writes in a deleted group's chat", async () => {
    const t = await setup({ on: false })
    const id = await makeGroup(t, 'open', { bots: ['m', 'b'] })
    const chat = await openChat(t, id, 'open', 'hello')
    expect((await t.call('DELETE', `/api/groups/${id}`)).status).toBe(200)
    const removed = { status: 409, body: { error: 'This group was deleted.' } }
    expect(await json(await t.call('PATCH', `/api/jobs/${chat}`, { body: { label: 'renamed' } }))).toEqual(removed)
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { body: { message: 'still there?' } }))).toEqual(removed)
    expect((await t.call('GET', `/api/jobs/${chat}/thread`)).status).toBe(200)
  })

  test('team off: a bot turn token is refused on group routes', async () => {
    const t = await setup({ on: false })
    const forged = { authorization: `Bearer skt_${crypto.randomUUID()}_${'0'.repeat(64)}` }
    expect(await json(await t.call('POST', '/api/groups', { headers: forged, body: { bots: ['m', 'b'] } })))
      .toEqual({ status: 403, body: { error: 'Only a person can use group chats.' } })
    expect((await t.call('GET', '/api/groups', { headers: forged })).status).toBe(403)
  })

  test('deleting a group locks its chats', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    const chat = await openChat(t, id)
    expect((await t.call('DELETE', `/api/groups/${id}`, { cookie: await t.as('mai') })).status).toBe(200)
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('mai'), body: { message: 'still there?' } })))
      .toEqual({ status: 404, body: { error: 'job not found' } })
    expect((await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as('mai') })).status).toBe(404)
  })

  test("a deleted group's chats are readable by nobody, and nobody writes in them", async () => {
    const t = await setup()
    const id = await makeGroup(t, 'mai', { bots: ['m', 'b', 's'], people: ['lena@kumo.co', 'ken@kumo.co'], name: 'Q3 launch review' })
    const chat = await openChat(t, id, 'lena')
    expect((await t.call('DELETE', `/api/groups/${id}`, { cookie: await t.as('mai') })).status).toBe(200)
    for (const who of ['ken', 'mai', 'lena', 'aiko', 'ravi']) expect([who, (await t.call('GET', `/api/jobs/${chat}/thread`, { cookie: await t.as(who) })).status]).toEqual([who, 404])
    expect(((await json(await t.call('GET', '/api/history', { cookie: await t.as('ken') }))).body.items as Array<{ id: string }>).map(item => item.id)).not.toContain(chat)
    expect(((await json(await t.call('GET', '/api/jobs', { cookie: await t.as('ken') }))).body.jobs as Array<{ id: string }>).map(job => job.id)).not.toContain(chat)
    expect(await json(await t.call('PATCH', `/api/jobs/${chat}`, { cookie: await t.as('lena'), body: { label: 'mine now' } }))).toEqual({ status: 404, body: { error: 'job not found' } })
    expect(await json(await t.call('PATCH', `/api/jobs/${chat}`, { bearer: t.bearer, body: { label: 'mine now' } }))).toEqual({ status: 404, body: { error: 'job not found' } })
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('ken'), body: { message: 'still there?' } }))).toEqual({ status: 404, body: { error: 'job not found' } })
    expect((await t.call('POST', `/api/groups/${id}/chats`, { cookie: await t.as('mai'), body: { message: 'again' } })).status).toBe(404)
    expect(t.team.getJob(chat)?.label).not.toBe('mine now')
    expect(((await json(await t.call('GET', '/api/groups', { cookie: await t.as('mai') }))).body.groups as unknown[])).toEqual([])
    expect(((await json(await t.call('GET', '/api/groups?deleted=1', { cookie: await t.as('mai') }))).body.groups as Array<{ id: string; deletedAt: number }>).map(group => [group.id, typeof group.deletedAt])).toEqual([[id, 'number']])
    expect(((await json(await t.call('GET', '/api/groups?deleted=1', { cookie: await t.as('ravi') }))).body.groups as unknown[])).toEqual([])
    for (const who of ['mai', 'aiko']) expect(((await json(await t.call('GET', '/api/groups?deleted=1', { cookie: await t.as(who) }))).body.groups as Array<{ canEdit: boolean }>).map(group => group.canEdit)).toEqual([false])
  })

  test('team off: a deleted group chat stays readable and refuses writes', async () => {
    const t = await setup({ on: false })
    const id = await makeGroup(t, 'open', { bots: ['m', 'b'] })
    const chat = await openChat(t, id, 'open')
    expect((await t.call('DELETE', `/api/groups/${id}`)).status).toBe(200)
    expect((await t.call('GET', `/api/jobs/${chat}/thread`)).status).toBe(200)
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { body: { message: 'still there?' } }))).toEqual({ status: 409, body: { error: 'This group was deleted.' } })
  })

  test('a group name with control characters is refused', async () => {
    const t = await setup()
    const refused = { status: 400, body: { error: 'A group name must be one line, with no control characters.' } }
    expect(await json(await t.call('POST', '/api/groups', { cookie: await t.as('mai'), body: { bots: ['m', 'b'], name: 'evil\u001b]0;pwned\u0007name' } }))).toEqual(refused)
    const id = await makeGroup(t)
    expect(await json(await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { name: 'line\u2028break' } }))).toEqual(refused)
  })

  test('a group message is at most 4000 characters', async () => {
    const t = await setup()
    const id = await makeGroup(t)
    const tooLong = `@Biz grill bot ${'x'.repeat(4000)}`
    expect(await json(await t.call('POST', `/api/groups/${id}/chats`, { cookie: await t.as('mai'), body: { message: tooLong } }))).toEqual({ status: 400, body: { error: 'A group message is at most 4000 characters.' } })
    const chat = await openChat(t, id, 'mai', `@Biz grill bot ${'x'.repeat(4000 - 15)}`)
    expect(await json(await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: tooLong } }))).toEqual({ status: 400, body: { error: 'A group message is at most 4000 characters.' } })
    expect((await t.call('POST', `/api/jobs/${chat}/reply`, { cookie: await t.as('lena'), body: { message: 'x'.repeat(4000) } })).status).toBe(202)
    await idle(t, chat)
  })

  test('a group chat refuses agents and workflows', async () => {
    const t = await setup()
    const chat = await openChat(t, await makeGroup(t, 'mai', { bots: ['m', 'b', 's'], people: ['lena@kumo.co', 'aiko@kumo.co'], name: 'With Aiko' }))
    expect(await json(await t.call('POST', '/api/jobs', { bearer: t.bearer, body: { engine: 'claude', cwd: t.home, prompt: 'p', label: 'l', chat } })))
      .toEqual({ status: 409, body: { error: 'Group chats can’t start agents or workflows.' } })
    for (const auth of [{ bearer: t.bearer }, { cookie: await t.as('aiko') }]) {
      expect(await json(await t.call('POST', '/api/studio/runs', { ...auth, body: { chat, workflowId: 'w', label: 'l' } })))
        .toEqual({ status: 409, body: { error: 'Group chats can’t start agents or workflows.' } })
    }
  })
})

describe('streams follow group membership', () => {
  test('a CLI stream of a group chat closes, without new output, once its person leaves the group', async () => {
    const t = await setup()
    const id = await makeGroup(t, 'mai', { bots: ['m', 'b'], people: ['aiko@kumo.co'], name: 'Stream check' })
    const chat = await openChat(t, id)
    await idle(t, chat)
    const response = await t.call('GET', `/api/jobs/${chat}/stream`, { bearer: t.bearer })
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    await reader.read()
    expect((await t.call('PUT', `/api/groups/${id}`, { cookie: await t.as('mai'), body: { people: [] } })).status).toBe(200)
    await appendFile(join(t.dir, 'logs', `${chat}.log`), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'AFTER-LEAVING' }] } })}\n`)
    const decoder = new TextDecoder()
    let rest = ''
    for (const deadline = Date.now() + 3000; ;) {
      const next = await Promise.race([reader.read(), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)])
      if (next === null) throw new Error('the stream stayed open after Aiko left the group')
      if (next.done) break
      rest += decoder.decode(next.value)
    }
    expect(rest).not.toContain('AFTER-LEAVING')
  })
})
