import { fakeEnginesEnabled } from '../engines'
import { readEnv } from '../env'
import { fenceAttr } from '../fence'
import { currentTeam } from '../gate'
import { redactProviderText } from '../log-redaction'
import type { Role } from '../bots'
import { checkedImages, type McpPool, type ToolImage } from '../mcp-pool'
import { TOOL_METHOD_PREFIX, type Who } from '../plugins/runtime-trusted'
import type { ToolRuntime } from '../plugins/runtimes'
import { configDir } from '../secrets'
import { SERVER, actorSlot, askAgain, chatCredential, connectFirst, type Caller, type CredentialOwner, type TeamMode } from './actor'
import { ConnectorSignedOut, actionOf, actionTitle, channelName, externalText, type ConnectorId } from './catalog'
import { UPDATE_CLICKUP, clickupAction, clickupPreCheck, clickupQuickStatus, personalTokenSupported, type ClickUpLogin, type PluginCaller } from './clickup'
import { driveAction } from './drive'
import { githubAction } from './github'
import { OWNER_SLOT, updatePersonal, type PersonalRecord } from './people-store'
import { slackAction, slackPostCheck } from './slack'
import { connectorViews, updateConnectorVersioned, type GitHubRecord, type SlackRecord } from './token-store'

export type RunOutput = string | { text: string; images: ToolImage[] }
export type RunAction = (app: string, action: string, input: Record<string, unknown>, caller: Caller) => Promise<RunOutput>

export const outputText = (output: RunOutput): string => typeof output === 'string' ? output : output.text
export type RunDeps = {
  fetch: typeof fetch; plugins: () => Promise<PluginCaller>; pool?: Pick<McpPool, 'call'>; dir?: string; mode?: () => TeamMode
  pluginTools?: (id: string) => Promise<ToolRuntime>; roleOf?: (userId: string) => Promise<Role | { refused: string }>
}

export class FencedError extends Error {}

export const toolErrorText = (error: unknown): string => error instanceof FencedError ? error.message : fenceAttr(redactProviderText(error instanceof Error ? error.message : String(error)))
const MCP_PREFIX = 'mcp:'
const PLUGIN_PREFIX = 'plugin:'
const UNREADABLE = 'The plugin sent an answer this tool can’t read.'

const FAKE_LINE = '[2025-11-28 08:00 UTC] Lena Park: Renewal is Friday'

export const fakeConnectors = (): boolean => readEnv('FAKE_CONNECTORS') === '1' && fakeEnginesEnabled()

export const fakeSlackRecord = (token: string): Omit<SlackRecord, 'by'> => ({ token, team: 'Kumo', url: 'kumo.slack.com', as: '@shikidan', connectedAt: Date.now() })
export const fakeGitHubRecord = (token: string): Omit<GitHubRecord, 'by'> => ({ token, as: 'kumo-bot', what: 'kumo-co org · 3 repos', connectedAt: Date.now() })

export const modeNow = (): TeamMode => currentTeam()?.mode() ?? { on: false, firstAdmin: null }

function fakeResult(app: ConnectorId, action: string, input: Record<string, unknown>): string {
  const where = typeof input.channel === 'string' ? `#${channelName(input.channel)}` : action
  return externalText(app, where, actionOf(app, action)!.kind === 'read' ? FAKE_LINE : `${actionTitle(app, action, input)}: done with fake connectors, nothing was sent.`)
}

type Usable<K extends ConnectorId> = { record: PersonalRecord[K]; personal: boolean; who: CredentialOwner }

const sameMode = (a: TeamMode, b: TeamMode): boolean => a.on === b.on && a.firstAdmin === b.firstAdmin

