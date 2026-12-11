import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { JobRecord } from '../server/jobs'
import { allowMember, allowMemberTurn, gate, gateSocket, pageViewer, principalOf, useTeam } from '../server/gate'
import { closeUser, liveSignal } from '../server/live-connections'
import { recentsKey } from '../server/ownership'
import { readApiToken, writeSecrets } from '../server/secrets'
import { SESSION_MS } from '../server/sessions'
import { createTeam, nameFromEmail, type Team } from '../server/team'
import { AUTH_FILE, writeTeamMode } from '../server/team-mode'
import { turnToken } from '../server/turn-tokens'
import { fakeAuthPlugin, type FakeAuth } from './support/fake-auth-plugin'

const AIKO = 'u-1'
const MAI = 'u-2'
const KENJI = 'u-4'
const ROOT = '11111111-1111-4111-8111-111111111111'
const TURN = '22222222-2222-4222-8222-222222222222'
const LOOPBACK = { requestIP: () => ({ address: '127.0.0.1' }) }

let dir: string
let now: number
let fake: FakeAuth
let team: Team
let jobs: Map<string, JobRecord>

async function buildTeam(): Promise<Team> {
  return createTeam({ dir, plugin: fake.deps, clock: () => now, getJob: id => jobs.get(id) })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-gate-'))
  process.env.SKD_CONFIG_DIR = dir
  now = 1_800_000_000_000
  jobs = new Map()
  fake = fakeAuthPlugin([
    { name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin', password: 'long-password-1' },
    { name: 'Mai Tan', email: 'mai@kumo.co', role: 'biz', password: 'long-password-2' },
    { name: 'Ravi Rao', email: 'ravi@kumo.co', role: 'dev', password: 'long-password-3' },
    { name: 'Kenji Ito', email: 'kenji@kumo.co', role: 'admin', password: 'long-password-4' },
  ], () => now)
  await writeTeamMode({ on: true, plugin: 'auth', firstAdmin: AIKO }, 'cli', dir)
  team = await buildTeam()
  useTeam(team)
})

afterEach(async () => {
  useTeam(null)
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_ALLOWED_HOSTS
  delete process.env.SKD_ALLOWED_USERS
  await rm(dir, { recursive: true, force: true })
})

type Admitted = { refused: unknown; status: unknown; headers: Record<string, string | number>; request: Request }

async function admit(method: string, route: string, init: { url?: string; headers?: Record<string, string>; server?: typeof LOOPBACK } = {}): Promise<Admitted> {
  const request = new Request(init.url ?? `http://127.0.0.1:7777${route.replaceAll(/:[a-zA-Z]+/g, 'x')}`, { method: method === 'WS' ? 'GET' : method, headers: init.headers })
  const set: { status?: number | string; headers: Record<string, string | number> } = { headers: {} }
  const context = { request, set, route, server: init.server ?? null }
  const refused = method === 'WS' ? await gateSocket(context) : await gate(context)
  return { refused, status: set.status, headers: set.headers, request }
}

async function sessionCookie(userId: string, login: string | null = null, name = 'skd_session'): Promise<string> {
  const user = fake.users.get(userId)!
  const { token } = await team.sessions.create(userId, user.epoch, login)
  return `${name}=${token}`
}

function runningTurn(owner: string | undefined, chatRole: JobRecord['chatRole'], status: JobRecord['status'] = 'running'): void {
  jobs.set(TURN, { id: TURN, purpose: 'chat', status, threadRoot: ROOT, owner, chatRole } as JobRecord)
}

