import { afterEach, describe, expect, test } from 'bun:test'

import { createBotStore, DEFAULT_LIMITS, type Bot } from '../server/bots'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'
import { seedProject } from './support/projects'

afterEach(closeTeamApps)

const RAVI = { email: 'ravi@kumo.co', password: 'long-password-3' }
const MAI = { email: 'mai@kumo.co', password: 'long-password-2' }

const blank = (extra: Record<string, unknown> = {}) => ({
  name: 'Helper', description: '', kind: 'personal', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [],
  instructions: 'Be brief.', starters: [], tools: { read: false, edit: false, web: true }, apps: [], projects: [], roles: [], canAsk: [], limits: DEFAULT_LIMITS, ...extra,
})

type Saved = { bot: Bot & { usable: boolean; mine: boolean } }

async function asRavi(team: TeamApp, method: string, path: string, body?: unknown): Promise<Response> {
  return team.call(method, path, { cookie: await team.signIn(RAVI.email, RAVI.password), ...(body === undefined ? {} : { body }) })
}

const setPolicy = (team: TeamApp, body: Record<string, unknown>) => team.call('PUT', '/api/policy', { bearer: team.bearer, body })

describe('a member makes their own bot from Blank', () => {
  test('a Dev with no preset shared saves a bot only they see, and can chat with it', async () => {
    const team = await teamApp()
    const response = await asRavi(team, 'POST', '/api/bots', blank())
    expect(response.status).toBe(200)
    const { bot } = await response.json() as Saved
    expect(bot).toMatchObject({ kind: 'personal', presetId: null, roles: [], ownerId: 'u-3', usable: true, mine: true, tools: { read: false, edit: false, web: true } })
    const listed = async (cookie: string) => ((await (await team.call('GET', '/api/bots', { cookie })).json()) as { bots: Array<{ id: string }> }).bots.map(entry => entry.id)
    expect(await listed(await team.signIn(RAVI.email, RAVI.password))).toContain(bot.id)
    expect(await listed(await team.signIn(MAI.email, MAI.password))).not.toContain(bot.id)
    const chat = await asRavi(team, 'POST', '/api/jobs', { purpose: 'chat', engine: 'claude', prompt: 'hi', bot: bot.id })
    expect(chat.status).toBe(200)
    const launched = team.resolved.at(-1)!.params
    expect(launched.edit).toBe(false)
    expect(launched.toolGuard).toMatchObject({ botName: 'Helper', projects: [] })
    expect(launched.toolGuard?.tools).toMatchObject({ edit: 'off', read: 'off' })
  })

  test('kind, sharing and limits sent by a member are not kept', async () => {
    const team = await teamApp()
    const response = await asRavi(team, 'POST', '/api/bots', blank({ kind: 'general', roles: ['dev', 'biz'], limits: { maxRunMinutes: 30, answersPerDay: 0, generalAsks: 10 } }))
    expect(response.status).toBe(200)
    const stored = await createBotStore(team.dir).get(((await response.json()) as Saved).bot.id)
    expect(stored).toMatchObject({ kind: 'personal', presetId: null, roles: [], limits: DEFAULT_LIMITS })
  })

  test('anything past the role is refused', async () => {
    const team = await teamApp()
    const project = await seedProject(team.dir, { name: 'Shop', repos: [team.home] })
    await setPolicy(team, { role: 'dev', tool: 'web', access: 'off' })
    const refusals: Array<[Record<string, unknown>, string]> = [
      [{ tools: { read: true, edit: true, web: false } }, 'Edit projects and run commands is for admins.'],
      [{ engine: 'codex', tools: { read: false, edit: false, web: false } }, 'Codex bots always edit projects and run commands, which is for admins.'],
      [{ engine: 'claude:work', tools: { read: false, edit: false, web: false } }, 'Named Claude accounts are for admins.'],
      [{ engines: ['claude', 'claude:work'], tools: { read: false, edit: false, web: false } }, 'Named Claude accounts are for admins.'],
      [{ engines: ['claude', 'codex'], tools: { read: false, edit: false, web: false } }, 'Codex bots always edit projects and run commands, which is for admins.'],
      [{ tools: { read: false, edit: false, web: true } }, 'Web search and pages is off for Dev in Tools and access.'],
      [{ tools: { read: true, edit: false, web: false }, projects: [project.id] }, "Dev can't read one of this bot's projects."],
      [{ tools: { read: false, edit: false, web: false }, apps: ['github'] }, 'GitHub is off for Dev in Tools and access.'],
    ]
    for (const [extra, error] of refusals) {
      const response = await asRavi(team, 'POST', '/api/bots', blank(extra))
      expect({ status: response.status, body: await response.json() }).toEqual({ status: 400, body: { error } })
    }
  })

  test('what the role allows is kept: its projects and its connectors', async () => {
    const team = await teamApp()
    const project = await seedProject(team.dir, { name: 'Shop', repos: [team.home] })
    await setPolicy(team, { role: 'dev', readProjects: [project.id] })
    await setPolicy(team, { role: 'dev', tool: 'github', access: 'allowed' })
    const response = await asRavi(team, 'POST', '/api/bots', blank({ tools: { read: true, edit: false, web: true }, projects: [project.id], apps: ['github'] }))
    expect(response.status).toBe(200)
    expect(((await response.json()) as Saved).bot).toMatchObject({ projects: [project.id], apps: ['github'], tools: { read: true, edit: false, web: true } })
    const projects = ((await (await asRavi(team, 'GET', '/api/projects')).json()) as { projects: Array<{ id: string }> }).projects
    expect(projects.map(entry => entry.id)).toEqual([project.id])
  })

  test('a rename keeps the bot’s own tools and stays a bot from Blank', async () => {
    const team = await teamApp()
    const { bot } = await (await asRavi(team, 'POST', '/api/bots', blank())).json() as Saved
    const renamed = await asRavi(team, 'PUT', `/api/bots/${bot.id}`, { name: 'Renamed', presetId: 'someone-else' })
    expect(renamed.status).toBe(200)
    expect(await createBotStore(team.dir).get(bot.id)).toMatchObject({ name: 'Renamed', presetId: null, tools: { read: false, edit: false, web: true } })
  })

  test('Test chat refuses a draft past the role, as a save does', async () => {
    const team = await teamApp()
    const project = await seedProject(team.dir, { name: 'Shop', repos: [team.home] })
    const drafts: Array<[Record<string, unknown>, string]> = [
      [{ tools: { read: true, edit: true, web: false } }, 'Edit projects and run commands is for admins.'],
      [{ engine: 'codex', tools: { read: false, edit: false, web: false } }, 'Codex bots always edit projects and run commands, which is for admins.'],
      [{ engine: 'claude:work', tools: { read: false, edit: false, web: false } }, 'Named Claude accounts are for admins.'],
      [{ tools: { read: true, edit: false, web: false }, projects: [project.id] }, "Dev can't read one of this bot's projects."],
      [{ tools: { read: false, edit: false, web: false }, apps: ['github'] }, 'GitHub is off for Dev in Tools and access.'],
    ]
    for (const [extra, error] of drafts) {
      const response = await asRavi(team, 'POST', '/api/bots/test', { message: 'hi', draft: blank(extra) })
      expect({ status: response.status, body: await response.json() }).toEqual({ status: 400, body: { error } })
    }
    const fine = await asRavi(team, 'POST', '/api/bots/test', { message: 'hi', draft: blank() })
    expect(fine.status).toBe(200)
    expect(team.resolved.at(-1)!.params.edit).toBe(false)
  })

  test('a stored bot from Blank with more than the role allows runs held to the role', async () => {
    const team = await teamApp()
    const project = await seedProject(team.dir, { name: 'Shop', repos: [team.home] })
    await createBotStore(team.dir).save({ ...blank({ tools: { read: true, edit: true, web: true }, projects: [project.id], apps: ['github'] }), id: 'bot-wide001', ownerId: 'u-3', updatedAt: new Date().toISOString() } as Bot)
    const chat = await asRavi(team, 'POST', '/api/jobs', { purpose: 'chat', engine: 'claude', prompt: 'hi', bot: 'bot-wide001' })
    expect(chat.status).toBe(200)
    const launched = team.resolved.at(-1)!.params
    expect(launched.edit).toBe(false)
    expect(launched.toolGuard?.tools.edit).toBe('off')
    expect(launched.toolGuard?.projects).toEqual([])
    expect(launched.toolGuard?.apps ?? {}).toEqual({})
    expect(launched.apps?.tools.map(tool => tool.name) ?? []).toEqual([])
  })

  test('a bot from Blank always keeps the default limits, an admin’s too', async () => {
    const team = await teamApp()
    const response = await team.call('POST', '/api/bots', { bearer: team.bearer, body: blank({ limits: { maxRunMinutes: 30, answersPerDay: 0, generalAsks: 10 } }) })
    expect(response.status).toBe(200)
    expect(await createBotStore(team.dir).get(((await response.json()) as Saved).bot.id)).toMatchObject({ limits: DEFAULT_LIMITS })
  })

  test('a project the role lost is no longer listed for the owner of a bot from Blank', async () => {
    const team = await teamApp()
    const project = await seedProject(team.dir, { name: 'Shop', repos: [team.home] })
    await createBotStore(team.dir).save({ ...blank({ tools: { read: true, edit: false, web: false }, projects: [project.id] }), id: 'bot-shop0001', ownerId: 'u-3', updatedAt: new Date().toISOString() } as Bot)
    const projects = ((await (await asRavi(team, 'GET', '/api/projects')).json()) as { projects: Array<{ id: string }> }).projects
    expect(projects).toEqual([])
    const { bot } = await (await asRavi(team, 'GET', '/api/bots/bot-shop0001')).json() as { bot: { projectNames: string[]; hasRepos: boolean } }
    expect(bot).toMatchObject({ projectNames: [], hasRepos: false })
  })

  test('a personal bot whose preset was removed can’t be turned into a bot from Blank', async () => {
    const team = await teamApp()
    await createBotStore(team.dir).save({ ...blank(), presetId: 'gone-preset', id: 'bot-orphan01', ownerId: 'u-3', updatedAt: new Date().toISOString() } as Bot)
    const response = await asRavi(team, 'PUT', '/api/bots/bot-orphan01', { presetId: null, engine: 'claude', tools: { read: false, edit: false, web: false }, projects: [], apps: [] })
    expect(response.status).not.toBe(200)
    expect(await createBotStore(team.dir).get('bot-orphan01')).toMatchObject({ presetId: 'gone-preset' })
  })

  test('a bot from Blank on an AI only admins may use does not run for a member', async () => {
    const team = await teamApp()
    await createBotStore(team.dir).save({ ...blank({ engine: 'codex', tools: { read: true, edit: true, web: true } }), id: 'bot-codex01', ownerId: 'u-3', updatedAt: new Date().toISOString() } as Bot)
    const { bot } = await (await asRavi(team, 'GET', '/api/bots/bot-codex01')).json() as Saved
    expect(bot.usable).toBe(false)
  })
})
