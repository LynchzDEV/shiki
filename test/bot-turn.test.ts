import { describe, expect, test } from 'bun:test'

import { botRules, type BotTurn } from '../server/bot-turn'
import { CHAT_STYLE_RULES } from '../server/chat-profile'
import type { EffectiveTools } from '../server/tool-policy'

const RULES = '# Shikidan chat\nYou are the system chat of Shikidan.'
const tools = (read: boolean, edit: boolean, web: boolean): EffectiveTools => ({ read: read ? 'allowed' : 'off', edit: edit ? 'allowed' : 'off', web: web ? 'ask' : 'off' })
const turn = (instructions: string, guardTools: EffectiveTools | null, builtIn = false, webOnly = false, projects: string[] = []): BotTurn => ({
  id: 'b', bot: { instructions } as BotTurn['bot'], builtIn,
  guard: guardTools === null ? null : { botName: 'Bot', tools: guardTools, projects, cwd: '/work', ...(webOnly ? { webOnly: true as const } : {}) },
  overrides: { engine: 'claude', edit: false, worktree: false },
})

describe('botRules', () => {
  test('a guarded bot gets its instructions, one line naming its tools, and the chat style', () => {
    expect(botRules(RULES, turn('Grill my pitch.', tools(false, false, true)))).toBe(`Grill my pitch.\n\nYour only tool is web search.\n\n${CHAT_STYLE_RULES}`)
    expect(botRules(RULES, turn('Read my notes.', tools(true, false, true)))).toBe(`Read my notes.\n\nYour tools are project files and web search.\n\n${CHAT_STYLE_RULES}`)
  })

  test('a guarded bot that reads files is told its project folders and to pass one as the path', () => {
    const folders = 'Your project folders: /work/api, /work/web. Always pass one of them as the path for Read, Grep and Glob.'
    expect(botRules(RULES, turn('Read my notes.', tools(true, false, false), false, false, ['/work/api', '/work/web']))).toBe(`Read my notes.\n\nYour only tool is project files.\n${folders}\n\n${CHAT_STYLE_RULES}`)
    expect(botRules(RULES, turn('Grill my pitch.', tools(false, false, true), false, false, ['/work/api']))).not.toContain('project folders')
  })

  test('a guarded bot with no instructions and no tools is told it can only talk', () => {
    expect(botRules(RULES, turn('  \n', tools(false, false, false)))).toBe(`You can only talk.\n\n${CHAT_STYLE_RULES}`)
  })

  test('an unguarded bot keeps the chat rules and appends its instructions; the built-in bot and no bot keep the rules alone', () => {
    expect(botRules(RULES, turn('Be brief.', null))).toBe(`${RULES}\n\n## This bot\nBe brief.`)
    expect(botRules(RULES, turn('', null))).toBe(RULES)
    expect(botRules(RULES, turn('Be brief.', null, true))).toBe(RULES)
    expect(botRules(RULES, null)).toBe(RULES)
  })

  test('a Full access admin bot with web off (the web-only guard) keeps the chat rules like any Full access admin bot', () => {
    expect(botRules(RULES, turn('Be brief.', tools(true, true, false), false, true))).toBe(`${RULES}\n\n## This bot\nBe brief.`)
  })
})
