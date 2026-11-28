import { afterEach, describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { auditDirOf, SETTINGS_AUDIT } from '../server/audit-log'
import { createBotStore, type Bot } from '../server/bots'
import { Elysia } from 'elysia'

import type { PluginCaller } from '../server/connectors/clickup'
import { createRunAction, fakeConnectors, FencedError, toolErrorText } from '../server/connectors/run'
import { readConnectorTokens, writeConnector, type DriveRecord } from '../server/connectors/token-store'
import { loopbackPageAllowed } from '../server/gate'
import { readPolicy } from '../server/tool-policy'
import { connectorsRoutes } from '../server/routes/connectors'
import { APPS_PEOPLE_ONLY, turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(async () => {
  await closeTeamApps()
  delete process.env.SKD_FAKE_CONNECTORS
})

type Seen = { url: string; method: string; authorization: string | null; body: string }
type Answer = Response | (() => Response)

function fakeFetch(answers: Record<string, Answer> = {}) {
  const seen: Seen[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    seen.push({ url, method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization'), body: typeof init?.body === 'string' ? init.body : '' })
    const key = Object.keys(answers).sort((a, b) => b.length - a.length).find(prefix => url.startsWith(prefix))
    if (key === undefined) return new Response('{}', { status: 404 })
    const answer = answers[key]!
    return typeof answer === 'function' ? answer() : answer.clone()
  }) as typeof fetch
  return { fetch, seen }
}

const SLACK_OK = { 'https://slack.com/api/auth.test': Response.json({ ok: true, url: 'https://kumo.slack.com/', team: 'Kumo', user: 'shikidan' }), 'https://slack.com/api/auth.revoke': Response.json({ ok: true }) }
const GOOGLE_OK = {
  'https://oauth2.googleapis.com/token': Response.json({ access_token: 'at-google-0001', refresh_token: 'rt-google-0001', expires_in: 3600 }),
  'https://openidconnect.googleapis.com/v1/userinfo': Response.json({ email: 'aiko@kumo.co' }),
  'https://www.googleapis.com/drive/v3/drives': Response.json({ drives: [{ id: 'd1', name: 'Sales' }, { id: 'd2', name: 'Product' }] }),
  'https://oauth2.googleapis.com/revoke': Response.json({}),
}
const NO_LONGER_VALID = 'Sign-in failed: this sign-in link is no longer valid. Close this tab and try again from Shikidan.'
const PAGE_CSP = "default-src 'none'; style-src 'self'; frame-ancestors 'none'"
const PORT = 7798

const slackRecord = (token = 'xoxb-1-secret') => ({ token, team: 'Kumo', url: 'kumo.slack.com', as: '@shikidan', by: 'u-1', connectedAt: 1 })
const driveRecord = (overrides: Partial<DriveRecord> = {}): DriveRecord => ({
  clientId: 'client-1', clientSecret: 'client-secret-0001', refreshToken: 'rt-drive-0001', accessToken: 'at-drive-0001', expiresAt: Date.now() + 3_600_000,
  as: 'aiko@kumo.co', drives: [{ id: 'd1', name: 'Sales' }, { id: 'd2', name: 'Product' }], by: 'u-1', connectedAt: 1, ...overrides,
})

async function admin(team: TeamApp) {
  return team.signIn('aiko@kumo.co', 'long-password-1')
}

async function lastAudit(): Promise<string> {
  return (await readFile(join(auditDirOf(), `${SETTINGS_AUDIT}.jsonl`), 'utf8')).trim().split('\n').at(-1) ?? ''
}

const bodyOf = async (response: Response) => response.json() as Promise<Record<string, unknown>>

describe('the connector list', () => {
  test('GET /api/connectors shows four cards without tokens', async () => {
    const team = await teamApp({ fetch: fakeFetch().fetch })
    await writeConnector('slack', slackRecord())
    const response = await team.call('GET', '/api/connectors', { cookie: await admin(team) })
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain('xoxb-')
    const { connectors } = JSON.parse(text) as { connectors: Array<Record<string, unknown>> }
    expect(connectors.map(card => card.id)).toEqual(['slack', 'drive', 'clickup', 'github'])
    expect(connectors[0]).toMatchObject({ status: 'connected', as: '@shikidan', what: 'kumo.slack.com', rows: [
      { row: 'slack-read', label: 'Slack · read', sub: 'Channels you’re in', access: { biz: 'off', po: 'off', dev: 'off' } },
      { row: 'slack-post', label: 'Slack · post', sub: 'Send messages', access: { biz: 'off', po: 'off', dev: 'off' } },
    ] })
  })

  test('the admin list names the bots that have a connector switched on', async () => {
    const team = await teamApp({ fetch: fakeFetch().fetch })
    const bot = (id: string, apps: string[]) => ({
      id, name: id, description: '', kind: 'preset', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
      allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: false, web: false }, apps, projects: [], roles: ['admin'], canAsk: [],
      limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
    } as Bot)
    await createBotStore().save(bot('research', ['slack', 'drive']))
    await createBotStore().save(bot('grill', ['github']))
    const { connectors } = await bodyOf(await team.call('GET', '/api/connectors', { cookie: await admin(team) })) as { connectors: Array<{ id: string; bots: unknown[] }> }
    expect(connectors.find(card => card.id === 'slack')?.bots).toEqual([{ id: 'research', look: { kind: 'kumo', palette: 'sky' } }])
    expect(connectors.find(card => card.id === 'clickup')?.bots).toEqual([])
  })

  test("members read the list but can't connect", async () => {
    const team = await teamApp({ fetch: fakeFetch(SLACK_OK).fetch })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('GET', '/api/connectors', { cookie: mai })).status).toBe(200)
    const refused = await team.call('POST', '/api/connectors/slack', { cookie: mai, body: { token: 'xoxb-t', roles: ['biz'] } })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Admins only.' })
    expect(await readConnectorTokens()).toEqual({})
  })

  test('members see only their own role and no bots', async () => {
    const team = await teamApp({ fetch: fakeFetch().fetch })
    await writeConnector('slack', slackRecord())
    const aiko = await admin(team)
    await team.call('PUT', '/api/policy', { cookie: aiko, body: { role: 'biz', tool: 'slack-read', access: 'allowed' } })
    await team.call('PUT', '/api/policy', { cookie: aiko, body: { role: 'dev', tool: 'github', access: 'ask' } })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const text = await (await team.call('GET', '/api/connectors', { cookie: mai })).text()
    for (const absent of ['"po"', '"dev"', '"bots"', '"as"', '"rows"', '"failure"', '@shikidan']) expect(text).not.toContain(absent)
    const { connectors } = JSON.parse(text) as { connectors: Array<Record<string, unknown>> }
    expect(connectors[0]).toEqual({ id: 'slack', name: 'Slack', mono: 'S', tone: 'sakura', status: 'connected', what: 'kumo.slack.com', access: { 'slack-read': 'allowed', 'slack-post': 'off' } })
    expect(connectors[3]).toMatchObject({ id: 'github', access: { github: 'off' } })
    expect((await team.call('GET', '/api/mcp', { cookie: mai })).status).toBe(403)
    expect((await team.call('GET', '/api/connectors/slack/manifest', { cookie: mai })).status).toBe(403)
  })
})

