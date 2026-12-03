import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { disconnectPersonal, disconnectShared } from '../server/connectors/disconnect'
import { migrateOwnerSlot, personalRecord, readPeople, removePerson, writePersonal } from '../server/connectors/people-store'
import { createRunAction } from '../server/connectors/run'
import { readConnectorTokens, writeConnector } from '../server/connectors/token-store'
import { closeTeamApps, teamApp } from './support/team-app'

let dir: string
const saved = process.env.SKD_CONFIG_DIR
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-races-'))
  process.env.SKD_CONFIG_DIR = dir
})
afterEach(async () => {
  if (saved === undefined) delete process.env.SKD_CONFIG_DIR
  else process.env.SKD_CONFIG_DIR = saved
  await rm(dir, { recursive: true, force: true })
})

const ON = { on: true, firstAdmin: 'u-1' }
const MAI = { kind: 'person', id: 'u-2' } as const
const drive = (refreshToken: string, expiresAt: number, as = 'mai@kumo.co') => ({
  clientId: 'client-1', clientSecret: 'client-secret-0001', refreshToken, accessToken: `at-${refreshToken}`, expiresAt, as, drives: [{ id: 'd1', name: 'Sales' }], by: 'u-2', connectedAt: 1,
})

type Seen = { url: string; authorization: string | null }

function google(refreshGate: Promise<void> | null) {
  const seen: Seen[] = []
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    seen.push({ url, authorization: new Headers(init.headers).get('authorization') })
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      await refreshGate
      return Response.json({ access_token: 'at-refreshed-old-account', expires_in: 3600 })
    }
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) return Response.json({})
    return Response.json({ files: [] })
  }) as typeof globalThis.fetch
  return { fetch, seen }
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open = () => {}
  const promise = new Promise<void>(resolve => { open = resolve })
  return { promise, open }
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await Bun.sleep(2)
  }
}

const runFor = (fetch: typeof globalThis.fetch) => createRunAction({ fetch, plugins: async () => { throw new Error('no plugins') }, dir, mode: () => ON })
const search = { query: 'renewal' }

describe('a Drive refresh racing a reconnect or a disconnect', () => {
  test('a refresh that finishes after a reconnect never overwrites the new login', async () => {
    const paused = gate()
    const { fetch, seen } = google(paused.promise)
    await writePersonal('u-2', 'drive', drive('rt-old-0001', 0))
    const call = runFor(fetch)('drive', 'drive_search', search, MAI)
    await until(() => seen.some(entry => entry.url.startsWith('https://oauth2.googleapis.com/token')))
    await writePersonal('u-2', 'drive', drive('rt-new-0001', Date.now() + 3_600_000, 'mai.new@kumo.co'))
    paused.open()
    await call
    expect(await personalRecord('u-2', 'drive')).toMatchObject({ refreshToken: 'rt-new-0001', accessToken: 'at-rt-new-0001', as: 'mai.new@kumo.co' })
    seen.length = 0
    await runFor(fetch)('drive', 'drive_search', search, MAI)
    expect([...new Set(seen.map(entry => entry.authorization))]).toEqual(['Bearer at-rt-new-0001'])
  })

  test('a refresh that finishes after a disconnect saves nothing', async () => {
    const paused = gate()
    const { fetch, seen } = google(paused.promise)
    await writePersonal('u-2', 'drive', drive('rt-old-0002', 0))
    const call = runFor(fetch)('drive', 'drive_search', search, MAI)
    await until(() => seen.some(entry => entry.url.startsWith('https://oauth2.googleapis.com/token')))
    await disconnectPersonal('u-2', 'drive', { fetch })
    paused.open()
    await call
    expect(await personalRecord('u-2', 'drive')).toBeUndefined()
  })
})

