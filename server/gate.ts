import { allowToken, requireLocal, verifyBearerToken, type GuardContext } from './auth'
import { gateSignIn } from './gate-sign-in'
import { SIGN_IN_UNAVAILABLE, type PublicUser } from './auth-plugin'
import type { Role } from './bots'
import { localRequestAllowed, loopbackPeer, peerAddress, proxied, type PeerServer } from './local-access'
import { clearedCookie, cookieToken, loginOf, TOUCH_MS, type Session } from './sessions'
import { getInstalled, opensToMembers } from './plugins/store'
import type { Team } from './team'
import { turnPrincipal, type TurnPrincipal } from './turn-tokens'

export const LOCAL_ONLY = 'local access only'
export const SIGN_IN_FIRST = 'Sign in first.'
export const ADMINS_ONLY = 'Admins only.'
export const TURN_TOKEN_INVALID = 'This turn token is no longer valid.'

export type Principal = {
  via: 'open' | 'token' | 'turn' | 'session'
  role: Role
  userId: string | null
  user: PublicUser | null
  sessionId: string | null
  turn: string | null
  chatId: string | null
}

type MemberRole = Exclude<Role, 'admin'>
type Refusal = { error: string }
type AuthHeader = 'signin' | 'unavailable' | 'role'

const MEMBERS: readonly MemberRole[] = ['biz', 'po', 'dev']
const DEV: readonly MemberRole[] = ['dev']

type MemberRow = { methods: readonly string[]; routes: readonly string[]; roles: readonly MemberRole[] }

const GROUP_ROUTES: readonly MemberRow[] = [
  { methods: ['GET', 'POST'], routes: ['/api/groups'], roles: MEMBERS },
  { methods: ['GET', 'PUT', 'DELETE'], routes: ['/api/groups/:id'], roles: MEMBERS },
  { methods: ['POST'], routes: ['/api/groups/:id/chats'], roles: MEMBERS },
]

const MEMBER_ROUTES: readonly MemberRow[] = [
  ...GROUP_ROUTES,
  { methods: ['GET'], routes: ['/api/auth/me'], roles: MEMBERS },
  { methods: ['POST'], routes: ['/api/auth/logout', '/api/auth/password'], roles: MEMBERS },
  { methods: ['GET', 'POST'], routes: ['/api/bots'], roles: MEMBERS },
  { methods: ['GET', 'PUT', 'DELETE'], routes: ['/api/bots/:id'], roles: MEMBERS },
  { methods: ['POST'], routes: ['/api/bots/test'], roles: MEMBERS },
  { methods: ['GET', 'POST'], routes: ['/api/looks'], roles: MEMBERS },
  { methods: ['POST'], routes: ['/api/looks/make'], roles: MEMBERS },
  { methods: ['DELETE'], routes: ['/api/looks/:kind'], roles: MEMBERS },
  { methods: ['GET'], routes: ['/api/policy', '/api/providers', '/api/models', '/api/history', '/api/chat/files', '/api/bots/asks', '/api/bots/asks/:turn', '/api/bots/:id/ais', '/api/projects'], roles: MEMBERS },
  { methods: ['GET', 'PUT'], routes: ['/api/roster'], roles: MEMBERS },
  { methods: ['GET'], routes: ['/api/pages', '/api/pages/:id'], roles: MEMBERS },
  { methods: ['GET', 'POST'], routes: ['/api/jobs'], roles: MEMBERS },
  { methods: ['PATCH'], routes: ['/api/jobs/:id'], roles: MEMBERS },
  { methods: ['GET'], routes: ['/api/jobs/:id/thread', '/api/jobs/:id/stream', '/api/jobs/:id/live', '/api/jobs/:id/log', '/api/jobs/:id/activity', '/api/jobs/:id/commands', '/api/jobs/:id/export.md', '/api/jobs/:id/queue', '/api/jobs/:id/images/:n'], roles: MEMBERS },
  { methods: ['POST'], routes: ['/api/jobs/:id/reply', '/api/jobs/:id/permission', '/api/jobs/:id/kill', '/api/jobs/:id/read', '/api/chat/drops'], roles: MEMBERS },
  { methods: ['DELETE'], routes: ['/api/jobs/:id/queue/:itemId'], roles: MEMBERS },
  { methods: ['GET', 'POST'], routes: ['/api/terminals'], roles: DEV },
  { methods: ['PATCH', 'DELETE'], routes: ['/api/terminals/:id'], roles: DEV },
  { methods: ['GET'], routes: ['/api/terminals/:id/thread', '/api/terminals/sessions'], roles: DEV },
  { methods: ['POST'], routes: ['/api/terminals/drops'], roles: DEV },
  { methods: ['WS'], routes: ['/ws/terminal/:id'], roles: DEV },
  { methods: ['GET'], routes: ['/api/plugins'], roles: MEMBERS },
  { methods: ['GET'], routes: ['/api/tasks'], roles: MEMBERS },
  { methods: ['GET', 'POST'], routes: ['/api/jobs/:id/tasks'], roles: MEMBERS },
  { methods: ['PATCH', 'DELETE'], routes: ['/api/tasks/:id'], roles: MEMBERS },
  { methods: ['POST'], routes: ['/api/tasks/:id/run'], roles: MEMBERS },
]

