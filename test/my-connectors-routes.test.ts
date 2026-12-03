import { afterEach, describe, expect, test } from 'bun:test'

import { markPersonalFailure, migrateOwnerSlot, personalRecord, readPeople, writePersonal } from '../server/connectors/people-store'
import { readConnectorTokens, writeConnector } from '../server/connectors/token-store'
import { logSecrets, redactAll } from '../server/log-redaction'
import { createPersonalSignIns } from '../server/connectors/oauth'
import { personalCallback } from '../server/routes/connector-sign-in'
import { readPolicy } from '../server/tool-policy'
import { turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

type Seen = { url: string; method: string; body: string }
const PORT = 7798
const HOST = { host: `127.0.0.1:${PORT}` }

function fakeFetch(answers: Record<string, () => Response>) {
  const seen: Seen[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    seen.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : '' })
    const key = Object.keys(answers).sort((a, b) => b.length - a.length).find(prefix => url.startsWith(prefix))
    return key === undefined ? new Response('{}', { status: 404 }) : answers[key]!()
  }) as typeof fetch
  return { fetch, seen }
}

const GITHUB_OK = {
  'https://api.github.com/user/repos': () => Response.json([{ owner: { login: 'kumo-co' } }]),
  'https://api.github.com/user': () => Response.json({ login: 'mai-tan' }),
}
const SLACK_OK = {
  'https://slack.com/api/oauth.v2.access': () => Response.json({ ok: true, authed_user: { access_token: 'xoxp-mai-user-token-1' } }),
  'https://slack.com/api/auth.test': () => Response.json({ ok: true, url: 'https://kumo.slack.com/', team: 'Kumo', user: 'mai' }),
}
const drive = (refreshToken: string, by: string | null) => ({ clientId: 'client-1', clientSecret: 'client-secret-0001', refreshToken, accessToken: `at-${refreshToken}`, expiresAt: Date.now() + 3_600_000, as: 'aiko@kumo.co', drives: [], by, connectedAt: 1 })
const body = async (response: Response) => response.json() as Promise<Record<string, any>>

function heldOnce(first: () => Response, later: () => Response) {
  let release = () => {}
  const released = new Promise<void>(resolve => { release = resolve })
  let calls = 0
  const answer = (async () => calls++ === 0 ? (await released, first()) : later()) as unknown as () => Response
  return { answer, release, reached: () => calls > 0 }
}

async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!done()) {
    if (Date.now() > deadline) throw new Error(what)
    await Bun.sleep(2)
  }
}

async function app(answers: Record<string, () => Response> = {}): Promise<{ team: TeamApp; seen: Seen[] }> {
  const fake = fakeFetch(answers)
  const team = await teamApp({ fetch: fake.fetch })
  process.env.SKD_PORT = String(PORT)
  return { team, seen: fake.seen }
}

