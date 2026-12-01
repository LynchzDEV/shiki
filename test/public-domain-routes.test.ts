import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'

import { useAccessKeys } from '../server/cloudflare-access'
import { CLOSE_TERMINAL_NOT_FOUND } from '../server/routes/terminals'
import { closeTeamApps, cookieOf, teamApp, type TeamApp } from './support/team-app'

const HOST = 'kbot.example.com'
const ORIGIN = `https://${HOST}`
const ISSUER = 'https://kumo.cloudflareaccess.com'
const AUDIENCE = 'aud-tag-1'
const CLOUDFLARED = { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https', 'cf-connecting-ip': '203.0.113.9' }
const SAME_ORIGIN = { origin: ORIGIN, 'sec-fetch-site': 'same-origin' }
const NAVIGATION = { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }

type Keys = Awaited<ReturnType<typeof generateKeyPair>>
type Listening = { port: number; stop(): void }

let keys: Keys
let stranger: Keys
let team: TeamApp
let server: Listening
const running: Listening[] = []

const accessToken = (email: string, signer: Keys = keys, audience = AUDIENCE): Promise<string> => new SignJWT({ email })
  .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
  .setIssuer(ISSUER)
  .setAudience(audience)
  .setIssuedAt()
  .setExpirationTime('10m')
  .sign(signer.privateKey)

function listen(target: TeamApp): Listening {
  const listening = target.app.listen({ hostname: '127.0.0.1', port: 0 })
  const port = listening.server?.port
  if (port === undefined) throw new Error('server did not start')
  const handle = { port, stop: () => { void listening.stop(true) } }
  running.push(handle)
  return handle
}

async function viaTunnel(path: string, init: { method?: string; email?: string | null; jwt?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Response> {
  const jwt = init.jwt ?? (init.email === null ? undefined : await accessToken(init.email ?? 'aiko@kumo.co'))
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      ...CLOUDFLARED,
      host: HOST,
      ...(jwt === undefined ? {} : { 'cf-access-jwt-assertion': jwt }),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

const signInViaTunnel = (email: string, password: string, accessEmail = email) =>
  viaTunnel('/api/auth/login', { method: 'POST', email: accessEmail, headers: SAME_ORIGIN, body: { email, password } })

beforeAll(async () => {
  keys = await generateKeyPair('RS256')
  stranger = await generateKeyPair('RS256')
  useAccessKeys(createLocalJWKSet({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256' }] }))
})

afterAll(() => useAccessKeys(null))

beforeEach(() => {
  Object.assign(process.env, { SKD_PUBLIC_HOST: HOST, SKD_ACCESS_TEAM: 'kumo.cloudflareaccess.com', SKD_ACCESS_AUD: AUDIENCE })
})

afterEach(async () => {
  for (const handle of running.splice(0)) handle.stop()
  await closeTeamApps()
  for (const name of ['SKD_PUBLIC_HOST', 'SKD_ACCESS_TEAM', 'SKD_ACCESS_AUD']) delete process.env[name]
})

describe('the public domain behind Cloudflare Access', () => {
  test('a person Access let in gets the sign-in page, signs in and reads the API', async () => {
    team = await teamApp()
    server = listen(team)
    const page = await viaTunnel('/', { headers: NAVIGATION })
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Sign in')

    const signedIn = await signInViaTunnel('aiko@kumo.co', 'long-password-1')
    expect(signedIn.status).toBe(200)
    expect(signedIn.headers.get('set-cookie')).toContain('__Host-skd_session=')
    expect(signedIn.headers.get('set-cookie')).toContain('Secure')

    const me = await viaTunnel('/api/auth/me', { headers: { ...SAME_ORIGIN, cookie: cookieOf(signedIn) } })
    expect(me.status).toBe(200)
    expect((await me.json()).user.email).toBe('aiko@kumo.co')
  })

  test('auth status and the Settings note name the public address', async () => {
    team = await teamApp()
    server = listen(team)
    const status = await team.call('GET', '/api/auth/status', { bearer: team.bearer })
    expect((await status.json()).publicHost).toBe(HOST)
    const cookie = cookieOf(await signInViaTunnel('aiko@kumo.co', 'long-password-1'))
    const page = await viaTunnel('/', { headers: { ...NAVIGATION, cookie } })
    expect(await page.text()).toContain(`This app answers on this machine and at ${HOST} to people Cloudflare Access lets in.`)
  })

  test('refuses a request with no Access token, a token from another key, or for another application', async () => {
    team = await teamApp()
    server = listen(team)
    for (const init of [{ email: null }, { jwt: await accessToken('aiko@kumo.co', stranger) }, { jwt: await accessToken('aiko@kumo.co', keys, 'other-aud') }, { jwt: 'garbage' }]) {
      const page = await viaTunnel('/', { ...init, headers: NAVIGATION })
      expect(page.status).toBe(403)
      const login = await viaTunnel('/api/auth/login', { ...init, method: 'POST', headers: SAME_ORIGIN, body: { email: 'aiko@kumo.co', password: 'long-password-1' } })
      expect(login.status).toBe(403)
    }
  })

  test('refuses everything on the domain while team mode is off', async () => {
    team = await teamApp({ on: false })
    server = listen(team)
    const page = await viaTunnel('/', { headers: NAVIGATION })
    expect(page.status).toBe(403)
    expect(await page.json()).toEqual({ error: 'Turn team mode on before using this address.' })
    expect((await viaTunnel('/api/roles', { headers: SAME_ORIGIN })).status).toBe(403)
  })

  test('a session stays with the Access identity that signed in', async () => {
    team = await teamApp()
    server = listen(team)
    const cookie = cookieOf(await signInViaTunnel('aiko@kumo.co', 'long-password-1'))
    const otherIdentity = await viaTunnel('/api/auth/me', { email: 'mai@kumo.co', headers: { ...SAME_ORIGIN, cookie } })
    expect(otherIdentity.status).toBe(401)
  })

  test('a forged Tailscale login does not replace the Access identity', async () => {
    team = await teamApp()
    server = listen(team)
    const cookie = cookieOf(await signInViaTunnel('aiko@kumo.co', 'long-password-1'))
    const forged = await viaTunnel('/api/auth/me', { headers: { ...SAME_ORIGIN, cookie, 'tailscale-user-login': 'aiko@kumo.co' } })
    expect(forged.status).toBe(200)
    const swapped = await viaTunnel('/api/auth/me', { email: 'mai@kumo.co', headers: { ...SAME_ORIGIN, cookie, 'tailscale-user-login': 'aiko@kumo.co' } })
    expect(swapped.status).toBe(401)
  })

  test('the CLI token is refused through the domain', async () => {
    team = await teamApp()
    server = listen(team)
    const response = await viaTunnel('/api/roles', { headers: { authorization: `Bearer ${team.bearer}` } })
    expect(response.status).toBe(403)
  })

  test('a foreign Origin is refused even with a valid Access token', async () => {
    team = await teamApp()
    server = listen(team)
    const response = await viaTunnel('/api/auth/login', { method: 'POST', headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, body: { email: 'aiko@kumo.co', password: 'long-password-1' } })
    expect(response.status).toBe(403)
  })

  test('another host name through the tunnel is refused', async () => {
    team = await teamApp()
    server = listen(team)
    const response = await viaTunnel('/', { headers: { ...NAVIGATION, host: 'other.example.com' } })
    expect(response.status).toBe(403)
  })

  test('localhost on the machine itself keeps working with the domain set', async () => {
    team = await teamApp()
    expect((await team.call('POST', '/api/auth/login', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
  })
})

describe('the terminal socket through the domain', () => {
  function openSocket(headers: Record<string, string>): { opened: Promise<void>; closed: Promise<number> } {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/terminal/missing`, { headers } as unknown as string[])
    let resolveClosed: (code: number) => void = () => {}
    const closed = new Promise<number>(resolve => { resolveClosed = resolve })
    const opened = new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('socket errored before open')))
    })
    socket.addEventListener('close', event => resolveClosed(event.code))
    return { opened, closed }
  }

  test('opens for a signed-in admin Access let in, and not without the Access token', async () => {
    team = await teamApp()
    server = listen(team)
    const cookie = cookieOf(await signInViaTunnel('aiko@kumo.co', 'long-password-1'))
    const base = { ...CLOUDFLARED, host: HOST, origin: ORIGIN, cookie }

    const allowed = openSocket({ ...base, 'cf-access-jwt-assertion': await accessToken('aiko@kumo.co') })
    await allowed.opened
    expect(await allowed.closed).toBe(CLOSE_TERMINAL_NOT_FOUND)

    const refused = openSocket(base)
    await expect(refused.opened).rejects.toBeDefined()
  })
})
