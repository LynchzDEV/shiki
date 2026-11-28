import { createHash } from 'node:crypto'
import { SHIKIDAN_BOT_ID, createBotStore, type ResolvedBot, type Role } from './bots'
import { CATALOG } from './connectors/catalog'
import type { ConnectorView } from './connectors/token-store'
import type { EngineName } from './engines'
import { BRIDGE_ENGINES } from './jobs-engine-iface'
import { configDir } from './secrets'
import { removeAppRows, type Access, type AppRow, type Policy } from './tool-policy'

export const APPS_SERVER = 'shiki_apps'
const FULL_PREFIX = `mcp__${APPS_SERVER}__`
const MAX_TOOL_NAME = 64
const HASH_LENGTH = 6
const SAFE_NAME = /^[A-Za-z0-9_-]+$/
const LOOKS_HASHED = /_[0-9a-f]{6}$/

function hashedName(serverId: string, tool: string, salt = 0): string {
  const keep = MAX_TOOL_NAME - FULL_PREFIX.length - (serverId.length + 4) - (HASH_LENGTH + 1)
  const hash = createHash('sha1').update(salt === 0 ? tool : `${tool}\u0000${salt}`).digest('hex').slice(0, HASH_LENGTH)
  return `m_${serverId}__${tool.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, keep)}_${hash}`
}

export function mcpToolName(serverId: string, tool: string): string {
  const plain = `m_${serverId}__${tool}`
  const keepsPlain = SAFE_NAME.test(tool) && !LOOKS_HASHED.test(tool) && FULL_PREFIX.length + plain.length <= MAX_TOOL_NAME
  return keepsPlain ? plain : hashedName(serverId, tool)
}

export function mcpToolNames(serverId: string, tools: readonly string[]): Record<string, string> {
  const taken = new Set<string>()
  const names: Record<string, string> = {}
  for (const tool of new Set(tools)) {
    let name = mcpToolName(serverId, tool)
    for (let salt = 1; taken.has(name); salt += 1) name = hashedName(serverId, tool, salt)
    taken.add(name)
    names[tool] = name
  }
  return names
}

export type AppAccess = { read: Access; write: Access }
export type AppsAvailable = { connectors: ConnectorView[]; mcp: string[] }

const OFF: AppAccess = { read: 'off', write: 'off' }
const asks = (row: Access): Access => row === 'off' ? 'off' : 'ask'

function memberAccess(id: string, rows: Policy['biz']['apps']): AppAccess {
  const row = (name: AppRow): Access => rows[name] ?? 'off'
  if (id === 'slack') return { read: row('slack-read'), write: asks(row('slack-post')) }
  if (id === 'drive') return { read: row('drive'), write: 'off' }
  if (id === 'clickup' || id === 'github') return { read: row(id), write: asks(row(id)) }
  return { read: row(id as AppRow), write: row(id as AppRow) }
}

export function effectiveApps(bot: ResolvedBot, role: Role, policy: Policy, available: AppsAvailable): Record<string, AppAccess> {
  const servers = available.mcp.map(id => `mcp:${id}`)
  const usable = new Set([...available.connectors.filter(view => view.status === 'connected').map(view => view.id), ...servers])
  const bridged = BRIDGE_ENGINES.includes(bot.engine as EngineName)
  const ids = [...new Set([...CATALOG.map(entry => entry.id), ...servers, ...bot.apps])]
  const accessOf = (id: string): AppAccess => {
    if (!bridged || !bot.apps.includes(id) || !usable.has(id)) return OFF
    if (role !== 'admin') return memberAccess(id, policy[role].apps)
    return id.startsWith('mcp:') ? { read: 'allowed', write: 'allowed' } : { read: 'allowed', write: 'ask' }
  }
  return Object.fromEntries(ids.map(id => [id, accessOf(id)]))
}

export async function removeAppEverywhere(id: string, dir = configDir()): Promise<void> {
  await removeAppRows(CATALOG.find(entry => entry.id === id)?.rows ?? [id], dir)
  const store = createBotStore(dir)
  for (const bot of await store.list()) {
    if (bot.id === SHIKIDAN_BOT_ID || (!bot.apps.includes(id) && !bot.appsOff?.includes(id))) continue
    await store.save({ ...bot, apps: bot.apps.filter(app => app !== id), ...(bot.appsOff === undefined ? {} : { appsOff: bot.appsOff.filter(app => app !== id) }) })
  }
}
