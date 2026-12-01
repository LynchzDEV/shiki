import { afterEach, expect, spyOn, test } from 'bun:test'
import { createBotStore, type Bot } from '../server/bots'
import * as secrets from '../server/secrets'
import { turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

const endpoint = '/api/chat/command-prompts'
const save = (team: TeamApp, mode: string) => team.call('PUT', endpoint, { bearer: team.bearer, body: { mode } })

async function start(team: TeamApp, extra: Record<string, unknown> = {}, cookie?: string): Promise<string> {
  const response = await team.call('POST', '/api/jobs', {
    ...(cookie === undefined ? { bearer: team.bearer } : { cookie }),
    body: { purpose: 'chat', engine: 'claude', prompt: 'hello', cwd: team.home, ...extra },
  })
  expect(response.status).toBe(200)
  return (await response.json() as { id: string }).id
}

async function saveBot(id: string, tools: Bot['tools']): Promise<void> {
  await createBotStore().save({
    id, name: id, description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools, projects: [], roles: ['admin'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
  })
}

async function savedModes(team: TeamApp, id: string): Promise<Array<string | undefined>> {
  const response = await team.call('GET', `/api/jobs?chat=${id}`, { bearer: team.bearer })
  return (await response.json() as { jobs: Array<{ permissionMode?: string }> }).jobs.map(job => job.permissionMode)
}

async function reply(team: TeamApp, id: string, extra: Record<string, unknown> = {}): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const response = await team.call('GET', `/api/jobs?chat=${id}`, { bearer: team.bearer })
    const { jobs } = await response.json() as { jobs: Array<{ status: string }> }
    if (jobs.every(job => job.status !== 'running')) {
      expect((await team.call('POST', `/api/jobs/${id}/reply`, { bearer: team.bearer, body: { message: 'again', ...extra } })).status).toBe(200)
      return
    }
    await Bun.sleep(25)
  }
  throw new Error('chat still running')
}

test('unset command prompts use Claude settings', async () => {
  const team = await teamApp()
  await start(team)
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('settings')
  const response = await team.call('GET', endpoint, { bearer: team.bearer })
  expect(await response.json()).toMatchObject({ mode: 'settings', settingsMode: expect.any(String) })
})

test('never ask applies to admin turns and replies until switched back', async () => {
  const team = await teamApp()
  expect((await save(team, 'never-ask')).status).toBe(200)
  const id = await start(team)
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('bypass')
  await reply(team, id)
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('bypass')
  expect((await save(team, 'settings')).status).toBe(200)
  await reply(team, id)
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('settings')
})

test('never ask preserves explicit admin modes and guarded member turns', async () => {
  const team = await teamApp()
  expect((await save(team, 'never-ask')).status).toBe(200)
  await start(team, { permissionMode: 'plan' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('plan')
  const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
  await start(team, { permissionMode: 'bypass' }, cookie)
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('ask')
})

test('never ask applies with team mode off and skips Codex', async () => {
  const team = await teamApp({ on: false })
  expect((await save(team, 'never-ask')).status).toBe(200)
  await start(team)
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('bypass')
  await start(team, { engine: 'codex' })
  expect(team.resolved.at(-1)?.params.permissionMode).toBeUndefined()
})

test('command prompts rejects members and invalid modes', async () => {
  const team = await teamApp()
  const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
  expect((await team.call('GET', endpoint, { cookie })).status).toBe(403)
  expect((await team.call('PUT', endpoint, { cookie, body: { mode: 'never-ask' } })).status).toBe(403)
  expect((await save(team, 'invalid')).status).toBe(400)
})

test('a running turn token cannot change command prompts', async () => {
  const team = await teamApp({ spawnAs: spawn => ({ ...spawn, cmd: 'sleep', args: ['30'] }) })
  const id = await start(team)
  try {
    expect((await team.call('PUT', endpoint, { bearer: turnToken(id, team.bearer), body: { mode: 'never-ask' } })).status).toBe(403)
  } finally {
    expect((await team.call('POST', `/api/jobs/${id}/kill`, { bearer: team.bearer })).status).toBe(200)
  }
})

test('unset command prompts ignore the mode a new chat asks for, as before never-ask', async () => {
  const team = await teamApp()
  const id = await start(team, { permissionMode: 'bypass' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('settings')
  expect(await savedModes(team, id)).toEqual([undefined])
  await start(team, { permissionMode: 'not-a-mode' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('settings')
})

test('never ask takes the mode a new chat asks for and never saves bypass', async () => {
  const team = await teamApp()
  expect((await save(team, 'never-ask')).status).toBe(200)
  await start(team, { permissionMode: 'not-a-mode' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('bypass')
  const asked = await start(team, { permissionMode: 'ask' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('ask')
  expect(await savedModes(team, asked)).toEqual(['ask'])
  const bypassed = await start(team, { permissionMode: 'bypass' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('bypass')
  expect(await savedModes(team, bypassed)).toEqual([undefined])
})

test('never ask keeps guarded admin bots in ask mode', async () => {
  const team = await teamApp()
  await saveBot('talk', { read: false, edit: false, web: false })
  await saveBot('reader', { read: true, edit: false, web: false })
  expect((await save(team, 'never-ask')).status).toBe(200)
  for (const bot of ['talk', 'reader']) {
    await start(team, { bot, permissionMode: 'bypass' })
    expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('ask')
    await start(team, { bot })
    expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('ask')
  }
})

test('an explicit mode on an unguarded custom bot is dropped by default and is saved and launched under never ask', async () => {
  const team = await teamApp()
  await saveBot('full', { read: true, edit: true, web: true })
  const id = await start(team, { bot: 'full' })
  await reply(team, id, { permissionMode: 'bypass' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('settings')
  await reply(team, id, { permissionMode: 'plan' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('settings')
  expect((await save(team, 'never-ask')).status).toBe(200)
  await reply(team, id, { permissionMode: 'plan' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('plan')
  await reply(team, id)
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('plan')
  await reply(team, id, { permissionMode: 'bypass' })
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('bypass')
  expect(await savedModes(team, id)).not.toContain('bypass')
  expect((await save(team, 'settings')).status).toBe(200)
  await reply(team, id)
  expect(team.resolved.at(-1)?.launch?.permissionMode).toBe('settings')
})

test('a setting flip between reads never launches a new chat sent with plan in bypass', async () => {
  const readConfig = secrets.readConfig
  let reads = 0
  const flipping = spyOn(secrets, 'readConfig').mockImplementation(async () => Object.defineProperty({ ...await readConfig() }, 'chatCommandPrompts', {
    get: () => reads++ === 0 ? 'settings' : 'never-ask',
    enumerable: true,
  }))
  try {
    const team = await teamApp()
    reads = 0
    const id = await start(team, { permissionMode: 'plan' })
    expect(reads).toBeGreaterThan(0)
    expect(team.resolved.at(-1)?.launch?.permissionMode).not.toBe('bypass')
    expect(await savedModes(team, id)).not.toContain('bypass')
  } finally {
    flipping.mockRestore()
  }
})

