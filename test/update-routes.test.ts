import { afterEach, describe, expect, test } from 'bun:test'

import { UPDATE_PEOPLE_ONLY } from '../server/routes/update'
import { NOTHING_TO_UPDATE } from '../server/self-update'
import { turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp } from './support/team-app'

afterEach(() => closeTeamApps())

describe('update routes', () => {
  test('an admin sees the update is off until a branch to follow is set, and can’t apply it', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('aiko@kumo.co', 'long-password-1')
    const status = await team.call('GET', '/api/update', { cookie })
    expect(status.status).toBe(200)
    expect(await status.json()).toMatchObject({ phase: 'off', ref: null, openTerminals: 0 })
    const applied = await team.call('POST', '/api/update', { cookie })
    expect(applied.status).toBe(409)
    expect(await applied.json()).toEqual({ error: NOTHING_TO_UPDATE })
    expect((await team.call('DELETE', '/api/update', { cookie })).status).toBe(409)
  })

  test('members are refused', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('GET', '/api/update', { cookie })).status).toBe(403)
    expect((await team.call('POST', '/api/update/check', { cookie })).status).toBe(403)
    expect((await team.call('POST', '/api/update', { cookie })).status).toBe(403)
    expect((await team.call('DELETE', '/api/update', { cookie })).status).toBe(403)
  })

  test('a bot turn is refused', async () => {
    const team = await teamApp()
    const started = await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })
    const asBot = { bearer: turnToken((await started.json() as { id: string }).id, team.bearer) }
    const refused = await team.call('POST', '/api/update', asBot)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: UPDATE_PEOPLE_ONLY })
    expect((await team.call('GET', '/api/update', asBot)).status).toBe(403)
  })

  test('the CLI token can read the status', async () => {
    const team = await teamApp()
    expect((await team.call('GET', '/api/update', { bearer: team.bearer })).status).toBe(200)
  })
})
