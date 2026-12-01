import { Elysia } from 'elysia'
import { z } from 'zod'

import { auditSettings } from '../audit-log'
import { createBotStore, resolveBot, type Bot } from '../bots'
import { CATALOG, ROW_LABELS, type ConnectorId } from '../connectors/catalog'
import { clickupQuickStatus, createClickupStatusCache, type ClickUpStatusCache, type PluginCaller } from '../connectors/clickup'
import { driveSignInUrl, finishDriveSignIn, revokeDrive } from '../connectors/drive'
import { connectGitHub } from '../connectors/github'
import { createPendingSignIns, pkcePair, type PendingSignIn } from '../connectors/oauth'
import { fakeConnectors, fakeGitHubRecord, fakeSlackRecord } from '../connectors/run'
import { disconnectRefusal } from '../connectors/disconnect-rule'
import { connectSlack, revokeSlack, SLACK_MANIFEST } from '../connectors/slack'
import { clearConnector, connectorViews, readConnectorTokens, updateConnector, writeConnector, type ConnectorView } from '../connectors/token-store'
import { gate, loopbackPageAllowed, principalOf, type Principal } from '../gate'
import type { JobRecord } from '../jobs'
import { proxied } from '../local-access'
import { readPolicy, setAccess, type Access } from '../tool-policy'
import { APPS_PEOPLE_ONLY, turnPrincipal } from '../turn-tokens'
import { withSettingsLock } from '../settings-lock'

export type ConnectorDeps = {
  fetch: typeof fetch
  plugins: () => Promise<PluginCaller>
  clickup?: ClickUpStatusCache
  port: () => number
  getJob: (id: string) => JobRecord | undefined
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
    if (id === 'slack') {
      const linked = fakeConnectors() ? fakeSlackRecord(parsed.data.token) : await connectSlack(parsed.data.token, deps)
      if ('error' in linked) return failed(set, 400, linked.error)
      await writeConnector('slack', { ...linked, by })
    } else {
      const linked = fakeConnectors() ? fakeGitHubRecord(parsed.data.token) : await connectGitHub(parsed.data.token, deps)
      if ('error' in linked) return failed(set, 400, linked.error)
      await writeConnector('github', { ...linked, by })
    }
    await pickRoles(id, parsed.data.roles)
    await audit(principalOf(request), 'connector-connect', { connector: entryOf(id).name, roles: parsed.data.roles })
    return { connector: await viewOf(id) }
  }

  const api = new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(async ({ request, set }) => {
      if (request.method === 'GET' || (await turnPrincipal(request, deps.getJob)) === null) return
      return failed(set, 403, APPS_PEOPLE_ONLY)
    })
    .get('/api/connectors', async ({ request }) => {
      const principal = principalOf(request)
      const [policy, cards] = await Promise.all([readPolicy(), views()])
      if (principal.role !== 'admin') {
        const role = principal.role
        return { connectors: cards.map(({ id, name, mono, tone, status, what }) => ({ id, name, mono, tone, status, what, access: Object.fromEntries(entryOf(id).rows.map(row => [row, policy[role].apps[row] ?? 'off'])) })) }
      }
      const byApp = await users()
      return {
        connectors: cards.map(card => ({
          ...card,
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
    .get('/api/connectors/slack/manifest', () => new Response(SLACK_MANIFEST, { headers: { 'content-type': 'text/plain; charset=utf-8' } }))
    .post('/api/connectors/slack', connect('slack'))
    .post('/api/connectors/github', connect('github'))
    .post('/api/connectors/drive/start', ({ body, request, set }) => {
      if (proxied(request) || !onLocalHost(request, deps.port())) return failed(set, 409, DRIVE_HERE)
      const parsed = driveBody.safeParse(body)
      if (!parsed.success) return failed(set, 400, DRIVE_SHAPE)
      const { verifier, challenge } = pkcePair()
      const { userId, via } = principalOf(request)
      const state = pending.put({ verifier, clientId: parsed.data.clientId, clientSecret: parsed.data.clientSecret, by: userId, via, roles: parsed.data.roles })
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
      const tokens = await readConnectorTokens()
      if (!fakeConnectors() && entry.id === 'slack' && tokens.slack !== undefined) await revokeSlack(tokens.slack, deps)
      if (!fakeConnectors() && entry.id === 'drive' && tokens.drive !== undefined) await revokeDrive(tokens.drive, deps)
      await clearConnector(entry.id)
      await audit(principalOf(request), 'connector-disconnect', { connector: entry.name })
      return { ok: true }
    })

  const callback = new Elysia().get('/connect/drive/callback', async ({ request, server }) => {
    if (!loopbackPageAllowed(request, server)) return new Response('local access only', { status: 403, headers: PAGE_HEADERS })
    const query = new URL(request.url).searchParams
    const state = query.get('state')
    const entry: PendingSignIn | null = state === null || state === '' ? null : pending.take(state)
    if (entry === null) return callbackPage(400, PAGES.stale)
    const error = query.get('error')
    if (error === 'access_denied') return callbackPage(400, PAGES.denied)
    const code = query.get('code')
    if (error !== null || code === null || code === '') return callbackPage(400, PAGES.refused)
    const record = await finishDriveSignIn({ code, pending: entry, port: deps.port() }, deps)
    if ('error' in record) return callbackPage(400, PAGES.refused)
    await writeConnector('drive', record)
    await pickRoles('drive', entry.roles)
    await audit({ userId: entry.by, via: entry.via }, 'connector-connect', { connector: 'Google Drive', roles: entry.roles, drives: record.drives.map(drive => drive.name) })
    return callbackPage(200, PAGES.connected)
  })

  return new Elysia().use(api).use(callback)
}
