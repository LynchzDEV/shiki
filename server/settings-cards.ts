import { DEFAULT_LIMITS, SHIKIDAN_BOT_ID, botSchema, createBotStore, engineTools, resolveBot, takesBotQuestions, type Bot, type ResolvedBot } from './bots'
import { attentionKey, type AttentionItem } from './attention'
import { principalOf } from './gate'
import { hiddenThread, type JobRecord } from './jobs'
import { fingerprint, type SettingsChange } from './settings-actions'
import type { SettingsApproval, SettingsApprovals } from './settings-approvals'
import { readPolicy } from './tool-policy'
import { toolGuardFor, type ToolGuard } from './tool-guard'
import { turnPrincipal } from './turn-tokens'

export type CardFacts = {
  chat: boolean
  ephemeral: boolean
  askThread: boolean
  group: boolean
  deleted: boolean
  ownerAdmin: boolean
  draft: boolean
  fullAccess: boolean
}

export function cardEligible(facts: CardFacts): boolean {
  return facts.chat && !facts.ephemeral && !facts.askThread && !facts.group && !facts.deleted && facts.ownerAdmin && !facts.draft && facts.fullAccess
}

export const unguarded = (guard: ToolGuard | null): boolean => guard === null || guard.webOnly === true

export type SettingsCaller =
  | { kind: 'person' }
  | { kind: 'bot'; eligible: false }
  | { kind: 'bot'; eligible: true; job: JobRecord; root: JobRecord; askedBy: string }

async function fullAccessIn(root: JobRecord): Promise<boolean> {
  const bot = await resolveBot(createBotStore(), root.bot ?? SHIKIDAN_BOT_ID)
  return !('unavailable' in bot) && unguarded(toolGuardFor(bot, 'admin', await readPolicy(), root.cwd))
}

export async function settingsCaller(request: Request, getJob: (id: string) => JobRecord | undefined): Promise<SettingsCaller> {
  const turn = await turnPrincipal(request, getJob)
  if (turn === null) return { kind: 'person' }
  const job = turn === 'invalid' ? undefined : getJob(turn.turn)
  const root = turn === 'invalid' ? undefined : getJob(turn.chatId)
  if (job === undefined || root === undefined) return { kind: 'bot', eligible: false }
  const facts: CardFacts = {
    chat: root.purpose === 'chat' && root.threadRoot === root.id,
    ephemeral: root.ephemeral === true || job.ephemeral === true,
    askThread: hiddenThread(root) || job.askChat !== undefined,
    group: root.group !== undefined,
    deleted: root.deletedAt !== undefined,
    ownerAdmin: principalOf(request).role === 'admin',
    draft: root.bot === 'draft',
    fullAccess: await fullAccessIn(root),
  }
  return cardEligible(facts) ? { kind: 'bot', eligible: true, job, root, askedBy: root.bot ?? SHIKIDAN_BOT_ID } : { kind: 'bot', eligible: false }
}

export function hasPowers(bot: ResolvedBot): boolean {
  return bot.kind === 'general' || Object.values(bot.tools).some(Boolean) || bot.apps.length > 0 || bot.projects.length > 0
    || takesBotQuestions(bot) || bot.canAsk.length > 0 || bot.roles.length > 0 || fingerprint(bot.limits) !== fingerprint(DEFAULT_LIMITS)
}

export const WAITING = 'Waiting for the owner to approve this in the chat. Nothing changes until they click Approve.'

export const cardBody = (approval: SettingsApproval) => ({
  approvalId: approval.id,
  state: approval.state,
  card: { title: approval.title, lines: approval.lines, affected: approval.affected },
  poll: `/api/settings-approvals/${approval.id}`,
  message: WAITING,
})

type Status = { status?: number | string }

export async function askCard(set: Status, approvals: SettingsApprovals, caller: Extract<SettingsCaller, { eligible: true }>, change: SettingsChange) {
  const opened = await approvals.open({ chatId: caller.root.id, jobId: caller.job.id, askedBy: caller.askedBy, change })
  if ('refused' in opened) {
    set.status = opened.refused
    return { error: opened.error }
  }
  set.status = 202
  return cardBody(opened)
}

export const FREE_BOT_FIELDS: readonly string[] = ['name', 'description', 'look', 'instructions', 'starters']
export const UNTRACKED_BOT_FIELDS: readonly string[] = ['id', 'updatedAt']

const SET_FIELDS = ['canAsk', 'roles', 'apps', 'appsOff', 'toolsOff', 'projects', 'allowedModels'] as const

const cardView = (bot: Bot): Record<string, unknown> => ({
  ...bot,
  ...Object.fromEntries(SET_FIELDS.map(field => [field, bot[field] === undefined ? [] : [...bot[field]!].sort()])),
  tools: engineTools(bot).tools,
  botsCanAsk: bot.kind === 'personal' ? undefined : takesBotQuestions(bot),
})

export function cardFieldsChanged(was: Bot, now: Bot): string[] {
  const fields = Object.keys(botSchema.shape).filter(field => !FREE_BOT_FIELDS.includes(field) && !UNTRACKED_BOT_FIELDS.includes(field))
  const [before, after] = [cardView(was), cardView(now)]
  return fields.filter(field => fingerprint(before[field]) !== fingerprint(after[field]))
}

export async function settingsAttention(approval: SettingsApproval): Promise<Omit<AttentionItem, 'createdAt'>> {
  const bot = await createBotStore().get(approval.askedBy)
  return {
    key: attentionKey.settings(approval.id), kind: 'approval', title: `${bot?.name ?? 'A bot'} wants to: ${approval.title}`, detail: approval.lines.join('\n'),
    command: `shiki approvals approve ${approval.id}`, chatId: approval.chatId, jobId: approval.jobId, requestId: approval.id,
  }
}
