import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, realpath, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'

import { createBotStore, type Bot } from '../server/bots'
import { createGroupStore } from '../server/groups'
import { createProjectStore } from '../server/projects'
import type { JobRecord } from '../server/jobs'
import { cardEligible, cardFieldsChanged, FREE_BOT_FIELDS, UNTRACKED_BOT_FIELDS, type CardFacts } from '../server/settings-cards'
import { BOT_ACCESS_LOCKED, BOTS_REMOVE_LOCKED, PROJECT_REPOS_LOCKED, turnToken } from '../server/turn-tokens'
import { GROUPS_PEOPLE_ONLY } from '../server/routes/groups'
import { OWN_REQUEST } from '../server/routes/settings-approvals'
import { REPO_MOVED } from '../server/routes/projects'
import { botSchema } from '../server/bots'
import { initScratchGitRepo } from './support/scratch-git-repo'
import { seedProject } from './support/projects'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

const AIKO = { email: 'aiko@kumo.co', password: 'long-password-1' }
const MAI = { email: 'mai@kumo.co', password: 'long-password-2' }
const held = (spawn: { env: Record<string, string> }) => ({ ...spawn, cmd: 'sleep', args: ['30'] })

const fixture = (overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot => ({
  description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: 'sonnet',
  allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: true, web: true }, apps: [], projects: [], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})

type Setup = TeamApp & { aiko: string; turn(bot?: string, cookie?: string): Promise<{ id: string; token: string }> }

async function setup(on = true): Promise<Setup> {
  const t = await teamApp({ spawnAs: held as never, on })
  const store = createBotStore()
  await store.save(fixture({ id: 'overview', name: 'Overview' }))
  await store.save(fixture({ id: 'web-only', name: 'Web only', tools: { read: true, edit: true, web: false } }))
  await store.save(fixture({ id: 'reader', name: 'Reader', tools: { read: true, edit: false, web: false }, roles: ['admin', 'biz'] }))
  const aiko = on ? await t.signIn(AIKO.email, AIKO.password) : ''
  const turn = async (bot = 'shikidan', cookie = aiko) => {
    const response = await t.call('POST', '/api/jobs', { ...(on ? { cookie } : {}), body: { purpose: 'chat', engine: 'claude', prompt: 'hi', cwd: t.home, bot } })
    if (response.status !== 200) throw new Error(await response.text())
    const job = await response.json() as JobRecord
    return { id: job.id, token: turnToken(job.id, t.bearer) }
  }
  return { ...t, aiko, turn }
}

const asBot = (t: Setup, token: string, method: string, path: string, body?: unknown) => t.call(method, path, { bearer: token, ...(body === undefined ? {} : { body }) })
const asAiko = (t: Setup, method: string, path: string, body?: unknown) => t.call(method, path, { ...(t.aiko === '' ? {} : { cookie: t.aiko }), ...(body === undefined ? {} : { body }) })
const json = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })

async function card(response: Response): Promise<{ approvalId: string; card: { title: string; lines: string[]; affected: string[] } }> {
  const answered = await json(response)
  if (answered.status !== 202) throw new Error(`expected a card, got ${answered.status} ${JSON.stringify(answered.body)}`)
  return answered.body as never
}

