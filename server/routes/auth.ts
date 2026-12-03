import { Elysia } from 'elysia'

import { auditAuth, type AuthEvent } from '../audit-log'
import { accessConfig } from '../cloudflare-access'
import { verifyBearerToken } from '../auth'
import { ChangeUnconfirmed, ENTER_A_NAME, PluginDown, Refused, SIGN_IN_UNAVAILABLE, isPersonName, type PublicUser } from '../auth-plugin'
import { gate, LOCAL_ONLY, principalOf, type Principal } from '../gate'
import { onGoogleGate } from '../gate-sign-in'
import { closeAllUsers, closeOpen, closeSession, closeUser } from '../live-connections'
import { localRequestAllowed, peerAddress } from '../local-access'
import { Busy, type LoginTry } from '../login-limit'
import { readRemovedUsers } from '../removed-users'
import { readApiToken } from '../secrets'
import { clearedCookie, loginOf, sessionCookie } from '../sessions'
import { PEOPLE_LOCKED, turnPrincipal } from '../turn-tokens'
import { nameFromEmail, type Team } from '../team'
import { mayOpenTerminal, readPolicy } from '../tool-policy'

export const NO_MATCH = 'That email and password don’t match.'
export const ENTER_BOTH = 'Enter your email and password.'
export const TEAM_MODE_OFF = 'Team mode is off.'
export const ALREADY_ON = 'Team mode is already on.'
export const ALREADY_OFF = 'Team mode is already off.'
export const PLUGIN_FIRST = 'Install and turn on the sign-in plugin first.'
export const NAME_THE_OWNER = 'Name the owner: shiki auth on --owner <admin email>.'
export const SESSION_ONLY = 'Change your password from the account menu while signed in.'
export const ENTER_PASSWORDS = 'Enter your current and new password.'
export const GOOGLE_SIGNS_IN = 'This address signs you in with Google. Reload the page.'
const GATE_SIGN_OUT = '/oauth2/sign_out'
const BUSY_RETRY_SECONDS = 5

type Set = { status?: number | string; headers: Record<string, string | number> }
type Body = Record<string, unknown>
type Checked = { user: PublicUser } | { user: null; locked: boolean } | { failure: 'busy' | 'unavailable' }

const bodyOf = (body: unknown): Body => (typeof body === 'object' && body !== null ? body as Body : {})
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const userView = (user: PublicUser) => ({ id: user.id, name: user.name, email: user.email, role: user.role })
export const actorOf = (principal: Principal): string => principal.via === 'token' ? 'cli' : principal.via === 'open' ? 'local' : principal.userId ?? 'local'
const audit = (event: AuthEvent) => auditAuth(event).catch(error => console.error('Auth audit failed', error))

function answer(set: Set, status: number, error: string, extra: Record<string, unknown> = {}) {
  set.status = status
  return { error, ...extra }
}

function tooManyTries(set: Set, seconds: number) {
  set.headers['retry-after'] = String(seconds)
  return answer(set, 429, 'too many tries', { retryAfter: seconds })
}

const REFUSAL_STATUS: Partial<Record<Refused['code'], number>> = { 'email-taken': 409, 'last-admin': 409, 'not-found': 404 }

export function writeFailure(set: Set, error: unknown) {
  if (error instanceof Refused) return answer(set, REFUSAL_STATUS[error.code] ?? 400, error.message, error.field === undefined ? {} : { field: error.field })
  if (error instanceof ChangeUnconfirmed) return answer(set, 503, error.message)
  if (error instanceof PluginDown) return answer(set, 503, SIGN_IN_UNAVAILABLE)
  throw error
}

async function checkPassword(team: Team, attempt: Extract<LoginTry, { ok: true }>, check: () => Promise<PublicUser | null>): Promise<Checked> {
  let user: PublicUser | null
  try {
    user = await team.slots.run(check)
  } catch (error) {
    return { failure: error instanceof Busy ? 'busy' : 'unavailable' }
  }
  if (user === null) return { user: null, locked: attempt.failed().locked }
  attempt.matched()
  return { user }
}

async function verifiedSignIn(team: Team, set: Set, email: string, password: string, login: string | null): Promise<PublicUser | { error: string; retryAfter?: number }> {
  const attempt = team.limiter.reserve(email, login)
  if (!attempt.ok) {
    await audit({ actor: login ?? 'local', action: 'sign-in.refused', target: email, result: 'refused', detail: { why: 'locked' } })
    return tooManyTries(set, Math.ceil(attempt.waitMs / 1000))
  }
  try {
    const removed = await readRemovedUsers(team.dir)
    let leaving = false
    const checked = await checkPassword(team, attempt, async () => {
      const verified = await team.plugin().verify(email, password)
      leaving = verified !== null && removed[verified.id]?.unconfirmed === true
      return leaving ? null : team.users.fresh(verified)
    })
    if ('failure' in checked && checked.failure === 'busy') return tooManyTries(set, BUSY_RETRY_SECONDS)
    if ('failure' in checked) {
      await audit({ actor: login ?? 'local', action: 'sign-in.refused', target: email, result: 'refused', detail: { why: 'unavailable' } })
      return answer(set, 503, SIGN_IN_UNAVAILABLE)
    }
    if (checked.user === null) {
      await audit({ actor: login ?? 'local', action: 'sign-in.refused', target: email, result: 'refused', detail: { why: leaving ? 'removal-unconfirmed' : 'no-match' } })
      if (checked.locked) await audit({ actor: login ?? 'local', action: 'sign-in.locked', target: email, result: 'refused' })
      return answer(set, 401, NO_MATCH)
    }
    return checked.user
  } finally {
    attempt.cancel()
  }
}