describe('one connector', () => {
  const checking = () => {
    const methods: string[] = []
    const caller: PluginCaller = {
      installed: () => true,
      enabled: () => true,
      call: async (_id, method) => { methods.push(method); return { ok: true, user: { username: 'aiko', email: 'aiko@kumo.co' }, workspace: 'Kumo' } },
    }
    return { methods, routes: new Elysia().use(connectorsRoutes({ fetch: fakeFetch().fetch, plugins: async () => caller, port: () => PORT, getJob: () => undefined })) }
  }

  test("GET /api/connectors/drive answers Drive's card and never calls the ClickUp plugin", async () => {
    await teamApp({ on: false })
    await writeConnector('drive', driveRecord())
    const { methods, routes } = checking()
    const get = (path: string) => routes.handle(new Request(`http://127.0.0.1:${PORT}${path}`, { headers: { host: `127.0.0.1:${PORT}` } }))
    for (let index = 0; index < 20; index += 1) {
      const answer = await get('/api/connectors/drive')
      expect(answer.status).toBe(200)
      expect(await bodyOf(answer)).toEqual({ connector: expect.objectContaining({ id: 'drive', status: 'connected', as: 'aiko@kumo.co' }) })
    }
    expect(methods).toEqual([])
    expect(await bodyOf(await get('/api/connectors/clickup'))).toEqual({ connector: expect.objectContaining({ id: 'clickup', status: 'connected', as: 'aiko@kumo.co' }) })
    expect(methods).toEqual(['token.check'])
    const unknown = await get('/api/connectors/nope')
    expect(unknown.status).toBe(404)
    expect(await bodyOf(unknown)).toEqual({ error: 'There’s no connector called nope.' })
  })

  test('100 list requests in a minute make one ClickUp token check', async () => {
    await teamApp({ on: false })
    const { methods, routes } = checking()
    for (let index = 0; index < 100; index += 1) {
      const listed = await routes.handle(new Request(`http://127.0.0.1:${PORT}/api/connectors`, { headers: { host: `127.0.0.1:${PORT}` } }))
      expect(listed.status).toBe(200)
    }
    expect(methods).toEqual(['token.check'])
  })

  test('one card is for admins only', async () => {
    const team = await teamApp()
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('GET', '/api/connectors/drive', { cookie: mai })).status).toBe(403)
    expect((await team.call('GET', '/api/connectors/drive', { cookie: await admin(team) })).status).toBe(200)
  })
})

