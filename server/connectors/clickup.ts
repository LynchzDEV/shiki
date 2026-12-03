import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { SourceDeps } from '../queue-source'
import { redactProviderText } from '../log-redaction'
import { configDir } from '../secrets'
import { PERSONAL_TOKEN } from '../plugins/manifest'
import { getSetting } from '../plugins/settings'
import { ConnectorSignedOut, INPUTS, NoAnswerError, externalText, taskIdOf } from './catalog'
import { clearFailure, markFailure, readConnectorTokens, type ClickUpStatus } from './token-store'

export type PluginCaller = { installed(id: string): boolean; enabled(id: string): boolean; capabilities?(id: string): readonly string[]; call(id: string, method: string, params: unknown): Promise<unknown> }
export type ClickUpLogin = { token: string; mark: (message: string) => Promise<void> } | null

export const CLICKUP_PLUGIN = 'clickup-board'
const TOKEN_REJECTED = "ClickUp didn't accept this token"
const NO_TOKEN = 'Connect ClickUp first'
export const UPDATE_CLICKUP = 'Update the ClickUp plugin to use your own ClickUp login.'
const SIGNED_OUT = 'ClickUp is signed out'
const NOT_CONNECTED = 'ClickUp isn’t connected'

const checkResult = z.object({ ok: z.literal(true), user: z.object({ username: z.string(), email: z.string() }), workspace: z.string().optional() })
const dossierResult = z.object({ markdown: z.string() })
const commentResult = z.object({ url: z.string().max(2048) })
const listResult = z.object({ id: z.string().regex(/^\d{1,20}$/), name: z.string().max(500) })
const createResult = z.object({ id: z.string().max(200), url: z.string().max(2048) })

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

export const personalTokenSupported = (runtime: PluginCaller): boolean => runtime.capabilities?.(CLICKUP_PLUGIN).includes(PERSONAL_TOKEN) === true

async function callPlugin<T>(runtime: PluginCaller, method: string, params: Record<string, unknown>, schema: z.ZodType<T>, login: ClickUpLogin = null): Promise<T> {
  if (login !== null && !personalTokenSupported(runtime)) throw new Error(UPDATE_CLICKUP)
  const sent = login === null ? params : { ...params, token: login.token, personal: true }
  const parsed = schema.safeParse(await runtime.call(CLICKUP_PLUGIN, method, sent))
  if (!parsed.success) throw new Error(`${CLICKUP_PLUGIN} returned an unexpected ${method} result`)
  return parsed.data
}

const pluginTokenTag = async (): Promise<string> => {
  const token = await getSetting(CLICKUP_PLUGIN, 'token')
  return token === null ? 'none' : createHash('sha256').update(token).digest('hex').slice(0, 16)
}

const serverTagOf = (login: ClickUpLogin): Promise<string | undefined> => login === null ? pluginTokenTag() : Promise.resolve(undefined)

const markedOf = (error: unknown): string | null => {
  const message = messageOf(error)
  return message === TOKEN_REJECTED ? SIGNED_OUT : message === NO_TOKEN ? NOT_CONNECTED : null
}

async function recorded(error: unknown, dir: string, login: ClickUpLogin, usedTag: string | undefined): Promise<unknown> {
  const marked = markedOf(error)
  if (marked === null) return error
  await (login === null ? markFailure('clickup', marked, dir, usedTag === undefined ? undefined : { tag: usedTag, current: pluginTokenTag }) : login.mark(marked))
  return new ConnectorSignedOut(marked)
}

export async function checkClickupToken(runtime: PluginCaller, token: string): Promise<{ as: string; what: string } | { error: string }> {
  if (!pluginOn(runtime)) return { error: 'Install and turn on the ClickUp plugin first.' }
  try {
    const checked = await callPlugin(runtime, 'token.check', {}, checkResult, { token, mark: async () => {} })
    return { as: checked.user.email || checked.user.username, what: checked.workspace ? `Workspace: ${checked.workspace}` : '' }
  } catch (error) {
    return { error: `Sign-in failed: ${redactProviderText(messageOf(error), [token]).replace(/\.$/, '')}.` }
  }
}