async function startSession(team: Team, set: Set, request: Request, user: PublicUser): Promise<void> {
  const { token } = await team.sessions.create(user.id, user.epoch, loginOf(request))
  await audit({ actor: user.id, action: 'sign-in', target: user.email, result: 'ok' })
  set.headers['set-cookie'] = sessionCookie(token, request)
}

function loginRoute(team: Team): Elysia {
  return new Elysia().post('/api/auth/login', async ({ body, request, server, set }) => {
    if (!localRequestAllowed(request, peerAddress(server, request)) || request.headers.get('origin') === 'null') return answer(set, 403, LOCAL_ONLY)
    if (!team.mode().on) return answer(set, 409, TEAM_MODE_OFF)
    if (onGoogleGate(request)) return answer(set, 403, GOOGLE_SIGNS_IN)
    const payload = bodyOf(body)
    const email = text(payload.email)?.trim().toLowerCase() || null
    const password = text(payload.password)
    if (email === null || password === null) return answer(set, 400, ENTER_BOTH)
    if (team.mode().broken) return answer(set, 503, SIGN_IN_UNAVAILABLE)
    const user = await verifiedSignIn(team, set, email, password, loginOf(request))
    if ('error' in user) return user
    await startSession(team, set, request, user)
    return { user: userView(user) }
  }) as unknown as Elysia
}

async function pluginState(team: Team): Promise<{ pluginState: string; users: number | null; admins: number | null }> {
  if (team.mode().broken) return { pluginState: 'broken', users: null, admins: null }
  const installed = await team.installState()
  if (installed !== 'ok') return { pluginState: installed, users: null, admins: null }
  try {
    const counts = await team.plugin().count()
    return { pluginState: 'ok', users: counts.users, admins: counts.admins }
  } catch {
    return { pluginState: 'not-answering', users: null, admins: null }
  }
}

async function turnOn(team: Team, set: Set, request: Request, payload: Body): Promise<unknown> {
  if (team.mode().on) return answer(set, 409, ALREADY_ON)
  if ((await team.installState()) !== 'ok') return answer(set, 409, PLUGIN_FIRST)
  const counts = await team.plugin().count().catch(() => null)
  if (counts === null) return answer(set, 409, PLUGIN_FIRST)
  const fromCli = await verifyBearerToken(request.headers.get('authorization'))
  let firstAdmin = counts.admins === 0 ? null : team.mode().firstAdmin
  let browserAdmin: PublicUser | null = null
  if (counts.admins === 0 || !fromCli) {
    const email = text(payload.email)?.trim().toLowerCase() || null
    const password = text(payload.password)
    if (email === null || password === null) return answer(set, 400, ENTER_BOTH)
    if (counts.admins === 0) {
      const name = text(payload.name)?.trim() || nameFromEmail(email)
      if (!isPersonName(name)) return answer(set, 400, ENTER_A_NAME, { field: 'name' })
      try {
        const added = await team.plugin().add({ name, email, role: 'admin', password })
        await audit({ actor: fromCli ? 'cli' : 'local', action: 'user.add', target: added.email, result: 'ok', detail: { role: 'admin' } })
        browserAdmin = (await team.users.verifyFresh(email, password).catch(() => null)) ?? added
      } catch (error) {
        return writeFailure(set, error)
      }
    } else {
      const user = await verifiedSignIn(team, set, email, password, loginOf(request))
      if ('error' in user) return user
      if (user.role !== 'admin') return answer(set, 401, NO_MATCH)
      browserAdmin = user
    }
    firstAdmin ??= browserAdmin.id
  } else if (firstAdmin === null) {
    const owner = text(payload.owner)?.trim().toLowerCase()
    const named = owner === undefined ? undefined : (await team.plugin().list().catch(() => [])).find(user => user.email === owner && user.role === 'admin')
    if (named === undefined) return answer(set, 409, NAME_THE_OWNER)
    firstAdmin = named.id
  }
  await readApiToken()
  await team.setMode({ on: true, firstAdmin }, fromCli ? 'cli' : browserAdmin?.id ?? 'local')
  closeOpen()
  if (browserAdmin !== null && !fromCli) await startSession(team, set, request, browserAdmin)
  return { on: true, firstAdmin }
}

