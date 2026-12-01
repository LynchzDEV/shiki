import { afterEach, describe, expect, test } from 'bun:test'

import { RESEND_URL } from '../server/mail'
import { writeSecrets } from '../server/secrets'
import { closeTeamApps, cookieOf, teamApp, type TeamApp } from './support/team-app'

type Sent = { to: string[]; subject: string; text: string }

function resend() {
  const sent: Sent[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== RESEND_URL) return new Response('unexpected', { status: 500 })
    sent.push(JSON.parse(String(init?.body)) as Sent)
    return Response.json({ id: `m-${sent.length}` })
  }) as typeof fetch
  return { sent, fetchImpl }
}

const configure = () => writeSecrets({ resendApiKey: 're_reset_key', mailFrom: 'Shikidan <noreply@shikidan.com>' })
const settle = () => new Promise(resolve => setTimeout(resolve, 20))
const tokenIn = (mail: Sent): string => /\/reset\?token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!

async function setup(): Promise<{ team: TeamApp; sent: Sent[] }> {
  const { sent, fetchImpl } = resend()
  const team = await teamApp({ fetch: fetchImpl })
  await configure()
  return { team, sent }
}

const forgot = (team: TeamApp, email: string) => team.call('POST', '/api/auth/forgot', { body: { email } })
const reset = (team: TeamApp, token: string, password: string) => team.call('POST', '/api/auth/reset', { body: { token, password } })

async function linkFor(team: TeamApp, sent: Sent[], email: string): Promise<string> {
  expect((await forgot(team, email)).status).toBe(200)
  await settle()
  return tokenIn(sent.at(-1)!)
}

afterEach(() => closeTeamApps())

describe('POST /api/auth/forgot', () => {
  test('emails a one-time link to a person who has an account', async () => {
    const { team, sent } = await setup()
    const response = await forgot(team, 'Mai@Kumo.co')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    await settle()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.to).toEqual(['mai@kumo.co'])
    expect(sent[0]!.subject).toBe('Reset your Shikidan password')
    expect(sent[0]!.text).toContain('http://127.0.0.1:1/reset?token=')
    expect(sent[0]!.text).toContain('30 minutes')
  })

  test('answers the same for an unknown email and sends nothing', async () => {
    const { team, sent } = await setup()
    const response = await forgot(team, 'nobody@kumo.co')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    await settle()
    expect(sent).toHaveLength(0)
  })

  test('sends at most one link per address a minute, with the same answer', async () => {
    const { team, sent } = await setup()
    expect((await forgot(team, 'mai@kumo.co')).status).toBe(200)
    expect((await forgot(team, 'mai@kumo.co')).status).toBe(200)
    await settle()
    expect(sent).toHaveLength(1)
    team.clock.now += 61_000
    expect((await forgot(team, 'mai@kumo.co')).status).toBe(200)
    await settle()
    expect(sent).toHaveLength(2)
  })

  test('says email is not set up here, and needs an email', async () => {
    const team = await teamApp({ fetch: resend().fetchImpl })
    const off = await forgot(team, 'mai@kumo.co')
    expect(off.status).toBe(409)
    expect(await off.json()).toEqual({ error: 'Email isn’t set up here. Ask your admin to reset your password.' })
    await configure()
    expect((await team.call('POST', '/api/auth/forgot', { body: {} })).status).toBe(400)
  })

  test('is refused while team mode is off and from a foreign Origin', async () => {
    const { fetchImpl } = resend()
    const off = await teamApp({ on: false, fetch: fetchImpl })
    await configure()
    expect((await forgot(off, 'mai@kumo.co')).status).toBe(409)
    await closeTeamApps()
    const { team } = await setup()
    const foreign = await team.call('POST', '/api/auth/forgot', { body: { email: 'mai@kumo.co' }, headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })
    expect(foreign.status).toBe(403)
  })
})