const MEMBER_PLUGIN_ROUTES: ReadonlyArray<readonly [string, string]> = [['GET', '/plugin-module/:id/screen.js'], ['GET', '/api/plugins/:id/icon'], ['POST', '/api/plugins/:id/call'], ['WS', '/ws/plugin/:id/:name']]

export function memberPluginRoute(route: string, method: string): boolean {
  return MEMBER_PLUGIN_ROUTES.some(([allowedMethod, allowedRoute]) => allowedMethod === method && allowedRoute === route)
}

async function allowMemberPlugin(context: GuardContext, route: string, method: string): Promise<boolean> {
  const id = context.params?.id
  return id !== undefined && memberPluginRoute(route, method) && opensToMembers(await getInstalled(id))
}

const MEMBER_TURN_ROUTES: ReadonlyArray<readonly [string, string]> = [['POST', '/api/bots/ask'], ['POST', '/api/bots/tasks'], ['GET', '/api/bots/asks'], ['GET', '/api/bots/asks/:turn'], ['POST', '/api/apps/call'], ['GET', '/api/apps/approvals/:id']]

const APP_MEMBER_ROUTES: typeof MEMBER_ROUTES = [
  { methods: ['GET'], routes: ['/api/connectors', '/api/connectors/mine', '/connect/slack/finish', '/connect/drive/finish'], roles: MEMBERS },
  { methods: ['POST'], routes: ['/api/connectors/mine/github', '/api/connectors/mine/clickup', '/api/connectors/mine/slack/start', '/api/connectors/mine/drive/start'], roles: MEMBERS },
  { methods: ['DELETE'], routes: ['/api/connectors/mine/:id'], roles: MEMBERS },
  { methods: ['POST'], routes: ['/api/apps/approvals/:id'], roles: MEMBERS },
]

export function allowMember(route: string, method: string, role: MemberRole): boolean {
  return [...MEMBER_ROUTES, ...APP_MEMBER_ROUTES].some(row => row.roles.includes(role) && row.methods.includes(method) && row.routes.includes(route))
}

export function loopbackPageAllowed(request: Request, server: PeerServer | null | undefined): boolean {
  const peer = peerAddress(server, request)
  return request.method === 'GET' && !proxied(request) && loopbackPeer(peer) && localRequestAllowed(request, peer)
}

export function allowMemberTurn(route: string, method: string): boolean {
  return MEMBER_TURN_ROUTES.some(([allowedMethod, allowedRoute]) => allowedMethod === method && allowedRoute === route)
}

let active: Team | null = null
const principals = new WeakMap<Request, Principal>()

export function useTeam(team: Team | null): void {
  active = team
}