describe('who gets an Approve card', () => {
  const eligible: CardFacts = { chat: true, ephemeral: false, askThread: false, group: false, deleted: false, ownerAdmin: true, draft: false, fullAccess: true }
  const cases: Array<[string, Partial<CardFacts>]> = [
    ['a Test chat', { ephemeral: true }], ['an ask thread', { askThread: true }], ['a group turn', { group: true }], ['a member’s chat', { ownerAdmin: false }],
    ['a draft bot', { draft: true }], ['a bot with limited tools', { fullAccess: false }], ['a deleted chat', { deleted: true }],
  ]
  test('only a saved Full access bot or Shiki in an admin’s own visible chat qualifies', () => {
    expect(cardEligible(eligible)).toBeTrue()
    for (const [, change] of cases) expect(cardEligible({ ...eligible, ...change })).toBeFalse()
  })

  test('Shiki, a Full access bot and a web-only Full access bot in an admin chat get a card; a bot with limited tools gets the old refusal', async () => {
    const t = await setup()
    for (const bot of ['shikidan', 'overview', 'web-only']) {
      const { token } = await t.turn(bot)
      await card(await asBot(t, token, 'PUT', '/api/bots/reader', { model: 'opus' }))
    }
    const { token } = await t.turn('reader')
    const refused = await json(await asBot(t, token, 'PUT', '/api/bots/reader', { model: 'opus' }))
    expect(refused).toEqual({ status: 403, body: { error: BOT_ACCESS_LOCKED } })
  })

  test('a Full access draft in an admin’s Test chat keeps the old refusal', async () => {
    const t = await setup()
    const started = await json(await asAiko(t, 'POST', '/api/bots/test', { message: 'hi', draft: { ...fixture({ id: 'x', name: 'Draft' }), id: undefined, ownerId: undefined } }))
    expect(started.status).toBe(200)
    const token = turnToken(started.body.id as string, t.bearer)
    expect(await json(await asBot(t, token, 'PUT', '/api/bots/reader', { model: 'opus' }))).toEqual({ status: 403, body: { error: BOT_ACCESS_LOCKED } })
  })

  test('a bot answering another bot’s ask keeps the old refusal', async () => {
    const t = await setup()
    await createBotStore().save(fixture({ id: 'overview', name: 'Overview', botsCanAsk: true }))
    const { token } = await t.turn()
    const asked = await json(await asBot(t, token, 'POST', '/api/bots/ask', { bot: 'overview', question: 'change Reader' }))
    expect(asked.status).toBe(200)
    const askToken = turnToken(asked.body.thread as string, t.bearer)
    expect(await json(await asBot(t, askToken, 'PUT', '/api/bots/reader', { model: 'opus' }))).toEqual({ status: 403, body: { error: BOT_ACCESS_LOCKED } })
  })

  test('a group turn keeps the old refusal', async () => {
    const t = await setup()
    const made = await json(await asAiko(t, 'POST', '/api/groups', { bots: ['overview', 'web-only'] }))
    expect(made.status).toBe(201)
    const started = await json(await asAiko(t, 'POST', `/api/groups/${made.body.id as string}/chats`, { message: 'hi' }))
    expect(started.status).toBe(201)
    const chat = started.body.chat as { id?: string } | string
    const chatId = typeof chat === 'string' ? chat : chat.id!
    const running = ((await (await t.call('GET', `/api/jobs?chat=${chatId}`, { bearer: t.bearer })).json()) as { jobs: JobRecord[] }).jobs.find(job => job.status === 'running')!
    expect(await json(await asBot(t, turnToken(running.id, t.bearer), 'PUT', '/api/bots/reader', { model: 'opus' }))).toEqual({ status: 403, body: { error: BOT_ACCESS_LOCKED } })
  })

  test('a member’s chat is refused before it reaches the card', async () => {
    const t = await setup()
    const { token } = await t.turn('reader', await t.signIn(MAI.email, MAI.password))
    expect((await asBot(t, token, 'PUT', '/api/bots/reader', { model: 'opus' })).status).toBe(403)
  })

  test('every bot field is either free or needs a card, so a new field needs a card until someone decides', () => {
    const known = new Set([...FREE_BOT_FIELDS, ...UNTRACKED_BOT_FIELDS, 'kind', 'ownerId', 'presetId', 'engine', 'engines', 'model', 'allowedModels', 'tools', 'toolsOff', 'apps', 'appsOff', 'projects', 'roles', 'canAsk', 'botsCanAsk', 'limits'])
    expect(Object.keys(botSchema.shape).filter(field => !known.has(field))).toEqual([])
    const base = fixture({ id: 'b', name: 'B' })
    expect(cardFieldsChanged(base, { ...base, name: 'C', description: 'x', instructions: 'y', starters: ['z'], look: { kind: 'tama', palette: 'mint' } })).toEqual([])
    expect(cardFieldsChanged(base, { ...base, model: 'opus' })).toEqual(['model'])
  })
})

