import { Elysia } from 'elysia'
import { z } from 'zod'
import { gate, openNow, principalOf, staleOpen, type Principal } from '../gate'
import { botUsableBy } from '../bots'
import { botOwnerOf, firstAdminNow, CHAT_OWNER_ONLY, GROUP_NO_AGENTS, canWriteChat, chatFree, requestReader, runSource, runStartSource, sourceLink, stopsUnseen, terminalLinkOf } from '../ownership'
import { liveSignal } from '../live-connections'
import { fromBrowser } from '../local-access'
import { BUILTIN_AGENTS, CONNECTION_PRESETS, connectionSchema, createConnectionStore, type AgentConnection } from '../agent-connections'
import { modelDiscovery, spawnBridge, type ModelDiscovery } from '../model-discovery'
import { listModels } from '../models'
import { modelsCache } from './models'
import { composeWorkflowPrompt, identifier, workflowSchema, type WorkflowStore } from '../workflows'
import { addsAttachments, type WorkflowBuilder } from '../workflow-builder'
import { RUN_LABEL_MAX, RunActionError, type ApprovalContext, type BotGuard, type WorkflowRun, type WorkflowRunner } from '../workflow-runner'
import { type AppConfig, readConfig } from '../secrets'
import { eventStreamResponse, type RunEvents } from '../run-events'
import { scopeSnapshot, versionView } from '../run-view'
import type { JobRecord } from '../jobs'
import { logEvent } from '../log-events'
import { holdsSecret, logSecrets, parsedLogRedactor, redactAll, redactedHead } from '../log-redaction'
import { ASKED_NO_JOBS, turnPrincipal } from '../turn-tokens'
import { UPDATING, updateHeld } from '../self-update'

const changeBody = z.object({ graph: z.unknown(), reason: z.string().trim().min(1).max(500), scopeGrew: z.boolean().optional() })
const sessionBody = z.object({ chat: z.string().min(1).max(200).optional(), terminalId: identifier.optional(), version: z.number().int().min(1).optional() }).default({})
function approvalContext(request: Request, body: unknown): ApprovalContext {
  const { version, ...session } = sessionBody.parse(body ?? {})
  return fromBrowser(request) ? { via: 'drawer', ...(version ? { version } : {}) } : { via: 'conversation', ...session, ...(version ? { version } : {}) }
}

const STOPPABLE = new Set(['running', 'paused', 'awaiting-approval'])
export const PRIVATE_RUN_SAVE = 'A run started from a chat stays private, so it can’t be saved as a shared workflow.'

async function labelledFromRequest(body: unknown): Promise<unknown> {
  const request = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).request : undefined
  if (typeof request !== 'string') return body
  const secrets = await logSecrets()
  return holdsSecret(request, secrets) ? { ...(body as object), label: redactedHead(request.split('\n').map(line => line.trim()).find(Boolean) ?? '', RUN_LABEL_MAX, secrets) } : body
}

const publicRun = async (run: WorkflowRun) => (await parsedLogRedactor())({ ...run, versions: run.versions.map(versionView) })

function workflowIdFor(label: string, runId: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const prefixed = !slug ? `flow-${runId.slice(0, 8)}` : /^[0-9]/.test(slug) ? `flow-${slug}` : slug
  return prefixed.slice(0, 64).replace(/-+$/, '')
}

async function workflowExists(store: WorkflowStore, id: string): Promise<boolean> {
  try { await store.get(id); return true }
  catch (error) { if ((error as Error).message === 'Workflow not found') return false; throw error }
}

const PROBE_TIMEOUT_MS = 35_000

function rolesUsing(id: string, config: AppConfig): string[] {
  return [...Object.entries(config.roles).filter(([, role]) => role.engine === id).map(([name]) => name), ...(config.fallback?.engine === id ? ['fallback'] : [])]
}

async function saveConnection(connections: ReturnType<typeof createConnectionStore>, discovery: ModelDiscovery, body: unknown): Promise<AgentConnection> {
  const parsed = connectionSchema.safeParse(body)
  const endpoint = parsed.success && parsed.data.adapter === 'opencode' && parsed.data.baseUrl && parsed.data.models.length === 0 ? parsed.data : null
  if (!endpoint) {
    const saved = await connections.save(body)
    discovery.refreshLater(saved)
    return saved
  }
  const models = await discovery.endpoint(endpoint).catch((error: Error) => { throw new Error(`Couldn't list models from ${endpoint.baseUrl}: ${error.message}. Add at least one model ID.`) })
  if (!models.length) throw new Error(`Couldn't list models from ${endpoint.baseUrl}: it returned no models. Add at least one model ID.`)
  const saved = await connections.save(body)
  await discovery.record(saved.id, models)
  return saved
}

