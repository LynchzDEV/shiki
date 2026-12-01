import { Elysia } from 'elysia'

import { auditAuth, type AuthEvent } from '../audit-log'
import type { PublicUser } from '../auth-plugin'
import { closeUser } from '../live-connections'
import { localRequestAllowed, peerAddress } from '../local-access'
import { appLink, type Mailer } from '../mail'
import { readRemovedUsers } from '../removed-users'
import type { ResetLinks } from '../reset-links'
import type { Team } from '../team'
import { loginOf } from '../sessions'
import { ResetPasswordPage } from '../views/reset-password'
import { LOCAL_ONLY } from '../gate'
import { TEAM_MODE_OFF, writeFailure } from './auth'

export const MAIL_OFF_HERE = 'Email isn’t set up here. Ask your admin to reset your password.'
export const ENTER_EMAIL = 'Enter your email.'
export const LINK_EXPIRED = 'This link has expired or was already used. Ask for a new one on the sign-in page.'
export const WEAK_PASSWORD = 'At least 10 characters.'
export const RESET_SUBJECT = 'Reset your Shikidan password'
const MIN_PASSWORD = 10
const MAX_PASSWORD = 200
const MAX_TOKEN = 100
const ONE_PER_ADDRESS_MS = 60_000
const PER_MINUTE = 20

type Set = { status?: number | string; headers: Record<string, string | number> }
type Body = Record<string, unknown>

const bodyOf = (body: unknown): Body => (typeof body === 'object' && body !== null ? body as Body : {})
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const audit = (event: AuthEvent) => auditAuth(event).catch(error => console.error('Auth audit failed', error))

function answer(set: Set, status: number, error: string, extra: Record<string, unknown> = {}) {
  set.status = status
  return { error, ...extra }
}

export const resetMail = (user: Pick<PublicUser, 'name' | 'email'>, token: string) => ({
  to: user.email,
  subject: RESET_SUBJECT,
  text: `Hi ${user.name},\n\nSomeone asked to reset the password for ${user.email} on Shikidan. Choose a new one here:\n\n${appLink(`/reset?token=${token}`)}\n\nThe link works once, for 30 minutes. If you didn’t ask, ignore this email; your password stays the same.`,
})

export function passwordResetRoutes(team: Team, mailer: Mailer, links: ResetLinks): Elysia {
  const lastAsked = new Map<string, number>()
  let window: number[] = []

  const refused = (request: Request, server: Parameters<typeof peerAddress>[0]): boolean =>
    !localRequestAllowed(request, peerAddress(server, request)) || request.headers.get('origin') === 'null'

  function throttled(email: string): 'busy' | 'repeat' | null {
    const now = team.clock()
    window = window.filter(at => now - at < 60_000)
    for (const [address, at] of lastAsked) if (now - at >= ONE_PER_ADDRESS_MS) lastAsked.delete(address)
    if (window.length >= PER_MINUTE) return 'busy'
    const last = lastAsked.get(email)
    if (last !== undefined && now - last < ONE_PER_ADDRESS_MS) return 'repeat'
    window.push(now)
    lastAsked.set(email, now)
    return null
  }

  async function sendLink(email: string, login: string | null): Promise<void> {
    const [users, removed] = await Promise.all([team.plugin().list(), readRemovedUsers(team.dir)])
    const user = users.find(person => person.email === email && removed[person.id]?.unconfirmed !== true)
    if (user === undefined) {
      await audit({ actor: login ?? 'local', action: 'password.forgot', target: email, result: 'refused', detail: { why: 'no-account' } })
      return
    }
    const token = await links.issue(user.id, user.epoch, 'reset')
    await mailer.send(resetMail(user, token))
    await audit({ actor: login ?? 'local', action: 'password.forgot', target: email, result: 'ok' })
  }

  async function complete(set: Set, payload: Body): Promise<unknown> {
    const token = text(payload.token)
    const password = text(payload.password)
    if (token === null || token.length > MAX_TOKEN) return answer(set, 400, LINK_EXPIRED)
    if (password === null || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) return answer(set, 400, WEAK_PASSWORD, { field: 'password' })
    const link = await links.consume(token)
    const user = link === null ? null : await team.plugin().get(link.userId).catch(() => null)
    if (link === null || user === null || user.epoch !== link.epoch) {
      await audit({ actor: link?.userId ?? 'local', action: 'password.reset-link', result: 'refused', detail: { why: link === null ? 'unknown-or-expired' : 'stale' } })
      return answer(set, 400, LINK_EXPIRED)
    }
    const changed = await team.plugin().reset(user.id, password).then(() => null, (error: unknown) => error)
    team.users.drop(user.id)
    closeUser(user.id)
    const count = await team.sessions.revokeUser(user.id)
    if (changed !== null) {
      await audit({ actor: user.id, action: 'password.reset-link', target: user.email, result: 'refused', error: String(changed), detail: { sessionsRevoked: count } })
      return writeFailure(set, changed)
    }
    await team.plugin().verify(user.email, password).catch(() => null)
    await audit({ actor: user.id, action: 'password.reset-link', target: user.email, result: 'ok', detail: { kind: link.kind, sessionsRevoked: count } })
    return { ok: true, email: user.email }
  }

  return new Elysia()
    .get('/reset', ({ request, server, set }) => {
      if (!localRequestAllowed(request, peerAddress(server, request))) { set.status = 403; return LOCAL_ONLY }
      if (!team.mode().on) { set.status = 302; set.headers['location'] = '/'; return '' }
      return new Response(ResetPasswordPage(), { headers: { 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' } })
    })
    .post('/api/auth/forgot', async ({ body, request, server, set }) => {
      if (refused(request, server)) return answer(set, 403, LOCAL_ONLY)
      if (!team.mode().on) return answer(set, 409, TEAM_MODE_OFF)
      const email = text(bodyOf(body).email)?.trim().toLowerCase() ?? null
      if (email === null || email.length > 254) return answer(set, 400, ENTER_EMAIL)
      if (!(await mailer.ready())) return answer(set, 409, MAIL_OFF_HERE)
      const limit = throttled(email)
      if (limit === 'busy') { set.headers['retry-after'] = '60'; return answer(set, 429, 'too many tries', { retryAfter: 60 }) }
      if (limit === null) {
        void sendLink(email, loginOf(request)).catch(error => console.error(`Sending a reset link failed: ${error instanceof Error ? error.message : String(error)}`))
      }
      return { ok: true }
    })
    .post('/api/auth/reset', async ({ body, request, server, set }) => {
      if (refused(request, server)) return answer(set, 403, LOCAL_ONLY)
      if (!team.mode().on) return answer(set, 409, TEAM_MODE_OFF)
      return complete(set, bodyOf(body))
    }) as unknown as Elysia
}
