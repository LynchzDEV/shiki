import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { CHANGE_UNCONFIRMED, type AuthPluginDeps } from '../server/auth-plugin'
import { forgetRemovedUser, recordRemovedUser } from '../server/removed-users'
import { SESSION_MS, SESSIONS_FILE } from '../server/sessions'
import { AUTH_FILE } from '../server/team-mode'
import { closeTeamApps, cookieOf, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

const NO_MATCH = 'That email and password don’t match.'

const login = (team: TeamApp, email: string, password: string, headers: Record<string, string> = {}) =>
  team.call('POST', '/api/auth/login', { body: { email, password }, headers })

const authFile = async (team: TeamApp) => JSON.parse(await readFile(join(team.dir, AUTH_FILE), 'utf8'))
const auditLines = async (team: TeamApp) => (await readFile(join(team.dir, 'queue-audit', '_auth.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line) as { action: string; detail?: unknown })
const authCalls = (team: TeamApp, method: string) => team.fake.calls.filter(call => call.method === method).length

function failOnly(deps: AuthPluginDeps, method: string): void {
  const runtimes = deps.runtimes
  deps.runtimes = async () => {
    const pool = await runtimes()
    return {
      ...pool,
      getRuntime: async (plugin: Parameters<typeof pool.getRuntime>[0]) => {
        const answer = await pool.getRuntime(plugin)
        if (!answer.ok) return answer
        return { ...answer, runtime: { ...answer.runtime, call: (name: string, params: unknown) => name === method ? Promise.resolve({ ok: false as const, status: 500, error: 'The plugin stopped' }) : answer.runtime.call(name, params) } }
      },
    } as Awaited<ReturnType<AuthPluginDeps['runtimes']>>
  }
}

async function readStreamUntilDone(response: Response): Promise<boolean> {
  const reader = response.body!.getReader()
  await reader.read()
  return Promise.race([(async () => { while (!(await reader.read()).done) {} return true })(), Bun.sleep(2000).then(() => false)])
}

describe('sign in and sign out', () => {
  test('signing in sets the session cookie and answers the user', async () => {
    const team = await teamApp()
    const response = await login(team, 'aiko@kumo.co', 'long-password-1')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ user: { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin' } })
    expect(response.headers.get('set-cookie')).toStartWith('skd_session=')
  })

  test('email is trimmed and not case sensitive', async () => {
    const team = await teamApp()
    expect((await login(team, ' AIKO@kumo.co ', 'long-password-1')).status).toBe(200)
  })

  test('unknown email and wrong password get the same answer', async () => {
    const team = await teamApp()
    for (const [email, password] of [['nobody@kumo.co', 'long-password-1'], ['aiko@kumo.co', 'wrong-password-1']]) {
      const response = await login(team, email!, password!)
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ error: NO_MATCH })
      expect(response.headers.get('set-cookie')).toBeNull()
    }
  })

  test('missing fields ask for both', async () => {
    const team = await teamApp()
    const response = await team.call('POST', '/api/auth/login', { body: { email: 'aiko@kumo.co' } })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Enter your email and password.' })
  })

  test('the fifth failure locks the email for a minute', async () => {
    const team = await teamApp()
    for (let attempt = 0; attempt < 5; attempt++) expect((await login(team, 'mai@kumo.co', 'wrong-password-1')).status).toBe(401)
    const locked = await login(team, 'mai@kumo.co', 'long-password-2')
    expect(locked.status).toBe(429)
    expect(await locked.json()).toEqual({ error: 'too many tries', retryAfter: 60 })
    expect(locked.headers.get('retry-after')).toBe('60')
    expect(authCalls(team, 'auth.verify')).toBe(5)
  })

  test('a third concurrent sign-in waits for a slot', async () => {
    const team = await teamApp()
    team.fake.slowVerify(200)
    const answers = await Promise.all([login(team, 'aiko@kumo.co', 'long-password-1'), login(team, 'mai@kumo.co', 'long-password-2'), login(team, 'ravi@kumo.co', 'long-password-3')])
    expect(answers.map(answer => answer.status)).toEqual([200, 200, 200])
    expect(team.fake.maxInFlightVerify()).toBe(2)
  })

  test('the audit log never holds a password', async () => {
    const team = await teamApp()
    await login(team, 'aiko@kumo.co', 'long-password-9')
    await login(team, 'aiko@kumo.co', 'long-password-1')
    const raw = await readFile(join(team.dir, 'queue-audit', '_auth.jsonl'), 'utf8')
    expect((await auditLines(team)).map(line => line.action)).toEqual(['team-mode.on', 'sign-in.refused', 'sign-in'])
    expect(raw).not.toContain('long-password-1')
    expect(raw).not.toContain('long-password-9')
  })

  test('signing in twice gives two different tokens', async () => {
    const team = await teamApp()
    const first = cookieOf(await login(team, 'aiko@kumo.co', 'long-password-1'))
    const second = cookieOf(await login(team, 'aiko@kumo.co', 'long-password-1'))
    expect(first).not.toBe(second)
  })

  test('login answers 503 while the plugin is down', async () => {
    const team = await teamApp()
    team.fake.fail(true)
    const response = await login(team, 'aiko@kumo.co', 'long-password-1')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Sign-in is unavailable.' })
    expect(team.team.limiter.keys()).toEqual([])
  })

  test('login is refused from a foreign Origin', async () => {
    const team = await teamApp()
    expect((await login(team, 'aiko@kumo.co', 'long-password-1', { origin: 'http://evil.example' })).status).toBe(403)
  })

  test('login is refused from Origin: null, so a sandboxed form cannot sign a browser in', async () => {
    const team = await teamApp()
    expect((await login(team, 'aiko@kumo.co', 'long-password-1', { origin: 'null' })).status).toBe(403)
    expect((await login(team, 'aiko@kumo.co', 'long-password-1')).status).toBe(200)
  })

  test('login with team mode off is 409', async () => {
    const team = await teamApp({ on: false })
    const response = await login(team, 'aiko@kumo.co', 'long-password-1')
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Team mode is off.' })
  })

  test('a sign-in whose session write fails leaves no try waiting', async () => {
    const team = await teamApp()
    await rm(join(team.dir, SESSIONS_FILE), { force: true })
    await mkdir(join(team.dir, SESSIONS_FILE))
    expect((await login(team, 'aiko@kumo.co', 'long-password-1')).status).toBe(500)
    expect(team.team.limiter.keys()).toEqual([])
  })

  test('sign out deletes the session', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    const out = await team.call('POST', '/api/auth/logout', { cookie })
    expect(out.status).toBe(200)
    expect(await out.json()).toEqual({ ok: true })
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0')
    expect((await team.call('GET', '/api/jobs', { cookie })).status).toBe(401)
  })

  test('sign out with the token is a no-op', async () => {
    const team = await teamApp()
    const out = await team.call('POST', '/api/auth/logout', { bearer: team.bearer })
    expect(out.status).toBe(200)
    expect(await out.json()).toEqual({ ok: true })
  })

  test('me answers the role and the terminal switch', async () => {
    const team = await teamApp()
    const response = await team.call('GET', '/api/auth/me', { cookie: await team.signIn('ravi@kumo.co', 'long-password-3') })
    expect(await response.json()).toEqual({ teamMode: true, via: 'session', role: 'dev', user: { id: 'u-3', name: 'Ravi Rao', email: 'ravi@kumo.co' }, userId: 'u-3', terminal: false })
  })

  test('me answers open admin while team mode is off', async () => {
    const team = await teamApp({ on: false })
    expect(await (await team.call('GET', '/api/auth/me')).json()).toMatchObject({ teamMode: false, via: 'open', role: 'admin', user: null, terminal: true })
  })

  test('me names the person the CLI token acts as', async () => {
    const team = await teamApp()
    expect(await (await team.call('GET', '/api/auth/me', { bearer: team.bearer })).json()).toEqual({ teamMode: true, via: 'token', role: 'admin', user: null, userId: 'u-1', terminal: true })
  })
})

describe('sign-in while a removal is not confirmed', () => {
  test('is refused with the wrong-password answer until the mark goes', async () => {
    const team = await teamApp()
    await recordRemovedUser('u-2', { name: 'Mai Tanaka', email: 'mai@kumo.co', role: 'biz', removedAt: '2026-11-29T00:00:00.000Z', unconfirmed: true }, team.dir)
    const refused = await login(team, 'mai@kumo.co', 'long-password-2')
    expect(refused.status).toBe(401)
    expect(await refused.json()).toEqual({ error: NO_MATCH })
    expect(refused.headers.get('set-cookie')).toBeNull()
    expect(team.team.sessions.count()).toBe(0)
    await recordRemovedUser('u-2', { name: 'Mai Tanaka', email: 'mai@kumo.co', role: 'biz', removedAt: '2026-11-29T00:00:00.000Z' }, team.dir)
    expect((await login(team, 'mai@kumo.co', 'long-password-2')).status).toBe(200)
    await forgetRemovedUser('u-2', team.dir)
    expect((await login(team, 'mai@kumo.co', 'long-password-2')).status).toBe(200)
  })

  test('an email added again as a new account signs in, while the old account keeps its mark', async () => {
    const team = await teamApp()
    await recordRemovedUser('u-2', { name: 'Mai Tanaka', email: 'mai@kumo.co', role: 'biz', removedAt: '2026-11-29T00:00:00.000Z', unconfirmed: true }, team.dir)
    const mai = team.fake.users.get('u-2')!
    team.fake.users.delete('u-2')
    team.fake.users.set('u-9', { ...mai, id: 'u-9' })
    expect((await login(team, 'mai@kumo.co', 'long-password-2')).status).toBe(200)
  })

  test('a mark saved without an email refuses with one password check and nothing more', async () => {
    const team = await teamApp()
    await recordRemovedUser('u-2', { name: '', email: '', role: 'biz', removedAt: '2026-11-29T00:00:00.000Z', unconfirmed: true }, team.dir)
    const from = team.fake.calls.length
    expect((await login(team, 'mai@kumo.co', 'long-password-2')).status).toBe(401)
    expect(team.fake.calls.slice(from).map(call => call.method)).toEqual(['auth.verify'])
  })
})

describe('sign-in for an account with a pending removal', () => {
  test('a right and a wrong password get the same answers, the same lockout and the same plugin calls', async () => {
    const attempts = async (password: string) => {
      const team = await teamApp()
      await recordRemovedUser('u-2', { name: 'Mai Tanaka', email: 'mai@kumo.co', role: 'biz', removedAt: '2026-11-29T00:00:00.000Z', unconfirmed: true }, team.dir)
      const from = team.fake.calls.length
      const answers: string[] = []
      for (let tries = 0; tries < 7; tries++) {
        const response = await login(team, 'mai@kumo.co', password)
        answers.push(`${response.status} ${await response.text()}`)
      }
      return { answers, calls: team.fake.calls.slice(from).map(call => call.method) }
    }
    const right = await attempts('long-password-2')
    expect(right).toEqual(await attempts('wrong-password-0'))
    expect(right.answers.at(-1)).toStartWith('429')
    expect(right.calls.filter(method => method === 'auth.verify')).toHaveLength(right.answers.filter(answer => answer.startsWith('401')).length)
  })
})

describe('sign-in reads the person again before it starts a session', () => {
  test('a reset between the password check and the session issues no session', async () => {
    const team = await teamApp()
    team.fake.after('auth.verify', () => {
      const mai = team.fake.users.get('u-2')!
      team.fake.users.set('u-2', { ...mai, epoch: mai.epoch + 1 })
    })
    const response = await team.call('POST', '/api/auth/login', { body: { email: 'mai@kumo.co', password: 'long-password-2' } })
    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(team.team.sessions.count()).toBe(0)
  })
})

describe('the team mode switch', () => {
  test('turning on with no admins creates the first admin and signs the browser in', async () => {
    const team = await teamApp({ seed: [], on: false })
    const odd = await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1', name: 'Aiko\u2028Sato' } })
    expect(odd.status).toBe(400)
    expect(await odd.json()).toEqual({ error: 'Enter a name.', field: 'name' })
    const long = await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1', name: 'A'.repeat(81) } })
    expect(long.status).toBe(400)
    expect(await long.json()).toEqual({ error: 'Enter a name.', field: 'name' })
    expect(team.fake.calls.some(call => call.method === 'users.add')).toBe(false)
    const response = await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })
    expect(response.status).toBe(200)
    expect(await authFile(team)).toMatchObject({ on: true, firstAdmin: 'u-1' })
    expect(team.fake.users.get('u-1')).toMatchObject({ name: 'Aiko', email: 'aiko@kumo.co', role: 'admin', tempPassword: false })
    const cookie = cookieOf(response)
    expect(cookie).toStartWith('skd_session=')
    expect((await team.call('GET', '/api/jobs', { cookie })).status).toBe(200)
  })

  test('turning on takes an optional name', async () => {
    const team = await teamApp({ seed: [], on: false })
    await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1', name: 'Aiko Sato' } })
    expect(team.fake.users.get('u-1')!.name).toBe('Aiko Sato')
  })

  test('turning on creates the API token', async () => {
    const team = await teamApp({ seed: [], on: false })
    await rm(join(team.dir, 'secrets.json'), { force: true })
    expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
    expect(typeof JSON.parse(await readFile(join(team.dir, 'secrets.json'), 'utf8')).apiToken).toBe('string')
  })

  test('turning on with no admins replaces an old owner', async () => {
    const team = await teamApp({ seed: [], authJson: JSON.stringify({ on: false, plugin: 'auth', firstAdmin: 'u-old', changedAt: 'x', changedBy: 'cli' }) })
    await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })
    expect((await authFile(team)).firstAdmin).toBe('u-1')
  })

  test('the first admin made by turning team mode on is audited as user.add', async () => {
    const team = await teamApp({ seed: [], on: false })
    expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
    const added = (await auditLines(team)).find(line => line.action === 'user.add') as { target?: string; detail?: unknown } | undefined
    expect(added).toMatchObject({ target: 'aiko@kumo.co', detail: { role: 'admin' } })
  })

  test('a wrong current password on Change password is audited as a refused sign-in', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('POST', '/api/auth/password', { cookie, body: { current: 'not-my-password', next: 'a-much-longer-password' } })).status).toBe(401)
    const refused = (await auditLines(team)).filter(line => line.action === 'sign-in.refused') as Array<{ target?: string; detail?: unknown }>
    expect(refused).toEqual([expect.objectContaining({ target: 'mai@kumo.co', detail: { why: 'no-match' } })])
  })

  test('only the real API token counts as the CLI when turning team mode on', async () => {
    const team = await teamApp({ on: false })
    const forged = await team.call('POST', '/api/auth/on', { bearer: 'not-the-token', body: { owner: 'aiko@kumo.co' } })
    expect(forged.status).toBe(400)
    expect(await forged.json()).toEqual({ error: 'Enter your email and password.' })
    expect(team.team.mode().on).toBe(false)
    expect((await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: { owner: 'aiko@kumo.co' } })).status).toBe(200)
    const on = (await auditLines(team)).filter(line => line.action === 'team-mode.on') as Array<{ actor?: string }>
    expect(on.map(line => line.actor)).toEqual(['cli'])
  })

  test('the CLI must name the owner while there is none', async () => {
    const team = await teamApp({ on: false })
    const refused = await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: {} })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'Name the owner: shiki auth on --owner <admin email>.' })
    const named = await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: { owner: 'aiko@kumo.co' } })
    expect(named.status).toBe(200)
    expect(named.headers.get('set-cookie')).toBeNull()
    expect((await authFile(team)).firstAdmin).toBe('u-1')
  })

  test('the CLI cannot name a member as the owner', async () => {
    const team = await teamApp({ on: false })
    expect((await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: { owner: 'mai@kumo.co' } })).status).toBe(409)
  })

  test('turning on needs the plugin', async () => {
    const team = await teamApp({ on: false })
    team.fake.uninstall()
    const response = await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Install and turn on the sign-in plugin first.' })
  })

  test('turning on with admins needs an admin sign-in from the browser', async () => {
    const team = await teamApp({ on: false })
    const member = await team.call('POST', '/api/auth/on', { body: { email: 'mai@kumo.co', password: 'long-password-2' } })
    expect(member.status).toBe(401)
    expect(await member.json()).toEqual({ error: NO_MATCH })
    const admin = await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })
    expect(admin.status).toBe(200)
    expect(cookieOf(admin)).toStartWith('skd_session=')
    expect((await authFile(team)).firstAdmin).toBe('u-1')
  })

  test('turning on twice is refused', async () => {
    const team = await teamApp()
    const response = await team.call('POST', '/api/auth/on', { bearer: team.bearer, body: {} })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Team mode is already on.' })
  })

  test('team mode off signs everyone out', async () => {
    const team = await teamApp()
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    await team.signIn('mai@kumo.co', 'long-password-2')
    const response = await team.call('POST', '/api/auth/off', { bearer: team.bearer })
    expect(response.status).toBe(200)
    expect(team.team.sessions.count()).toBe(0)
    expect((await authFile(team)).on).toBe(false)
    expect((await team.call('POST', '/api/auth/off', { cookie: aiko })).status).toBe(409)
  })

  test('team mode off works with the plugin down', async () => {
    const team = await teamApp()
    team.fake.fail(true)
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
  })

  test('team mode off ends open streams', async () => {
    const team = await teamApp()
    const stream = await team.call('GET', '/api/attention/stream', { cookie: await team.signIn('aiko@kumo.co', 'long-password-1') })
    expect(stream.status).toBe(200)
    const done = readStreamUntilDone(stream)
    await Bun.sleep(20)
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    expect(await done).toBe(true)
  })

  test('team mode off sets a broken auth.json aside and keeps the owner', async () => {
    const team = await teamApp({ authJson: '{"on":true,"firstAdmin":"u-0123456789ab",' })
    expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
    expect((await readdir(team.dir)).some(name => name.startsWith('auth.json.bad-'))).toBe(true)
    expect(await authFile(team)).toMatchObject({ on: false, firstAdmin: 'u-0123456789ab' })
  })

  test('status reports the plugin and the counts', async () => {
    const team = await teamApp()
    await team.signIn('mai@kumo.co', 'long-password-2')
    expect(await (await team.call('GET', '/api/auth/status', { bearer: team.bearer })).json()).toEqual({ on: true, plugin: 'auth', pluginState: 'ok', users: 5, admins: 2, sessions: 1, firstAdmin: 'u-1', publicHost: null, publicGate: null })
  })

  test('status reports a turned-off plugin', async () => {
    const team = await teamApp()
    team.fake.disable()
    expect(await (await team.call('GET', '/api/auth/status', { bearer: team.bearer })).json()).toMatchObject({ pluginState: 'off', users: null, admins: null })
  })

  test('status reports a broken auth.json', async () => {
    const team = await teamApp({ authJson: '{ on: tru' })
    expect(await (await team.call('GET', '/api/auth/status', { bearer: team.bearer })).json()).toMatchObject({ on: true, pluginState: 'broken' })
  })

  test('both switches are audited', async () => {
    const team = await teamApp({ seed: [], on: false })
    await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })
    await team.call('POST', '/api/auth/off', { bearer: team.bearer })
    const actions = (await auditLines(team)).map(line => line.action).filter(action => action.startsWith('team-mode'))
    expect(actions).toEqual(['team-mode.on', 'team-mode.off'])
  })
})

