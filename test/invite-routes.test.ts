import { afterEach, describe, expect, test } from 'bun:test'

import { RESEND_URL } from '../server/mail'
import { writeSecrets } from '../server/secrets'
import { closeTeamApps, teamApp } from './support/team-app'

type Sent = { to: string[]; subject: string; text: string }

function resend(status = 200) {
  const sent: Sent[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== RESEND_URL) return new Response('unexpected', { status: 500 })
    sent.push(JSON.parse(String(init?.body)) as Sent)
    return status === 200 ? Response.json({ id: 'm-1' }) : Response.json({ message: 'The shikidan.com domain is not verified' }, { status })
  }) as typeof fetch
  return { sent, fetchImpl }
}

const configure = () => writeSecrets({ resendApiKey: 're_invite_key', mailFrom: 'Shikidan <noreply@shikidan.com>' })
const JUN = { name: 'Jun Mori', email: 'jun@kumo.co', role: 'po', password: 'plum-river-48' }

afterEach(() => closeTeamApps())

describe('inviting a person by email', () => {
  test('adding a person emails them a link to choose their own password, valid for 7 days', async () => {
    const { sent, fetchImpl } = resend()
    const team = await teamApp({ fetch: fetchImpl })
    await configure()
    const cookie = await team.signIn('aiko@kumo.co', 'long-password-1')
    const added = await team.call('POST', '/api/users', { cookie, body: JUN })
    expect(added.status).toBe(200)
    expect(await added.json()).toMatchObject({ user: { email: 'jun@kumo.co' }, invite: 'sent' })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.to).toEqual(['jun@kumo.co'])
    expect(sent[0]!.subject).toBe('You’re invited to Shikidan')
    expect(sent[0]!.text).toContain('Aiko Sato added you to Shikidan as PO.')
    expect(sent[0]!.text).toContain('7 days')
    expect(sent[0]!.text).not.toContain('plum-river-48')
    const token = /\/reset\?token=([A-Za-z0-9_-]+)/.exec(sent[0]!.text)![1]!
    team.clock.now += 3 * 24 * 60 * 60_000
    expect((await team.call('POST', '/api/auth/reset', { body: { token, password: 'jun-chose-this-one' } })).status).toBe(200)
    expect((await team.call('POST', '/api/auth/login', { body: { email: 'jun@kumo.co', password: 'jun-chose-this-one' } })).status).toBe(200)
  })

  test('without email set up, the person is added and the invite is off', async () => {
    const { sent, fetchImpl } = resend()
    const team = await teamApp({ fetch: fetchImpl })
    const added = await team.call('POST', '/api/users', { bearer: team.bearer, body: JUN })
    expect(await added.json()).toMatchObject({ user: { email: 'jun@kumo.co' }, invite: 'off' })
    expect(sent).toHaveLength(0)
  })

  test('when Resend refuses, the person is still added and the reason comes back', async () => {
    const team = await teamApp({ fetch: resend(403).fetchImpl })
    await configure()
    const added = await team.call('POST', '/api/users', { bearer: team.bearer, body: JUN })
    expect(added.status).toBe(200)
    expect(await added.json()).toMatchObject({ user: { email: 'jun@kumo.co' }, invite: 'failed', inviteError: 'Resend refused the mail (403): The shikidan.com domain is not verified.' })
    expect((await team.call('POST', '/api/auth/login', { body: { email: 'jun@kumo.co', password: 'plum-river-48' } })).status).toBe(200)
  })
})
