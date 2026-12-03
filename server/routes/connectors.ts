import { Elysia } from 'elysia'
import { z } from 'zod'

import { auditSettings } from '../audit-log'
import { createBotStore, resolveBot, type Bot } from '../bots'
import { CATALOG, ROW_LABELS, type ConnectorId } from '../connectors/catalog'
import { clickupQuickStatus, createClickupStatusCache, type ClickUpStatusCache, type PluginCaller } from '../connectors/clickup'
import { driveSignInUrl, finishDriveSignIn } from '../connectors/drive'
import { disconnectShared, revokeDriveIfUnheld, serviceDisconnectEpoch, sharedDisconnectEpoch } from '../connectors/disconnect'
import { connectGitHub } from '../connectors/github'
import { createPendingSignIns, pkcePair, type PendingSignIn, type PersonalSignIns } from '../connectors/oauth'
import { retireSecrets } from '../connectors/people-store'
import { fakeConnectors, fakeGitHubRecord, fakeSlackRecord } from '../connectors/run'
import { disconnectRefusal } from '../connectors/disconnect-rule'
import { connectSlack, slackManifest } from '../connectors/slack'
import { connectorViews, readConnectorTokens, updateConnector, withCredentialLock, writeConnector, writeConnectorUnlocked, type ConnectorTokens, type ConnectorView } from '../connectors/token-store'
import { TOKEN_TOO_SHORT, redactProviderText, tooShortToRedact } from '../log-redaction'
import { rememberSecrets } from '../remembered-secrets'
import { configDir, readAddress, readConfig, writeConfig } from '../secrets'
import { personalCallback, redirectFor } from './connector-sign-in'
import { gate, loopbackPageAllowed, principalOf, type Principal } from '../gate'
import type { JobRecord } from '../jobs'
import { proxied } from '../local-access'
import { readPolicy, setAccess, type Access } from '../tool-policy'
import { APPS_PEOPLE_ONLY, sentTurnToken } from '../turn-tokens'
import { withSettingsLock } from '../settings-lock'

export type ConnectorDeps = {
  fetch: typeof fetch
  plugins: () => Promise<PluginCaller>
  clickup?: ClickUpStatusCache
  port: () => number
  getJob: (id: string) => JobRecord | undefined
  signIns: PersonalSignIns
}

type MemberRole = 'biz' | 'po' | 'dev'
type Status = { status?: number | string }

const MEMBER_ROLES: readonly MemberRole[] = ['biz', 'po', 'dev']
const LOCAL_NAMES = ['127.0.0.1', 'localhost', '[::1]']
const DRIVE_HERE = 'Sign in to Google Drive on the computer running Shikidan.'
const DRIVE_NOT_CONNECTED = 'Google Drive isn’t connected.'
const TOKEN_SHAPE = 'Paste the token, and pick roles from biz, po and dev.'
const DRIVE_SHAPE = 'Send the Client ID and Client secret, and pick roles from biz, po and dev.'
const NAMES_SHAPE = 'Send the shared drive names to keep.'
const CLOSE = 'Close this tab and try again from Shikidan.'
const PAGES = {
  connected: 'Google Drive is connected. You can close this tab.',
  stale: `Sign-in failed: this sign-in link is no longer valid. ${CLOSE}`,
  denied: `Sign-in failed: Google says access was denied. ${CLOSE}`,
  refused: `Sign-in failed: Google refused the sign-in. ${CLOSE}`,
}
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
}

const roles = z.array(z.enum(['biz', 'po', 'dev'])).max(3).default([])
const tokenBody = z.object({ token: z.string().trim().min(1).max(500), roles })
const driveBody = z.object({ clientId: z.string().trim().min(1).max(500), clientSecret: z.string().trim().min(1).max(500), roles })
const namesBody = z.object({ names: z.array(z.string().min(1).max(200)).min(1).max(100) })
const slackAppBody = z.object({ clientId: z.string().trim().min(1).max(200), clientSecret: z.string().trim().min(1).max(500) })
const addressBody = z.object({ address: z.string().max(500).nullable() })
const ADDRESS_SHAPE = 'Send the Shikidan address as https://name with no path, or null to clear it.'

const entryOf = (id: ConnectorId) => CATALOG.find(entry => entry.id === id)!