describe('allowMember', () => {
  test('allowMember lets biz read and post its jobs', () => {
    expect(allowMember('/api/jobs', 'POST', 'biz')).toBe(true)
    expect(allowMember('/api/jobs/:id/thread', 'GET', 'biz')).toBe(true)
  })

  test('allowMember refuses land, reviewed, undo, plugins, secrets, studio, queue and users', () => {
    for (const [method, route] of [['POST', '/api/jobs/:id/land'], ['POST', '/api/jobs/:id/reviewed'], ['POST', '/api/jobs/:id/undo'], ['POST', '/api/plugins/:id/call'], ['GET', '/api/secrets'], ['GET', '/api/studio/runs'], ['GET', '/api/queue'], ['GET', '/api/users'], ['PUT', '/api/policy']] as const) {
      expect(allowMember(route, method, 'biz')).toBe(false)
    }
  })

  test('allowMember gives terminal routes to dev only', () => {
    expect(allowMember('/api/terminals', 'POST', 'dev')).toBe(true)
    expect(allowMember('/ws/terminal/:id', 'WS', 'dev')).toBe(true)
    expect(allowMember('/api/terminals', 'POST', 'biz')).toBe(false)
    expect(allowMember('/api/terminals/sessions', 'GET', 'dev')).toBe(true)
    expect(allowMember('/api/terminals/sessions', 'GET', 'biz')).toBe(false)
  })

  test('allowMember lets members read pages, and nothing else on them', () => {
    expect(allowMember('/api/pages', 'GET', 'biz')).toBe(true)
    expect(allowMember('/api/pages/:id', 'GET', 'dev')).toBe(true)
    expect(allowMember('/api/pages', 'POST', 'po')).toBe(false)
    expect(allowMemberTurn('/api/pages', 'GET')).toBe(false)
  })

  test('allowMember does not let /api/bots/:id cover /api/bots/asks', () => {
    expect(allowMember('/api/bots/:id', 'GET', 'biz')).toBe(true)
    expect(allowMember('/api/bots/asks', 'GET', 'biz')).toBe(true)
    expect(allowMember('/api/bots/asks', 'POST', 'biz')).toBe(false)
    expect(allowMember('/api/bots/ask', 'POST', 'biz')).toBe(false)
  })

  test('members may change their own password and sign out', () => {
    expect(allowMember('/api/auth/password', 'POST', 'po')).toBe(true)
    expect(allowMember('/api/auth/logout', 'POST', 'po')).toBe(true)
    expect(allowMember('/api/auth/status', 'GET', 'po')).toBe(false)
  })

  test('a member turn token reaches only the three ask routes and the two app routes', () => {
    expect(allowMemberTurn('/api/bots/ask', 'POST')).toBe(true)
    expect(allowMemberTurn('/api/bots/asks', 'GET')).toBe(true)
    expect(allowMemberTurn('/api/bots/asks/:turn', 'GET')).toBe(true)
    expect(allowMemberTurn('/api/apps/call', 'POST')).toBe(true)
    expect(allowMemberTurn('/api/apps/approvals/:id', 'GET')).toBe(true)
    expect(allowMemberTurn('/api/apps/approvals/:id', 'POST')).toBe(false)
    expect(allowMemberTurn('/api/jobs', 'GET')).toBe(false)
    expect(allowMemberTurn('/api/bots/:id', 'GET')).toBe(false)
  })
})

describe('gate with team mode off', () => {
  test('team off: gate is requireLocal and the principal is open admin', async () => {
    useTeam(null)
    const open = await admit('GET', '/api/jobs')
    expect(open.refused).toBeUndefined()
    expect(principalOf(open.request)).toMatchObject({ via: 'open', role: 'admin', userId: null })
    const foreign = await admit('GET', '/api/jobs', { headers: { origin: 'http://evil.example' } })
    expect(foreign.status).toBe(403)
    expect(foreign.refused).toEqual({ error: 'local access only' })
  })

  test('a team that is off keeps the first admin as the open principal', async () => {
    await writeTeamMode({ on: false, plugin: 'auth', firstAdmin: AIKO }, 'cli', dir)
    useTeam(await buildTeam())
    const open = await admit('GET', '/api/jobs')
    expect(principalOf(open.request)).toMatchObject({ via: 'open', role: 'admin', userId: AIKO })
  })

  test('a request the gate never saw has no principal', () => {
    expect(() => principalOf(new Request('http://127.0.0.1:7777/api/jobs'))).toThrow('ungated route')
  })
})