describe('my connections', () => {
  test('a member connects their own GitHub, sees only their own, and role access stays as it was', async () => {
    const { team } = await app(GITHUB_OK)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const ravi = await team.signIn('ravi@kumo.co', 'long-password-3')
    const before = await readPolicy()
    const connected = await team.call('POST', '/api/connectors/mine/github', { cookie: mai, body: { token: 'github_pat_mai-token-1' } })
    expect(connected.status).toBe(200)
    expect((await body(connected)).connector).toMatchObject({ id: 'github', status: 'connected', as: 'mai-tan' })
    expect((await personalRecord('u-2', 'github'))?.token).toBe('github_pat_mai-token-1')
    expect(await readPolicy()).toEqual(before)
    const theirs = (await body(await team.call('GET', '/api/connectors/mine', { cookie: ravi }))).connectors as Array<{ id: string; status: string }>
    expect(theirs.find(view => view.id === 'github')?.status).toBe('not-connected')
    expect(JSON.stringify(theirs)).not.toContain('github_pat_mai-token-1')
    expect((await team.call('DELETE', '/api/connectors/github', { cookie: mai })).status).toBe(403)
    expect((await team.call('POST', '/api/connectors/mine/clickup/claim', { cookie: mai })).status).toBe(403)
  })

  test('a token echoed in my account, summary or failure never shows in my list', async () => {
    const { team } = await app()
    const token = 'github_pat_mai-echo-token-1'
    await writePersonal('u-2', 'github', { token, as: token, what: `kumo-co · ${token}`, by: 'u-2', connectedAt: 1 })
    await markPersonalFailure('u-2', 'github', `GitHub refused ${token}`)
    const text = await (await team.call('GET', '/api/connectors/mine', { cookie: await team.signIn('mai@kumo.co', 'long-password-2') })).text()
    expect(text).not.toContain(token)
    expect(text).toContain('[REDACTED]')
  })

  test('a token GitHub refuses is not saved, and the reply never echoes it', async () => {
    const { team } = await app({ 'https://api.github.com/user': () => Response.json({ message: 'Bad credentials github_pat_mai-bad-token-1' }, { status: 401 }) })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const refused = await team.call('POST', '/api/connectors/mine/github', { cookie: mai, body: { token: 'github_pat_mai-bad-token-1' } })
    expect(refused.status).toBe(400)
    const text = await refused.text()
    expect(text).not.toContain('github_pat_mai-bad-token-1')
    expect(text).toContain('[REDACTED]')
    expect(await personalRecord('u-2', 'github')).toBeUndefined()
    expect((await readPeople()).retired).toContain('github_pat_mai-bad-token-1')
  })

  test('a pasted token shorter than 8 characters is refused before GitHub or ClickUp sees it', async () => {
    const { team, seen } = await app(GITHUB_OK)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    for (const id of ['github', 'clickup']) {
      const refused = await team.call('POST', `/api/connectors/mine/${id}`, { cookie: mai, body: { token: 'ghp_123' } })
      expect(refused.status).toBe(400)
      expect(await body(refused)).toEqual({ error: 'That token is too short to be real.' })
    }
    expect(seen).toEqual([])
    expect(await personalRecord('u-2', 'github')).toBeUndefined()
    expect((await readPeople()).retired).not.toContain('ghp_123')
  })

  test('disconnecting your own leaves everyone else connected', async () => {
    const { team } = await app()
    await writePersonal('u-2', 'github', { token: 'github_pat_mai-token-1', as: 'mai', what: '', by: 'u-2', connectedAt: 1 })
    await writePersonal('u-3', 'github', { token: 'github_pat_ravi-token-1', as: 'ravi', what: '', by: 'u-3', connectedAt: 1 })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('DELETE', '/api/connectors/mine/github', { cookie: mai })).status).toBe(200)
    expect(await personalRecord('u-2', 'github')).toBeUndefined()
    expect((await personalRecord('u-3', 'github'))?.token).toBe('github_pat_ravi-token-1')
  })
})