describe('disconnects that share one Drive login', () => {
  test('disconnecting the shared and the personal slot at once revokes exactly once and empties both', async () => {
    const { fetch, seen } = google(null)
    await writeConnector('drive', drive('rt-both-0001', Date.now() + 3_600_000))
    await writePersonal('owner', 'drive', drive('rt-both-0001', Date.now() + 3_600_000))
    await Promise.all([disconnectPersonal('owner', 'drive', { fetch }), disconnectShared('drive', { fetch })])
    expect(seen.filter(entry => entry.url.startsWith('https://oauth2.googleapis.com/revoke'))).toHaveLength(1)
    expect(await personalRecord('owner', 'drive')).toBeUndefined()
    expect((await readConnectorTokens()).drive).toBeUndefined()
  })
})

describe('shared and personal slots holding one Drive login', () => {
  const OWNER = { kind: 'person', id: 'u-1' } as const
  const revokes = (seen: Seen[]) => seen.filter(entry => entry.url.startsWith('https://oauth2.googleapis.com/revoke')).length
  const refreshes = (seen: Seen[]) => seen.filter(entry => entry.url.startsWith('https://oauth2.googleapis.com/token')).length

  test('after the migration, disconnecting the personal copy first leaves the server login refreshing, and the last disconnect revokes', async () => {
    const { fetch, seen } = google(null)
    await writeConnector('drive', { ...drive('rt-copied-0001', 0), by: 'u-1' })
    await migrateOwnerSlot('u-1')
    await disconnectPersonal('owner', 'drive', { fetch })
    expect(revokes(seen)).toBe(0)
    await runFor(fetch)('drive', 'drive_search', search, { kind: 'server' })
    expect(refreshes(seen)).toBe(1)
    expect((await readConnectorTokens()).drive?.accessToken).toBe('at-refreshed-old-account')
    await disconnectShared('drive', { fetch })
    expect(revokes(seen)).toBe(1)
  })

  test('disconnecting the server login first leaves the owner’s copy refreshing, and the last disconnect revokes', async () => {
    const { fetch, seen } = google(null)
    await writeConnector('drive', { ...drive('rt-copied-0002', 0), by: 'u-1' })
    await migrateOwnerSlot('u-1')
    await disconnectShared('drive', { fetch })
    expect(revokes(seen)).toBe(0)
    await runFor(fetch)('drive', 'drive_search', search, OWNER)
    expect(refreshes(seen)).toBe(1)
    expect((await personalRecord('owner', 'drive'))?.accessToken).toBe('at-refreshed-old-account')
    await disconnectPersonal('owner', 'drive', { fetch })
    expect(revokes(seen)).toBe(1)
  })

  test('a refresh during one person’s call updates only that person’s record', async () => {
    const { fetch } = google(null)
    await writeConnector('drive', drive('rt-server-0001', Date.now() + 3_600_000))
    await writePersonal('u-3', 'drive', drive('rt-ravi-0001', Date.now() + 3_600_000))
    await writePersonal('u-2', 'drive', drive('rt-mai-0003', 0))
    await runFor(fetch)('drive', 'drive_search', search, MAI)
    expect((await personalRecord('u-2', 'drive'))?.accessToken).toBe('at-refreshed-old-account')
    expect((await personalRecord('u-3', 'drive'))?.accessToken).toBe('at-rt-ravi-0001')
    expect((await readConnectorTokens()).drive?.accessToken).toBe('at-rt-server-0001')
  })
})

