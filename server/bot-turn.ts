import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PHASE1_ROLE, SHIKIDAN_BOT_ID, botUsableBy, createBotStore, resolveBot, resolveDraftBot, type Bot, type ResolvedBot, type Role } from './bots'
import type { AskTarget } from './bot-asks'
import { CHAT_STYLE_RULES } from './chat-profile'
import { repoSkillsDir } from './skill-install'
import { effectiveTools, readPolicy, type EffectiveTools } from './tool-policy'
import { projectFolders, toolGuardFor, toolsSentence, type ToolGuard } from './tool-guard'

export const BOT_UNAVAILABLE = 'This bot is no longer available'

const SHIKI_LINE = 'You are Shiki, the built-in guide to Shikidan, talking with its owner.'
const SHIKI_LEAD = 'Help people use the app: make and edit bots, find out why something isn’t working, and explain any feature.'
const SHIKI_GUIDE = join(repoSkillsDir(), 'shikidan', 'SKILL.md')

export type BotOverrides = { engine: string; model?: string; edit: boolean; worktree: false }
export type BotTurn = { id: string; bot: ResolvedBot; builtIn: boolean; guard: ToolGuard | null; overrides: BotOverrides; web: boolean; tools: EffectiveTools }

export async function resolveBotTurn(dir: string, botId: string, cwd: string, draft?: Bot, role: Role = PHASE1_ROLE): Promise<BotTurn | null> {
  const store = createBotStore(dir)
  const bot = draft ? await resolveDraftBot(store, draft) : await resolveBot(store, botId)
  if ('unavailable' in bot || !botUsableBy(bot, role)) return null
  const policy = await readPolicy(dir)
  const builtIn = draft === undefined && botId === SHIKIDAN_BOT_ID
  const turnBot = builtIn ? { ...bot, instructions: await shikiInstructions() } : bot
  const tools = effectiveTools(bot, role, policy)
  const overrides = {
    engine: bot.engine,
    ...(bot.model === null ? {} : { model: bot.model }),
    edit: tools.edit !== 'off',
    worktree: false as const,
  }
  return { id: botId, bot: turnBot, builtIn, guard: toolGuardFor(bot, role, policy, cwd), overrides, web: tools.web === 'allowed', tools }
}

export async function shikiInstructions(file = SHIKI_GUIDE): Promise<string> {
  try {
    const guide = (await readFile(file, 'utf8')).replace(/^---\n[\s\S]*?\n---\n/, '').trim()
    return `${SHIKI_LEAD} Use the guide below. Its note for workers doesn’t apply to you: you are the chat.\n\n${guide}`
  } catch (error) {
    console.warn(`Shiki runs without its guide, which is unreadable: ${error instanceof Error ? error.message : String(error)}`)
    return SHIKI_LEAD
  }
}

export function botRules(rules: string, turn: BotTurn | null, askable: AskTarget[] = []): string {
  if (turn === null) return rules
  const name = turn.builtIn ? SHIKI_LINE : `You are ${turn.bot.name}, a bot in Shikidan, talking with its owner.`
  const instructions = turn.bot.instructions.trim()
  const parts = turn.guard !== null && !turn.guard.webOnly
    ? [name, instructions, `${toolsLine(turn.guard)}${askable.length === 0 ? '' : '\nTo ask another bot, use the ask_bot tool.'}`, CHAT_STYLE_RULES]
    : [name, rules, instructions === '' ? '' : `## This bot\n${turn.bot.instructions}`]
  return parts.filter(part => part !== '').join('\n\n')
}

export function askRules(turn: BotTurn, askerName: string): string {
  const name = turn.builtIn ? 'You are Shiki, the built-in guide to Shikidan.' : `You are ${turn.bot.name}, a bot in Shikidan.`
  const who = `${name} ${askerName}, another bot in Shikidan, is asking you on behalf of its owner. You can't see that chat; answer what you are asked.`
  const tools = turn.guard !== null && !turn.guard.webOnly ? toolsLine(turn.guard) : toolsSentence(turn.tools, 'you')
  return [who, turn.bot.instructions.trim(), tools, CHAT_STYLE_RULES].filter(part => part !== '').join('\n\n')
}

function toolsLine(guard: ToolGuard): string {
  const tools = toolsSentence(guard.tools, 'you')
  if (guard.tools.read === 'off' || guard.projects.length === 0) return tools
  return `${tools}\nYour project folders: ${projectFolders(guard)}. Always pass one of them as the path for Read, Grep and Glob.`
}