describe('connecting', () => {
  test('connecting Slack sets the picked roles and audits without the token', async () => {
    const fake = fakeFetch(SLACK_OK)
    const team = await teamApp({ fetch: fake.fetch })
    const response = await team.call('POST', '/api/connectors/slack', { cookie: await admin(team), body: { token: 'xoxb-t', roles: ['biz'] } })
    expect(response.status).toBe(200)
    expect(await response.text()).not.toContain('xoxb-t')
    expect(fake.seen.map(request => request.authorization)).toEqual(['Bearer xoxb-t'])
    const policy = await readPolicy()
    expect(policy.biz.apps).toEqual({ 'slack-read': 'allowed', 'slack-post': 'ask' })
    expect(policy.po.apps).toEqual({})
    const audit = await lastAudit()
    expect(audit).toContain('Slack')
    expect(audit).not.toContain('xoxb-t')
    expect((await readConnectorTokens()).slack).toMatchObject({ token: 'xoxb-t', as: '@shikidan', by: 'u-1' })
  })

  test("a token Slack refuses isn't saved and the reason shows", async () => {
    const team = await teamApp({ fetch: fakeFetch({ 'https://slack.com/api/auth.test': Response.json({ ok: false, error: 'invalid_auth' }) }).fetch })
    const aiko = await admin(team)
    const refused = await team.call('POST', '/api/connectors/slack', { cookie: aiko, body: { token: 'xoxb-bad', roles: [] } })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'Sign-in failed: Slack said invalid_auth.' })
    const prefix = await team.call('POST', '/api/connectors/slack', { cookie: aiko, body: { token: 'xoxp-1', roles: [] } })
    expect(await prefix.json()).toEqual({ error: 'Sign-in failed: this isn’t a Slack bot token (it starts with xoxb-).' })
    expect(await readConnectorTokens()).toEqual({})
  })

  test('connecting GitHub names the org and keeps roles of roles not picked', async () => {
    const repos = Array.from({ length: 14 }, () => ({ owner: { login: 'kumo-co' } }))
    const team = await teamApp({ fetch: fakeFetch({ 'https://api.github.com/user/repos': Response.json(repos), 'https://api.github.com/user': Response.json({ login: 'kumo-bot' }) }).fetch })
    const aiko = await admin(team)
    await team.call('PUT', '/api/policy', { cookie: aiko, body: { role: 'dev', tool: 'github', access: 'ask' } })
    const response = await team.call('POST', '/api/connectors/github', { cookie: aiko, body: { token: 'github_pat_abc', roles: ['po'] } })
    expect(response.status).toBe(200)
    expect((await bodyOf(response)).connector).toMatchObject({ id: 'github', status: 'connected', as: 'kumo-bot', what: 'kumo-co org · 14 repos' })
    const policy = await readPolicy()
    expect(policy.po.apps).toEqual({ github: 'allowed' })
    expect(policy.dev.apps).toEqual({ github: 'ask' })
  })

  test('disconnect revokes first, and a failed revoke still clears the record', async () => {
    let revokeStatus = 200
    const fake = fakeFetch({ 'https://slack.com/api/auth.revoke': () => new Response('{}', { status: revokeStatus }), 'https://oauth2.googleapis.com/revoke': Response.json({}) })
    const team = await teamApp({ fetch: fake.fetch })
    const aiko = await admin(team)
    await writeConnector('slack', slackRecord('xoxb-test'))
    expect((await team.call('DELETE', '/api/connectors/slack', { cookie: aiko })).status).toBe(200)
    expect(fake.seen).toEqual([{ url: 'https://slack.com/api/auth.revoke', method: 'POST', authorization: 'Bearer xoxb-test', body: '' }])
    const { connectors } = await bodyOf(await team.call('GET', '/api/connectors', { cookie: aiko })) as { connectors: Array<{ id: string; status: string }> }
    expect(connectors[0]).toMatchObject({ id: 'slack', status: 'not-connected' })
    revokeStatus = 500
    await writeConnector('slack', slackRecord('xoxb-test'))
    const original = console.error
    console.error = () => {}
    try { expect((await team.call('DELETE', '/api/connectors/slack', { cookie: aiko })).status).toBe(200) } finally { console.error = original }
    expect((await readConnectorTokens()).slack).toBeUndefined()
    await writeConnector('drive', driveRecord())
    expect((await team.call('DELETE', '/api/connectors/drive', { cookie: aiko })).status).toBe(200)
    expect(fake.seen.at(-1)).toMatchObject({ url: 'https://oauth2.googleapis.com/revoke', body: 'token=rt-drive-0001' })
    expect((await readConnectorTokens()).drive).toBeUndefined()
    expect(await lastAudit()).toContain('Google Drive')
  })

  test("ClickUp can't be disconnected from here", async () => {
    const team = await teamApp({ fetch: fakeFetch().fetch })
    const response = await team.call('DELETE', '/api/connectors/clickup', { cookie: await admin(team) })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'ClickUp is connected through its plugin. Remove the token in the plugin’s Settings.' })
    expect((await team.call('DELETE', '/api/connectors/notion', { cookie: await admin(team) })).status).toBe(404)
  })

  test('narrowing drives', async () => {
    const team = await teamApp({ fetch: fakeFetch().fetch })
    const aiko = await admin(team)
    await writeConnector('drive', driveRecord())
    const narrowed = await team.call('PUT', '/api/connectors/drive/drives', { cookie: aiko, body: { names: ['Sales'] } })
    expect(narrowed.status).toBe(200)
    expect((await bodyOf(narrowed)).connector).toMatchObject({ what: 'Shared drives: Sales' })
    expect((await readConnectorTokens()).drive?.drives).toEqual([{ id: 'd1', name: 'Sales' }])
    const refused = await team.call('PUT', '/api/connectors/drive/drives', { cookie: aiko, body: { names: ['Ops'] } })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'There’s no shared drive called Ops.' })
  })

  test('the Slack manifest is plain text for admins', async () => {
    const team = await teamApp({ fetch: fakeFetch().fetch })
    const response = await team.call('GET', '/api/connectors/slack/manifest', { cookie: await admin(team) })
    expect(response.headers.get('content-type')).toStartWith('text/plain')
    expect((JSON.parse(await response.text()) as { oauth_config: { scopes: { bot: string[] } } }).oauth_config.scopes.bot).toContain('chat:write')
  })
})