describe('Origin: null', () => {
  const NULL_ORIGIN = { origin: 'null' }
  const UNSAFE = ['POST', 'PUT', 'PATCH', 'DELETE']

  test('team off: unsafe methods with Origin: null are refused, GET is not', async () => {
    useTeam(null)
    for (const method of UNSAFE) {
      const refused = await admit(method, '/api/mcp/test', { headers: NULL_ORIGIN })
      expect([method, refused.status, refused.refused]).toEqual([method, 403, { error: 'local access only' }])
    }
    expect((await admit('GET', '/api/jobs', { headers: NULL_ORIGIN })).refused).toBeUndefined()
    expect((await admit('POST', '/api/mcp/test')).refused).toBeUndefined()
    expect((await admit('POST', '/api/mcp/test', { headers: { origin: 'http://127.0.0.1:7777' } })).refused).toBeUndefined()
  })

  test('team off: a valid API token still gets through, a wrong one does not', async () => {
    useTeam(null)
    const token = await readApiToken()
    for (const method of UNSAFE) expect((await admit(method, '/api/mcp/test', { headers: { ...NULL_ORIGIN, authorization: `Bearer ${token}` } })).refused).toBeUndefined()
    expect((await admit('POST', '/api/mcp/test', { headers: { ...NULL_ORIGIN, authorization: 'Bearer wrong-token-1234' } })).status).toBe(403)
  })

  test('team on: a session cookie with Origin: null is refused on unsafe methods only', async () => {
    const cookie = await sessionCookie(AIKO)
    for (const method of UNSAFE) expect((await admit(method, '/api/connectors/slack', { headers: { ...NULL_ORIGIN, cookie } })).status).toBe(403)
    expect((await admit('GET', '/api/connectors', { headers: { ...NULL_ORIGIN, cookie } })).refused).toBeUndefined()
    expect((await admit('POST', '/api/connectors/slack', { headers: { cookie } })).refused).toBeUndefined()
  })

  test('team on: a valid API token or turn token still gets through', async () => {
    const api = await readApiToken()
    expect((await admit('POST', '/api/mcp/test', { headers: { ...NULL_ORIGIN, authorization: `Bearer ${api}` } })).refused).toBeUndefined()
    runningTurn(AIKO, 'admin')
    for (const method of UNSAFE) expect((await admit(method, '/api/bots/ask', { headers: { ...NULL_ORIGIN, authorization: `Bearer ${turnToken(TURN, api)}` } })).refused).toBeUndefined()
  })
})