export async function clickupCaller(deps: SourceDeps): Promise<PluginCaller> {
  const plugin = await deps.installed(CLICKUP_PLUGIN)
  const ours = (id: string) => id === CLICKUP_PLUGIN && plugin !== null
  return {
    installed: ours,
    enabled: id => ours(id) && plugin!.enabled,
    capabilities: id => ours(id) ? plugin!.capabilities ?? [] : [],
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
async function recordedFailure(dir: string): Promise<string | undefined> {
  const stored = (await readConnectorTokens(dir)).clickup
  if (stored?.failure === undefined) return undefined
  return stored.tokenTag === undefined || stored.tokenTag === await pluginTokenTag() ? stored.failure.message : undefined
}

export type ClickUpStatusCache = { status(runtime: PluginCaller, dir?: string): Promise<ClickUpStatus>; forget(): void }

export function createClickupStatusCache(clock: () => number = Date.now): ClickUpStatusCache {
  let held: { at: number; failure: string | undefined; status: ClickUpStatus } | null = null
  let checking: Promise<ClickUpStatus> | null = null
  const check = async (runtime: PluginCaller, dir: string) => {
    try {
      const { status, current } = await checkedStatus(runtime, dir)
      held = current ? { at: clock(), failure: await recordedFailure(dir), status } : null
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

type Checked = { status: ClickUpStatus; current: boolean }

async function checkStatus(runtime: PluginCaller, dir: string, recheck: boolean): Promise<Checked> {
  const usedTag = await pluginTokenTag()
  const answer = await callPlugin(runtime, 'token.check', {}, checkResult).then(checked => ({ checked }), (error: unknown) => ({ error }))
  const current = await pluginTokenTag() === usedTag
  if (!current && recheck) return checkStatus(runtime, dir, false)
  if ('checked' in answer) {
    if (current) await clearFailure('clickup', dir, usedTag)
    return { current, status: { status: 'connected', as: answer.checked.user.email || answer.checked.user.username || null, what: answer.checked.workspace ? `Workspace: ${answer.checked.workspace}` : '' } }
  }
  const marked = markedOf(answer.error)
  if (marked === null) return { current, status: { status: 'connected', as: null, what: '' } }
  if (current) await markFailure('clickup', marked, dir, { tag: usedTag, current: pluginTokenTag })
  return { current, status: marked === SIGNED_OUT ? { status: 'signed-out' } : { status: 'not-connected', reason: 'settings' } }
}

function checkedStatus(runtime: PluginCaller, dir: string): Promise<Checked> {
  return pluginOn(runtime) ? checkStatus(runtime, dir, true) : Promise.resolve({ status: PLUGIN_OFF, current: true })
}

export async function clickupStatus(runtime: PluginCaller, dir = configDir()): Promise<ClickUpStatus> {
  return (await checkedStatus(runtime, dir)).status
}

export async function clickupPreCheck(input: Record<string, unknown>, runtime: PluginCaller, dir = configDir(), login: ClickUpLogin = null): Promise<{ error: string } | { extra: { listName: string }; input: Record<string, unknown> }> {
  const parsed = INPUTS.clickup_create_task.parse(input)
  const usedTag = await serverTagOf(login)
  try {
    const list = await callPlugin(runtime, 'connector.list', { list: parsed.list }, listResult, login)
    return { extra: { listName: list.name }, input: { ...parsed, list: list.id } }
  } catch (error) {
    return { error: redactProviderText(messageOf(await recorded(error, dir, login, usedTag)), login === null ? [] : [login.token]) }
  }
}

async function send(action: string, input: Record<string, unknown>, runtime: PluginCaller, login: ClickUpLogin): Promise<string> {
  switch (action) {
    case 'clickup_read_task': {
      const taskId = taskIdOf(INPUTS.clickup_read_task.parse(input).task)!
      return externalText('clickup', taskId, (await callPlugin(runtime, 'task.dossier', { taskId }, dossierResult, login)).markdown)
    }
    case 'clickup_comment': {
      const { task, text } = INPUTS.clickup_comment.parse(input)
      const taskId = taskIdOf(task)!
      return externalText('clickup', taskId, `Commented on ${taskId} in ClickUp: ${(await callPlugin(runtime, 'connector.comment', { taskId, text }, commentResult, login)).url}`)
    }
    case 'clickup_create_task': {
      const { list, name, description } = INPUTS.clickup_create_task.parse(input)
      return externalText('clickup', list, `Created ${name} in ClickUp: ${(await callPlugin(runtime, 'connector.create', { listId: list, name, description }, createResult, login)).url}`)
    }
    default: throw new Error(`ClickUp has no action ${action}.`)
  }
}

export async function clickupAction(action: string, input: Record<string, unknown>, runtime: PluginCaller, dir = configDir(), login: ClickUpLogin = null): Promise<string> {
  const usedTag = await serverTagOf(login)
  try {
    return await send(action, input, runtime, login)
  } catch (error) {
    throw await recorded(error, dir, login, usedTag)
  }
}