describe('turns stay out of my connections', () => {
  test('a turn token can’t claim, connect, list or disconnect, team mode on and off', async () => {
    for (const on of [true, false]) {
      const team = await teamApp({ on, fetch: fakeFetch(GITHUB_OK).fetch })
      const cookie = on ? await team.signIn('aiko@kumo.co', 'long-password-1') : undefined
      const chat = await (await team.call('POST', '/api/jobs', { ...(cookie === undefined ? {} : { cookie }), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold' } })).json() as { id: string }
      const bearer = turnToken(chat.id, team.bearer)
      expect((await team.call('POST', '/api/connectors/mine/clickup/claim', { bearer })).status).toBe(403)
      expect((await team.call('POST', '/api/connectors/mine/github', { bearer, body: { token: 'github_pat_turn-token-1' } })).status).toBe(403)
      expect((await team.call('GET', '/api/connectors/mine', { bearer })).status).toBe(403)
      expect((await team.call('DELETE', '/api/connectors/mine/github', { bearer })).status).toBe(403)
      expect(await personalRecord('owner', 'github')).toBeUndefined()
      await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
      await closeTeamApps()
    }
  })
})

describe('Drive logins shared by two slots', () => {
  test('neither disconnect revokes while the other slot still holds the token; the last one does', async () => {
    const { team, seen } = await app({ 'https://oauth2.googleapis.com/revoke': () => Response.json({}) })
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'))
    await migrateOwnerSlot('u-1')
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    expect((await team.call('DELETE', '/api/connectors/mine/drive', { cookie: aiko })).status).toBe(200)
    expect(seen.filter(entry => entry.url.includes('/revoke'))).toEqual([])
    expect((await readConnectorTokens()).drive?.refreshToken).toBe('rt-shared-0001')
    expect((await team.call('DELETE', '/api/connectors/drive', { cookie: aiko, headers: HOST })).status).toBe(200)
    expect(seen.filter(entry => entry.url.includes('/revoke'))).toHaveLength(1)
  })
})

describe('personal Slack sign-in', () => {
  async function started(team: TeamApp, cookie: string): Promise<string> {
    const response = await team.call('POST', '/api/connectors/mine/slack/start', { cookie, headers: HOST })
    expect(response.status).toBe(200)
    return new URL((await body(response)).url).searchParams.get('state')!
  }

  test('the callback hands over to a same-site finish that connects the person who started it', async () => {
    const { team } = await app(SLACK_OK)
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    expect((await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })).status).toBe(200)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const ken = await team.signIn('kenji@kumo.co', 'long-password-4')
    const policy = await readPolicy()
    const state = await started(team, mai)
    const callback = await team.call('GET', `/connect/slack/callback?code=the-code&state=${state}`)
    expect(callback.status).toBe(200)
    expect(await callback.text()).toContain(`/connect/slack/finish?state=${state}`)
    const stolen = await team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: ken })
    expect(stolen.status).toBe(403)
    expect(await personalRecord('u-4', 'slack')).toBeUndefined()
    const finished = await team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: mai })
    expect(finished.status).toBe(200)
    expect((await personalRecord('u-2', 'slack'))?.token).toBe('xoxp-mai-user-token-1')
    expect(await readPolicy()).toEqual(policy)
    expect((await team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: mai })).status).toBe(400)
  })

  test('in team mode a sign-in the CLI started finishes only in the owner’s browser, never with the CLI token', async () => {
    const { team } = await app(SLACK_OK)
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })
    const response = await team.call('POST', '/api/connectors/mine/slack/start', { bearer: team.bearer, headers: HOST })
    expect(response.status).toBe(200)
    const state = new URL((await body(response)).url).searchParams.get('state')!
    await team.call('GET', `/connect/slack/callback?code=the-code&state=${state}`)
    const viaCli = await team.call('GET', `/connect/slack/finish?state=${state}`, { bearer: team.bearer, headers: HOST })
    expect(viaCli.status).toBe(403)
    expect(await personalRecord('owner', 'slack')).toBeUndefined()
    const finished = await team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: aiko })
    expect(finished.status).toBe(200)
    expect((await personalRecord('owner', 'slack'))?.token).toBe('xoxp-mai-user-token-1')
  })

  test('a token Slack issued before the sign-in failed is retired, not saved', async () => {
    const { team } = await app({ ...SLACK_OK, 'https://slack.com/api/auth.test': () => Response.json({ ok: false, error: 'account_inactive' }) })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const state = await started(team, mai)
    await team.call('GET', `/connect/slack/callback?code=the-code&state=${state}`)
    expect((await team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: mai })).status).toBe(400)
    expect(await personalRecord('u-2', 'slack')).toBeUndefined()
    expect((await readPeople()).retired).toContain('xoxp-mai-user-token-1')
  })

  test('a start from another origin than the sign-in address is refused', async () => {
    const { team } = await app(SLACK_OK)
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })
    await team.call('PUT', '/api/connectors/address', { cookie: aiko, body: { address: 'https://shiki.example.com' } })
    const refused = await team.call('POST', '/api/connectors/mine/slack/start', { cookie: aiko, headers: HOST })
    expect(refused.status).toBe(409)
    expect((await body(refused)).error).toBe('Set the Shikidan address first, or sign in on this computer.')
  })

  test('a failed sign-in that revokes the token a second sign-in also got stops the second from saving it', async () => {
    const check = heldOnce(SLACK_OK['https://slack.com/api/auth.test'], () => Response.json({ ok: false, error: 'account_inactive' }))
    const { team, seen } = await app({ ...SLACK_OK, 'https://slack.com/api/auth.test': check.answer, 'https://slack.com/api/auth.revoke': () => Response.json({ ok: true }) })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const second = await started(team, mai)
    const first = await started(team, mai)
    await team.call('GET', `/connect/slack/callback?code=code-2&state=${second}`)
    await team.call('GET', `/connect/slack/callback?code=code-1&state=${first}`)
    const saving = team.call('GET', `/connect/slack/finish?state=${second}`, { cookie: mai })
    await until(check.reached, 'the second sign-in never reached Slack')
    expect((await team.call('GET', `/connect/slack/finish?state=${first}`, { cookie: mai })).status).toBe(400)
    expect(seen.filter(entry => entry.url.includes('auth.revoke')).length).toBeGreaterThan(0)
    check.release()
    const refused = await saving
    expect(refused.status).toBe(409)
    expect(await refused.text()).toContain('Sign in again')
    expect(await personalRecord('u-2', 'slack')).toBeUndefined()
  })

  test('a sign-in started while a failed sign-in’s revoke is still out is refused, not saved with the revoked token', async () => {
    let checks = 0
    const revoke = heldOnce(() => Response.json({ ok: true }), () => Response.json({ ok: true }))
    const { team } = await app({ ...SLACK_OK, 'https://slack.com/api/auth.test': () => checks++ === 0 ? Response.json({ ok: false, error: 'account_inactive' }) : SLACK_OK['https://slack.com/api/auth.test'](), 'https://slack.com/api/auth.revoke': revoke.answer })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const failing = await started(team, mai)
    await team.call('GET', `/connect/slack/callback?code=code-1&state=${failing}`)
    const failed = team.call('GET', `/connect/slack/finish?state=${failing}`, { cookie: mai })
    await until(revoke.reached, 'the failed sign-in never reached its revoke')
    const late = await started(team, mai)
    await team.call('GET', `/connect/slack/callback?code=code-2&state=${late}`)
    const saving = team.call('GET', `/connect/slack/finish?state=${late}`, { cookie: mai })
    await until(() => checks === 2, 'the late sign-in never checked its token')
    revoke.release()
    expect((await failed).status).toBe(400)
    const refused = await saving
    expect(refused.status).toBe(409)
    expect(await refused.text()).toContain('Sign in again')
    expect(await personalRecord('u-2', 'slack')).toBeUndefined()
  })

  test('a disconnect during sign-in stops the new login from being saved', async () => {
    const { team } = await app(SLACK_OK)
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const state = await started(team, mai)
    expect((await team.call('DELETE', '/api/connectors/mine/slack', { cookie: mai })).status).toBe(200)
    await team.call('GET', `/connect/slack/callback?code=the-code&state=${state}`)
    expect((await team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: mai })).status).toBe(409)
    expect(await personalRecord('u-2', 'slack')).toBeUndefined()
  })
})