export const botStartable = (principal: Principal): BotGuard => bot =>
  botUsableBy(bot, principal.role) && (bot.kind !== 'personal' || openNow(principal) || botOwnerOf(bot, firstAdminNow()) === principal.userId)

export function studioRoutes(store: WorkflowStore, runner: WorkflowRunner, builder?: WorkflowBuilder, events?: RunEvents, jobs?: () => JobRecord[], discovery: ModelDiscovery = modelDiscovery()) {
  const connections = createConnectionStore()
  async function refuseNewCommands(workflow: unknown): Promise<void> {
    const parsed = workflowSchema.safeParse(workflow)
    if (!parsed.success) return
    const saved = await store.list()
    const current = saved.find(item => item.id === parsed.data.id)
    if (JSON.stringify(parsed.data.land) !== JSON.stringify(current?.land ?? [])) throw new Error('Land stages can only be added in Studio')
    const loosened = current?.nodes.some(before => {
      const after = parsed.data.nodes.find(node => node.id === before.id)
      return after !== undefined && ((before.denyTools ?? []).some(tool => !(after.denyTools ?? []).includes(tool)) || (before.toolless === true && after.toolless !== true))
    })
    if (loosened) throw new Error('Tool limits on a saved workflow can only be loosened in Studio')
    const approved = saved.flatMap(item => item.nodes)
    if (parsed.data.nodes.some(node => addsAttachments(node, approved))) throw new Error('A new tool, skill or check can only be added in Studio. Reuse ones that a saved workflow already has.')
  }
  const runAccess = async ({ params, request, route, set }: { params?: Record<string, string | undefined>; request: Request; route: string; set: { status?: number | string } }) => {
    if (params?.id === undefined || !route.startsWith('/api/studio/runs/:id')) return
    const principal = principalOf(request)
    const reader = await requestReader(request)
    if (reader === null) return
    const run = runner.get(params.id)
    const readable = run !== undefined && reader.run(run)
    if (readable) return
    if (route === '/api/studio/runs/:id/stop' && stopsUnseen(principal)) {
      if (run !== undefined && STOPPABLE.has(run.status)) await runner.stop(params.id).catch(() => undefined)
      return { ok: true }
    }
    set.status = 404
    return { error: 'Run not found' }
  }
  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(runAccess)
    .onAfterHandle(({ params, request, route, set }) => {
      if (params?.id === undefined || !route.startsWith('/api/studio/runs/:id') || !staleOpen(request)) return
      set.status = 404
      return { error: 'Run not found' }
    })
    .onError(({ error, set }) => {
      set.status = error instanceof RunActionError ? error.status : 400
      return { error: error instanceof Error ? error.message : 'Studio request failed' }
    })
    .get('/api/studio/drafts', () => ({ draft: builder?.current() ?? null }))
    .post('/api/studio/drafts', ({ body }) => { if (!builder) throw new Error('Workflow designer unavailable'); return builder.start(body) })
    .get('/api/studio/drafts/:id', ({ params }) => { if (!builder) throw new Error('Workflow designer unavailable'); return builder.get(params.id) })
    .post('/api/studio/drafts/:id/stop', ({ params }) => { if (!builder) throw new Error('Workflow designer unavailable'); return builder.stop(params.id) })
    .get('/api/studio/workflows', async () => ({ workflows: await store.list(), selected: await store.selected(), design: await store.design() }))
    .post('/api/studio/workflows', async ({ body, request }) => {
      const input = z.object({ workflow: z.unknown(), expectedRevision: z.string().optional() }).parse(body)
      if (!fromBrowser(request)) await refuseNewCommands(input.workflow)
      return store.save(input.workflow, input.expectedRevision)
    })
    .get('/api/studio/workflows/:id/revisions', async ({ params }) => ({ revisions: await store.revisions(params.id) }))
    .post('/api/studio/default', async ({ body }) => {
      const input = z.union([z.object({ design: z.literal(true) }), z.object({ id: identifier, revision: identifier })]).parse(body)
      if ('design' in input) await store.setDesignDefault()
      else await store.setDefault(input.id, input.revision)
      return { ok: true }
    })
    .get('/api/studio/policy', () => store.policy())
    .get('/api/studio/policy/revisions', async () => ({ revisions: await store.policyRevisions() }))
    .post('/api/studio/policy', async ({ body }) => store.savePolicy(z.object({ template: z.string() }).parse(body).template))
    .post('/api/studio/preview', async ({ body }) => {
      const input = z.object({ id: identifier, revision: identifier, nodeId: identifier, request: z.string().max(32000) }).parse(body)
      const graph = await store.get(input.id, input.revision)
      const node = graph.nodes.find(node => node.id === input.nodeId)
      if (!node) throw new Error('Node not found')
      return { prompt: composeWorkflowPrompt(await store.policy(), graph, node, input.request, []) }
    })
    .get('/api/studio/connections', async () => {
      const saved = await connections.list()
      const models = await listModels({ discovery })
      const discovered = await Promise.all(saved.map(async connection => [connection.id, connection.adapter === 'cli' ? null : await discovery.read(connection.id)] as const))
      return { builtins: BUILTIN_AGENTS, connections: saved, presets: CONNECTION_PRESETS, models, roles: (await readConfig()).roles, discovery: Object.fromEntries(discovered) }
    })
    .post('/api/studio/connections', async ({ body }) => { const saved = await saveConnection(connections, discovery, body); modelsCache.invalidate(); return saved })
    .delete('/api/studio/connections/:id', async ({ params, set }) => {
      const users = BUILTIN_AGENTS.includes(params.id as typeof BUILTIN_AGENTS[number]) ? [] : rolesUsing(params.id, await readConfig())
      if (users.length) { set.status = 409; return { error: `Connection "${params.id}" is in use by: ${users.join(', ')}. Give those to another AI first (shiki roles set <role> <ai>).` } }
      await connections.remove(params.id)
      await discovery.forget(params.id)
      modelsCache.invalidate()
      return { ok: true }
    })
    .post('/api/studio/connections/:id/models/refresh', async ({ params }) => {
      const connection = await connections.get(params.id)
      if (connection.adapter === 'cli') throw new Error("This connection can't report its models; list them in its settings.")
      const state = await discovery.refresh(connection)
      modelsCache.invalidate()
      return state
    })
    .post('/api/studio/connections/:id/probe', async ({ params }) => {
      const connection = await connections.get(params.id)
      if (connection.adapter === 'cli') throw new Error('CLI connections do not advertise protocol capabilities')
      const events = await spawnBridge({ connection, prompt: '', probe: true }, PROBE_TIMEOUT_MS)
      return events.find(event => event.type === logEvent('capabilities')) ?? { error: 'Agent did not advertise capabilities' }
    })
    .get('/api/studio/events', async ({ query, request }) => {
      if (!events || !jobs) throw new Error('Live updates unavailable')
      const scope = { chat: query.chat || undefined, terminal: query.terminal || undefined, run: query.run || undefined }
      return eventStreamResponse(events, async () => {
        const reader = await requestReader(request)
        return (await parsedLogRedactor())(scopeSnapshot(runner.list().filter(run => reader === null || reader.run(run)), jobs().filter(job => reader === null || reader.job(job)), scope))
      }, liveSignal(request))
    })
    .get('/api/studio/runs', async ({ query, request }) => {
      const reader = await requestReader(request)
      const redact = await parsedLogRedactor()
      return redact({ runs: runner.list()
      .filter(run => reader === null || reader.run(run))
      .filter(run => (!query.chat || run.chatId === query.chat) && (!query.terminal || run.terminalId === query.terminal))
      .map(run => ({ id: run.id, label: run.label, status: run.status, error: run.error, workflowName: run.workflow.name, revision: run.workflow.revision, currentNodeId: run.currentNodeId, workingNodeIds: run.tokens.filter(token => token.state === 'working').map(token => token.nodeId), createdAt: run.createdAt, origin: run.origin, pending: run.versions.some(version => version.state === 'pending') })) })
    })
    .post('/api/studio/runs', async ({ body, request, set }) => {
      const getJob = (id: string) => jobs?.().find(job => job.id === id)
      const principal = await turnPrincipal(request, getJob)
      if (principal !== null && principal !== 'invalid' && getJob(principal.turn)?.askChat !== undefined) { set.status = 403; return { error: ASKED_NO_JOBS } }
      const payload = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
      const root = typeof payload.chat === 'string' ? getJob(payload.chat) : undefined
      const terminal = typeof payload.terminalId === 'string' ? terminalLinkOf(payload.terminalId) : undefined
      const person = principalOf(request)
      const reader = await requestReader(request)
      if (reader !== null) {
        if (payload.chat !== undefined && (root === undefined || !reader.job(root))) { set.status = 404; return { error: 'job not found' } }
        if (payload.terminalId !== undefined && (terminal === undefined || !reader.terminal(terminal))) { set.status = 404; return { error: 'terminal not found' } }
      }
      if (root?.group !== undefined) { set.status = 409; return { error: GROUP_NO_AGENTS } }
      if (root !== undefined && !canWriteChat(person, root, null)) { set.status = 403; return { error: CHAT_OWNER_ONLY } }
      const source = reader === null ? {} : runStartSource(root, terminal)
      if (source === 'conflict') { set.status = 409; return { error: "Start the run from that terminal's own chat." } }
      if (principal === null && updateHeld()) { set.status = 503; return { error: UPDATING } }
      const run = await runner.start(await labelledFromRequest(body), { startedByUser: fromBrowser(request), canUseBot: botStartable(person), ...source })
      if (!staleOpen(request)) return publicRun(run)
      set.status = 404
      return { error: 'job not found' }
    })
    .get('/api/studio/runs/:id', ({ params, set }) => {
      const run = runner.get(params.id)
      if (!run) { set.status = 404; return { error: 'Run not found' } }
      return publicRun(run)
    })
    .post('/api/studio/runs/:id/approve', ({ params, body, request }) => runner.approve(params.id, approvalContext(request, body)).then(publicRun))
    .post('/api/studio/runs/:id/reject', ({ params, body, request }) => runner.reject(params.id, approvalContext(request, body)).then(publicRun))
    .get('/api/studio/runs/:id/steps/:nodeId', async ({ params }) => (await parsedLogRedactor())(runner.waitingStep(params.id, params.nodeId)))
    .post('/api/studio/runs/:id/steps/:nodeId', ({ params, body, request }) => runner.report(params.id, params.nodeId, body, approvalContext(request, body)).then(publicRun))
    .post('/api/studio/runs/:id/steps/:nodeId/remind', ({ params, request }) => {
      if (!fromBrowser(request)) throw new RunActionError('Remind from the drawer', 403)
      return runner.remind(params.id, params.nodeId).then(publicRun)
    })
    .post('/api/studio/runs/:id/changes',({ params, body, request }) => runner.propose(params.id, changeBody.parse(body), approvalContext(request, body)).then(publicRun))
    .post('/api/studio/runs/:id/save', async ({ params, request }) => {
      if (!fromBrowser(request)) throw new RunActionError('Save from the drawer', 403)
      const run = runner.get(params.id)
      if (!run) throw new RunActionError('Run not found', 404)
      if (!openNow(principalOf(request)) && !chatFree(runSource(run, sourceLink.job))) throw new RunActionError(PRIVATE_RUN_SAVE, 409)
      const name = redactAll(run.label, await logSecrets())
      const id = workflowIdFor(name, run.id)
      if (await workflowExists(store, id)) throw new RunActionError('A workflow with that name exists', 409)
      const { revision: _revision, createdAt: _createdAt, ...graph } = run.workflow
      return store.save({ ...graph, id, name })
    })
    .post('/api/studio/runs/:id/pause', ({ params }) => runner.pause(params.id).then(publicRun))
    .post('/api/studio/runs/:id/resume', ({ params }) => runner.resume(params.id).then(publicRun))
    .post('/api/studio/runs/:id/stop', ({ params }) => runner.stop(params.id).then(publicRun))
    .post('/api/studio/runs/:id/retry', ({ params }) => runner.retry(params.id).then(publicRun))
    .post('/api/studio/runs/:id/dismiss', ({ params }) => runner.dismiss(params.id).then(publicRun))
}
