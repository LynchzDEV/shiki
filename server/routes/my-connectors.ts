import { Elysia } from 'elysia'
import { z } from 'zod'

import { auditSettings } from '../audit-log'
import type { TeamMode } from '../connectors/actor'
import { CATALOG, type ConnectorId } from '../connectors/catalog'
import { checkClickupToken, type PluginCaller } from '../connectors/clickup'
import { connectGitHub } from '../connectors/github'
import { claimClickup } from '../connectors/migrations'
import { personalViews } from '../connectors/personal-views'
import { OWNER_SLOT, slotOf, writePersonal, retireSecrets } from '../connectors/people-store'
import { fakeConnectors, fakeGitHubRecord } from '../connectors/run'
import { disconnectPersonal } from '../connectors/disconnect'
import { gate, principalOf } from '../gate'
import { TOKEN_TOO_SHORT, redactProviderText, tooShortToRedact } from '../log-redaction'
import { APPS_PEOPLE_ONLY, sentTurnToken } from '../turn-tokens'
import { REMOVED_PERSON, signInRoutes, type SignInDeps } from './connector-sign-in'

export type MyConnectorDeps = SignInDeps & { plugins: () => Promise<PluginCaller>; mode: () => TeamMode }

type Status = { status?: number | string }

const TOKEN_SHAPE = 'Paste the token.'
const OWNER_ONLY = 'Only the owner can claim the ClickUp plugin’s token.'
const tokenBody = z.object({ token: z.string().trim().min(1).max(500) })

const failed = (set: Status, status: number, error: string) => {
  set.status = status
  return { error }
}

const nameOf = (id: string): string => CATALOG.find(entry => entry.id === id)?.name ?? id

export function myConnectorsRoutes(deps: MyConnectorDeps) {
  const slotFor = (request: Request): string => slotOf(principalOf(request).userId, deps.mode().firstAdmin)
  const audit = (request: Request, action: string, connector: string) => {
    const principal = principalOf(request)
    return auditSettings({ actor: principal.userId ?? 'owner', action, why: principal.via === 'token' ? 'cli' : 'app', params: { connector, personal: true }, result: 'ok' })
  }
  const views = async (request: Request) => personalViews({ kind: 'person', slot: slotFor(request), owner: slotFor(request) === OWNER_SLOT }, deps.mode(), await deps.plugins())
  const viewOf = async (request: Request, id: ConnectorId) => (await views(request)).find(view => view.id === id)!

  async function linked(id: 'github' | 'clickup', token: string): Promise<{ as: string; what: string } | { error: string }> {
    if (id === 'github') {
      if (fakeConnectors()) return fakeGitHubRecord(token)
      return connectGitHub(token, deps)
    }
    return checkClickupToken(await deps.plugins(), token)
  }

  const connect = (id: 'github' | 'clickup') => async ({ body, request, set }: { body: unknown; request: Request; set: Status }) => {
    const parsed = tokenBody.safeParse(body)
    if (!parsed.success) return failed(set, 400, TOKEN_SHAPE)
    const token = parsed.data.token
    if (tooShortToRedact(token)) return failed(set, 400, TOKEN_TOO_SHORT)
    await retireSecrets([token])
    const checked = await linked(id, token)
    if ('error' in checked) return failed(set, 400, redactProviderText(checked.error, [token]))
    if (!(await writePersonal(slotFor(request), id, { token, as: checked.as, what: checked.what, by: principalOf(request).userId, connectedAt: Date.now() }))) return failed(set, 409, REMOVED_PERSON)
    await audit(request, 'connector-connect', nameOf(id))
    return { connector: await viewOf(request, id) }
  }

  const api = new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(({ request, set }) => sentTurnToken(request) ? failed(set, 403, APPS_PEOPLE_ONLY) : undefined)
    .get('/api/connectors/mine', async ({ request }) => ({ connectors: await views(request), address: await deps.address() }))
    .post('/api/connectors/mine/github', connect('github'))
    .post('/api/connectors/mine/clickup', connect('clickup'))
    .post('/api/connectors/mine/clickup/claim', async ({ request, set }) => {
      if (slotFor(request) !== OWNER_SLOT) return failed(set, 403, OWNER_ONLY)
      const claimed = await claimClickup(await deps.plugins(), principalOf(request).userId)
      if ('error' in claimed) return failed(set, 400, redactProviderText(claimed.error))
      await audit(request, 'connector-claim', 'ClickUp')
      return { connector: await viewOf(request, 'clickup') }
    })
    .delete('/api/connectors/mine/:id', async ({ params, request, set }) => {
      const entry = CATALOG.find(candidate => candidate.id === params.id)
      if (entry === undefined) return failed(set, 404, `There’s no connector called ${params.id}.`)
      await disconnectPersonal(slotFor(request), entry.id, deps)
      await audit(request, 'connector-disconnect', entry.name)
      return { ok: true }
    })

  return new Elysia().use(api).use(signInRoutes(deps, slotFor))
}