describe('personal Google Drive sign-in', () => {
  const googleOk = (refreshToken: string, drivesStatus = 200) => ({
    'https://oauth2.googleapis.com/token': () => Response.json({ access_token: `at-${refreshToken}`, refresh_token: refreshToken, expires_in: 3600 }),
    'https://openidconnect.googleapis.com/v1/userinfo': () => Response.json({ email: 'mai@kumo.co' }),
    'https://www.googleapis.com/drive/v3/drives': () => Response.json({ drives: [{ id: 'd1', name: 'Sales' }] }, { status: drivesStatus }),
    'https://oauth2.googleapis.com/revoke': () => Response.json({}),
  })

  async function signIn(team: TeamApp, cookie: string): Promise<Response> {
    const started = await team.call('POST', '/api/connectors/mine/drive/start', { cookie, headers: HOST })
    expect(started.status).toBe(200)
    const state = new URL((await body(started)).url).searchParams.get('state')!
    const callback = await team.call('GET', `/connect/drive/callback?code=the-code&state=${state}`, { headers: HOST })
    expect(await callback.text()).toContain(`/connect/drive/finish?state=${state}`)
    return team.call('GET', `/connect/drive/finish?state=${state}`, { cookie, headers: HOST })
  }

  test('the person who started it gets their own Drive, through the shared Google client', async () => {
    const { team, seen } = await app(googleOk('rt-mai-0001'))
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const policy = await readPolicy()
    expect((await signIn(team, mai)).status).toBe(200)
    expect(await personalRecord('u-2', 'drive')).toMatchObject({ refreshToken: 'rt-mai-0001', as: 'mai@kumo.co', clientId: 'client-1' })
    expect(await readPolicy()).toEqual(policy)
    expect((await readConnectorTokens()).drive?.refreshToken).toBe('rt-shared-0001')
    expect(seen.find(entry => entry.url.startsWith('https://oauth2.googleapis.com/token'))?.body).toContain(encodeURIComponent(`http://127.0.0.1:${PORT}/connect/drive/callback`))
  })

  test('a failed listing never revokes a token another slot holds, and revokes one nobody holds', async () => {
    const held = await app(googleOk('rt-ravi-0001', 500))
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'))
    await writePersonal('u-3', 'drive', drive('rt-ravi-0001', 'u-3'))
    const mai = await held.team.signIn('mai@kumo.co', 'long-password-2')
    expect((await signIn(held.team, mai)).status).toBe(400)
    expect(held.seen.filter(entry => entry.url.includes('/revoke'))).toEqual([])
    expect((await personalRecord('u-3', 'drive'))?.refreshToken).toBe('rt-ravi-0001')
    expect(await personalRecord('u-2', 'drive')).toBeUndefined()
    await closeTeamApps()
    const unheld = await app(googleOk('rt-nobody-0001', 500))
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'))
    const mai2 = await unheld.team.signIn('mai@kumo.co', 'long-password-2')
    expect((await signIn(unheld.team, mai2)).status).toBe(400)
    expect(unheld.seen.filter(entry => entry.url.includes('/revoke'))).toHaveLength(1)
    expect((await readPeople()).retired).toEqual(expect.arrayContaining(['rt-nobody-0001', 'at-rt-nobody-0001']))
    const printed = redactAll('job printed rt-nobody-0001 and at-rt-nobody-0001', await logSecrets())
    expect(printed).not.toContain('nobody-0001')
    expect(printed).toContain('[REDACTED]')
  })

  test('a failed sign-in that revokes the token a second sign-in also got stops the second from saving it', async () => {
    const listing = heldOnce(() => Response.json({ drives: [{ id: 'd1', name: 'Sales' }] }), () => Response.json({}, { status: 500 }))
    const { team, seen } = await app({ ...googleOk('rt-mai-0001'), 'https://www.googleapis.com/drive/v3/drives': listing.answer })
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const stateOf = async () => new URL((await body(await team.call('POST', '/api/connectors/mine/drive/start', { cookie: mai, headers: HOST }))).url).searchParams.get('state')!
    const second = await stateOf()
    const first = await stateOf()
    await team.call('GET', `/connect/drive/callback?code=code-2&state=${second}`, { headers: HOST })
    await team.call('GET', `/connect/drive/callback?code=code-1&state=${first}`, { headers: HOST })
    const saving = team.call('GET', `/connect/drive/finish?state=${second}`, { cookie: mai, headers: HOST })
    await until(listing.reached, 'the second sign-in never listed its drives')
    expect((await team.call('GET', `/connect/drive/finish?state=${first}`, { cookie: mai, headers: HOST })).status).toBe(400)
    expect(seen.filter(entry => entry.url.includes('/revoke')).length).toBeGreaterThan(0)
    listing.release()
    const refused = await saving
    expect(refused.status).toBe(409)
    expect(await refused.text()).toContain('Sign in again')
    expect(await personalRecord('u-2', 'drive')).toBeUndefined()
    expect((await readConnectorTokens()).drive?.refreshToken).toBe('rt-shared-0001')
  })

  test('a sign-in started while a failed sign-in’s revoke is still out is refused, not saved with the revoked token', async () => {
    let listings = 0
    const revoke = heldOnce(() => Response.json({}), () => Response.json({}))
    const { team } = await app({ ...googleOk('rt-mai-0001'), 'https://www.googleapis.com/drive/v3/drives': () => listings++ === 0 ? Response.json({}, { status: 500 }) : Response.json({ drives: [{ id: 'd1', name: 'Sales' }] }), 'https://oauth2.googleapis.com/revoke': revoke.answer })
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const stateOf = async () => new URL((await body(await team.call('POST', '/api/connectors/mine/drive/start', { cookie: mai, headers: HOST }))).url).searchParams.get('state')!
    const failing = await stateOf()
    await team.call('GET', `/connect/drive/callback?code=code-1&state=${failing}`, { headers: HOST })
    const failed = team.call('GET', `/connect/drive/finish?state=${failing}`, { cookie: mai, headers: HOST })
    await until(revoke.reached, 'the failed sign-in never reached its revoke')
    const late = await stateOf()
    await team.call('GET', `/connect/drive/callback?code=code-2&state=${late}`, { headers: HOST })
    const saving = team.call('GET', `/connect/drive/finish?state=${late}`, { cookie: mai, headers: HOST })
    await until(() => listings === 2, 'the late sign-in never listed its drives')
    revoke.release()
    expect((await failed).status).toBe(400)
    const refused = await saving
    expect(refused.status).toBe(409)
    expect(await refused.text()).toContain('Sign in again')
    expect(await personalRecord('u-2', 'drive')).toBeUndefined()
  })

  test('a reconnect that lands while a disconnect is revoking is refused, and one after it is saved', async () => {
    let releaseRevoke = () => {}
    const revoking = new Promise<void>(resolve => { releaseRevoke = resolve })
    const answers = { ...googleOk('rt-mai-new-0001'), 'https://oauth2.googleapis.com/revoke': (async () => { await revoking; return Response.json({}) }) as unknown as () => Response }
    const { team, seen } = await app(answers)
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'))
    await writePersonal('u-2', 'drive', drive('rt-mai-old-0001', 'u-2'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const started = await team.call('POST', '/api/connectors/mine/drive/start', { cookie: mai, headers: HOST })
    const state = new URL((await body(started)).url).searchParams.get('state')!
    await team.call('GET', `/connect/drive/callback?code=the-code&state=${state}`, { headers: HOST })
    const disconnecting = team.call('DELETE', '/api/connectors/mine/drive', { cookie: mai })
    const deadline = Date.now() + 5000
    while (!seen.some(entry => entry.url.includes('/revoke'))) {
      if (Date.now() > deadline) throw new Error('the disconnect never reached its revoke')
      await Bun.sleep(2)
    }
    const finishing = team.call('GET', `/connect/drive/finish?state=${state}`, { cookie: mai, headers: HOST })
    await Bun.sleep(20)
    releaseRevoke()
    expect((await disconnecting).status).toBe(200)
    expect((await finishing).status).toBe(409)
    expect(await personalRecord('u-2', 'drive')).toBeUndefined()
    expect((await signIn(team, mai)).status).toBe(200)
    expect((await personalRecord('u-2', 'drive'))?.refreshToken).toBe('rt-mai-new-0001')
  })
})

describe('a sign-in state sent to the other service’s callback', () => {
  const answers = {
    ...SLACK_OK,
    'https://oauth2.googleapis.com/token': () => Response.json({ access_token: 'at-rt-mai-0001', refresh_token: 'rt-mai-0001', expires_in: 3600 }),
    'https://openidconnect.googleapis.com/v1/userinfo': () => Response.json({ email: 'mai@kumo.co' }),
    'https://www.googleapis.com/drive/v3/drives': () => Response.json({ drives: [{ id: 'd1', name: 'Sales' }] }),
  }
  const stateOf = async (response: Response) => new URL((await body(response)).url).searchParams.get('state')!

  test('a Drive state at the Slack callback is refused and the Drive sign-in still finishes', async () => {
    const { team } = await app(answers)
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'))
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const state = await stateOf(await team.call('POST', '/api/connectors/mine/drive/start', { cookie: mai, headers: HOST }))
    const wrong = await team.call('GET', `/connect/slack/callback?code=the-code&state=${state}`)
    expect(wrong.status).toBe(400)
    expect(await wrong.text()).toContain('no longer valid')
    const right = await team.call('GET', `/connect/drive/callback?code=the-code&state=${state}`, { headers: HOST })
    expect(await right.text()).toContain(`/connect/drive/finish?state=${state}`)
    expect((await team.call('GET', `/connect/drive/finish?state=${state}`, { cookie: mai, headers: HOST })).status).toBe(200)
    expect((await personalRecord('u-2', 'drive'))?.refreshToken).toBe('rt-mai-0001')
  })

  test('a Slack state at the Drive callback is refused and the Slack sign-in still finishes', async () => {
    const { team } = await app(answers)
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    expect((await team.call('PUT', '/api/connectors/slack/app', { cookie: aiko, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })).status).toBe(200)
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const state = await stateOf(await team.call('POST', '/api/connectors/mine/slack/start', { cookie: mai, headers: HOST }))
    const wrong = await team.call('GET', `/connect/drive/callback?error=access_denied&state=${state}`, { headers: HOST })
    expect(wrong.status).toBe(400)
    expect(await wrong.text()).toContain('no longer valid')
    const right = await team.call('GET', `/connect/slack/callback?code=the-code&state=${state}`)
    expect(await right.text()).toContain(`/connect/slack/finish?state=${state}`)
    expect((await team.call('GET', `/connect/slack/finish?state=${state}`, { cookie: mai })).status).toBe(200)
    expect((await personalRecord('u-2', 'slack'))?.token).toBe('xoxp-mai-user-token-1')
  })
})

describe('personal sign-in states', () => {
  test('an expired state is refused at the callback and can’t be finished', async () => {
    const clock = { now: 1_000 }
    const signIns = createPersonalSignIns(() => clock.now)
    const state = signIns.put({ service: 'slack', slot: 'u-2', userId: 'u-2', sessionId: 's-1', redirectUri: 'http://127.0.0.1:7798/connect/slack/callback', verifier: 'v', epoch: 0 })
    clock.now += 24 * 60 * 60 * 1000
    const page = personalCallback(signIns, 'slack', new Request(`http://127.0.0.1:7798/connect/slack/callback?code=late&state=${state}`, { headers: { 'sec-fetch-dest': 'document' } }))
    expect(page.status).toBe(400)
    expect(await page.text()).toContain('no longer valid')
    expect(signIns.peek(state)).toBeNull()
  })
})
