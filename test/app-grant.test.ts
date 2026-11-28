import { describe, expect, test } from 'bun:test'
import { mcpToolName, mcpToolNames } from '../server/app-grant'

const FULL = 'mcp__shiki_apps__'
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/

describe('MCP tool names in the grant', () => {
  test('MCP tool names stay within 64 characters', () => {
    const long = mcpToolName('army-db', 'a'.repeat(80))
    expect(long).toMatch(/^m_army-db__a{29}_[0-9a-f]{6}$/)
    expect(FULL + long).toHaveLength(64)
    const widest = mcpToolName('abcdefghijklmnopqrst', 'a'.repeat(80))
    expect(FULL + widest).toHaveLength(64)
    expect(widest).toMatch(/^m_abcdefghijklmnopqrst__a{16}_[0-9a-f]{6}$/)
    expect(FULL + widest).toMatch(TOOL_NAME)
    expect(mcpToolName('army-db', 'list tables')).toBe('m_army-db__list_tables')
    expect(mcpToolName('army-db', 'naïve/tool.name')).toBe('m_army-db__na_ve_tool_name')
  })

  test('a name exactly at the limit keeps its plain form', () => {
    const fits = 'b'.repeat(64 - FULL.length - 'm_army-db__'.length)
    expect(mcpToolName('army-db', fits)).toBe(`m_army-db__${fits}`)
    expect(mcpToolName('army-db', `${fits}b`)).toMatch(/_[0-9a-f]{6}$/)
  })

  test('colliding short names both take the hash form', () => {
    const names = mcpToolNames('army-db', ['list tables', 'list_tables', 'query'])
    expect(names['list tables']).toMatch(/^m_army-db__list_tables_[0-9a-f]{6}$/)
    expect(names['list_tables']).toMatch(/^m_army-db__list_tables_[0-9a-f]{6}$/)
    expect(names['list tables']).not.toBe(names['list_tables'])
    expect(names.query).toBe('m_army-db__query')
    for (const short of Object.values(names)) expect(FULL + short).toMatch(TOOL_NAME)
  })
})