describe('gate with team mode on', () => {
  test('team on: no session is 401 with x-skd-auth signin', async () => {
    const result = await admit('GET', '/api/jobs')
    expect(result.status).toBe(401)
    expect(result.refused).toEqual({ error: 'Sign in first.' })
    expect(result.headers['x-skd-auth']).toBe('signin')
    expect(result.headers['set-cookie']).toBeUndefined()
  })

  test('team on: a valid session for Mai is biz', async () => {
    const result = await admit('GET', '/api/jobs', { headers: { cookie: await sessionCookie(MAI) } })
    expect(result.refused).toBeUndefined()
    expect(principalOf(result.request)).toMatchObject({ via: 'session', role: 'biz', userId: MAI, user: { email: 'mai@kumo.co' } })
  })

  test('team on: a member outside the allowlist gets 403', async () => {
    const result = await admit('GET', '/api/secrets', { headers: { cookie: await sessionCookie(MAI) } })
    expect(result.status).toBe(403)
    expect(result.refused).toEqual({ error: 'Admins only.' })
    expect(result.headers['x-skd-auth']).toBe('role')
  })

  test('team on: a dev opens the terminal socket and biz does not', async () => {
    expect((await admit('WS', '/ws/terminal/:id', { headers: { cookie: await sessionCookie('u-3') } })).refused).toBeUndefined()
    expect((await admit('WS', '/ws/terminal/:id', { headers: { cookie: await sessionCookie(MAI) } })).status).toBe(403)
  })

  test('team on: a dev can’t switch a terminal’s Claude account', async () => {
    expect((await admit('POST', '/api/terminals/:id/account', { headers: { cookie: await sessionCookie('u-3') } })).status).toBe(403)
  })

  test('team on: an admin session reaches admin routes', async () => {
    const result = await admit('GET', '/api/secrets', { headers: { cookie: await sessionCookie(AIKO) } })
    expect(result.refused).toBeUndefined()
    expect(principalOf(result.request)).toMatchObject({ via: 'session', role: 'admin', userId: AIKO })
  })

  test('team on: a valid cookie while the plugin is down gets 503 and keeps its cookie', async () => {
    const cookie = await sessionCookie(MAI)
    team.users.clear()
    fake.fail(true)
    const result = await admit('GET', '/api/jobs', { headers: { cookie } })
    expect(result.status).toBe(503)
    expect(result.refused).toEqual({ error: 'Sign-in is unavailable.' })
    expect(result.headers['x-skd-auth']).toBe('unavailable')
    expect(result.headers['set-cookie']).toBeUndefined()
  })

  test('team on: a disabled plugin shuts the gate while the user is still cached', async () => {
    const cookie = await sessionCookie(MAI)
    expect((await admit('GET', '/api/jobs', { headers: { cookie } })).refused).toBeUndefined()
    fake.disable()
    const result = await admit('GET', '/api/jobs', { headers: { cookie } })
    expect(result.status).toBe(503)
    expect(result.headers['set-cookie']).toBeUndefined()
  })

  test('team on: a session presented by another tailnet user is refused', async () => {
    process.env.SKD_ALLOWED_HOSTS = 'box.tail1234.ts.net'
    process.env.SKD_ALLOWED_USERS = 'mai@example.com,lena@example.com'
    const cookie = await sessionCookie(MAI, 'mai@example.com', '__Host-skd_session')
    const tailnet = (login: string) => ({ url: 'https://box.tail1234.ts.net/api/jobs', server: LOOPBACK, headers: { cookie, 'x-forwarded-for': '100.64.0.2', 'tailscale-user-login': login } })
    expect((await admit('GET', '/api/jobs', tailnet('mai@example.com'))).refused).toBeUndefined()
    const other = await admit('GET', '/api/jobs', tailnet('lena@example.com'))
    expect(other.status).toBe(401)
    expect(String(other.headers['set-cookie'])).toStartWith('__Host-skd_session=;')
    expect(String(other.headers['set-cookie'])).toContain('Max-Age=0')
  })

  test('team on: a wrong-epoch session is 401 and cleared', async () => {
    const cookie = await sessionCookie(MAI)
    fake.users.get(MAI)!.epoch += 1
    const result = await admit('GET', '/api/jobs', { headers: { cookie } })
    expect(result.status).toBe(401)
    expect(result.refused).toEqual({ error: 'Sign in first.' })
    expect(String(result.headers['set-cookie'])).toContain('Max-Age=0')
  })

  test('team on: a removed user is 401 and cleared', async () => {
    const cookie = await sessionCookie(MAI)
    fake.users.delete(MAI)
    const result = await admit('GET', '/api/jobs', { headers: { cookie } })
    expect(result.status).toBe(401)
    expect(String(result.headers['set-cookie'])).toContain('Max-Age=0')
  })

  test('team on: an unknown or expired cookie is 401 and cleared', async () => {
    const unknown = await admit('GET', '/api/jobs', { headers: { cookie: `skd_session=${'a'.repeat(43)}` } })
    expect(unknown.status).toBe(401)
    expect(String(unknown.headers['set-cookie'])).toContain('Max-Age=0')
    const cookie = await sessionCookie(MAI)
    now += SESSION_MS + 1
    const expired = await admit('GET', '/api/jobs', { headers: { cookie } })
    expect(expired.status).toBe(401)
    expect(String(expired.headers['set-cookie'])).toContain('Max-Age=0')
  })

  test('team on: a session request from a foreign Origin is refused', async () => {
    const result = await admit('GET', '/api/jobs', { headers: { cookie: await sessionCookie(MAI), origin: 'http://evil.example' } })
    expect(result.status).toBe(403)
    expect(result.refused).toEqual({ error: 'local access only' })
  })

  test('team on: auth.json broken is 503', async () => {
    const cookie = await sessionCookie(MAI)
    await writeFile(join(dir, AUTH_FILE), '{"on":true,"firstAdmin":"u-0123456789ab",')
    useTeam(await buildTeam())
    const result = await admit('GET', '/api/jobs', { headers: { cookie } })
    expect(result.status).toBe(503)
    expect(result.refused).toEqual({ error: 'Sign-in is unavailable.' })
    expect(result.headers['x-skd-auth']).toBe('unavailable')
  })
})