async function usable<K extends ConnectorId>(caller: Caller, app: K, deps: RunDeps, dir: string): Promise<Usable<K> | null> {
  const modeOf = deps.mode ?? modeNow
  const mode = modeOf()
  const who = caller.kind === 'server' ? SERVER : actorSlot(caller, mode)
  if (who === null) throw new Error(askAgain(app))
  const credential = await chatCredential(who, app, mode, dir)
  if (who.kind === 'person' && !sameMode(modeOf(), mode)) throw new Error(askAgain(app))
  return 'record' in credential ? { record: credential.record, personal: credential.source === 'personal', who } : null
}

const slotOf = (who: CredentialOwner): string => who.kind === 'person' ? who.slot : ''

const withFailure = (message: string) => <R>(record: R): R => ({ ...record, failure: { at: Date.now(), message } })

function updateUsed<K extends Exclude<ConnectorId, 'clickup'>>(app: K, found: Usable<K>, edit: <R>(record: R) => R, dir: string): Promise<boolean> {
  const version = found.record.credentialVersion
  return found.personal ? updatePersonal(slotOf(found.who), app, version, edit, dir) : updateConnectorVersioned(app, version, edit, dir)
}

async function clickupLogin(caller: Caller, deps: RunDeps, dir: string): Promise<ClickUpLogin> {
  if (caller.kind === 'server') return null
  const found = await usable(caller, 'clickup', deps, dir)
  if (found === null) throw new Error(connectFirst('clickup'))
  return { token: found.record.token, mark: async message => { await updatePersonal(slotOf(found.who), 'clickup', found.record.credentialVersion, withFailure(message), dir) } }
}

function driveSave(found: Usable<'drive'>, dir: string) {
  return async (fresh: { accessToken: string; expiresAt: number }) => { await updateUsed('drive', found, <R>(record: R): R => ({ ...record, ...fresh }), dir) }
}

async function send(app: ConnectorId, action: string, input: Record<string, unknown>, caller: Caller, deps: RunDeps, dir: string): Promise<string> {
  if (app === 'clickup') {
    const plugins = await deps.plugins()
    return clickupAction(action, input, plugins, dir, await clickupLogin(caller, deps, dir))
  }
  const found = await usable(caller, app, deps, dir)
  if (found === null) throw new Error(connectFirst(app))
  try {
    switch (app) {
      case 'slack': return await slackAction(action, input, found.record as SlackRecord, deps)
      case 'github': return await githubAction(action, input, found.record as GitHubRecord, deps)
      case 'drive': return await driveAction(action, input, found.record as PersonalRecord['drive'], { fetch: deps.fetch, save: driveSave(found as Usable<'drive'>, dir) })
    }
  } catch (error) {
    if (error instanceof ConnectorSignedOut) await updateUsed(app, found, withFailure(error.message), dir)
    throw error
  }
}

async function requireLogin(app: ConnectorId, caller: Caller, deps: RunDeps, dir: string): Promise<void> {
  if (caller.kind === 'server' && app === 'clickup') return
  if ((await usable(caller, app, deps, dir)) === null) throw new Error(connectFirst(app))
}

async function pluginWho(app: string, caller: Caller, deps: RunDeps): Promise<Who> {
  const mode = (deps.mode ?? modeNow)()
  if (!mode.on) return { userId: null, role: 'admin', team: false, via: 'bot' }
  const userId = caller.kind !== 'person' ? null : caller.id === OWNER_SLOT ? mode.firstAdmin : caller.id
  if (userId === null || deps.roleOf === undefined) throw new Error(askAgain(app))
  const role = await deps.roleOf(userId)
  if (typeof role === 'object') throw new Error(role.refused)
  return { userId, role, team: true, via: 'bot' }
}

function pluginOutput(app: string, action: string, result: unknown): RunOutput {
  const fenced = (text: string) => externalText(app, action, text)
  if (typeof result === 'string') return fenced(result)
  const shaped = result as { text?: unknown; images?: unknown } | null
  if (typeof shaped?.text !== 'string' || (shaped.images !== undefined && !Array.isArray(shaped.images))) throw new FencedError(UNREADABLE)
  const images = checkedImages((shaped.images ?? []) as unknown[])
  if (typeof images === 'string') throw new FencedError(images)
  return images.length === 0 ? fenced(shaped.text) : { text: fenced(shaped.text), images }
}

