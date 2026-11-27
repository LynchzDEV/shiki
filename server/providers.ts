import type { AgentConnection } from './agent-connections'
import { ENGINE_NAMES, type EngineName } from './engines'
import { MODEL_FALLBACKS, type ModelLists } from './models'

export type Provider = { id: string; name: string; builtin: boolean; models: string[]; modelsLive: boolean; resumable: boolean; family: string | null; signedIn: boolean }

const isFallback = (id: string, models: string[]): boolean => {
  const fallback = MODEL_FALLBACKS[id]
  return fallback !== undefined && fallback.length === models.length && fallback.every((model, index) => model === models[index])
}

export const BUILTIN_NAMES: Record<EngineName, string> = { claude: 'Claude', glm: 'GLM', codex: 'Codex' }

function connectionResumable(connection: AgentConnection): boolean {
  if (connection.adapter === 'cli') return connection.args.some(arg => arg.includes('{{session}}'))
  return true
}

export async function listProviders(deps: { models: () => Promise<ModelLists>; connections: () => Promise<AgentConnection[]>; signedIn: (engine: string, connection?: AgentConnection) => boolean | Promise<boolean> }): Promise<Provider[]> {
  const [models, connections] = await Promise.all([deps.models(), deps.connections()])
  const builtins = await Promise.all(ENGINE_NAMES.map(async id => ({ id, name: BUILTIN_NAMES[id], builtin: true, models: models[id] ?? [], modelsLive: !isFallback(id, models[id] ?? []), resumable: true, family: id, signedIn: await deps.signedIn(id) })))
  const custom = await Promise.all(connections.map(async connection => ({ id: connection.id, name: connection.name, builtin: false, models: connection.models, modelsLive: true, resumable: connectionResumable(connection), family: connection.family ?? null, signedIn: await deps.signedIn(connection.id, connection) })))
  return [...builtins, ...custom.sort((a, b) => a.name.localeCompare(b.name))]
}