describe('change password', () => {
  test('a wrong current password gets the generic error and counts against the rate limit', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    for (let attempt = 0; attempt < 5; attempt++) {
      const wrong = await team.call('POST', '/api/auth/password', { cookie, body: { current: 'wrong-password-1', next: 'a-much-longer-password' } })
      expect(wrong.status).toBe(401)
      expect(await wrong.json()).toEqual({ error: NO_MATCH })
    }
    expect((await login(team, 'mai@kumo.co', 'long-password-2')).status).toBe(429)
    expect(team.fake.users.get('u-2')!.password).toBe('long-password-2')
  })

  test('a success ends the other sessions and the same browser keeps working', async () => {
    const team = await teamApp()
    const here = await team.signIn('mai@kumo.co', 'long-password-2')
    const elsewhere = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('GET', '/api/jobs', { cookie: here })).status).toBe(200)
    expect((await team.call('GET', '/api/jobs', { cookie: elsewhere })).status).toBe(200)
    const changed = await team.call('POST', '/api/auth/password', { cookie: here, body: { current: 'long-password-2', next: 'a-much-longer-password' } })
    expect(changed.status).toBe(200)
    expect(await changed.json()).toEqual({ user: { id: 'u-2', name: 'Mai Tan', email: 'mai@kumo.co', role: 'biz' } })
    const renewed = cookieOf(changed)
    expect(renewed).toStartWith('skd_session=')
    expect((await team.call('GET', '/api/jobs', { cookie: renewed })).status).toBe(200)
    team.clock.now += 31_000
    expect((await team.call('GET', '/api/jobs', { cookie: renewed })).status).toBe(200)
    expect((await team.call('GET', '/api/jobs', { cookie: elsewhere })).status).toBe(401)
    expect((await team.call('GET', '/api/jobs', { cookie: here })).status).toBe(401)
    expect((await login(team, 'mai@kumo.co', 'a-much-longer-password')).status).toBe(200)
  })

  test('a request still in flight with the replaced cookie is refused without clearing the new one, for 60 seconds', async () => {
    const team = await teamApp()
    const here = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('POST', '/api/auth/password', { cookie: here, body: { current: 'long-password-2', next: 'a-much-longer-password' } })).status).toBe(200)
    const late = await team.call('GET', '/api/jobs', { cookie: here })
    expect(late.status).toBe(401)
    expect(late.headers.get('x-skd-auth')).toBe('signin')
    expect(late.headers.get('set-cookie')).toBeNull()
    team.clock.now += 60_000
    const later = await team.call('GET', '/api/jobs', { cookie: here })
    expect(later.status).toBe(401)
    expect(later.headers.get('set-cookie')).toStartWith('skd_session=;')
  })

  test('a request with the old cookie while the password is changing is refused without clearing the cookie', async () => {
    const team = await teamApp()
    const here = await team.signIn('mai@kumo.co', 'long-password-2')
    team.clock.now += 31_000
    let late: Promise<Response> | null = null
    team.fake.after('users.reset', () => team.fake.after('users.get', () => {
      late ??= team.call('GET', '/api/jobs', { cookie: here })
    }))
    expect((await team.call('POST', '/api/auth/password', { cookie: here, body: { current: 'long-password-2', next: 'a-much-longer-password' } })).status).toBe(200)
    const answer = await late!
    expect(answer.status).toBe(401)
    expect(answer.headers.get('set-cookie')).toBeNull()
  })

  test('an unknown session token always clears the cookie', async () => {
    const team = await teamApp()
    const unknown = await team.call('GET', '/api/jobs', { cookie: `skd_session=${'x'.repeat(43)}` })
    expect(unknown.status).toBe(401)
    expect(unknown.headers.get('set-cookie')).toStartWith('skd_session=;')
  })

  test('with a temporary password, a success makes tempPassword false', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    team.fake.users.get('u-2')!.tempPassword = true
    expect((await team.call('POST', '/api/auth/password', { cookie, body: { current: 'long-password-2', next: 'a-much-longer-password' } })).status).toBe(200)
    expect(team.fake.users.get('u-2')!.tempPassword).toBe(false)
  })

  test('a short new password is refused by the plugin and changes nothing', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    const response = await team.call('POST', '/api/auth/password', { cookie, body: { current: 'long-password-2', next: 'short' } })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'At least 10 characters.', field: 'password' })
    expect((await team.call('GET', '/api/jobs', { cookie })).status).toBe(200)
  })

  test('a reset the plugin may not have finished says so', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    failOnly(team.fake.deps, 'users.reset')
    const response = await team.call('POST', '/api/auth/password', { cookie, body: { current: 'long-password-2', next: 'a-much-longer-password' } })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: CHANGE_UNCONFIRMED })
  })

  test('the token cannot change a password', async () => {
    const team = await teamApp()
    const response = await team.call('POST', '/api/auth/password', { bearer: team.bearer, body: { current: 'long-password-1', next: 'a-much-longer-password' } })
    expect(response.status).toBe(403)
  })
})