async function runPluginTool(app: string, action: string, input: Record<string, unknown>, caller: Caller, deps: RunDeps): Promise<RunOutput> {
  if (deps.pluginTools === undefined) throw new Error('Plugin tools aren’t available here.')
  const who = await pluginWho(app, caller, deps)
  const found = await deps.pluginTools(app.slice(PLUGIN_PREFIX.length))
  if (!found.ok) throw new Error(found.error)
  if (!found.plugin.tools.some(tool => tool.name === action)) throw new Error(`${found.plugin.name} no longer offers ${action}.`)
  const outcome = await found.runtime.call(`${TOOL_METHOD_PREFIX}${action}`, input, who)
  if (!outcome.ok) throw new FencedError(externalText(app, action, outcome.error))
  return pluginOutput(app, action, outcome.result)
}

export function createRunAction(deps: RunDeps): RunAction {
  return async (app, action, input, caller) => {
    if (app.startsWith(PLUGIN_PREFIX)) return runPluginTool(app, action, input, caller, deps)
    if (app.startsWith(MCP_PREFIX)) {
      if (deps.pool === undefined) throw new Error('MCP servers aren’t available here.')
      const result = await deps.pool.call(app.slice(MCP_PREFIX.length), action, input)
      if (result.isError) throw new FencedError(result.text)
      return result.images.length === 0 ? result.text : { text: result.text, images: result.images }
    }
    const known = actionOf(app, action)
    if (known === undefined) throw new Error(`${app} has no action ${action}.`)
    const parsed = known.input.parse(input) as Record<string, unknown>
    const dir = deps.dir ?? configDir()
    if (fakeConnectors()) {
      await requireLogin(known.app, caller, deps, dir)
      return fakeResult(known.app, action, parsed)
    }
    return send(known.app, action, parsed, caller, deps, dir)
  }
}

export type PreCheck = (app: string, action: string, input: Record<string, unknown>, caller: Caller) => Promise<{ error: string } | { extra: Record<string, string>; input: Record<string, unknown> }>

export function createPreCheck(deps: RunDeps): PreCheck {
  const check: PreCheck = async (app, action, input, caller) => {
    const dir = deps.dir ?? configDir()
    const known = actionOf(app, action)
    if (known === undefined) return { extra: {}, input }
    await requireLogin(known.app, caller, deps, dir)
    if (fakeConnectors()) return { extra: {}, input }
    if (known.app === 'clickup' && known.kind === 'write' && caller.kind !== 'server' && !personalTokenSupported(await deps.plugins())) return { error: UPDATE_CLICKUP }
    if (action === 'slack_post_message') {
      const found = await usable(caller, 'slack', deps, dir)
      if (found === null) return { error: connectFirst('slack') }
      const refused = await slackPostCheck(input as { channel: string }, found.record, deps).catch((error: unknown) => toolErrorText(error))
      return refused === null ? { extra: {}, input } : { error: refused }
    }
    if (action === 'clickup_create_task') {
      const plugins = await deps.plugins()
      return clickupPreCheck(input, plugins, dir, await clickupLogin(caller, deps, dir))
    }
    return { extra: {}, input }
  }
  return (app, action, input, caller) => check(app, action, input, caller).catch((error: unknown) => ({ error: toolErrorText(error) }))
}

export type Connected = (app: string, caller: Caller) => Promise<boolean>

export function createConnected(deps: RunDeps): Connected {
  return async (app, caller) => {
    const dir = deps.dir ?? configDir()
    if (caller.kind === 'server' || app.startsWith(MCP_PREFIX)) {
      const views = await connectorViews(dir, await clickupQuickStatus(await deps.plugins(), dir))
      return views.find(view => view.id === app)?.status === 'connected'
    }
    const found = await usable(caller, app as ConnectorId, deps, dir)
    return found !== null && found.record.failure === undefined
  }
}
