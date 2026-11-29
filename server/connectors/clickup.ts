import { z } from 'zod'
import type { SourceDeps } from '../queue-source'
import { configDir } from '../secrets'
import { ConnectorSignedOut, INPUTS, NoAnswerError, externalText, taskIdOf } from './catalog'
import { clearFailure, markFailure, readConnectorTokens, type ClickUpStatus } from './token-store'

export type PluginCaller = { installed(id: string): boolean; enabled(id: string): boolean; call(id: string, method: string, params: unknown): Promise<unknown> }

export const CLICKUP_PLUGIN = 'clickup-board'
const TOKEN_REJECTED = "ClickUp didn't accept this token"
const NO_TOKEN = 'Connect ClickUp first'
const SIGNED_OUT = 'ClickUp is signed out'
const NOT_CONNECTED = 'ClickUp isn’t connected'

const checkResult = z.object({ ok: z.literal(true), user: z.object({ username: z.string(), email: z.string() }), workspace: z.string().optional() })
const dossierResult = z.object({ markdown: z.string() })
const commentResult = z.object({ url: z.string().max(2048) })
const listResult = z.object({ id: z.string().regex(/^\d{1,20}$/), name: z.string().max(500) })
const createResult = z.object({ id: z.string().max(200), url: z.string().max(2048) })

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

async function callPlugin<T>(runtime: PluginCaller, method: string, params: unknown, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await runtime.call(CLICKUP_PLUGIN, method, params))
  if (!parsed.success) throw new Error(`${CLICKUP_PLUGIN} returned an unexpected ${method} result`)
  return parsed.data
}

async function recorded(error: unknown, dir: string): Promise<unknown> {
  const message = messageOf(error)
  const marked = message === TOKEN_REJECTED ? SIGNED_OUT : message === NO_TOKEN ? NOT_CONNECTED : null
  if (marked === null) return error
  await markFailure('clickup', marked, dir)
  return new ConnectorSignedOut(marked)
}

export async function clickupCaller(deps: SourceDeps): Promise<PluginCaller> {
  const plugin = await deps.installed(CLICKUP_PLUGIN)
  const ours = (id: string) => id === CLICKUP_PLUGIN && plugin !== null
  return {
    installed: ours,
    enabled: id => ours(id) && plugin!.enabled,
    async call(id, method, params) {
      if (!ours(id) || !plugin!.enabled) throw new Error(`${id} is not installed`)
      const runtime = await (await deps.runtimes()).getRuntime(plugin!)
      if (!runtime.ok) throw new Error(runtime.error)
      const outcome = await runtime.runtime.call(method, params)
      if (!outcome.ok) throw outcome.status === 504 ? new NoAnswerError(outcome.error) : new Error(outcome.error)
      return outcome.result
    },
  }
}

const STATUS_TTL_MS = 60_000
const PLUGIN_OFF: ClickUpStatus = { status: 'not-connected', reason: 'plugin' }
const pluginOn = (runtime: PluginCaller) => runtime.installed(CLICKUP_PLUGIN) && runtime.enabled(CLICKUP_PLUGIN)
const recordedFailure = async (dir: string) => (await readConnectorTokens(dir)).clickup?.failure?.message

export type ClickUpStatusCache = { status(runtime: PluginCaller, dir?: string): Promise<ClickUpStatus>; forget(): void }

export function createClickupStatusCache(clock: () => number = Date.now): ClickUpStatusCache {
  let held: { at: number; failure: string | undefined; status: ClickUpStatus } | null = null
  let checking: Promise<ClickUpStatus> | null = null
  const check = async (runtime: PluginCaller, dir: string) => {
    try {
      const status = await clickupStatus(runtime, dir)
      held = { at: clock(), failure: await recordedFailure(dir), status }
      return status
    } finally {
      checking = null
    }
  }
  return {
    async status(runtime, dir = configDir()) {
      if (!pluginOn(runtime)) return PLUGIN_OFF
      const failure = await recordedFailure(dir)
      if (held !== null && held.failure === failure && clock() - held.at < STATUS_TTL_MS) return held.status
      checking ??= check(runtime, dir)
      return checking
    },
    forget: () => { held = null },
  }
}

export async function clickupQuickStatus(runtime: PluginCaller, dir = configDir()): Promise<ClickUpStatus> {
  if (!pluginOn(runtime)) return PLUGIN_OFF
  const failure = await recordedFailure(dir)
  if (failure === SIGNED_OUT) return { status: 'signed-out' }
  return failure === NOT_CONNECTED ? { status: 'not-connected', reason: 'settings' } : { status: 'connected', as: null, what: '' }
}

export async function clickupStatus(runtime: PluginCaller, dir = configDir()): Promise<ClickUpStatus> {
  if (!pluginOn(runtime)) return PLUGIN_OFF
  try {
    const checked = await callPlugin(runtime, 'token.check', {}, checkResult)
    await clearFailure('clickup', dir)
    return { status: 'connected', as: checked.user.email || checked.user.username || null, what: checked.workspace ? `Workspace: ${checked.workspace}` : '' }
  } catch (error) {
    const marked = await recorded(error, dir)
    if (!(marked instanceof ConnectorSignedOut)) return { status: 'connected', as: null, what: '' }
    return marked.message === SIGNED_OUT ? { status: 'signed-out' } : { status: 'not-connected', reason: 'settings' }
  }
}

export async function clickupPreCheck(input: Record<string, unknown>, runtime: PluginCaller, dir = configDir()): Promise<{ error: string } | { extra: { listName: string }; input: Record<string, unknown> }> {
  const parsed = INPUTS.clickup_create_task.parse(input)
  try {
    const list = await callPlugin(runtime, 'connector.list', { list: parsed.list }, listResult)
    return { extra: { listName: list.name }, input: { ...parsed, list: list.id } }
  } catch (error) {
    return { error: messageOf(await recorded(error, dir)) }
  }
}

async function send(action: string, input: Record<string, unknown>, runtime: PluginCaller): Promise<string> {
  switch (action) {
    case 'clickup_read_task': {
      const taskId = taskIdOf(INPUTS.clickup_read_task.parse(input).task)!
      return externalText('clickup', taskId, (await callPlugin(runtime, 'task.dossier', { taskId }, dossierResult)).markdown)
    }
    case 'clickup_comment': {
      const { task, text } = INPUTS.clickup_comment.parse(input)
      const taskId = taskIdOf(task)!
      return externalText('clickup', taskId, `Commented on ${taskId} in ClickUp: ${(await callPlugin(runtime, 'connector.comment', { taskId, text }, commentResult)).url}`)
    }
    case 'clickup_create_task': {
      const { list, name, description } = INPUTS.clickup_create_task.parse(input)
      return externalText('clickup', list, `Created ${name} in ClickUp: ${(await callPlugin(runtime, 'connector.create', { listId: list, name, description }, createResult)).url}`)
    }
    default: throw new Error(`ClickUp has no action ${action}.`)
  }
}

export async function clickupAction(action: string, input: Record<string, unknown>, runtime: PluginCaller, dir = configDir()): Promise<string> {
  try {
    return await send(action, input, runtime)
  } catch (error) {
    throw await recorded(error, dir)
  }
}