function callbackPage(status: number, message: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Shikidan</title><link rel="stylesheet" href="/quiet.css"></head><body><main><p>${message}</p></main></body></html>`
  return new Response(html, { status, headers: PAGE_HEADERS })
}

function onLocalHost(request: Request, port: number): boolean {
  const host = request.headers.get('host') ?? new URL(request.url).host
  return LOCAL_NAMES.some(name => host === `${name}:${port}`)
}

function pickRoles(id: ConnectorId, picked: readonly MemberRole[]): Promise<void> {
  return withSettingsLock(async () => {
    for (const role of picked) for (const row of entryOf(id).rows) await setAccess(role, row, row === 'slack-post' ? 'ask' : 'allowed')
  })
}

const audit = (principal: Principal | { userId: string | null; via: string }, action: string, params: Record<string, unknown>) =>
  auditSettings({ actor: principal.userId ?? 'owner', action, why: principal.via === 'token' ? 'cli' : 'app', params, result: 'ok' })

const failed = (set: Status, status: number, error: string) => {
  set.status = status
  return { error }
}

export const shikidanAddress = async (): Promise<string | null> => (await readConfig()).address

export function connectorsRoutes(deps: ConnectorDeps) {
  const pending = createPendingSignIns()
  const clickup = deps.clickup ?? createClickupStatusCache()
  const views = async (): Promise<ConnectorView[]> => connectorViews(undefined, await clickup.status(await deps.plugins()))
  const viewOf = async (id: ConnectorId) => {
    const plugin = await deps.plugins()
    return (await connectorViews(undefined, await (id === 'clickup' ? clickup.status(plugin) : clickupQuickStatus(plugin)))).find(view => view.id === id)!
  }

  async function users(): Promise<Map<string, Pick<Bot, 'id' | 'look'>[]>> {
    const store = createBotStore()
    const byApp = new Map<string, Pick<Bot, 'id' | 'look'>[]>()
    for (const bot of await store.list()) {
      const resolved = await resolveBot(store, bot.id)
      if ('unavailable' in resolved) continue
      for (const app of resolved.apps) byApp.set(app, [...byApp.get(app) ?? [], { id: bot.id, look: bot.look }])
    }
    return byApp
  }

  const connect = (id: 'slack' | 'github') => async ({ body, request, set }: { body: unknown; request: Request; set: Status }) => {
    const parsed = tokenBody.safeParse(body)
    if (!parsed.success) return failed(set, 400, TOKEN_SHAPE)
    const by = principalOf(request).userId
    const token = parsed.data.token
    if (tooShortToRedact(token)) return failed(set, 400, TOKEN_TOO_SHORT)
    await retireSecrets([token])
    if (id === 'slack') {
      const linked = fakeConnectors() ? fakeSlackRecord(token) : await connectSlack(token, deps)
      if ('error' in linked) return failed(set, 400, redactProviderText(linked.error, [token]))
      await writeConnector('slack', { ...linked, by })
    } else {
      const linked = fakeConnectors() ? fakeGitHubRecord(token) : await connectGitHub(token, deps)
      if ('error' in linked) return failed(set, 400, redactProviderText(linked.error, [token]))
      await writeConnector('github', { ...linked, by })
    }
    await pickRoles(id, parsed.data.roles)
    await audit(principalOf(request), 'connector-connect', { connector: entryOf(id).name, roles: parsed.data.roles })
    return { connector: await viewOf(id) }
  }

  const api = new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(({ request, set }) => sentTurnToken(request) ? failed(set, 403, APPS_PEOPLE_ONLY) : undefined)
    .get('/api/connectors', async ({ request }) => {
      const principal = principalOf(request)
      const [policy, cards] = await Promise.all([readPolicy(), views()])
      if (principal.role !== 'admin') {
        const role = principal.role
        return { connectors: cards.map(({ id, name, mono, tone, status, what }) => ({ id, name, mono, tone, status, what, personal: true, access: Object.fromEntries(entryOf(id).rows.map(row => [row, policy[role].apps[row] ?? 'off'])) })) }
      }
      const byApp = await users()
      return {
        connectors: cards.map(card => ({
          ...card,
          personal: true,
          rows: entryOf(card.id).rows.map(row => ({ row, ...ROW_LABELS[row], access: Object.fromEntries(MEMBER_ROLES.map(role => [role, policy[role].apps[row] ?? 'off'])) as Record<MemberRole, Access> })),
          bots: byApp.get(card.id) ?? [],
        })),
      }
    })
    .get('/api/connectors/:id', async ({ params, set }) => {
      const entry = CATALOG.find(candidate => candidate.id === params.id)
      if (entry === undefined) return failed(set, 404, `There’s no connector called ${params.id}.`)
      return { connector: await viewOf(entry.id) }
    })
    .get('/api/connectors/slack/manifest', async () => new Response(slackManifest([await redirectFor('slack', { port: deps.port, address: shikidanAddress })]), { headers: { 'content-type': 'text/plain; charset=utf-8' } }))
    .get('/api/connectors/slack/app', async () => ({ clientId: (await readConnectorTokens()).slackApp?.clientId ?? null }))
    .put('/api/connectors/slack/app', async ({ body, request, set }) => {
      const parsed = slackAppBody.safeParse(body)
      if (!parsed.success) return failed(set, 400, 'Send the Slack app’s Client ID and Client secret.')
      rememberSecrets(configDir(), [parsed.data.clientSecret])
      await writeConnector('slackApp', parsed.data)
      await audit(principalOf(request), 'connector-slack-app', { connector: 'Slack' })
      return { clientId: parsed.data.clientId }
    })
    .get('/api/connectors/address', async () => ({ address: await shikidanAddress() }))
    .put('/api/connectors/address', async ({ body, request, set }) => {
      const parsed = addressBody.safeParse(body)
      const address = parsed.success && parsed.data.address !== null ? readAddress(parsed.data.address) : null
      if (!parsed.success || (parsed.data.address !== null && address === null)) return failed(set, 400, ADDRESS_SHAPE)
      await writeConfig({ address })
      await audit(principalOf(request), 'connector-address', { address })
      return { address }
    })
    .post('/api/connectors/slack', connect('slack'))
    .post('/api/connectors/github', connect('github'))
    .post('/api/connectors/drive/start', async ({ body, request, set }) => {
      if (proxied(request) || !onLocalHost(request, deps.port())) return failed(set, 409, DRIVE_HERE)
      const parsed = driveBody.safeParse(body)
      if (!parsed.success) return failed(set, 400, DRIVE_SHAPE)
      await retireSecrets([parsed.data.clientSecret])
      const { verifier, challenge } = pkcePair()
      const { userId, via } = principalOf(request)
      const state = pending.put({ verifier, clientId: parsed.data.clientId, clientSecret: parsed.data.clientSecret, by: userId, via, roles: parsed.data.roles, epoch: sharedDisconnectEpoch('drive'), serviceEpoch: serviceDisconnectEpoch('drive') })
      return { url: driveSignInUrl({ clientId: parsed.data.clientId, port: deps.port(), state, challenge }) }
    })
    .put('/api/connectors/drive/drives', async ({ body, request, set }) => {
      const parsed = namesBody.safeParse(body)
      if (!parsed.success) return failed(set, 400, NAMES_SHAPE)
      const drive = (await readConnectorTokens()).drive
      if (drive === undefined) return failed(set, 409, DRIVE_NOT_CONNECTED)
      const unknown = parsed.data.names.find(name => !drive.drives.some(known => known.name === name))
      if (unknown !== undefined) return failed(set, 400, `There’s no shared drive called ${unknown}.`)
      await updateConnector('drive', record => ({ ...record, drives: record.drives.filter(known => parsed.data.names.includes(known.name)) }))
      await audit(principalOf(request), 'connector-drives', { connector: 'Google Drive', drives: parsed.data.names })
      return { connector: await viewOf('drive') }
    })
    .delete('/api/connectors/:id', async ({ params, request, set }) => {
      const refusal = disconnectRefusal(params.id)
      if (refusal !== null) return failed(set, 409, refusal)
      const entry = CATALOG.find(candidate => candidate.id === params.id)
      if (entry === undefined) return failed(set, 404, `There’s no connector called ${params.id}.`)
      await disconnectShared(entry.id as Exclude<ConnectorId, 'clickup'>, deps)
      await audit(principalOf(request), 'connector-disconnect', { connector: entry.name })
      return { ok: true }
    })

  const saveUnlessDisconnected = (record: NonNullable<ConnectorTokens['drive']>, entry: PendingSignIn): Promise<boolean> => withCredentialLock(async () => {
    if (sharedDisconnectEpoch('drive') !== entry.epoch || serviceDisconnectEpoch('drive') !== entry.serviceEpoch) return false
    await writeConnectorUnlocked('drive', record)
    return true
  })

  const callback = new Elysia().get('/connect/drive/callback', async ({ request, server }) => {
    if (sentTurnToken(request)) return new Response(APPS_PEOPLE_ONLY, { status: 403, headers: PAGE_HEADERS })
    const query = new URL(request.url).searchParams
    const state = query.get('state')
    const shared = state !== null && state !== '' && pending.has(state)
    if (!shared && request.method === 'GET' && deps.signIns.peek(state ?? '') !== null) return personalCallback(deps.signIns, 'drive', request)
    if (!loopbackPageAllowed(request, server)) return new Response('local access only', { status: 403, headers: PAGE_HEADERS })
    const entry: PendingSignIn | null = state === null || state === '' ? null : pending.take(state)
    if (entry === null) return callbackPage(400, PAGES.stale)
    const error = query.get('error')
    if (error === 'access_denied') return callbackPage(400, PAGES.denied)
    const code = query.get('code')
    if (error !== null || code === null || code === '') return callbackPage(400, PAGES.refused)
    const record = await finishDriveSignIn({ code, pending: entry, port: deps.port() }, deps)
    if ('error' in record) {
      if (record.tokens !== undefined) {
        await retireSecrets([record.tokens.accessToken, record.tokens.refreshToken])
        await revokeDriveIfUnheld(record.tokens.refreshToken, { ...entry, ...record.tokens, expiresAt: 0, as: '', drives: [], connectedAt: 0 }, deps)
      }
      return callbackPage(400, PAGES.refused)
    }
    if (!(await saveUnlessDisconnected(record, entry))) {
      await retireSecrets([record.accessToken, record.refreshToken])
      await revokeDriveIfUnheld(record.refreshToken, record, deps)
      return callbackPage(409, 'A disconnect or another sign-in happened meanwhile. Sign in again.')
    }
    await pickRoles('drive', entry.roles)
    await audit({ userId: entry.by, via: entry.via }, 'connector-connect', { connector: 'Google Drive', roles: entry.roles, drives: record.drives.map(drive => drive.name) })
    return callbackPage(200, PAGES.connected)
  })

  return new Elysia().use(api).use(callback)
}