export function currentTeam(): Team | null {
  return active
}

export function principalOf(request: Request): Principal {
  const principal = principals.get(request)
  if (principal === undefined) throw new Error('ungated route')
  return principal
}

export function openNow(principal: Principal): boolean {
  return principal.via === 'open' && currentTeam()?.mode().on !== true
}

export function staleOpen(request: Request): boolean {
  const principal = principals.get(request)
  return principal?.via === 'open' && !openNow(principal)
}

const principal = (via: Principal['via'], role: Role, userId: string | null, extra: Partial<Principal> = {}): Principal =>
  ({ via, role, userId, user: null, sessionId: null, turn: null, chatId: null, ...extra })

function refuse(context: GuardContext, status: number, error: string, auth?: AuthHeader, clearCookie = false): Refusal {
  context.set.status = status
  if (auth !== undefined) context.set.headers['x-skd-auth'] = auth
  if (clearCookie) context.set.headers['set-cookie'] = clearedCookie(context.request)
  return { error }
}

export function gate(context: GuardContext): Promise<void | Refusal> {
  return admit(context, context.request.method)
}

export function gateSocket(context: GuardContext): Promise<void | Refusal> {
  return admit(context, 'WS')
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

async function nullOriginWrite(request: Request, method: string, team: Team | null): Promise<boolean> {
  if (!UNSAFE_METHODS.has(method) || request.headers.get('origin') !== 'null') return false
  if (await verifyBearerToken(request.headers.get('authorization'))) return false
  const turn = team === null ? null : await turnPrincipal(request, team.getJob)
  return turn === null || turn === 'invalid'
}

async function admit(context: GuardContext, method: string): Promise<void | Refusal> {
  const { request } = context
  const team = active
  if (await nullOriginWrite(request, method, team)) return refuse(context, 403, LOCAL_ONLY)
  if (team === null || !team.mode().on) {
    const refused = await requireLocal(context)
    if (refused !== undefined) return refused
    principals.set(request, principal('open', 'admin', team?.mode().firstAdmin ?? null))
    return
  }
  const route = context.route ?? new URL(request.url).pathname
  const peer = peerAddress(context.server, request)
  const turn = await turnPrincipal(request, team.getJob)
  if (turn === 'invalid') return refuse(context, 401, TURN_TOKEN_INVALID)
  if (turn !== null) return admitTurn(context, team, turn, route, method, peer)
  if (request.headers.has('authorization')) return admitToken(context, team, peer)
  if (!localRequestAllowed(request, peer)) return refuse(context, 403, LOCAL_ONLY)
  const signedIn = await sessionPrincipal(team, request)
  if (signedIn === 'signin' || signedIn === 'replaced') return refuse(context, 401, SIGN_IN_FIRST, 'signin')
  if (signedIn === 'ended' || signedIn === 'invalid') return refuse(context, 401, SIGN_IN_FIRST, 'signin', true)
  if (signedIn === 'unavailable') return refuse(context, 503, SIGN_IN_UNAVAILABLE, 'unavailable')
  if (signedIn.role !== 'admin' && !allowMember(route, method, signedIn.role) && !(await allowMemberPlugin(context, route, method))) return refuse(context, 403, ADMINS_ONLY, 'role')
  principals.set(request, signedIn)
}

async function admitTurn(context: GuardContext, team: Team, turn: TurnPrincipal, route: string, method: string, peer: string | null): Promise<void | Refusal> {
  if (proxied(context.request) || !localRequestAllowed(context.request, peer)) return refuse(context, 403, LOCAL_ONLY)
  const userId = turn.userId ?? team.mode().firstAdmin
  const groupRole = await team.groupRoleOf(turn.chatId)
  if (groupRole === 'gone') return refuse(context, 401, TURN_TOKEN_INVALID)
  const role = groupRole ?? await team.ownerRole(userId ?? undefined)
  if (typeof role !== 'string') return refuse(context, 409, role.refused)
  if (role !== 'admin' && !allowMemberTurn(route, method)) return refuse(context, 403, ADMINS_ONLY, 'role')
  principals.set(context.request, principal('turn', role, userId, { turn: turn.turn, chatId: turn.chatId }))
}

async function admitToken(context: GuardContext, team: Team, peer: string | null): Promise<void | Refusal> {
  const { request } = context
  if (proxied(request) || !(await verifyBearerToken(request.headers.get('authorization')))) return refuse(context, 403, LOCAL_ONLY)
  if (!localRequestAllowed(request, peer) && !allowToken(new URL(request.url).pathname, request.method)) return refuse(context, 403, LOCAL_ONLY)
  principals.set(request, principal('token', 'admin', team.mode().firstAdmin))
}

type SessionAnswer = Principal | 'signin' | 'replaced' | 'ended' | 'invalid' | 'unavailable'

async function sessionPrincipal(team: Team, request: Request): Promise<SessionAnswer> {
  const token = cookieToken(request)
  if (token === null) return 'signin'
  const found = team.sessions.find(token)
  if (found === null && team.sessions.replaced(token)) return 'replaced'
  if (found === null || found.session.login !== loginOf(request)) return 'invalid'
  if (found.state === 'expired') return 'ended'
  if (team.mode().broken || (await team.installState()) !== 'ok') return 'unavailable'
  const user = await team.users.get(found.session.userId).then(value => value, () => 'unavailable' as const)
  if (user === 'unavailable') return user
  if (user === null) return 'invalid'
  if (user.epoch !== found.session.epoch) return team.sessions.replaced(token) ? 'replaced' : 'invalid'
  touch(team, found.id, found.session)
  return principal('session', user.role, user.id, { user, sessionId: found.id })
}

function touch(team: Team, id: string, session: Session): void {
  if (team.clock() - session.lastSeenAt < TOUCH_MS) return
  void team.sessions.touch(id).catch(error => console.error('Session touch failed', error))
}

export type PageViewer = { kind: 'shell'; principal: Principal; sessionToken?: string } | { kind: 'sign-in'; banner: 'none' | 'ended' | 'unavailable' | 'removed' } | { kind: 'refused' }

async function signInThroughGate(team: Team, request: Request, otherwise: PageViewer): Promise<PageViewer> {
  let signedIn: Awaited<ReturnType<typeof gateSignIn>>
  try {
    signedIn = await gateSignIn(team, request)
  } catch (error) {
    console.error('Google sign-in failed', error)
    return { kind: 'sign-in', banner: 'unavailable' }
  }
  if (signedIn === null) return otherwise
  if (signedIn === 'removed') return { kind: 'sign-in', banner: 'removed' }
  return { kind: 'shell', principal: principal('session', signedIn.user.role, signedIn.user.id, { user: signedIn.user, sessionId: signedIn.sessionId }), sessionToken: signedIn.token }
}

export async function pageViewer(request: Request, server: PeerServer | null): Promise<PageViewer> {
  if (!localRequestAllowed(request, peerAddress(server, request))) return { kind: 'refused' }
  const team = active
  if (team === null || !team.mode().on) return { kind: 'shell', principal: principal('open', 'admin', team?.mode().firstAdmin ?? null) }
  if (request.headers.has('authorization') && !proxied(request) && await verifyBearerToken(request.headers.get('authorization'))) {
    return { kind: 'shell', principal: principal('token', 'admin', team.mode().firstAdmin) }
  }
  if (team.mode().broken) return { kind: 'sign-in', banner: 'unavailable' }
  const signedIn = await sessionPrincipal(team, request)
  if (signedIn === 'unavailable') return { kind: 'sign-in', banner: signedIn }
  if (signedIn === 'ended') return signInThroughGate(team, request, { kind: 'sign-in', banner: 'ended' })
  if (signedIn === 'signin' || signedIn === 'replaced' || signedIn === 'invalid') return signInThroughGate(team, request, { kind: 'sign-in', banner: 'none' })
  return { kind: 'shell', principal: signedIn }
}
