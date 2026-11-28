import { describe, expect, test } from 'bun:test'
import { mcpToolName, mcpToolNames } from '../server/app-grant'

const FULL = 'mcp__shiki_apps__'
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/
const HASH_COLLISION = ['a'.repeat(36) + '470', 'a'.repeat(36) + '4015']

describe('MCP tool names in the grant', () => {
  test('MCP tool names stay within 64 characters', () => {
    const long = mcpToolName('army-db', 'a'.repeat(80))
    expect(long).toMatch(/^m_army-db__a{29}_[0-9a-f]{6}$/)
    expect(FULL + long).toHaveLength(64)
    const widest = mcpToolName('abcdefghijklmnopqrst', 'a'.repeat(80))
    expect(FULL + widest).toHaveLength(64)
    expect(widest).toMatch(/^m_abcdefghijklmnopqrst__a{16}_[0-9a-f]{6}$/)
    expect(FULL + widest).toMatch(TOOL_NAME)
  })

  test('a name that is already safe and fits keeps its plain form', () => {
    expect(mcpToolName('army-db', 'list_tables')).toBe('m_army-db__list_tables')
    const fits = 'b'.repeat(64 - FULL.length - 'm_army-db__'.length)
    expect(mcpToolName('army-db', fits)).toBe(`m_army-db__${fits}`)
    expect(mcpToolName('army-db', `${fits}b`)).toMatch(/_[0-9a-f]{6}$/)
  })

  test('a name that had to change, or looks hashed, always takes the hash form', () => {
    expect(mcpToolName('army-db', 'list tables')).toMatch(/^m_army-db__list_tables_[0-9a-f]{6}$/)
    expect(mcpToolName('army-db', 'naïve/tool.name')).toMatch(/^m_army-db__na_ve_tool_name_[0-9a-f]{6}$/)
    expect(mcpToolName('army-db', 'a_b_69f664')).toMatch(/^m_army-db__a_b_69f664_[0-9a-f]{6}$/)
    expect(mcpToolName('army-db', 'a_b_69F664')).toBe('m_army-db__a_b_69F664')
  })

  test('names never collide', () => {
    for (const tools of [['a.b', 'a_b', 'a_b_69f664'], ['list tables', 'list_tables', 'list-tables'], HASH_COLLISION]) {
      const names = Object.values(mcpToolNames('army-db', tools))
      expect(new Set(names).size).toBe(tools.length)
      for (const name of names) expect(FULL + name).toMatch(TOOL_NAME)
    }
    expect(mcpToolName('army-db', HASH_COLLISION[0]!)).toBe(mcpToolName('army-db', HASH_COLLISION[1]!))
  })

  test('adding a tool never renames an existing one', () => {
    const before = mcpToolNames('army-db', ['a_b', 'query', 'list tables'])
    const after = mcpToolNames('army-db', ['list tables', 'a.b', 'a_b', 'query', 'a_b_69f664', 'list_tables'])
    for (const [tool, name] of Object.entries(before)) expect(after[tool]).toBe(name)
    expect(mcpToolNames('army-db', [HASH_COLLISION[0]!])[HASH_COLLISION[0]!]).toBe(mcpToolNames('army-db', HASH_COLLISION)[HASH_COLLISION[0]!])
  })
})