async function turnOff(team: Team, set: Set, request: Request, actor: string): Promise<unknown> {
  if (!team.mode().on) return answer(set, 409, ALREADY_OFF)
  if (team.mode().broken) await team.setAsideBroken()
  await team.setMode({ on: false, firstAdmin: team.mode().firstAdmin }, actor)
  const count = await team.sessions.revokeAll()
  await audit({ actor, action: 'sessions.revoked', result: 'ok', detail: { count, why: 'team-mode.off' } })
  closeAllUsers()
  set.headers['set-cookie'] = clearedCookie(request)
  return { on: false }
}

async function changePassword(team: Team, set: Set, request: Request, principal: Principal, payload: Body): Promise<unknown> {
  const user = principal.user
  if (principal.via !== 'session' || user === null || principal.sessionId === null) return answer(set, 403, SESSION_ONLY)
  const current = text(payload.current)
  const next = text(payload.next)
  if (current === null || next === null) return answer(set, 400, ENTER_PASSWORDS)
  const attempt = team.limiter.reserve(user.email, loginOf(request))
  if (!attempt.ok) {
    await audit({ actor: user.id, action: 'sign-in.refused', target: user.email, result: 'refused', detail: { why: 'locked' } })
    return tooManyTries(set, Math.ceil(attempt.waitMs / 1000))
  }
  try {
    const verified = await checkPassword(team, attempt, async () => {
      const found = await team.plugin().verify(user.email, current)
      return found?.id === user.id ? found : null
    })
    if ('failure' in verified) return verified.failure === 'busy' ? tooManyTries(set, BUSY_RETRY_SECONDS) : answer(set, 503, SIGN_IN_UNAVAILABLE)
    if (verified.user === null) {
      await audit({ actor: user.id, action: 'sign-in.refused', target: user.email, result: 'refused', detail: { why: 'no-match' } })
      if (verified.locked) await audit({ actor: user.id, action: 'sign-in.locked', target: user.email, result: 'refused' })
      return answer(set, 401, NO_MATCH)
    }
  } finally {
    attempt.cancel()
  }
  team.sessions.markReplaced(principal.sessionId)
  try {
    await team.plugin().reset(user.id, next)
  } catch (error) {
    return writeFailure(set, error)
  }
  await team.plugin().verify(user.email, next).catch(() => null)
  team.users.drop(user.id)
  const fresh = await team.users.get(user.id).catch(() => null)
  const reissued = fresh === null ? null : await team.sessions.reissue(principal.sessionId, fresh.epoch)
  await audit({ actor: user.id, action: 'password.change', target: user.email, result: 'ok' })
  closeUser(user.id)
  if (fresh === null || reissued === null) {
    await team.sessions.revokeUser(user.id)
    set.headers['set-cookie'] = clearedCookie(request)
    return answer(set, 503, SIGN_IN_UNAVAILABLE)
  }
  set.headers['set-cookie'] = sessionCookie(reissued.token, request)
  return { user: userView(fresh) }
}

const byBot = async (team: Team, request: Request): Promise<boolean> => (await turnPrincipal(request, team.getJob)) !== null

export function authRoutes(team: Team): Elysia {
  const gated = new Elysia()
    .onBeforeHandle(gate)
    .get('/api/auth/me', async ({ request }) => {
      const principal = principalOf(request)
      return {
        teamMode: team.mode().on,
        via: principal.via,
        role: principal.role,
        user: principal.user === null ? null : { id: principal.user.id, name: principal.user.name, email: principal.user.email },
        userId: principal.userId,
        terminal: mayOpenTerminal(principal.role, await readPolicy()),
      }
    })
    .post('/api/auth/logout', async ({ request, set }) => {
      const principal = principalOf(request)
      const done = onGoogleGate(request) ? { ok: true, next: GATE_SIGN_OUT } : { ok: true }
      if (principal.via !== 'session' || principal.sessionId === null) return done
      await team.sessions.revoke(principal.sessionId)
      closeSession(principal.sessionId)
      await audit({ actor: actorOf(principal), action: 'sign-out', result: 'ok' })
      set.headers['set-cookie'] = clearedCookie(request)
      return done
    })
    .get('/api/auth/status', async () => ({
      on: team.mode().on,
      plugin: team.mode().plugin,
      ...(await pluginState(team)),
      sessions: team.sessions.count(),
      firstAdmin: team.mode().firstAdmin,
      publicHost: accessConfig()?.host ?? null,
      publicGate: accessConfig()?.gate ?? null,
    }))
    .post('/api/auth/on', async ({ body, request, set }) => await byBot(team, request) ? answer(set, 403, PEOPLE_LOCKED) : turnOn(team, set, request, bodyOf(body)))
    .post('/api/auth/off', async ({ request, set }) => await byBot(team, request) ? answer(set, 403, PEOPLE_LOCKED) : turnOff(team, set, request, actorOf(principalOf(request))))
    .post('/api/auth/password', ({ body, request, set }) => changePassword(team, set, request, principalOf(request), bodyOf(body)))
  return new Elysia().use(loginRoute(team)).use(gated) as unknown as Elysia
}
