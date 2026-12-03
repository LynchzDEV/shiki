import { Elysia } from 'elysia'

import { auditSettings } from '../audit-log'
import type { TeamMode } from '../connectors/actor'
import { revokeDriveIfUnheld, revokeSlackIfUnheld, serviceDisconnectEpoch } from '../connectors/disconnect'
import { driveSignInUrl, finishDriveSignIn } from '../connectors/drive'
import { pkcePair, type PersonalSignIn, type PersonalSignIns } from '../connectors/oauth'
import { readPeople, retireSecrets, writePersonalUnlocked, type PeopleFile } from '../connectors/people-store'
import { finishSlackSignIn, slackSignInUrl } from '../connectors/slack'
import { readConnectorTokens, withCredentialLock } from '../connectors/token-store'
import { gate, principalOf } from '../gate'
import { APPS_PEOPLE_ONLY, sentTurnToken } from '../turn-tokens'

export type SignInDeps = { fetch: typeof fetch; port: () => number; address: () => Promise<string | null>; signIns: PersonalSignIns; mode: () => TeamMode }

type Service = 'slack' | 'drive'
type Status = { status?: number | string }

const NAMES: Record<Service, string> = { slack: 'Slack', drive: 'Google Drive' }
const CLOSE = 'Close this tab and try again from Shikidan.'
const WRONG_ORIGIN = 'Set the Shikidan address first, or sign in on this computer.'
const DISCONNECTED_MEANWHILE = 'A disconnect or another sign-in happened meanwhile. Sign in again.'
export const REMOVED_PERSON = 'You were removed from this Shikidan.'
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}
const NO_APP: Record<Service, string> = {
  slack: 'An admin adds the Slack app first, in Tools and access → Slack.',
  drive: 'An admin connects Google Drive first, in Tools and access → Google Drive.',
}

export const signInHereNote = 'Sign-in works only on the computer running Shikidan until an admin sets the Shikidan address.'

function page(status: number, message: string, next?: string): Response {
  const refresh = next === undefined ? '' : `<meta http-equiv="refresh" content="0;url=${next}">`
  const link = next === undefined ? '' : ` <a href="${next}">Continue</a>`
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">${refresh}<meta name="viewport" content="width=device-width, initial-scale=1"><title>Shikidan</title><link rel="stylesheet" href="/quiet.css"></head><body><main><p>${message}${link}</p></main></body></html>`
  return new Response(html, { status, headers: PAGE_HEADERS })
}

const failed = (set: Status, status: number, error: string) => {
  set.status = status
  return { error }
}

export async function redirectFor(service: Service, deps: Pick<SignInDeps, 'address' | 'port'>): Promise<string> {
  return `${await deps.address() ?? `http://127.0.0.1:${deps.port()}`}/connect/${service}/callback`
}

async function appOf(service: Service): Promise<{ clientId: string; clientSecret: string } | null> {
  const shared = await readConnectorTokens()
  const app = service === 'slack' ? shared.slackApp : shared.drive
  return app === undefined ? null : { clientId: app.clientId, clientSecret: app.clientSecret }
}

const framed = (request: Request): boolean => request.headers.get('origin') === 'null' || !['document', null].includes(request.headers.get('sec-fetch-dest'))

export function personalCallback(signIns: PersonalSignIns, service: Service, request: Request): Response {
  if (sentTurnToken(request)) return new Response(APPS_PEOPLE_ONLY, { status: 403, headers: PAGE_HEADERS })
  if (framed(request)) return new Response('Open this page in its own tab.', { status: 403, headers: PAGE_HEADERS })
  const query = new URL(request.url).searchParams
  const state = query.get('state') ?? ''
  const code = query.get('code')
  const answered = state === '' ? null : signIns.answer(state, service, code === null || code === '' ? { error: query.get('error') ?? 'refused' } : { code })
  if (answered === null) return page(400, `Sign-in failed: this sign-in link is no longer valid. ${CLOSE}`)
  return page(200, 'Finishing sign-in…', `/connect/${service}/finish?state=${encodeURIComponent(state)}`)
}

type Issued = { secrets: string[]; revoke?: () => Promise<void> }
type Exchanged = Issued & ({ record: Parameters<typeof writePersonalUnlocked>[2] } | { error: string })

async function exchange(entry: PersonalSignIn, app: { clientId: string; clientSecret: string }, deps: SignInDeps): Promise<Exchanged> {
  if (entry.service === 'slack') {
    const linked = await finishSlackSignIn({ code: entry.code!, ...app, redirectUri: entry.redirectUri }, deps)
    const token = linked.token
    const issued = token === undefined ? { secrets: [] } : { secrets: [token], revoke: () => revokeSlackIfUnheld(token, deps) }
    return 'error' in linked ? { error: linked.error, ...issued } : { record: { ...linked, by: entry.userId }, ...issued }
  }
  const linked = await finishDriveSignIn({ code: entry.code!, pending: { ...app, verifier: entry.verifier, by: entry.userId }, redirectUri: entry.redirectUri }, deps)
  if (!('error' in linked)) return { record: linked, secrets: [linked.accessToken, linked.refreshToken], revoke: () => revokeDriveIfUnheld(linked.refreshToken, linked, deps) }
  const tokens = linked.tokens
  if (tokens === undefined) return { error: linked.error, secrets: [] }
  const record = { ...app, ...tokens, expiresAt: 0, as: '', drives: [], by: entry.userId, connectedAt: Date.now() }
  return { error: linked.error, secrets: [tokens.accessToken, tokens.refreshToken], revoke: () => revokeDriveIfUnheld(tokens.refreshToken, record, deps) }
}

