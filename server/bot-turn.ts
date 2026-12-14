import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { APPS_RULE, appGrantFor, type AppGrant, type AppsAvailable } from './app-grant'
import { ROLE_NAMES, SHIKIDAN_BOT_ID, botUsableBy, createBotStore, resolveBot, resolveDraftBot, type Bot, type ResolvedBot, type Role } from './bots'
import type { AskTarget } from './bot-asks'
import { CHAT_STYLE_RULES, MENTION_ASK } from './chat-profile'
import type { EngineName } from './engines'
import { GROUP_RULE } from './group-route'
import { BRIDGE_ENGINES } from './jobs-engine-iface'
import { baseEngine, engineAccount } from './claude-accounts'
import { projectsBlock, projectsSection, turnProjects, type TurnProject } from './project-prompt'
import { repoSkillsDir } from './skill-install'
import { effectiveTools, readPolicy, type EffectiveTools, type Policy } from './tool-policy'
import { toolGuardFor, toolsSentence, type ToolGuard } from './tool-guard'

export const BOT_UNAVAILABLE = 'This bot is no longer available'

const SHIKI_LEAD = 'Help people use the app: make and edit bots, find out why something isn’t working, and explain any feature.'
const SHIKI_GUIDE = join(repoSkillsDir(), 'shikidan', 'SKILL.md')

export type BotOverrides = { engine: string; model?: string; edit: boolean; worktree: false }
export type ChatPerson = { name: string; role: Role }
export type BotTurn = { id: string; bot: ResolvedBot; builtIn: boolean; guard: ToolGuard | null; overrides: BotOverrides; web: boolean; tools: EffectiveTools; projects: TurnProject[]; grant: AppGrant; claudeAccount?: string }
export type TurnApps = { available: () => Promise<AppsAvailable>; askTurn: boolean; groupChat: boolean }

const NO_GRANT: AppGrant = { tools: [], notes: [] }

export async function resolveBotTurn(dir: string, botId: string, cwd: string, draft: Bot | undefined, role: Role, apps?: TurnApps, drops?: string, engine?: string): Promise<BotTurn | null> {
  const store = createBotStore(dir)
  const resolved = draft ? await resolveDraftBot(store, draft, engine) : await resolveBot(store, botId, engine)
  if ('unavailable' in resolved || !botUsableBy(resolved, role)) return null
  const bot = engine === undefined ? resolved : { ...resolved, engine }
  const policy = await readPolicy(dir)
  const builtIn = draft === undefined && botId === SHIKIDAN_BOT_ID
  const turnBot = builtIn ? { ...resolved, instructions: await shikiInstructions() } : resolved
  const tools = effectiveTools(bot, role, policy)
  const overrides = {
    engine: baseEngine(bot.engine),
    ...(bot.model === null || bot.engine !== resolved.engine ? {} : { model: bot.model }),
    edit: tools.edit !== 'off',
    worktree: false as const,
  }
  const grant = apps === undefined || bot.apps.length === 0 ? NO_GRANT : await turnGrant(bot, role, policy, apps)
  const claudeAccount = engineAccount(bot.engine)
  return { id: botId, bot: turnBot, builtIn, guard: toolGuardFor(bot, role, policy, cwd, grant, drops), overrides, web: tools.web === 'allowed', tools, projects: builtIn ? [] : turnProjects(bot, role, policy), grant, ...(claudeAccount === null ? {} : { claudeAccount }) }
}

async function turnGrant(bot: ResolvedBot, role: Role, policy: Policy, apps: TurnApps): Promise<AppGrant> {
  const { plugins = [], ...available } = await apps.available()
  return appGrantFor({ bot, role, policy, ...available, plugins, askTurn: apps.askTurn, groupChat: apps.groupChat })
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

function appsPart(grant: AppGrant | undefined): string {
  if (grant === undefined) return ''
  return [grant.tools.length === 0 ? '' : APPS_RULE, ...grant.notes].filter(part => part !== '').join('\n')
}

export function botRules(rules: string, turn: BotTurn | null, askable: AskTarget[] = [], person: ChatPerson | null = null): string {
  if (turn === null) return rules
  const withWhom = person === null ? 'its owner' : `${person.name.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')}, who has the ${ROLE_NAMES[person.role]} role`
  const name = `${turn.builtIn ? 'You are Shiki, the built-in guide to Shikidan' : `You are ${turn.bot.name}, a bot in Shikidan`}, talking with ${withWhom}.`
  const instructions = turn.bot.instructions.trim()
  const parts = turn.guard !== null && !turn.guard.webOnly
    ? [name, instructions, projectsBlock(turn.projects), `${toolsSentence(turn.guard.tools, 'you')}${askable.length === 0 ? '' : `\nTo ask another bot, use the ask_bot tool. ${MENTION_ASK}`}`, appsPart(turn.grant), CHAT_STYLE_RULES]
    : [name, rules, instructions === '' ? '' : `## This bot\n${turn.bot.instructions}`, projectsSection(turn.projects), appsPart(turn.grant)]
  return parts.filter(part => part !== '').join('\n\n')
}

export function groupRules(turn: BotTurn, tools: EffectiveTools, askable: readonly AskTarget[] = []): string {
  const guarded = turn.guard !== null && !turn.guard.webOnly
  const asks = askable.length > 0 && BRIDGE_ENGINES.includes(turn.overrides.engine as EngineName)
  return [
    `You are ${turn.bot.name}, a bot in Shikidan, in a group chat with other bots.`,
    turn.bot.instructions.trim(),
    guarded ? projectsBlock(turn.projects) : projectsSection(turn.projects),
    toolsSentence(tools, 'you'),
    asks ? 'To ask another bot, use the ask_bot tool.' : '',
    appsPart(turn.grant),
    GROUP_RULE,
    CHAT_STYLE_RULES,
  ].filter(part => part !== '').join('\n\n')
}

export function askRules(turn: BotTurn, askerName: string): string {
  const name = turn.builtIn ? 'You are Shiki, the built-in guide to Shikidan.' : `You are ${turn.bot.name}, a bot in Shikidan.`
  const who = `${name} ${askerName}, another bot in Shikidan, is asking you on behalf of its owner. You can't see that chat; answer what you are asked.`
  const tools = toolsSentence(turn.guard !== null && !turn.guard.webOnly ? turn.guard.tools : turn.tools, 'you')
  return [who, turn.bot.instructions.trim(), projectsBlock(turn.projects), tools, appsPart(turn.grant), CHAT_STYLE_RULES].filter(part => part !== '').join('\n\n')
}