describe('tokens with team mode on', () => {
  test("team on: an admin chat's turn token is its owner's admin principal", async () => {
    runningTurn(AIKO, 'admin')
    const result = await admit('GET', '/api/jobs', { headers: { authorization: `Bearer ${turnToken(TURN, await readApiToken())}` } })
    expect(result.refused).toBeUndefined()
    expect(principalOf(result.request)).toEqual({ via: 'turn', role: 'admin', userId: AIKO, user: null, sessionId: null, turn: TURN, chatId: ROOT })
  })

  test("team on: a member chat's turn token reaches only the ask routes", async () => {
    runningTurn(MAI, 'biz')
    const headers = { authorization: `Bearer ${turnToken(TURN, await readApiToken())}` }
    const ask = await admit('POST', '/api/bots/ask', { headers })
    expect(ask.refused).toBeUndefined()
    expect(principalOf(ask.request)).toMatchObject({ via: 'turn', role: 'biz', userId: MAI })
    const list = await admit('GET', '/api/jobs', { headers })
    expect(list.status).toBe(403)
    expect(list.refused).toEqual({ error: 'Admins only.' })
  })

  test("team on: a turn token with no owner acts as the first admin", async () => {
    runningTurn(undefined, 'admin')
    const result = await admit('GET', '/api/jobs', { headers: { authorization: `Bearer ${turnToken(TURN, await readApiToken())}` } })
    expect(principalOf(result.request)).toMatchObject({ via: 'turn', role: 'admin', userId: AIKO })
  })

  test("team on: a finished turn's token is refused", async () => {
    runningTurn(AIKO, 'admin', 'done')
    const ended = await admit('GET', '/api/jobs', { headers: { authorization: `Bearer ${turnToken(TURN, await readApiToken())}` } })
    expect(ended.status).toBe(401)
    expect(ended.refused).toEqual({ error: 'This turn token is no longer valid.' })
    runningTurn(AIKO, 'admin')
    const forged = await admit('GET', '/api/jobs', { headers: { authorization: `Bearer skt_${TURN}_${'0'.repeat(64)}` } })
    expect(forged.status).toBe(401)
    expect(forged.refused).toEqual({ error: 'This turn token is no longer valid.' })
  })

  test('team on: a turn record with no chatRole is refused', async () => {
    runningTurn(AIKO, undefined)
    const result = await admit('GET', '/api/jobs', { headers: { authorization: `Bearer ${turnToken(TURN, await readApiToken())}` } })
    expect(result.status).toBe(401)
  })

  test('team on: a turn token is never the API token', async () => {
    const shaped = `skt_${TURN}_${'a'.repeat(64)}`
    await writeSecrets({ apiToken: shaped })
    const result = await admit('GET', '/api/jobs', { headers: { authorization: `Bearer ${shaped}` } })
    expect(result.status).toBe(401)
    expect(result.refused).toEqual({ error: 'This turn token is no longer valid.' })
  })

  test('team on: a proxied turn token is refused', async () => {
    runningTurn(AIKO, 'admin')
    const result = await admit('GET', '/api/jobs', { headers: { authorization: `Bearer ${turnToken(TURN, await readApiToken())}`, 'x-forwarded-for': '100.64.0.2' } })
    expect(result.status).toBe(403)
  })

  test("team on: a demoted owner's turn token narrows at once", async () => {
    runningTurn(KENJI, 'admin')
    const headers = { authorization: `Bearer ${turnToken(TURN, await readApiToken())}` }
    expect((await admit('GET', '/api/jobs', { headers })).refused).toBeUndefined()
    fake.users.get(KENJI)!.role = 'biz'
    team.users.drop(KENJI)
    const narrowed = await admit('GET', '/api/jobs', { headers })
    expect(narrowed.status).toBe(403)
    expect(narrowed.refused).toEqual({ error: 'Admins only.' })
  })

  test("team on: a removed owner's turn token answers the refusal", async () => {
    runningTurn('u-9', 'biz')
    const result = await admit('POST', '/api/bots/ask', { headers: { authorization: `Bearer ${turnToken(TURN, await readApiToken())}` } })
    expect(result.status).toBe(409)
    expect(result.refused).toEqual({ error: "This chat's owner was removed." })
  })

  test('team on: the token from this machine is admin with no plugin call', async () => {
    fake.fail(true)
    const before = fake.calls.length
    const result = await admit('GET', '/api/secrets', { headers: { authorization: `Bearer ${await readApiToken()}` } })
    expect(result.refused).toBeUndefined()
    expect(principalOf(result.request)).toMatchObject({ via: 'token', role: 'admin', userId: AIKO })
    expect(fake.calls.length).toBe(before)
  })

  test("team on: a token from another host keeps today's scope", async () => {
    const headers = { authorization: `Bearer ${await readApiToken()}` }
    expect((await admit('GET', '/api/jobs', { url: 'http://rebind.example/api/jobs', headers })).refused).toBeUndefined()
    const bots = await admit('GET', '/api/bots', { url: 'http://rebind.example/api/bots', headers })
    expect(bots.status).toBe(403)
  })

  test('team on: a proxied token is refused', async () => {
    const result = await admit('GET', '/api/jobs', { headers: { authorization: `Bearer ${await readApiToken()}`, 'x-forwarded-for': '100.64.0.2' } })
    expect(result.status).toBe(403)
    expect(result.refused).toEqual({ error: 'local access only' })
  })

  test('team on: a wrong token is refused', async () => {
    await readApiToken()
    const result = await admit('GET', '/api/jobs', { headers: { authorization: 'Bearer nope' } })
    expect(result.status).toBe(403)
  })
})

