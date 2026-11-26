import { PHASE1_ROLE, SHIKIDAN_BOT_ID, botUsableBy, createBotStore, resolveBot, type ResolvedBot } from './bots'
import { effectiveTools, readPolicy } from './tool-policy'
import { toolGuardFor, type ToolGuard } from './tool-guard'

export const BOT_UNAVAILABLE = 'This bot is no longer available'

export type BotOverrides = { engine: string; model?: string; edit: boolean; worktree: false }
export type BotTurn = { id: string; bot: ResolvedBot; builtIn: boolean; guard: ToolGuard | null; overrides: BotOverrides }

export async function resolveBotTurn(dir: string, botId: string, cwd: string): Promise<BotTurn | null> {
  const bot = await resolveBot(createBotStore(dir), botId)
  if ('unavailable' in bot || !botUsableBy(bot, PHASE1_ROLE)) return null
  const policy = await readPolicy(dir)
  const builtIn = botId === SHIKIDAN_BOT_ID
  const overrides = {
    engine: bot.engine,
    ...(bot.model === null ? {} : { model: bot.model }),
    edit: effectiveTools(bot, PHASE1_ROLE, policy).edit !== 'off',
    worktree: false as const,
  }
  return { id: botId, bot, builtIn, guard: builtIn ? null : toolGuardFor(bot, PHASE1_ROLE, policy, cwd), overrides }
}

export function botRules(rules: string, turn: BotTurn | null): string {
  if (turn === null || turn.builtIn) return rules
  const instructions = turn.bot.instructions.trim()
  return instructions === '' ? rules : `${rules}\n\n## This bot\n${turn.bot.instructions}`
}
