import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'

import { useAccessKeys } from '../server/cloudflare-access'
import { recordRemovedUser } from '../server/removed-users'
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
  test('the Cloudflare address does not open the sign-in page or its files without an Access token', async () => {
    team = await teamApp()
    server = listen(team)
    expect((await viaTunnel('/sign-in', { email: null, headers: NAVIGATION })).status).toBe(403)
    expect((await viaTunnel('/quiet.css', { email: null })).status).toBe(403)
  })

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

describe('the public domain behind the Google sign-in gate', () => {
  const CLIENT = '1234-abc.apps.googleusercontent.com'
  const CADDY = { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https', 'x-forwarded-host': HOST }
  const googleToken = (email: string, claims: Record<string, unknown> = {}, signer: Keys = keys): Promise<string> =>
    new SignJWT({ email, hd: 'kumo.co', email_verified: true, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer('https://accounts.google.com')
      .setAudience(CLIENT)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(signer.privateKey)

  const viaGate = (path: string, token: string | null, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Response> =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...CADDY,
        host: HOST,
        ...(token === null ? {} : { 'x-google-id-token': token }),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })

  const signIn = async (token?: string) =>
    viaGate('/api/auth/login', token ?? await googleToken('aiko@kumo.co'), { method: 'POST', headers: SAME_ORIGIN, body: { email: 'aiko@kumo.co', password: 'long-password-1' } })

  beforeEach(() => {
    for (const name of ['SKD_ACCESS_TEAM', 'SKD_ACCESS_AUD']) delete process.env[name]
    Object.assign(process.env, { SKD_PUBLIC_HOST: HOST, SKD_GOOGLE_CLIENT_ID: CLIENT, SKD_GOOGLE_DOMAIN: 'kumo.co' })
  })

  afterEach(() => {
    for (const name of ['SKD_GOOGLE_CLIENT_ID', 'SKD_GOOGLE_DOMAIN']) delete process.env[name]
  })

  const visit = async (email: string, init: { path?: string; cookie?: string } = {}) =>
    viaGate(init.path ?? '/', await googleToken(email), { headers: { ...NAVIGATION, ...(init.cookie === undefined ? {} : { cookie: init.cookie }) } })
  const meWith = async (email: string, cookie: string) =>
    (await viaGate('/api/auth/me', await googleToken(email), { headers: { ...SAME_ORIGIN, cookie } })).json()

  test('a person Google let in lands in the app, signed in, with no password page', async () => {
    team = await teamApp()
    server = listen(team)
    const page = await visit('aiko@kumo.co')
    expect(page.status).toBe(200)
    expect(await page.text()).not.toContain('class="si"')
    const me = await meWith('aiko@kumo.co', cookieOf(page))
    expect(me.user.email).toBe('aiko@kumo.co')
    expect(me.role).toBe('admin')
  })

  test('a signed-in visit keeps its session and the address it asked for', async () => {
    team = await teamApp()
    server = listen(team)
    const cookie = cookieOf(await visit('aiko@kumo.co'))
    const again = await visit('aiko@kumo.co', { path: '/?chat=abc&pane=1', cookie })
    expect(again.status).toBe(200)
    expect(again.headers.get('set-cookie')).toBeNull()
  })

  test('someone new from the Workspace gets a Biz account named from their email', async () => {
    team = await teamApp()
    server = listen(team)
    const page = await visit('Nok.Saetang@kumo.co')
    expect(page.status).toBe(200)
    const me = await meWith('nok.saetang@kumo.co', cookieOf(page))
    expect(me.user).toMatchObject({ email: 'nok.saetang@kumo.co', name: 'Nok Saetang' })
    expect(me.role).toBe('biz')
    expect([...team.fake.users.values()].filter(user => user.email === 'nok.saetang@kumo.co')).toHaveLength(1)
  })

  test('an existing person keeps the role an admin gave them', async () => {
    team = await teamApp()
    server = listen(team)
    expect((await meWith('ravi@kumo.co', cookieOf(await visit('ravi@kumo.co')))).role).toBe('dev')
  })

  test('two first visits at once make one account', async () => {
    team = await teamApp()
    server = listen(team)
    const pages = await Promise.all([visit('pim@kumo.co'), visit('pim@kumo.co')])
    expect(pages.map(page => page.status)).toEqual([200, 200])
    expect([...team.fake.users.values()].filter(user => user.email === 'pim@kumo.co')).toHaveLength(1)
  })

  test('a removed person is turned away and not made again, until an admin adds them back', async () => {
    team = await teamApp()
    server = listen(team)
    await recordRemovedUser('u-gone', { name: 'Old Hand', email: 'Old.Hand@kumo.co', role: 'dev', removedAt: new Date(0).toISOString() }, team.dir)
    const refused = await visit('old.hand@kumo.co')
    expect(refused.headers.get('set-cookie')).toBeNull()
    const refusedPage = await refused.text()
    expect(refusedPage).toContain('data-banner="removed"')
    expect(refusedPage).toContain('Sign in with Google')
    expect(refusedPage).not.toContain('type="password"')
    expect([...team.fake.users.values()].some(user => user.email === 'old.hand@kumo.co')).toBe(false)

    const added = await team.call('POST', '/api/users', { bearer: team.bearer, body: { name: 'Old Hand', email: 'old.hand@kumo.co', role: 'po', password: 'plum-river-48' } })
    expect(added.status).toBeLessThan(300)
    const back = await visit('old.hand@kumo.co')
    expect((await meWith('old.hand@kumo.co', cookieOf(back))).role).toBe('po')
  })

  test('a person whose removal is still going through is turned away', async () => {
    team = await teamApp()
    server = listen(team)
    await recordRemovedUser('u-2', { name: 'Mai Tan', email: 'mai@kumo.co', role: 'biz', removedAt: new Date(0).toISOString(), unconfirmed: true }, team.dir)
    const page = await visit('mai@kumo.co')
    expect(page.headers.get('set-cookie')).toBeNull()
    expect(await page.text()).toContain('data-banner="removed"')
  })

  test('another person\'s session in the browser gives way to the Google identity', async () => {
    team = await teamApp()
    server = listen(team)
    const aikoCookie = cookieOf(await visit('aiko@kumo.co'))
    const page = await visit('mai@kumo.co', { cookie: aikoCookie })
    expect(page.status).toBe(200)
    expect((await meWith('mai@kumo.co', cookieOf(page))).user.email).toBe('mai@kumo.co')
  })

  test('password sign-in is refused on the Google address', async () => {
    team = await teamApp()
    server = listen(team)
    expect((await signIn()).status).toBe(403)
  })

  test('signing out sends the browser to sign out of the Google gate too', async () => {
    team = await teamApp()
    server = listen(team)
    const cookie = cookieOf(await visit('aiko@kumo.co'))
    const out = await viaGate('/api/auth/logout', await googleToken('aiko@kumo.co'), { method: 'POST', headers: { ...SAME_ORIGIN, cookie } })
    expect(out.status).toBe(200)
    expect((await out.json()).next).toBe('/oauth2/sign_out')
  })

  test('shows the unavailable sign-in page when the sign-in plugin is down', async () => {
    team = await teamApp()
    server = listen(team)
    team.fake.fail(true)
    const page = await visit('aiko@kumo.co')
    expect(page.headers.get('set-cookie')).toBeNull()
    const text = await page.text()
    expect(text).toContain('data-banner="unavailable"')
    expect(text).toContain('Sign in with Google')
    expect(text).not.toContain('type="password"')
  })

  test('a signed-out visitor gets Shikidan’s own sign-in page with one Google button', async () => {
    team = await teamApp()
    server = listen(team)
    const page = await viaGate('/sign-in', null, { headers: NAVIGATION })
    expect(page.status).toBe(401)
    expect(page.headers.get('x-skd-auth')).toBe('signin')
    const text = await page.text()
    expect(text).toContain('Sign in with Google')
    expect(text).toContain('Use your kumo.co account.')
    expect(text).not.toContain('type="password"')
    const fromSlack = await viaGate('/sign-in', null, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } })
    expect(fromSlack.status).toBe(401)
    expect(await fromSlack.text()).toContain('Sign in with Google')
  })

  test('the sign-in page’s own files load without a Google token, and nothing else does', async () => {
    team = await teamApp()
    server = listen(team)
    for (const path of ['/quiet.css', '/vendor/neumo-ui.css', '/fonts/JetBrainsMono-Regular.woff2', '/logo-wide.png', '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/js/sign-in.js']) {
      expect((await viaGate(path, null)).status, path).toBe(200)
    }
    for (const path of ['/', '/?chat=c1', '/api/auth/me', '/api/auth/status', '/api/bots', '/js/shell.js', '/sw.js', '/logo-s.png', '/plugins.css', '/sign-in/x', '/SIGN-IN', '/quiet.css/', '/js/%73ign-in.js', '/ws/terminal/t1']) {
      expect((await viaGate(path, null, { headers: SAME_ORIGIN })).status, path).toBe(403)
    }
    expect((await viaGate('/sign-in', null, { method: 'POST', headers: SAME_ORIGIN, body: {} })).status).toBe(403)
  })

  test('the sign-in files stay closed while team mode is off', async () => {
    team = await teamApp({ on: false })
    server = listen(team)
    expect((await viaGate('/sign-in', null, { headers: NAVIGATION })).status).toBe(403)
    expect((await viaGate('/quiet.css', null)).status).toBe(403)
  })

  test('/sign-in on the machine itself goes to the app', async () => {
    team = await teamApp()
    server = listen(team)
    const local = await fetch(`http://127.0.0.1:${server.port}/sign-in`, { redirect: 'manual' })
    expect(local.status).toBe(302)
    expect(local.headers.get('location')).toBe('/')
  })

  test('auth status and the Settings note name the Google gate', async () => {
    team = await teamApp()
    server = listen(team)
    const status = await (await team.call('GET', '/api/auth/status', { bearer: team.bearer })).json()
    expect(status.publicHost).toBe(HOST)
    expect(status.publicGate).toBe('Google sign-in')
    const page = await visit('aiko@kumo.co')
    expect(await page.text()).toContain(`This app answers on this machine and at ${HOST} to people who sign in with a kumo.co Google account.`)
  })

  test('refuses no token, a forged or foreign-domain token, and a Cloudflare token in the Google header', async () => {
    team = await teamApp()
    server = listen(team)
    const refused = [
      null,
      'garbage',
      await googleToken('aiko@kumo.co', {}, stranger),
      await googleToken('aiko@gmail.com', { hd: undefined }),
      await googleToken('aiko@kumo.co', { email_verified: false }),
      await accessToken('aiko@kumo.co'),
    ]
    for (const token of refused) {
      expect((await viaGate('/', token, { headers: NAVIGATION })).status).toBe(403)
      expect((await viaGate('/api/auth/me', token, { headers: SAME_ORIGIN })).status).toBe(403)
    }
  })

  test('a Cloudflare Access token in its own header does not pass the Google gate', async () => {
    team = await teamApp()
    server = listen(team)
    const response = await viaGate('/', null, { headers: { ...NAVIGATION, 'cf-access-jwt-assertion': await accessToken('aiko@kumo.co') } })
    expect(response.status).toBe(403)
  })

  test('takes the token with the Bearer prefix that Caddy copies from oauth2-proxy', async () => {
    team = await teamApp()
    server = listen(team)
    const page = await viaGate('/', `Bearer ${await googleToken('aiko@kumo.co')}`, { headers: NAVIGATION })
    expect(page.status).toBe(200)
    expect(cookieOf(page)).not.toBe('')
  })

  test('a session stays with the Google identity that signed in', async () => {
    team = await teamApp()
    server = listen(team)
    const cookie = cookieOf(await visit('aiko@kumo.co'))
    const other = await viaGate('/api/auth/me', await googleToken('mai@kumo.co'), { headers: { ...SAME_ORIGIN, cookie } })
    expect(other.status).toBe(401)
  })

  test('the CLI token is refused through the domain', async () => {
    team = await teamApp()
    server = listen(team)
    const response = await viaGate('/api/roles', await googleToken('aiko@kumo.co'), { headers: { authorization: `Bearer ${team.bearer}` } })
    expect(response.status).toBe(403)
  })
})