describe('bot changes from a bot turn', () => {
  test('model only, AI only and both post a card; nothing changes until the owner approves, and the audit names who approved', async () => {
    const t = await setup()
    const { id, token } = await t.turn()
    for (const change of [{ model: 'opus' }, { engine: 'glm', model: null }, { engine: 'glm', model: 'glm-5' }]) {
      await card(await asBot(t, token, 'PUT', '/api/bots/reader', change))
    }
    expect((await createBotStore().get('reader'))?.model).toBe('sonnet')
    const asked = await card(await asBot(t, token, 'PUT', '/api/bots/overview', { model: 'opus', canAsk: ['reader'] }))
    expect(asked.card).toEqual({ title: 'Change Overview', lines: ['AI: Claude sonnet → Claude opus', 'Can ask: no bots → 1 bot (Reader)'], affected: ['Roles that use it: Admin'] })

    const polled = await json(await asBot(t, token, 'GET', `/api/settings-approvals/${asked.approvalId}`))
    expect(polled.body).toMatchObject({ state: 'pending', chatId: id })
    expect(await json(await asBot(t, token, 'POST', `/api/settings-approvals/${asked.approvalId}`, { decision: 'approve' }))).toEqual({ status: 403, body: { error: OWN_REQUEST } })

    const approved = await json(await asAiko(t, 'POST', `/api/settings-approvals/${asked.approvalId}`, { decision: 'approve' }))
    expect(approved.body).toMatchObject({ state: 'approved', decidedBy: 'u-1', deciderName: 'Aiko' })
    expect(await createBotStore().get('overview')).toMatchObject({ model: 'opus', canAsk: ['reader'] })
    await asAiko(t, 'POST', `/api/jobs/${id}/kill`)
  })

  test('the bell holds the card after the turn ends, and lets go once it is answered', async () => {
    const t = await setup()
    const { id, token } = await t.turn()
    const asked = await card(await asBot(t, token, 'PUT', '/api/bots/reader', { model: 'opus' }))
    const items = async () => ((await (await asAiko(t, 'GET', '/api/attention')).json()) as { items: Array<Record<string, unknown>> }).items
    const key = `settings:${asked.approvalId}`
    expect(await items()).toContainEqual(expect.objectContaining({ key, kind: 'approval', title: 'Shiki wants to: Change Reader', command: `shiki approvals approve ${asked.approvalId}`, chatId: id }))
    expect((await asAiko(t, 'POST', `/api/jobs/${id}/kill`)).status).toBe(200)
    await Bun.sleep(200)
    expect((await items()).some(item => item.key === key)).toBeTrue()
    expect((await asAiko(t, 'POST', `/api/settings-approvals/${asked.approvalId}`, { decision: 'skip' })).status).toBe(200)
    await Bun.sleep(50)
    expect((await items()).some(item => item.key === key)).toBeFalse()
  })

  test('an owner who is no longer an admin stops seeing the chat’s cards and can’t answer them', async () => {
    const t = await setup()
    const kenjiCookie = await t.signIn('kenji@kumo.co', 'long-password-4')
    const { id, token } = await t.turn('shikidan', kenjiCookie)
    const asked = await card(await asBot(t, token, 'PUT', '/api/bots/reader', { model: 'opus' }))
    const asKenji = (method: string, path: string, body?: unknown) => t.call(method, path, { cookie: kenjiCookie, ...(body === undefined ? {} : { body }) })
    const cards = async () => ((await (await asKenji('GET', `/api/jobs/${id}/thread`)).json()) as { settingsApprovals?: unknown[] }).settingsApprovals ?? []
    const bell = async () => ((await (await asKenji('GET', '/api/attention')).json()) as { items: Array<{ key: string }> }).items.map(item => item.key)
    expect(await cards()).toHaveLength(1)
    expect(await bell()).toContain(`settings:${asked.approvalId}`)

    const users = (await (await asAiko(t, 'GET', '/api/users')).json() as { users: Array<{ id: string; email: string }> }).users
    expect((await asAiko(t, 'PUT', `/api/users/${users.find(user => user.email === 'kenji@kumo.co')!.id}/role`, { role: 'dev' })).status).toBe(200)
    expect(await cards()).toEqual([])
    expect((await asKenji('GET', '/api/attention')).status).toBe(403)
    expect((await asKenji('POST', `/api/settings-approvals/${asked.approvalId}`, { decision: 'approve' })).status).toBe(403)
    expect((await createBotStore().get('reader'))?.model).toBe('sonnet')
  })

  test('a bot lists only its own chat’s cards, whatever chat it names', async () => {
    const t = await setup()
    const first = await t.turn()
    const second = await t.turn()
    const mine = await card(await asBot(t, first.token, 'PUT', '/api/bots/reader', { model: 'opus' }))
    await card(await asBot(t, second.token, 'PUT', '/api/bots/reader', { model: 'haiku' }))
    const listed = await json(await asBot(t, first.token, 'GET', `/api/settings-approvals?chat=${second.id}`))
    expect((listed.body.approvals as Array<{ id: string }>).map(entry => entry.id)).toEqual([mine.approvalId])
    expect((await json(await asAiko(t, 'GET', '/api/settings-approvals'))).body.approvals).toHaveLength(2)
  })

  test('free fields save straight away', async () => {
    const t = await setup()
    const { token } = await t.turn()
    expect((await asBot(t, token, 'PUT', '/api/bots/reader', { name: 'Reader two', description: 'Reads', instructions: 'Be brief.' })).status).toBe(200)
    expect((await createBotStore().get('reader'))?.name).toBe('Reader two')
  })

  test('every non-free field posts a card on its own', async () => {
    const t = await setup()
    await createBotStore().save(fixture({ id: 'preset', name: 'Preset', kind: 'preset', allowedModels: ['sonnet'], tools: { read: true, edit: false, web: false } }))
    const edits: Array<[string, Record<string, unknown>]> = [
      ['kind', { kind: 'general' }], ['model', { model: 'opus' }], ['engine', { engine: 'glm', model: null }], ['engines', { engines: ['claude', 'glm'] }], ['allowedModels', { allowedModels: ['sonnet', 'opus'] }],
      ['tools', { tools: { read: true, edit: false, web: true } }], ['apps', { apps: ['clickup'] }], ['roles', { roles: ['admin', 'biz'] }],
      ['canAsk', { canAsk: ['overview'] }], ['botsCanAsk', { botsCanAsk: false }], ['limits', { limits: { maxRunMinutes: 30, answersPerDay: 0, generalAsks: 3 } }],
    ]
    for (const [field, edit] of edits) {
      const asked = await card(await asBot(t, (await t.turn()).token, 'PUT', '/api/bots/preset', edit))
      expect([field, asked.card.lines.length > 0]).toEqual([field, true])
    }
    for (const [target, edit] of [['overview', { allowedModels: ['opus'] }], ['overview', { tools: { read: false, edit: true, web: true } }]] as const) {
      const asked = await card(await asBot(t, (await t.turn()).token, 'PUT', `/api/bots/${target}`, edit))
      expect(asked.card.lines.length).toBeGreaterThan(0)
    }
  })

  test('a bot card fails its Approve when someone takes its name while it waits', async () => {
    const t = await setup()
    const { token } = await t.turn()
    const made = await card(await asBot(t, token, 'POST', '/api/bots', { ...fixture({ id: 'x', name: 'Helper' }), id: undefined }))
    const renamed = await card(await asBot(t, token, 'PUT', '/api/bots/reader', { name: 'Scout', model: 'opus' }))
    for (const name of ['helper', 'scout']) expect((await asAiko(t, 'POST', '/api/bots', { ...fixture({ id: 'x', name }), id: undefined })).status).toBe(200)
    for (const [approvalId, name] of [[made.approvalId, 'Helper'], [renamed.approvalId, 'Scout']] as const) {
      const answered = await json(await asAiko(t, 'POST', `/api/settings-approvals/${approvalId}`, { decision: 'approve' }))
      expect(answered.body).toMatchObject({ state: 'failed', error: `A general bot called ${name} already exists. Nothing was changed.` })
    }
    expect((await createBotStore().list()).map(bot => bot.name).sort()).toEqual(['Overview', 'Reader', 'Shiki', 'Web only', 'helper', 'scout'])
  })

  test('making a bot with powers posts a card; making one with none saves it; removing posts a card', async () => {
    const t = await setup()
    const { token } = await t.turn()
    const made = await card(await asBot(t, token, 'POST', '/api/bots', { ...fixture({ id: 'x', name: 'Helper' }), id: undefined }))
    expect(made.card.title).toBe('Make Helper')
    expect((await createBotStore().list()).some(bot => bot.name === 'Helper')).toBeFalse()
    expect((await asAiko(t, 'POST', `/api/settings-approvals/${made.approvalId}`, { decision: 'approve' })).status).toBe(200)
    expect((await createBotStore().list()).some(bot => bot.name === 'Helper')).toBeTrue()

    const plain = await asBot(t, token, 'POST', '/api/bots', { ...fixture({ id: 'x', name: 'Plain', kind: 'preset', tools: { read: false, edit: false, web: false }, roles: [], botsCanAsk: false }), id: undefined })
    expect(plain.status).toBe(200)

    const removed = await card(await asBot(t, token, 'DELETE', '/api/bots/reader'))
    expect(removed.card.title).toBe('Remove Reader')
    expect(await createBotStore().stored('reader')).toBeTrue()
    expect((await asAiko(t, 'POST', `/api/settings-approvals/${removed.approvalId}`, { decision: 'approve' })).status).toBe(200)
    expect(await createBotStore().stored('reader')).toBeFalse()
  })

  test('a limited bot is still refused removing a bot, and Tools and access stays person-only', async () => {
    const t = await setup()
    const limited = await t.turn('reader')
    expect(await json(await asBot(t, limited.token, 'DELETE', '/api/bots/overview'))).toEqual({ status: 403, body: { error: BOTS_REMOVE_LOCKED } })
    const shiki = await t.turn()
    expect((await asBot(t, shiki.token, 'PUT', '/api/policy', { role: 'biz', tool: 'web', access: 'off' })).status).toBe(403)
  })

  test('in open mode a local request without a turn token approves', async () => {
    const t = await setup(false)
    const { token } = await t.turn()
    const asked = await card(await asBot(t, token, 'PUT', '/api/bots/reader', { model: 'opus' }))
    expect((await json(await t.call('POST', `/api/settings-approvals/${asked.approvalId}`, { body: { decision: 'approve' } }))).body).toMatchObject({ state: 'approved' })
    expect((await createBotStore().get('reader'))?.model).toBe('opus')
  })
})

