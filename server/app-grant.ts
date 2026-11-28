import { createHash } from 'node:crypto'

export const APPS_SERVER = 'shiki_apps'
const FULL_PREFIX = `mcp__${APPS_SERVER}__`
const MAX_TOOL_NAME = 64
const HASH_LENGTH = 6

const plainName = (tool: string) => tool.replace(/[^A-Za-z0-9_-]/g, '_')

function hashedName(serverId: string, tool: string): string {
  const keep = MAX_TOOL_NAME - FULL_PREFIX.length - (serverId.length + 4) - (HASH_LENGTH + 1)
  const hash = createHash('sha1').update(tool).digest('hex').slice(0, HASH_LENGTH)
  return `m_${serverId}__${plainName(tool).slice(0, keep)}_${hash}`
}

export function mcpToolName(serverId: string, tool: string): string {
  const short = `m_${serverId}__${plainName(tool)}`
  return FULL_PREFIX.length + short.length > MAX_TOOL_NAME ? hashedName(serverId, tool) : short
}

export function mcpToolNames(serverId: string, tools: readonly string[]): Record<string, string> {
  const shorts = tools.map(tool => mcpToolName(serverId, tool))
  return Object.fromEntries(tools.map((tool, index) => {
    const short = shorts[index]!
    return [tool, shorts.indexOf(short) !== shorts.lastIndexOf(short) ? hashedName(serverId, tool) : short]
  }))
}