const disconnectedSince = (entry: PersonalSignIn, people: PeopleFile): boolean =>
  (people.people[entry.slot]?.disconnectEpoch?.[entry.service] ?? 0) !== entry.epoch || serviceDisconnectEpoch(entry.service) !== entry.serviceEpoch

function saveUnlessDisconnected(entry: PersonalSignIn, record: Parameters<typeof writePersonalUnlocked>[2]): Promise<'saved' | 'disconnected' | 'removed'> {
  return withCredentialLock(async () => {
    const people = await readPeople()
    if (people.removed.includes(entry.slot)) return 'removed'
    if (disconnectedSince(entry, people)) return 'disconnected'
    return await writePersonalUnlocked(entry.slot, entry.service, record) ? 'saved' : 'removed'
  })
}

const failedPage = (error: string): Response => page(400, `Sign-in failed: ${error.replace(/\.$/, '')}. ${CLOSE}`)

async function dropIssued(issued: Issued): Promise<void> {
  await retireSecrets(issued.secrets)
  await issued.revoke?.()
}

async function finish(entry: PersonalSignIn, deps: SignInDeps): Promise<Response> {
  if (entry.code === undefined) return page(400, `Sign-in failed: ${NAMES[entry.service]} refused the sign-in. ${CLOSE}`)
  if (disconnectedSince(entry, await readPeople())) return page(409, DISCONNECTED_MEANWHILE)
  const app = await appOf(entry.service)
  if (app === null) return disconnectedSince(entry, await readPeople()) ? page(409, DISCONNECTED_MEANWHILE) : failedPage(NO_APP[entry.service])
  const exchanged = await exchange(entry, app, deps)
  if ('error' in exchanged) {
    await dropIssued(exchanged)
    return failedPage(exchanged.error)
  }
  const saved = await saveUnlessDisconnected(entry, exchanged.record)
  if (saved !== 'saved') {
    await dropIssued(exchanged)
    return page(409, saved === 'removed' ? REMOVED_PERSON : DISCONNECTED_MEANWHILE)
  }
  await auditSettings({ actor: entry.userId ?? 'owner', action: 'connector-connect', why: entry.sessionId === null ? 'cli' : 'app', params: { connector: NAMES[entry.service], personal: true }, result: 'ok' })
  return page(200, `${NAMES[entry.service]} is connected. You can close this tab.`)
}

function sameOrigin(request: Request, redirectUri: string): boolean {
  if (request.headers.has('authorization')) return true
  const host = request.headers.get('host') ?? new URL(request.url).host
  return new URL(redirectUri).host === host
}

export function signInRoutes(deps: SignInDeps, slotFor: (request: Request) => string) {
  const start = (service: Service) => async ({ request, set }: { request: Request; set: Status }) => {
    const app = await appOf(service)
    if (app === null) return failed(set, 409, NO_APP[service])
    const redirectUri = await redirectFor(service, deps)
    if (!sameOrigin(request, redirectUri)) return failed(set, 409, WRONG_ORIGIN)
    const slot = slotFor(request)
    const principal = principalOf(request)
    const { verifier, challenge } = pkcePair()
    const epoch = (await readPeople()).people[slot]?.disconnectEpoch?.[service] ?? 0
    const state = deps.signIns.put({ service, slot, userId: principal.userId, sessionId: principal.via === 'session' ? principal.sessionId : null, redirectUri, verifier, epoch, serviceEpoch: serviceDisconnectEpoch(service) })
    const url = service === 'slack' ? slackSignInUrl({ clientId: app.clientId, redirectUri, state }) : driveSignInUrl({ clientId: app.clientId, redirectUri, state, challenge })
    return { url, ...(await deps.address() === null ? { note: signInHereNote } : {}) }
  }

  const finishRoute = (service: Service) => async ({ request }: { request: Request }) => {
    if (sentTurnToken(request)) return new Response(APPS_PEOPLE_ONLY, { status: 403, headers: PAGE_HEADERS })
    const state = new URL(request.url).searchParams.get('state') ?? ''
    const entry = state === '' ? null : deps.signIns.peek(state)
    if (entry === null || entry.service !== service) return page(400, `Sign-in failed: this sign-in link is no longer valid. ${CLOSE}`)
    const principal = principalOf(request)
    const sameSession = entry.sessionId === null || principal.sessionId === entry.sessionId
    if (deps.mode().on && (principal.via !== 'session' || principal.userId !== entry.userId || !sameSession)) return page(403, `This sign-in belongs to someone else. ${CLOSE}`)
    deps.signIns.take(state)
    return finish(entry, deps)
  }

  const gated = new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(({ request, set }) => sentTurnToken(request) ? failed(set, 403, APPS_PEOPLE_ONLY) : undefined)
    .post('/api/connectors/mine/slack/start', start('slack'))
    .post('/api/connectors/mine/drive/start', start('drive'))
    .get('/connect/slack/finish', finishRoute('slack'))
    .get('/connect/drive/finish', finishRoute('drive'))
  const callback = new Elysia().get('/connect/slack/callback', ({ request }) => personalCallback(deps.signIns, 'slack', request))
  return new Elysia().use(gated).use(callback)
}