describe('a person removed while their own connect is in flight', () => {
  const savedPort = process.env.SKD_PORT
  afterEach(async () => {
    await closeTeamApps()
    if (savedPort === undefined) delete process.env.SKD_PORT
    else process.env.SKD_PORT = savedPort
  })

  function held(slowUrl: string, answers: Record<string, () => Response>) {
    const paused = gate()
    const seen: string[] = []
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      seen.push(url)
      if (url.startsWith(slowUrl)) await paused.promise
      const key = Object.keys(answers).sort((a, b) => b.length - a.length).find(prefix => url.startsWith(prefix))
      return key === undefined ? new Response('{}', { status: 404 }) : answers[key]!()
    }) as typeof globalThis.fetch
    return { fetch, seen, open: paused.open, reached: () => seen.some(url => url.startsWith(slowUrl)) }
  }

  test('a GitHub token checked across the removal is refused, not saved, and retired', async () => {
    const github = held('https://api.github.com/user', {
      'https://api.github.com/user/repos': () => Response.json([{ owner: { login: 'kumo-co' } }]),
      'https://api.github.com/user': () => Response.json({ login: 'mai-tan' }),
    })
    const team = await teamApp({ fetch: github.fetch })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const connecting = team.call('POST', '/api/connectors/mine/github', { cookie: mai, body: { token: 'github_pat_mai-removed-1' } })
    await until(github.reached)
    await removePerson('u-2')
    github.open()
    const response = await connecting
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'You were removed from this Shikidan.' })
    expect(await personalRecord('u-2', 'github')).toBeUndefined()
    expect((await readPeople()).retired).toContain('github_pat_mai-removed-1')
  })

  test('a Slack sign-in finishing across the removal is refused, not saved, and retired', async () => {
    const slack = held('https://slack.com/api/oauth.v2.access', {
      'https://slack.com/api/oauth.v2.access': () => Response.json({ ok: true, authed_user: { access_token: 'xoxp-mai-removed-1' } }),
      'https://slack.com/api/auth.test': () => Response.json({ ok: true, url: 'https://kumo.slack.com/', team: 'Kumo', user: 'mai' }),
    })
    const team = await teamApp({ fetch: slack.fetch })
    process.env.SKD_PORT = '7798'
    const host = { host: '127.0.0.1:7798' }
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    expect((await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })).status).toBe(200)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const started = await team.call('POST', '/api/connectors/mine/slack/start', { cookie: mai, headers: host })
    const state = new URL(((await started.json()) as { url: string }).url).searchParams.get('state')!
    await team.call('GET', `/connect/slack/callback?code=the-code&state=${state}`)
    const finishing = team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: mai })
    await until(slack.reached)
    await removePerson('u-2')
    slack.open()
    const response = await finishing
    expect(response.status).toBe(409)
    expect(await response.text()).toContain('You were removed from this Shikidan.')
    expect(await personalRecord('u-2', 'slack')).toBeUndefined()
    expect((await readPeople()).retired).toContain('xoxp-mai-removed-1')
  })

  async function slackFinishPausedAtExchange(token: string, whoAmI: Record<string, unknown> = { ok: true, url: 'https://kumo.slack.com/', team: 'Kumo', user: 'mai' }): Promise<{ finishing: Promise<Response>; open: () => void; revokes: () => Array<string | null> }> {
    const paused = gate()
    const seen: Array<{ url: string; authorization: string | null }> = []
    const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input)
      seen.push({ url, authorization: new Headers(init.headers).get('authorization') })
      if (url.startsWith('https://slack.com/api/oauth.v2.access')) {
        await paused.promise
        return Response.json({ ok: true, authed_user: { access_token: token } })
      }
      if (url.startsWith('https://slack.com/api/auth.test')) return Response.json(whoAmI)
      if (url.startsWith('https://slack.com/api/auth.revoke')) return Response.json({ ok: true, revoked: true })
      return new Response('{}', { status: 404 })
    }) as typeof globalThis.fetch
    const team = await teamApp({ fetch })
    process.env.SKD_PORT = '7798'
    const host = { host: '127.0.0.1:7798' }
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    expect((await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })).status).toBe(200)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const started = await team.call('POST', '/api/connectors/mine/slack/start', { cookie: mai, headers: host })
    const state = new URL(((await started.json()) as { url: string }).url).searchParams.get('state')!
    await team.call('GET', `/connect/slack/callback?code=the-code&state=${state}`)
    const finishing = team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: mai })
    await until(() => seen.some(entry => entry.url.startsWith('https://slack.com/api/oauth.v2.access')))
    return { finishing, open: paused.open, revokes: () => seen.filter(entry => entry.url.startsWith('https://slack.com/api/auth.revoke')).map(entry => entry.authorization) }
  }

  test('a Slack sign-in refused by a disconnect during it revokes the issued token once at Slack', async () => {
    const slack = await slackFinishPausedAtExchange('xoxp-mai-disconnected-1')
    await disconnectPersonal('u-2', 'slack', { fetch: globalThis.fetch })
    slack.open()
    const response = await slack.finishing
    expect(response.status).toBe(409)
    expect(await response.text()).toContain('A disconnect or another sign-in happened meanwhile. Sign in again.')
    expect(await personalRecord('u-2', 'slack')).toBeUndefined()
    expect((await readPeople()).retired).toContain('xoxp-mai-disconnected-1')
    expect(slack.revokes()).toEqual(['Bearer xoxp-mai-disconnected-1'])
  })

  test('a Slack sign-in refused by a removal during it revokes the issued token once at Slack', async () => {
    const slack = await slackFinishPausedAtExchange('xoxp-mai-removed-2')
    await removePerson('u-2')
    slack.open()
    const response = await slack.finishing
    expect(response.status).toBe(409)
    expect(await response.text()).toContain('You were removed from this Shikidan.')
    expect((await readPeople()).retired).toContain('xoxp-mai-removed-2')
    expect(slack.revokes()).toEqual(['Bearer xoxp-mai-removed-2'])
  })

  test('a Slack sign-in whose token then fails its check revokes the issued token once at Slack', async () => {
    const slack = await slackFinishPausedAtExchange('xoxp-mai-failed-check-1', { ok: false, error: 'invalid_auth' })
    slack.open()
    const response = await slack.finishing
    expect(response.status).toBe(400)
    expect(await personalRecord('u-2', 'slack')).toBeUndefined()
    expect((await readPeople()).retired).toContain('xoxp-mai-failed-check-1')
    expect(slack.revokes()).toEqual(['Bearer xoxp-mai-failed-check-1'])
  })

  test('a refused Slack sign-in whose token another slot still holds is not revoked', async () => {
    const slack = await slackFinishPausedAtExchange('xoxp-held-by-ravi-1')
    await writePersonal('u-3', 'slack', { token: 'xoxp-held-by-ravi-1', team: 'Kumo', url: 'kumo.slack.com', as: '@ravi', by: 'u-3', connectedAt: 1 })
    await removePerson('u-2')
    slack.open()
    expect((await slack.finishing).status).toBe(409)
    expect((await personalRecord('u-3', 'slack'))?.token).toBe('xoxp-held-by-ravi-1')
    expect(slack.revokes()).toEqual([])
  })

  test('a Drive sign-in finishing across the removal is refused, not saved, retired and revoked at Google', async () => {
    const google = held('https://oauth2.googleapis.com/token', {
      'https://oauth2.googleapis.com/token': () => Response.json({ access_token: 'at-mai-removed-1', refresh_token: 'rt-mai-removed-1', expires_in: 3600 }),
      'https://openidconnect.googleapis.com/v1/userinfo': () => Response.json({ email: 'mai@kumo.co' }),
      'https://www.googleapis.com/drive/v3/drives': () => Response.json({ drives: [] }),
      'https://oauth2.googleapis.com/revoke': () => Response.json({}),
    })
    const team = await teamApp({ fetch: google.fetch })
    process.env.SKD_PORT = '7798'
    const host = { host: '127.0.0.1:7798' }
    await writeConnector('drive', { ...drive('rt-shared-0001', Date.now() + 3_600_000), by: 'u-1' })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const started = await team.call('POST', '/api/connectors/mine/drive/start', { cookie: mai, headers: host })
    const state = new URL(((await started.json()) as { url: string }).url).searchParams.get('state')!
    await team.call('GET', `/connect/drive/callback?code=the-code&state=${state}`, { headers: host })
    const finishing = team.call('GET', `/connect/drive/finish?state=${state}`, { cookie: mai, headers: host })
    await until(google.reached)
    await removePerson('u-2')
    google.open()
    const response = await finishing
    expect(response.status).toBe(409)
    expect(await response.text()).toContain('You were removed from this Shikidan.')
    expect(await personalRecord('u-2', 'drive')).toBeUndefined()
    expect((await readPeople()).retired).toEqual(expect.arrayContaining(['at-mai-removed-1', 'rt-mai-removed-1']))
    expect(google.seen.filter(url => url.startsWith('https://oauth2.googleapis.com/revoke'))).toHaveLength(1)
  })
})