describe('the page', () => {
  test('GET / shows the ended banner for an expired cookie', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    team.clock.now += SESSION_MS + 1
    expect(await (await team.call('GET', '/', { cookie })).text()).toContain('data-banner="ended"')
  })

  test('team on: GET / without a session serves the sign-in page', async () => {
    const team = await teamApp()
    const body = await (await team.call('GET', '/')).text()
    expect(body).toContain('id="sign-in"')
    expect(body).toContain('data-banner="none"')
    expect(body).not.toContain('id="sidebar"')
  })

  test('team on: GET / with a valid session serves the shell', async () => {
    const team = await teamApp()
    expect(await (await team.call('GET', '/', { cookie: await team.signIn('mai@kumo.co', 'long-password-2') })).text()).toContain('id="sidebar"')
  })

  test('team on: GET / while the plugin is down shows the unavailable banner', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    team.fake.disable()
    expect(await (await team.call('GET', '/', { cookie })).text()).toContain('data-banner="unavailable"')
  })

  test('the app cannot be framed', async () => {
    const team = await teamApp()
    const signInPage = await team.call('GET', '/')
    expect(signInPage.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
    const shell = await team.call('GET', '/', { cookie: await team.signIn('mai@kumo.co', 'long-password-2') })
    expect(shell.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
  })

  test('a foreign Origin gets no page', async () => {
    const team = await teamApp()
    expect((await team.call('GET', '/', { headers: { origin: 'http://evil.example' } })).status).toBe(403)
  })
})
