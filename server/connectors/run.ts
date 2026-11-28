import { fakeEnginesEnabled } from '../engines'
import { readEnv } from '../env'
import { configDir } from '../secrets'
import { ACTIONS, CATALOG, ConnectorSignedOut, actionTitle, channelName, externalText, type ConnectorId } from './catalog'
import { clickupAction, type PluginCaller } from './clickup'
import { driveAction } from './drive'
import { githubAction } from './github'
import { slackAction } from './slack'
import { markFailure, readConnectorTokens, updateConnector, type GitHubRecord, type SlackRecord } from './token-store'

export type RunAction = (app: string, action: string, input: Record<string, unknown>) => Promise<string>
export type RunDeps = { fetch: typeof fetch; plugins: () => Promise<PluginCaller>; dir?: string }

const FAKE_LINE = '[2025-11-28 08:00 UTC] Lena Park: Renewal is Friday'

export const fakeConnectors = (): boolean => readEnv('FAKE_CONNECTORS') === '1' && fakeEnginesEnabled()

export const fakeSlackRecord = (token: string): Omit<SlackRecord, 'by'> => ({ token, team: 'Kumo', url: 'kumo.slack.com', as: '@shikidan', connectedAt: Date.now() })
export const fakeGitHubRecord = (token: string): Omit<GitHubRecord, 'by'> => ({ token, as: 'kumo-bot', what: 'kumo-co org · 3 repos', connectedAt: Date.now() })

function fakeResult(app: ConnectorId, action: string, input: Record<string, unknown>): string {
  const where = typeof input.channel === 'string' ? `#${channelName(input.channel)}` : action
  return externalText(app, where, ACTIONS[action]!.kind === 'read' ? FAKE_LINE : `${actionTitle(action, input)}: done with fake connectors, nothing was sent.`)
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
    const known = ACTIONS[action]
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