describe('project and group changes from a bot turn', () => {
  test('changing a project’s repos and removing a project post cards that list who gains or loses access', async () => {
    const t = await setup()
    const first = join(t.home, 'repo-a')
    const second = join(t.home, 'repo-b')
    for (const path of [first, second]) { await mkdir(path); await initScratchGitRepo(path) }
    await seedProject(t.dir, { id: 'proj-a', name: 'Alpha', repos: [await realpath(first)] })
    await createBotStore().save(fixture({ id: 'reader', name: 'Reader', tools: { read: true, edit: false, web: false }, projects: ['proj-a'] }))
    const { token } = await t.turn()
    const added = await card(await asBot(t, token, 'PUT', '/api/projects/proj-a', { repos: [await realpath(first), await realpath(second)] }))
    expect(added.card.affected).toEqual(['Now reading the new repos: Reader.'])
    expect((await asBot(t, token, 'PUT', '/api/projects/proj-a', { description: 'Alpha work' })).status).toBe(200)
    expect((await asAiko(t, 'POST', `/api/settings-approvals/${added.approvalId}`, { decision: 'approve' })).status).toBe(200)

    const removed = await card(await asBot(t, token, 'DELETE', '/api/projects/proj-a'))
    expect(removed.card.affected).toEqual(['Bots using it lose it: Reader.'])
    const limited = await t.turn('reader')
    expect(await json(await asBot(t, limited.token, 'DELETE', '/api/projects/proj-a'))).toEqual({ status: 403, body: { error: PROJECT_REPOS_LOCKED } })
  })

  test('a project card fails its Approve when a direct save would now refuse it', async () => {
    const t = await setup()
    const [first, second] = [join(t.home, 'repo-a'), join(t.home, 'repo-b')]
    for (const path of [first, second]) { await mkdir(path); await initScratchGitRepo(path) }
    await seedProject(t.dir, { id: 'proj-a', name: 'Alpha', repos: [await realpath(first)] })
    const { token } = await t.turn()
    const renamed = await card(await asBot(t, token, 'PUT', '/api/projects/proj-a', { name: 'Shared', repos: [await realpath(first), await realpath(second)] }))
    expect((await asAiko(t, 'POST', '/api/projects', { name: 'shared', repos: [await realpath(second)] })).status).toBe(200)
    const answered = await json(await asAiko(t, 'POST', `/api/settings-approvals/${renamed.approvalId}`, { decision: 'approve' }))
    expect(answered.body).toMatchObject({ state: 'failed', error: 'A project with that name already exists. Nothing was changed.' })
    expect((await createProjectStore().get('proj-a'))?.name).toBe('Alpha')
  })

  test('a project card fails its Approve when a repo it adds now points somewhere else', async () => {
    const t = await setup()
    const [first, second, other] = [join(t.home, 'repo-a'), join(t.home, 'repo-b'), join(t.home, 'repo-c')]
    for (const path of [first, second, other]) { await mkdir(path); await initScratchGitRepo(path) }
    await seedProject(t.dir, { id: 'proj-a', name: 'Alpha', repos: [await realpath(first)] })
    const { token } = await t.turn()
    const proposed = await realpath(second)
    const added = await card(await asBot(t, token, 'PUT', '/api/projects/proj-a', { repos: [await realpath(first), proposed] }))
    await rm(second, { recursive: true, force: true })
    await symlink(await realpath(other), proposed)
    const answered = await json(await asAiko(t, 'POST', `/api/settings-approvals/${added.approvalId}`, { decision: 'approve' }))
    expect(answered.body).toMatchObject({ state: 'failed', error: `${REPO_MOVED} Nothing was changed.` })
    expect((await createProjectStore().get('proj-a'))?.repos).toEqual([await realpath(first)])
  })

  test('a group card fails its Approve when a person it adds can no longer join', async () => {
    const t = await setup()
    const { token } = await t.turn()
    const users = (await (await asAiko(t, 'GET', '/api/users')).json() as { users: Array<{ id: string; email: string }> }).users
    const kenji = users.find(user => user.email === 'kenji@kumo.co')!.id
    const made = await card(await asBot(t, token, 'POST', '/api/groups', { bots: ['overview', 'reader'], name: 'Pair', people: [kenji] }))
    const existing = await json(await asAiko(t, 'POST', '/api/groups', { bots: ['overview', 'reader'], name: 'Duo' }))
    expect(existing.status).toBe(201)
    const edited = await card(await asBot(t, token, 'PUT', `/api/groups/${existing.body.id as string}`, { people: [kenji] }))
    expect((await asAiko(t, 'PUT', `/api/users/${kenji}/role`, { role: 'dev' })).status).toBe(200)
    for (const approvalId of [made.approvalId, edited.approvalId]) {
      const answered = await json(await asAiko(t, 'POST', `/api/settings-approvals/${approvalId}`, { decision: 'approve' }))
      expect(answered.body).toMatchObject({ state: 'failed', error: 'Kenji is Dev; this group is Admin. Nothing was changed.' })
    }
    expect((await createGroupStore().list()).map(group => [group.name, group.people])).toEqual([['Duo', ['u-1']]])
  })

  test('a bot lists and reads groups; making, changing and deleting post cards; group chats stay person-only', async () => {
    const t = await setup()
    const { token } = await t.turn()
    expect((await asBot(t, token, 'GET', '/api/groups')).status).toBe(200)
    const made = await card(await asBot(t, token, 'POST', '/api/groups', { bots: ['overview', 'reader'], name: 'Pair' }))
    expect(made.card.title).toBe('Make group Pair')
    expect(await createGroupStore().list()).toEqual([])
    expect((await asAiko(t, 'POST', `/api/settings-approvals/${made.approvalId}`, { decision: 'approve' })).status).toBe(200)
    const [group] = await createGroupStore().list()
    expect(group).toMatchObject({ name: 'Pair', bots: ['overview', 'reader'], owner: 'u-1' })
    expect((await asBot(t, token, 'GET', `/api/groups/${group!.id}`)).status).toBe(200)
    await card(await asBot(t, token, 'PUT', `/api/groups/${group!.id}`, { name: 'Duo' }))
    await card(await asBot(t, token, 'DELETE', `/api/groups/${group!.id}`))
    expect(await json(await asBot(t, token, 'POST', `/api/groups/${group!.id}/chats`, { message: 'hi' }))).toEqual({ status: 403, body: { error: GROUPS_PEOPLE_ONLY } })
    const limited = await t.turn('reader')
    expect((await asBot(t, limited.token, 'GET', '/api/groups')).status).toBe(403)
  })
})

describe('live context in the prompt', () => {
  const rulesOf = (t: Setup, _id: string) => {
    const rules = t.resolved.at(-1)?.params.coreRules
    if (rules === undefined || rules === '') throw new Error('the turn had no rules')
    return rules
  }

  test('Shiki and a Full access bot in an admin chat know the projects, bots, Chat home and the clone; limited bots and members do not', async () => {
    const t = await setup()
    for (const bot of ['shikidan', 'web-only']) {
      const { id } = await t.turn(bot)
      expect(rulesOf(t, id)).toContain('## What you know about this Shikidan')
      expect(rulesOf(t, id)).toContain('- Overview (overview): general, Claude sonnet')
    }
    const limited = await t.turn('reader')
    expect(rulesOf(t, limited.id)).not.toContain('## What you know about this Shikidan')
    const member = await t.turn('reader', await t.signIn(MAI.email, MAI.password))
    expect(rulesOf(t, member.id)).not.toContain('## What you know about this Shikidan')
  })
})
