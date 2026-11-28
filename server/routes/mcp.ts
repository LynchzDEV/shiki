import { Elysia } from 'elysia'
import { z } from 'zod'

import { removeAppEverywhere } from '../app-grant'
import { auditSettings } from '../audit-log'
import { gate, principalOf } from '../gate'
import type { JobRecord } from '../jobs'
import type { McpPool } from '../mcp-pool'
import { checkSecret, checkServerUrl, McpError, mcpServerId, mcpViews, parseServerLine, serverSpec, statusLabel, type McpSecret, type McpServerView, type McpStore, type ServerSpec } from '../mcp-store'
import { APPS_PEOPLE_ONLY, turnPrincipal } from '../turn-tokens'

export type McpDeps = { store: McpStore; pool: McpPool; port: () => number; getJob: (id: string) => JobRecord | undefined }
type Status = { status?: number | string }

const secret = z.object({ kind: z.enum(['env', 'header']), name: z.string().min(1).max(64), value: z.string().max(8192), treatAs: z.enum(['secret', 'setting']).optional() })
const testBody = z.object({ line: z.string().max(4096), secrets: z.array(secret).max(20).default([]) })
const addBody = testBody.extend({ name: z.string().trim().min(1).max(100) })
const editBody = z.object({ name: z.string().trim().min(1).max(100).optional(), line: z.string().max(4096).optional() })
const secretBody = secret.omit({ name: true })
const SHAPE = 'Send a name and a command or URL.'

class Refused extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

const hasHeader = (secrets: readonly McpSecret[]) => secrets.some(entry => entry.kind === 'header')

export function mcpRoutes(deps: McpDeps): Elysia {
  const { store, pool } = deps

  function checkedSpec(line: string, secrets: readonly McpSecret[]): ServerSpec {
    const spec = parseServerLine(line)
    if ('error' in spec) throw new Refused(400, spec.error)
    const refusal = checkServerUrl(spec, deps.port(), hasHeader(secrets))
    if (refusal !== null) throw new Refused(400, refusal)
    secrets.forEach(checkSecret)
    return spec
  }

  async function tested(spec: ServerSpec, secrets: McpSecret[]) {
    const result = await pool.test(spec, secrets)
    if (!result.ok) throw new Refused(400, `Can’t start or reach it: ${result.error}`)
    return result.tools
  }

  async function existing(id: string) {
    const server = await store.get(id)
    if (server === null) throw new Refused(404, `There’s no server called ${id}.`)
    return server
  }

  const viewOf = async (id: string): Promise<McpServerView> => (await mcpViews(store)).find(view => view.id === id)!

  const audit = (request: Request, action: string, params: Record<string, unknown>) => {
    const principal = principalOf(request)
    return auditSettings({ actor: principal.userId ?? 'owner', action, why: principal.via === 'token' ? 'cli' : 'app', params, result: 'ok' })
  }

  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(async ({ request, set }) => {
      if ((await turnPrincipal(request, deps.getJob)) === null) return
      set.status = 403
      return { error: APPS_PEOPLE_ONLY }
    })
    .onError(({ error, set }) => {
      if (!(error instanceof Refused) && !(error instanceof McpError)) return
      set.status = error instanceof Refused ? error.status : 400
      return { error: error.message }
    })
    .get('/api/mcp', async () => ({ servers: await mcpViews(store) }))
    .post('/api/mcp/test', async ({ body }) => {
      const parsed = testBody.safeParse(body)
      if (!parsed.success) throw new Refused(400, SHAPE)
      return pool.test(checkedSpec(parsed.data.line, parsed.data.secrets), parsed.data.secrets)
    })
    .post('/api/mcp', async ({ body, request, set }) => {
      const parsed = addBody.safeParse(body)
      if (!parsed.success) throw new Refused(400, SHAPE)
      const { name, line, secrets } = parsed.data
      const id = mcpServerId(name)
      if (typeof id !== 'string') throw new Refused(400, id.error)
      if (await store.get(id) !== null) throw new Refused(400, `There’s already a server called ${name}.`)
      const tools = await tested(checkedSpec(line, secrets), secrets)
      const server = await store.add({ name, line, tools, by: principalOf(request).userId, secrets })
      await audit(request, 'mcp-add', { server: server.id, secrets: secrets.map(entry => entry.name) })
      set.status = 201
      return { server: await viewOf(server.id) }
    })
    .put('/api/mcp/:id', async ({ params, body, request }) => {
      const parsed = editBody.safeParse(body)
      if (!parsed.success) throw new Refused(400, SHAPE)
      const server = await existing(params.id)
      const line = parsed.data.line?.trim()
      const moved = line !== undefined && line !== server.line
      const secrets = await store.secrets(server.id)
      const tools = moved ? await tested(checkedSpec(line, secrets), secrets) : undefined
      await store.update(server.id, { ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }), ...(moved ? { line, tools } : {}) })
      if (moved) await pool.stop(server.id)
      await audit(request, 'mcp-edit', { server: server.id, fields: Object.keys(parsed.data) })
      return { server: await viewOf(server.id) }
    })
    .delete('/api/mcp/:id', async ({ params, request }) => {
      const server = await existing(params.id)
      await pool.stop(server.id)
      await removeAppEverywhere(`mcp:${server.id}`)
      await store.remove(server.id)
      await audit(request, 'mcp-remove', { server: server.id })
      return { ok: true }
    })
    .post('/api/mcp/:id/restart', async ({ params }) => {
      const server = await existing(params.id)
      await pool.restart(server.id).catch(() => undefined)
      return { status: statusLabel((await store.get(server.id)) ?? server) }
    })
    .get('/api/mcp/:id/log', async ({ params }) => ({ lines: pool.log((await existing(params.id)).id) }))
    .put('/api/mcp/:id/secrets/:name', async ({ params, body, request }) => {
      const parsed = secretBody.safeParse(body)
      if (!parsed.success) throw new Refused(400, 'Send kind (env or header) and value.')
      const server = await existing(params.id)
      const entry: McpSecret = { ...parsed.data, name: params.name }
      checkSecret(entry)
      const refusal = checkServerUrl(serverSpec(server), deps.port(), entry.kind === 'header')
      if (refusal !== null) throw new Refused(400, refusal)
      await store.setSecret(server.id, entry)
      await pool.stop(server.id)
      await audit(request, 'mcp-secret-set', { server: server.id, name: entry.name, kind: entry.kind })
      return { server: await viewOf(server.id) }
    })
    .delete('/api/mcp/:id/secrets/:name', async ({ params, request }) => {
      const server = await existing(params.id)
      await store.unsetSecret(server.id, params.name)
      await pool.stop(server.id)
      await audit(request, 'mcp-secret-unset', { server: server.id, name: params.name })
      return { server: await viewOf(server.id) }
    })
}