describe('POST /api/auth/reset', () => {
  test('sets the new password, signs the person out everywhere, and the link works once', async () => {
    const { team, sent } = await setup()
    const before = await team.signIn('mai@kumo.co', 'long-password-2')
    const token = await linkFor(team, sent, 'mai@kumo.co')
    const done = await reset(team, token, 'a-brand-new-password')
    expect(done.status).toBe(200)
    expect(await done.json()).toEqual({ ok: true, email: 'mai@kumo.co' })
    expect((await team.call('GET', '/api/auth/me', { cookie: before })).status).toBe(401)
    expect((await team.call('POST', '/api/auth/login', { body: { email: 'mai@kumo.co', password: 'long-password-2' } })).status).toBe(401)
    const after = await team.call('POST', '/api/auth/login', { body: { email: 'mai@kumo.co', password: 'a-brand-new-password' } })
    expect(after.status).toBe(200)
    expect(cookieOf(after)).not.toBe('')
    expect([...team.fake.users.values()].find(user => user.email === 'mai@kumo.co')?.tempPassword).toBe(false)
    const again = await reset(team, token, 'another-new-password')
    expect(again.status).toBe(400)
    expect(await again.json()).toEqual({ error: 'This link has expired or was already used. Ask for a new one on the sign-in page.' })
  })

  test('a link expires after 30 minutes', async () => {
    const { team, sent } = await setup()
    const token = await linkFor(team, sent, 'mai@kumo.co')
    team.clock.now += 31 * 60_000
    expect((await reset(team, token, 'a-brand-new-password')).status).toBe(400)
  })

  test('a newer link replaces an older one', async () => {
    const { team, sent } = await setup()
    const first = await linkFor(team, sent, 'mai@kumo.co')
    team.clock.now += 61_000
    const second = await linkFor(team, sent, 'mai@kumo.co')
    expect((await reset(team, first, 'a-brand-new-password')).status).toBe(400)
    expect((await reset(team, second, 'a-brand-new-password')).status).toBe(200)
  })

  test('a link stops working once the password changed another way', async () => {
    const { team, sent } = await setup()
    const token = await linkFor(team, sent, 'mai@kumo.co')
    expect((await team.call('POST', '/api/users/u-2/reset', { bearer: team.bearer, body: {} })).status).toBe(200)
    expect((await reset(team, token, 'a-brand-new-password')).status).toBe(400)
  })

  test('a short password is refused and the link still works afterwards', async () => {
    const { team, sent } = await setup()
    const token = await linkFor(team, sent, 'mai@kumo.co')
    const short = await reset(team, token, 'short')
    expect(short.status).toBe(400)
    expect(await short.json()).toEqual({ error: 'At least 10 characters.', field: 'password' })
    expect((await reset(team, token, 'a-brand-new-password')).status).toBe(200)
  })

  test('when the sign-in plugin loses the answer, the person is still signed out everywhere', async () => {
    const { team, sent } = await setup()
    const before = await team.signIn('mai@kumo.co', 'long-password-2')
    const token = await linkFor(team, sent, 'mai@kumo.co')
    team.fake.loseAnswers(['users.reset'])
    const lost = await reset(team, token, 'a-brand-new-password')
    expect(lost.status).toBe(503)
    expect((await team.call('GET', '/api/auth/me', { cookie: before })).status).toBe(401)
  })

  test('a made-up token is refused', async () => {
    const { team } = await setup()
    expect((await reset(team, 'x'.repeat(43), 'a-brand-new-password')).status).toBe(400)
    expect((await team.call('POST', '/api/auth/reset', { body: { password: 'a-brand-new-password' } })).status).toBe(400)
  })
})

describe('GET /reset', () => {
  test('serves the choose-a-password page without leaking the address it came from', async () => {
    const { team } = await setup()
    const page = await team.call('GET', '/reset')
    expect(page.status).toBe(200)
    expect(page.headers.get('referrer-policy')).toBe('no-referrer')
    expect(page.headers.get('cache-control')).toBe('no-store')
    const html = await page.text()
    expect(html).toContain('<script src="/js/reset-password.js" type="module" defer></script>')
    expect(html).toContain('Choose a password')
  })

  test('sends people to the app while team mode is off', async () => {
    const team = await teamApp({ on: false })
    const page = await team.call('GET', '/reset')
    expect(page.status).toBe(302)
    expect(page.headers.get('location')).toBe('/')
  })
})