describe('Google Drive sign-in', () => {
  async function started(team: TeamApp, cookie: string | null, roles: string[] = []): Promise<URL> {
    const who = cookie === null ? { bearer: team.bearer } : { cookie }
    const response = await team.call('POST', '/api/connectors/drive/start', { ...who, headers: { host: `localhost:${PORT}` }, body: { clientId: 'client-1', clientSecret: 'client-secret-0001', roles } })
    expect(response.status).toBe(200)
    return new URL((await bodyOf(response)).url as string)
  }

  async function listening(team: TeamApp) {
    const server = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    const port = server.server!.port!
    return {
      get: (query: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}/connect/drive/callback?${query}`, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...headers } }),
      post: (query: string) => fetch(`http://127.0.0.1:${port}/connect/drive/callback?${query}`, { method: 'POST' }),
      stop: () => server.stop(true),
    }
  }

  test('drive start refuses a request through Tailscale or on another port', async () => {
    const team = await teamApp({ fetch: fakeFetch().fetch })
    process.env.SKD_PORT = String(PORT)
    const aiko = await admin(team)
    const body = { clientId: 'client-1', clientSecret: 'client-secret-0001', roles: [] }
    const proxied = await team.call('POST', '/api/connectors/drive/start', { cookie: aiko, headers: { host: `127.0.0.1:${PORT}`, 'x-forwarded-for': '100.64.0.2' }, body })
    expect(proxied.status).toBe(403)
    const otherPort = await team.call('POST', '/api/connectors/drive/start', { cookie: aiko, headers: { host: '127.0.0.1:9999' }, body })
    expect(otherPort.status).toBe(409)
    expect(await otherPort.json()).toEqual({ error: 'Sign in to Google Drive on the computer running Shikidan.' })
  })

  test('drive start refuses a Tailscale request the gate lets in', async () => {
    const team = await teamApp({ on: false, fetch: fakeFetch().fetch })
    Object.assign(process.env, { SKD_PORT: String(PORT), SKD_ALLOWED_HOSTS: 'box.ts.net', SKD_ALLOWED_USERS: 'aiko@kumo.co' })
    const server = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    try {
      const headers = { host: 'box.ts.net', 'tailscale-user-login': 'aiko@kumo.co', 'content-type': 'application/json' }
      expect((await fetch(`http://127.0.0.1:${server.server!.port}/api/connectors`, { headers })).status).toBe(200)
      const refused = await fetch(`http://127.0.0.1:${server.server!.port}/api/connectors/drive/start`, { method: 'POST', headers, body: JSON.stringify({ clientId: 'client-1', clientSecret: 'client-secret-0001', roles: [] }) })
      expect(refused.status).toBe(409)
      expect(await refused.json()).toEqual({ error: 'Sign in to Google Drive on the computer running Shikidan.' })
    } finally {
      await server.stop(true)
      delete process.env.SKD_ALLOWED_HOSTS
      delete process.env.SKD_ALLOWED_USERS
    }
  })

  test('drive start works from localhost', async () => {
    const team = await teamApp({ fetch: fakeFetch().fetch })
    process.env.SKD_PORT = String(PORT)
    const url = await started(team, await admin(team))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('redirect_uri')).toBe(`http://127.0.0.1:${PORT}/connect/drive/callback`)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('client_id')).toBe('client-1')
    expect(url.toString()).not.toContain('client-secret-0001')
  })

  test('the callback completes once and refuses a replay', async () => {
    const fake = fakeFetch(GOOGLE_OK)
    const team = await teamApp({ fetch: fake.fetch })
    process.env.SKD_PORT = String(PORT)
    const state = (await started(team, await admin(team), ['biz'])).searchParams.get('state')!
    const server = await listening(team)
    try {
      const done = await server.get(`code=c&state=${state}`)
      expect(done.status).toBe(200)
      expect(done.headers.get('content-security-policy')).toBe(PAGE_CSP)
      const page = `${[...done.headers].join('\n')}\n${await done.text()}`
      expect(page).toContain('Google Drive is connected. You can close this tab.')
      for (const token of ['at-google-0001', 'rt-google-0001', 'client-secret-0001', 'code_verifier']) expect(page).not.toContain(token)
      expect(fake.seen[0]!.body).toContain('code_verifier=')
      expect((await readConnectorTokens()).drive).toMatchObject({ as: 'aiko@kumo.co', by: 'u-1', drives: [{ id: 'd1', name: 'Sales' }, { id: 'd2', name: 'Product' }] })
      expect((await readPolicy()).biz.apps).toEqual({ drive: 'allowed' })
      expect(JSON.parse(await lastAudit())).toMatchObject({ actor: 'u-1', action: 'connector-connect', why: 'app' })
      const replay = await server.get(`code=c&state=${state}`)
      expect(replay.status).toBe(400)
      expect(await replay.text()).toContain(NO_LONGER_VALID)
    } finally {
      await server.stop()
    }
  })

  test('a sign-in the CLI started is audited as the CLI', async () => {
    const team = await teamApp({ fetch: fakeFetch(GOOGLE_OK).fetch })
    process.env.SKD_PORT = String(PORT)
    const state = (await started(team, null)).searchParams.get('state')!
    const server = await listening(team)
    try {
      expect((await server.get(`code=c&state=${state}`)).status).toBe(200)
      expect(JSON.parse(await lastAudit())).toMatchObject({ actor: 'u-1', action: 'connector-connect', why: 'cli' })
    } finally {
      await server.stop()
    }
  })

  test('the callback refuses a proxied request, a POST, and a peer that is not loopback', async () => {
    const team = await teamApp({ fetch: fakeFetch(GOOGLE_OK).fetch })
    process.env.SKD_PORT = String(PORT)
    const state = (await started(team, await admin(team))).searchParams.get('state')!
    const server = await listening(team)
    try {
      expect((await server.get(`code=c&state=${state}`, { 'x-forwarded-for': '100.64.0.2' })).status).toBe(403)
      expect((await server.get(`code=c&state=${state}`, { 'tailscale-user-login': 'aiko@kumo.co' })).status).toBe(403)
      expect((await server.post(`code=c&state=${state}`)).status).not.toBe(200)
      expect(await readConnectorTokens()).toEqual({})
      expect((await server.get(`code=c&state=${state}`)).status).toBe(200)
    } finally {
      await server.stop()
    }
    const request = (headers: Record<string, string> = {}, method = 'GET') => new Request('http://127.0.0.1:7798/connect/drive/callback?state=x', { method, headers })
    const peer = (address: string) => ({ requestIP: () => ({ address }) })
    expect(loopbackPageAllowed(request(), peer('127.0.0.1'))).toBe(true)
    expect(loopbackPageAllowed(request({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }), peer('::1'))).toBe(true)
    expect(loopbackPageAllowed(request(), peer('100.64.0.2'))).toBe(false)
    expect(loopbackPageAllowed(request(), null)).toBe(false)
    expect(loopbackPageAllowed(request({}, 'POST'), peer('127.0.0.1'))).toBe(false)
    expect(loopbackPageAllowed(request({ 'x-forwarded-for': '1.2.3.4' }), peer('127.0.0.1'))).toBe(false)
    expect(loopbackPageAllowed(new Request('http://evil.example:7798/connect/drive/callback'), peer('127.0.0.1'))).toBe(false)
    Object.assign(process.env, { SKD_ALLOWED_HOSTS: 'box.ts.net', SKD_ALLOWED_USERS: 'aiko@kumo.co' })
    try {
      const tailscale = new Request('http://box.ts.net/connect/drive/callback?state=x', { headers: { host: 'box.ts.net', 'tailscale-user-login': 'aiko@kumo.co' } })
      expect(loopbackPageAllowed(tailscale, peer('127.0.0.1'))).toBe(false)
    } finally {
      delete process.env.SKD_ALLOWED_HOSTS
      delete process.env.SKD_ALLOWED_USERS
    }
  })

  test('team off: the callback still needs a loopback peer', async () => {
    const team = await teamApp({ on: false, fetch: fakeFetch(GOOGLE_OK).fetch })
    process.env.SKD_PORT = String(PORT)
    const response = await team.call('POST', '/api/connectors/drive/start', { headers: { host: `127.0.0.1:${PORT}` }, body: { clientId: 'client-1', clientSecret: 'client-secret-0001', roles: [] } })
    const state = new URL((await bodyOf(response)).url as string).searchParams.get('state')!
    expect((await team.call('GET', `/connect/drive/callback?code=c&state=${state}`)).status).toBe(403)
    const server = await listening(team)
    try {
      expect((await server.get(`code=c&state=${state}`, { 'x-forwarded-host': 'box.ts.net' })).status).toBe(403)
      expect((await server.get(`code=c&state=${state}`)).status).toBe(200)
    } finally {
      await server.stop()
    }
  })

  test('a bad state never echoes the request', async () => {
    const team = await teamApp({ fetch: fakeFetch(GOOGLE_OK).fetch })
    const server = await listening(team)
    try {
      for (const query of ['state=bad&error=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E', 'code=c', '']) {
        const response = await server.get(query)
        expect(response.status).toBe(400)
        const text = await response.text()
        expect(text).toContain(NO_LONGER_VALID)
        expect(text).not.toContain('<img')
        expect(response.headers.get('content-security-policy')).toBe(PAGE_CSP)
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      }
    } finally {
      await server.stop()
    }
  })

  test("Google's error text is never echoed", async () => {
    const fake = fakeFetch(GOOGLE_OK)
    const team = await teamApp({ fetch: fake.fetch })
    process.env.SKD_PORT = String(PORT)
    const aiko = await admin(team)
    const server = await listening(team)
    try {
      const first = (await started(team, aiko)).searchParams.get('state')!
      const refused = await server.get(`state=${first}&error=%3Cscript%3Ex%3C%2Fscript%3E`)
      expect(refused.status).toBe(400)
      const text = await refused.text()
      expect(text).toContain('Sign-in failed: Google refused the sign-in. Close this tab and try again from Shikidan.')
      expect(text).not.toContain('<script')
      const second = (await started(team, aiko)).searchParams.get('state')!
      expect(await (await server.get(`state=${second}&error=access_denied`)).text()).toContain('Sign-in failed: Google says access was denied. Close this tab and try again from Shikidan.')
      expect(fake.seen).toEqual([])
      expect(await readConnectorTokens()).toEqual({})
    } finally {
      await server.stop()
    }
  })
})

