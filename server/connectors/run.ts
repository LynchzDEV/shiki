import { fakeEnginesEnabled } from '../engines'
import { readEnv } from '../env'
import { fenceAttr } from '../fence'
import type { McpPool } from '../mcp-pool'
import { configDir } from '../secrets'
import { CATALOG, ConnectorSignedOut, actionOf, actionTitle, channelName, externalText, type ConnectorId } from './catalog'
import { clickupAction, clickupPreCheck, clickupQuickStatus, type PluginCaller } from './clickup'
import { driveAction } from './drive'
import { githubAction } from './github'
import { slackAction, slackPostCheck } from './slack'
import { connectorViews, markFailure, readConnectorTokens, updateConnector, type GitHubRecord, type SlackRecord } from './token-store'

export type RunAction = (app: string, action: string, input: Record<string, unknown>) => Promise<string>
export type RunDeps = { fetch: typeof fetch; plugins: () => Promise<PluginCaller>; pool?: Pick<McpPool, 'call'>; dir?: string }

export class FencedError extends Error {}

export const toolErrorText = (error: unknown): string => error instanceof FencedError ? error.message : fenceAttr(error instanceof Error ? error.message : String(error))
const MCP_PREFIX = 'mcp:'

const FAKE_LINE = '[2025-11-28 08:00 UTC] Lena Park: Renewal is Friday'

export const fakeConnectors = (): boolean => readEnv('FAKE_CONNECTORS') === '1' && fakeEnginesEnabled()

export const fakeSlackRecord = (token: string): Omit<SlackRecord, 'by'> => ({ token, team: 'Kumo', url: 'kumo.slack.com', as: '@shikidan', connectedAt: Date.now() })
export const fakeGitHubRecord = (token: string): Omit<GitHubRecord, 'by'> => ({ token, as: 'kumo-bot', what: 'kumo-co org · 3 repos', connectedAt: Date.now() })

function fakeResult(app: ConnectorId, action: string, input: Record<string, unknown>): string {
  const where = typeof input.channel === 'string' ? `#${channelName(input.channel)}` : action
  return externalText(app, where, actionOf(action)!.kind === 'read' ? FAKE_LINE : `${actionTitle(action, input)}: done with fake connectors, nothing was sent.`)
}

async function send(app: ConnectorId, action: string, input: Record<string, unknown>, deps: RunDeps, dir: string): Promise<string> {
  if (app === 'clickup') return clickupAction(action, input, await deps.plugins(), dir)
  const tokens = await readConnectorTokens(dir)
  const missing = () => new Error(`${CATALOG.find(entry => entry.id === app)!.name} isn’t connected.`)
  switch (app) {
    case 'slack': if (tokens.slack === undefined) throw missing(); return slackAction(action, input, tokens.slack, deps)
    case 'github': if (tokens.github === undefined) throw missing(); return githubAction(action, input, tokens.github, deps)
    case 'drive': if (tokens.drive === undefined) throw missing(); return driveAction(action, input, tokens.drive, { fetch: deps.fetch, save: fresh => updateConnector('drive', record => ({ ...record, ...fresh }), dir) })
  }
}

export function createRunAction(deps: RunDeps): RunAction {
  return async (app, action, input) => {
    if (app.startsWith(MCP_PREFIX)) {
      if (deps.pool === undefined) throw new Error('MCP servers aren’t available here.')
      const result = await deps.pool.call(app.slice(MCP_PREFIX.length), action, input)
      if (result.isError) throw new FencedError(result.text)
      return result.text
    }
    const known = actionOf(action)
    if (known === undefined || known.app !== app) throw new Error(`${app} has no action ${action}.`)
    const parsed = known.input.parse(input) as Record<string, unknown>
    if (fakeConnectors()) return fakeResult(known.app, action, parsed)
    const dir = deps.dir ?? configDir()
    try {
      return await send(known.app, action, parsed, deps, dir)
    } catch (error) {
      if (error instanceof ConnectorSignedOut && known.app !== 'clickup') await markFailure(known.app, error.message, dir)
      throw error
    }
  }
}

export type PreCheck = (app: string, action: string, input: Record<string, unknown>) => Promise<{ error: string } | { extra: Record<string, string>; input: Record<string, unknown> }>

export function createPreCheck(deps: RunDeps): PreCheck {
  return async (app, action, input) => {
    const dir = deps.dir ?? configDir()
    if (fakeConnectors()) return { extra: {}, input }
    if (action === 'slack_post_message') {
      const slack = (await readConnectorTokens(dir)).slack
      if (slack === undefined) return { error: 'Slack isn’t connected.' }
      const refused = await slackPostCheck(input as { channel: string }, slack, deps).catch((error: unknown) => toolErrorText(error))
      return refused === null ? { extra: {}, input } : { error: refused }
    }
    if (action === 'clickup_create_task') return clickupPreCheck(input, await deps.plugins(), dir)
    return { extra: {}, input }
  }
}

export function createConnected(deps: RunDeps): (app: string) => Promise<boolean> {
  return async app => {
    const dir = deps.dir ?? configDir()
    const views = await connectorViews(dir, await clickupQuickStatus(await deps.plugins(), dir))
    return views.find(view => view.id === app)?.status === 'connected'
  }
}
