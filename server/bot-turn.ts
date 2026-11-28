import { PHASE1_ROLE, SHIKIDAN_BOT_ID, botUsableBy, createBotStore, resolveBot, resolveDraftBot, type Bot, type ResolvedBot, type Role } from './bots'
import { CHAT_STYLE_RULES } from './chat-profile'
import { effectiveTools, readPolicy } from './tool-policy'
import { projectFolders, toolGuardFor, toolsSentence, type ToolGuard } from './tool-guard'

export const BOT_UNAVAILABLE = 'This bot is no longer available'

export type BotOverrides = { engine: string; model?: string; edit: boolean; worktree: false }
export type BotTurn = { id: string; bot: ResolvedBot; builtIn: boolean; guard: ToolGuard | null; overrides: BotOverrides }

export async function resolveBotTurn(dir: string, botId: string, cwd: string, draft?: Bot, role: Role = PHASE1_ROLE): Promise<BotTurn | null> {
  const store = createBotStore(dir)
  const bot = draft ? await resolveDraftBot(store, draft) : await resolveBot(store, botId)
  if ('unavailable' in bot || !botUsableBy(bot, role)) return null
  const policy = await readPolicy(dir)
  const builtIn = draft === undefined && botId === SHIKIDAN_BOT_ID
  const overrides = {
    engine: bot.engine,
    ...(bot.model === null ? {} : { model: bot.model }),
    edit: effectiveTools(bot, role, policy).edit !== 'off',
    worktree: false as const,
  }
  return { id: botId, bot, builtIn, guard: builtIn ? null : toolGuardFor(bot, role, policy, cwd), overrides }
}

export function botRules(rules: string, turn: BotTurn | null): string {
  if (turn === null || turn.builtIn) return rules
  const instructions = turn.bot.instructions.trim()
  if (turn.guard !== null && !turn.guard.webOnly) return guardedRules(instructions, turn.guard)
  return instructions === '' ? rules : `${rules}\n\n## This bot\n${turn.bot.instructions}`
}

function guardedRules(instructions: string, guard: ToolGuard): string {
  return [instructions, toolsLine(guard), CHAT_STYLE_RULES].filter(part => part !== '').join('\n\n')
}

function toolsLine(guard: ToolGuard): string {
  const tools = toolsSentence(guard.tools, 'you')
  if (guard.tools.read === 'off' || guard.projects.length === 0) return tools
  return `${tools}\nYour project folders: ${projectFolders(guard)}. Always pass one of them as the path for Read, Grep and Glob.`
}