describe('no route returns a token or a secret', () => {
  test('every connector and MCP route, on success and on error', async () => {
    const sentinels = ['xoxb-SENTINEL-slack-0001', 'github_pat_SENTINEL_0001', 'client-SENTINEL-0001', 'rt-SENTINEL-0001', 'at-SENTINEL-0001', 'env-SENTINEL-0001', 'Bearer header-SENTINEL-0001', 'setting-SENTINEL-0001', 'Sh0rt']
    const fake = fakeFetch({ ...SLACK_OK, ...GOOGLE_OK, 'https://api.github.com/user/repos': Response.json([]), 'https://api.github.com/user': Response.json({ login: 'kumo-bot' }) })
    const team = await teamApp({ fetch: fake.fetch })
    process.env.SKD_PORT = String(PORT)
    await writeConnector('slack', slackRecord(sentinels[0]))
    await writeConnector('github', { token: sentinels[1]!, as: 'kumo-bot', what: '3 repos', by: 'u-1', connectedAt: 1 })
    await writeConnector('drive', driveRecord({ clientSecret: sentinels[2]!, refreshToken: sentinels[3]!, accessToken: sentinels[4]! }))
    const { createMcpStore } = await import('../server/mcp-store')
    const mcp = createMcpStore()
    const fixture = `${process.execPath} ${join(import.meta.dir, 'fixtures', 'fake-mcp-server.ts')}`
    await mcp.add({ name: 'army-db', line: fixture, tools: [], by: null, secrets: [
      { kind: 'env', name: 'FAKE_MCP_SECRET', value: sentinels[5]! }, { kind: 'env', name: 'LEVEL', value: sentinels[7]!, treatAs: 'setting' }, { kind: 'env', name: 'PIN_TOKEN', value: sentinels[8]! },
    ] })
    await mcp.add({ name: 'sentry', line: 'https://mcp.example.com/mcp', tools: [], by: null, secrets: [{ kind: 'header', name: 'Authorization', value: sentinels[6]! }] })
    const aiko = await admin(team)
    const requests: Array<[string, string, unknown?]> = [
      ['GET', '/api/connectors'], ['GET', '/api/connectors/drive'], ['GET', '/api/connectors/nope'], ['GET', '/api/connectors/slack/manifest'],
      ['POST', '/api/connectors/slack', { token: 'xoxp-wrong', roles: [] }], ['POST', '/api/connectors/slack', {}],
      ['POST', '/api/connectors/github', { token: 'github_pat_new', roles: ['biz'] }], ['POST', '/api/connectors/github', { token: 'ghp_wrong' }],
      ['POST', '/api/connectors/drive/start', { clientId: 'client-1', clientSecret: 'client-secret-new', roles: [] }], ['POST', '/api/connectors/drive/start', {}],
      ['PUT', '/api/connectors/drive/drives', { names: ['Sales'] }], ['PUT', '/api/connectors/drive/drives', { names: ['Ops'] }],
      ['GET', '/api/mcp'], ['POST', '/api/mcp/test', { line: fixture }], ['POST', '/api/mcp/test', { line: 'definitely-not-a-command-xyz' }],
      ['POST', '/api/mcp/army-db/restart'], ['GET', '/api/mcp/army-db/log'], ['GET', '/api/mcp/nope/log'],
      ['PUT', '/api/mcp/army-db', { name: 'Army' }], ['PUT', '/api/mcp/army-db', { line: 'definitely-not-a-command-xyz' }],
      ['PUT', '/api/mcp/army-db/secrets/OTHER', { kind: 'env', value: 'other-value-0001' }], ['PUT', '/api/mcp/army-db/secrets/bad name', { kind: 'env', value: 'x' }],
      ['DELETE', '/api/mcp/army-db/secrets/OTHER'], ['POST', '/api/mcp', { name: 'army-db', line: fixture }],
      ['DELETE', '/api/connectors/clickup'], ['DELETE', '/api/connectors/github'], ['DELETE', '/api/connectors/slack'], ['DELETE', '/api/mcp/sentry'],
      ['GET', '/connect/drive/callback?state=bad'],
    ]
    const leaks: string[] = []
    const seen = new Set<string>()
    for (const [method, path, body] of requests) {
      const response = await team.call(method, path, { cookie: aiko, headers: { host: `127.0.0.1:${PORT}` }, ...(body === undefined ? {} : { body }) })
      seen.add(`${method} ${path.replace(/\?.*$/, '')}`)
      const text = `${[...response.headers].map(([key, value]) => `${key}: ${value}`).join('\n')}\n${await response.text()}`
      for (const sentinel of [...sentinels, 'client-secret-new', 'other-value-0001', 'github_pat_new', 'xoxp-wrong', 'ghp_wrong']) if (text.includes(sentinel)) leaks.push(`${method} ${path} → ${sentinel}`)
    }
    const audit = await readFile(join(auditDirOf(), `${SETTINGS_AUDIT}.jsonl`), 'utf8')
    for (const sentinel of [...sentinels, 'github_pat_new', 'client-secret-new', 'other-value-0001']) if (audit.includes(sentinel)) leaks.push(`audit → ${sentinel}`)
    expect(leaks).toEqual([])
    const filled = (path: string) => path.replaceAll(/:[a-zA-Z]+/g, 'x')
    const covered = (route: string, method: string) => [...seen].some(key => {
      const [seenMethod, seenPath] = key.split(' ')
      return seenMethod === method && new RegExp(`^${filled(route).replaceAll('x', '[^/]+')}$`).test(seenPath!)
    })
    const routes = team.app.routes.filter(route => /^\/(api\/connectors|api\/mcp|connect\/)/.test(route.path))
    expect(routes.filter(route => !covered(route.path, route.method)).map(route => `${route.method} ${route.path}`)).toEqual([])
  })
})

