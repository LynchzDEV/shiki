import { createHash } from 'node:crypto'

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
