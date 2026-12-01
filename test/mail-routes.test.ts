import { afterEach, describe, expect, test } from 'bun:test'

import { RESEND_URL } from '../server/mail'
import { writeSecrets } from '../server/secrets'
import { turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp } from './support/team-app'

type Sent = { to: string[]; subject: string; text: string }

function resend(status = 200) {
  const sent: Sent[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== RESEND_URL) return new Response('unexpected', { status: 500 })
    sent.push(JSON.parse(String(init?.body)) as Sent)
    return status === 200 ? Response.json({ id: 'm-1' }) : Response.json({ message: 'Invalid API key' }, { status })
  }) as typeof fetch
  return { sent, fetchImpl }
}

const configure = () => writeSecrets({ resendApiKey: 're_route_key', mailFrom: 'Shikidan <noreply@shikidan.com>' })

afterEach(() => closeTeamApps())

describe('GET /api/mail', () => {
  test('shows whether email is set up, the From address, and where links point', async () => {
    const team = await teamApp({ fetch: resend().fetchImpl })
    const cookie = await team.signIn('aiko@kumo.co', 'long-password-1')
    const off = await (await team.call('GET', '/api/mail', { cookie })).json()
    expect(off).toEqual({ configured: false, from: null, keyConfigured: false, links: 'http://127.0.0.1:1/' })
    await configure()
    const on = await (await team.call('GET', '/api/mail', { cookie })).json()
    expect(on).toEqual({ configured: true, from: 'Shikidan <noreply@shikidan.com>', keyConfigured: true, links: 'http://127.0.0.1:1/' })
  })
})

describe('POST /api/mail/test', () => {
  test('sends a test mail to the signed-in admin by default, or to the address given', async () => {
    const { sent, fetchImpl } = resend()
    const team = await teamApp({ fetch: fetchImpl })
    await configure()
    const cookie = await team.signIn('aiko@kumo.co', 'long-password-1')
    const own = await team.call('POST', '/api/mail/test', { cookie, body: {} })
    expect(own.status).toBe(200)
    expect(await own.json()).toEqual({ ok: true, to: 'aiko@kumo.co' })
    const other = await team.call('POST', '/api/mail/test', { cookie, body: { to: 'ops@kumo.co' } })
    expect(await other.json()).toEqual({ ok: true, to: 'ops@kumo.co' })
    expect(sent.map(mail => mail.to)).toEqual([['aiko@kumo.co'], ['ops@kumo.co']])
    expect(sent[0]!.subject).toBe('Shikidan test email')
  })

  test('the CLI token must name an address, and a bad address is refused', async () => {
    const team = await teamApp({ fetch: resend().fetchImpl })
    await configure()
    const missing = await team.call('POST', '/api/mail/test', { bearer: team.bearer, body: {} })
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({ error: 'Name an address to send the test to: shiki mail test --to you@example.com' })
    expect((await team.call('POST', '/api/mail/test', { bearer: team.bearer, body: { to: 'not an address' } })).status).toBe(400)
  })

  test('says email is off before it is set up, and passes on a Resend refusal', async () => {
    const team = await teamApp({ fetch: resend(401).fetchImpl })
    const off = await team.call('POST', '/api/mail/test', { bearer: team.bearer, body: { to: 'ops@kumo.co' } })
    expect(off.status).toBe(409)
    expect((await off.json()).error).toContain('Email isn’t set up.')
    await configure()
    const refused = await team.call('POST', '/api/mail/test', { bearer: team.bearer, body: { to: 'ops@kumo.co' } })
    expect(refused.status).toBe(502)
    expect(await refused.json()).toEqual({ error: 'Resend refused the mail (401): Invalid API key.' })
  })
})

describe('who may use the mail settings', () => {
  test('members are refused', async () => {
    const team = await teamApp({ fetch: resend().fetchImpl })
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('GET', '/api/mail', { cookie })).status).toBe(403)
    expect((await team.call('POST', '/api/mail/test', { cookie, body: { to: 'x@kumo.co' } })).status).toBe(403)
  })

  test('a bot turn is refused, so no bot can send mail or read the settings', async () => {
    const { sent, fetchImpl } = resend()
    const team = await teamApp({ fetch: fetchImpl })
    await configure()
    const started = await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })
    const bot = { bearer: turnToken((await started.json() as { id: string }).id, team.bearer) }
    const read = await team.call('GET', '/api/mail', bot)
    expect(read.status).toBe(403)
    expect(await read.json()).toEqual({ error: "Bots can't read or change the cockpit's secrets." })
    const send = await team.call('POST', '/api/mail/test', { ...bot, body: { to: 'x@kumo.co' } })
    expect(send.status).toBe(403)
    expect(sent).toHaveLength(0)
  })
})