describe('the CLI token', () => {
  test('acts as the owner with team mode on, and the audit says cli', async () => {
    const team = await teamApp({ fetch: fakeFetch(SLACK_OK).fetch })
    const listed = await team.call('GET', '/api/connectors', { bearer: team.bearer })
    expect(listed.status).toBe(200)
    expect(((await listed.json()) as { connectors: Array<Record<string, unknown>> }).connectors[0]).toHaveProperty('rows')
    expect((await team.call('POST', '/api/connectors/slack', { bearer: team.bearer, body: { token: 'xoxb-cli-token', roles: ['dev'] } })).status).toBe(200)
    expect(JSON.parse(await lastAudit())).toMatchObject({ actor: 'u-1', why: 'cli', action: 'connector-connect' })
    const tested = await team.call('POST', '/api/mcp/test', { bearer: team.bearer, body: { line: 'definitely-not-a-command-xyz' } })
    expect(tested.status).toBe(200)
    expect(((await tested.json()) as { ok: boolean }).ok).toBe(false)
  })
})

describe('bots and fakes', () => {
  test('turn tokens cannot connect, start a sign-in, narrow or disconnect, team off and on', async () => {
    for (const on of [false, true]) {
      const fake = fakeFetch(SLACK_OK)
      const team = await teamApp({ on, fetch: fake.fetch })
      process.env.SKD_PORT = String(PORT)
      const cookie = on ? await admin(team) : undefined
      const chat = await (await team.call('POST', '/api/jobs', { ...(cookie === undefined ? {} : { cookie }), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })).json() as { id: string }
      await writeConnector('drive', driveRecord())
      const bearer = turnToken(chat.id, team.bearer)
      try {
        const attempts: Array<[string, string, unknown]> = [
          ['POST', '/api/connectors/slack', { token: 'xoxb-t', roles: ['biz'] }],
          ['POST', '/api/connectors/github', { token: 'github_pat_x', roles: [] }],
          ['POST', '/api/connectors/drive/start', { clientId: 'c', clientSecret: 's', roles: [] }],
          ['PUT', '/api/connectors/drive/drives', { names: ['Sales'] }],
          ['DELETE', '/api/connectors/drive', undefined],
        ]
        for (const [method, path, body] of attempts) {
          const response = await team.call(method, path, { bearer, headers: { host: `127.0.0.1:${PORT}` }, ...(body === undefined ? {} : { body }) })
          expect(response.status).toBe(403)
          expect(await response.json()).toEqual({ error: APPS_PEOPLE_ONLY })
        }
        expect(fake.seen).toEqual([])
        expect((await readConnectorTokens()).drive?.drives).toHaveLength(2)
        expect((await readPolicy()).biz.apps).toEqual({})
        expect((await team.call('GET', '/api/connectors', { bearer })).status).toBe(200)
      } finally {
        await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
        await closeTeamApps()
      }
    }
  })

  test('fake connectors need fake engines', async () => {
    const fake = fakeFetch(SLACK_OK)
    const team = await teamApp({ fetch: fake.fetch })
    const aiko = await admin(team)
    process.env.SKD_FAKE_CONNECTORS = '1'
    delete process.env.SKD_FAKE_ENGINES
    expect(fakeConnectors()).toBe(false)
    await team.call('POST', '/api/connectors/slack', { cookie: aiko, body: { token: 'xoxb-real', roles: [] } })
    expect(fake.seen).toHaveLength(1)
    process.env.SKD_FAKE_ENGINES = '1'
    expect(fakeConnectors()).toBe(true)
    const connected = await team.call('POST', '/api/connectors/slack', { cookie: aiko, body: { token: 'xoxb-fake', roles: [] } })
    expect(connected.status).toBe(200)
    expect(fake.seen).toHaveLength(1)
    const run = createRunAction({ fetch: fake.fetch, plugins: async () => { throw new Error('no plugins in this test') } })
    const text = await run('slack', 'slack_read_channel', { channel: '#sales' })
    expect(text).toStartWith('<external source="slack" where="#sales">')
    expect(text).toContain('[2025-11-28 08:00 UTC] Lena Park: Renewal is Friday')
    expect(fake.seen).toHaveLength(1)
  })

  test('MCP actions go to the pool, and only its errors keep their fence', async () => {
    const seen: string[] = []
    const pool = { call: async (id: string, tool: string) => { seen.push(`${id} ${tool}`); return tool === 'boom' ? { text: '<external>broke</external>', isError: true } : { text: '<external>ok</external>', isError: false } } }
    const run = createRunAction({ fetch: fakeFetch().fetch, plugins: async () => { throw new Error('no plugins in this test') }, pool })
    expect(await run('mcp:army-db', 'query', {})).toBe('<external>ok</external>')
    const failure = await run('mcp:army-db', 'boom', {}).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(FencedError)
    expect(toolErrorText(failure)).toBe('<external>broke</external>')
    expect(toolErrorText(new Error('ClickUp said <b>"no"</b>\nagain'))).toBe('ClickUp said _b__no__/b__again')
    expect(seen).toEqual(['army-db query', 'army-db boom'])
  })

  test('a signed-out Slack read records the failure', async () => {
    const fake = fakeFetch({ 'https://slack.com/api/users.conversations': Response.json({ ok: false, error: 'invalid_auth' }) })
    const team = await teamApp({ fetch: fake.fetch })
    await writeConnector('slack', slackRecord('xoxb-test'))
    const run = createRunAction({ fetch: fake.fetch, plugins: async () => { throw new Error('no plugins in this test') } })
    await expect(run('slack', 'slack_read_channel', { channel: 'sales' })).rejects.toThrow('Slack is signed out')
    expect((await readConnectorTokens()).slack?.failure?.message).toBe('Slack is signed out')
    const { connectors } = await bodyOf(await team.call('GET', '/api/connectors', { cookie: await admin(team) })) as { connectors: Array<{ id: string; status: string }> }
    expect(connectors[0]).toMatchObject({ status: 'signed-out' })
    await expect(run('github', 'github_search', { query: 'x' })).rejects.toThrow('GitHub isn’t connected.')
    await expect(run('slack', 'github_search', { query: 'x' })).rejects.toThrow()
  })
})