describe('pages, live connections and roles', () => {
  test('pageViewer shows the ended banner for an expired session', async () => {
    const cookie = await sessionCookie(MAI)
    now += SESSION_MS + 1
    expect(await pageViewer(new Request('http://127.0.0.1:7777/', { headers: { cookie } }), null)).toEqual({ kind: 'sign-in', banner: 'ended' })
  })

  test('pageViewer chooses the shell, the sign-in page or a refusal', async () => {
    const page = (headers: Record<string, string> = {}) => pageViewer(new Request('http://127.0.0.1:7777/', { headers }), null)
    expect(await page()).toEqual({ kind: 'sign-in', banner: 'none' })
    expect(await page({ cookie: await sessionCookie(MAI) })).toMatchObject({ kind: 'shell', principal: { via: 'session', role: 'biz', userId: MAI } })
    expect(await page({ authorization: `Bearer ${await readApiToken()}` })).toMatchObject({ kind: 'shell', principal: { via: 'token', role: 'admin' } })
    expect(await page({ origin: 'http://evil.example' })).toEqual({ kind: 'refused' })
    const cookie = await sessionCookie(MAI)
    team.users.clear()
    fake.fail(true)
    expect(await page({ cookie })).toEqual({ kind: 'sign-in', banner: 'unavailable' })
    useTeam(null)
    expect(await page()).toMatchObject({ kind: 'shell', principal: { via: 'open', role: 'admin' } })
  })

  test('liveSignal aborts when the user is closed', async () => {
    const { request } = await admit('GET', '/api/attention/stream', { headers: { cookie: await sessionCookie(AIKO) } })
    const signal = liveSignal(request)
    expect(signal.aborted).toBe(false)
    closeUser(AIKO)
    expect(signal.aborted).toBe(true)
    expect(liveSignal(request).aborted).toBe(false)
  })

  test("ownerRole reads the owner's role and refuses a removed owner", async () => {
    expect(await team.ownerRole(MAI)).toBe('biz')
    expect(await team.ownerRole('u-9')).toEqual({ refused: "This chat's owner was removed." })
    team.users.clear()
    fake.fail(true)
    expect(await team.ownerRole(MAI)).toEqual({ refused: "Sign-in is unavailable, so this turn didn't run." })
  })

  test('ownerRole answers admin for the first admin without the plugin', async () => {
    fake.fail(true)
    const before = fake.calls.length
    expect(await team.ownerRole(AIKO)).toBe('admin')
    expect(await team.ownerRole(undefined)).toBe('admin')
    expect(fake.calls.length).toBe(before)
  })

  test('ownerRole answers admin for everyone while team mode is off', async () => {
    await writeTeamMode({ on: false, plugin: 'auth', firstAdmin: AIKO }, 'cli', dir)
    const off = await buildTeam()
    fake.fail(true)
    expect(await off.ownerRole(MAI)).toBe('admin')
  })

  test('recentsKey keeps the first admin on the legacy key', () => {
    expect(recentsKey(null, 'u-1')).toBe('admin')
    expect(recentsKey('u-1', 'u-1')).toBe('admin')
    expect(recentsKey('u-2', 'u-1')).toBe('u-2')
  })

  test('nameFromEmail turns the email into a name', () => {
    expect(nameFromEmail('tom.reyes@kumo.co')).toBe('Tom Reyes')
    expect(nameFromEmail('aiko@kumo.co')).toBe('Aiko')
  })

  test('userName answers the name, or null for someone unknown', async () => {
    expect(await team.userName(MAI)).toBe('Mai Tan')
    expect(await team.userName('u-9')).toBeNull()
  })
})
