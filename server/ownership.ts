import type { AttentionItem } from './attention'
import { botUsableBy, type Bot } from './bots'
import { currentTeam, principalOf, type Principal } from './gate'
import type { JobRecord } from './jobs'
import { readRemovedUsers } from './removed-users'
import { threadRootOf } from './threads'

export const LEGACY_BOT_OWNER = 'owner'
export const LEGACY_RECENTS_KEY = 'admin'

export function ownerOf(record: { owner?: string }, firstAdmin: string | null): string | null {
  return record.owner ?? firstAdmin
}

export function botOwnerOf(bot: Pick<Bot, 'ownerId'>, firstAdmin: string | null): string | null {
  return bot.ownerId === LEGACY_BOT_OWNER ? firstAdmin : bot.ownerId
}

export function canRead(principal: Principal, owner: string | null): boolean {
  return principal.via === 'open' || principal.role === 'admin' || principal.userId === owner
}

export function canWrite(principal: Principal, owner: string | null): boolean {
  return principal.via === 'open' || principal.userId === owner
}

export const CHAT_OWNER_ONLY = "Only the chat's owner can write in it."

export function canWriteChat(principal: Principal, getJob: (id: string) => JobRecord | undefined, root: JobRecord): boolean {
  return canWrite(principal, jobOwnership(getJob, root).owner)
}

export function recentsKey(userId: string | null, firstAdmin: string | null): string {
  return userId === null || userId === firstAdmin ? LEGACY_RECENTS_KEY : userId
}

export function firstAdminNow(): string | null {
  return currentTeam()?.mode().firstAdmin ?? null
}

export function recentsKeyOf(request: Request): string {
  return recentsKey(principalOf(request).userId, firstAdminNow())
}

export function isMember(principal: Principal): boolean {
  return principal.via !== 'open' && principal.role !== 'admin'
}

export async function onlyOwnerCanReply(owner: string | null): Promise<string> {
  const team = currentTeam()
  const name = owner === null ? null : await team?.userName(owner) ?? (await readRemovedUsers(team?.dir))[owner]?.name
  return `Only ${name?.split(' ')[0] ?? 'its owner'} can reply.`
}

export type JobOwnership = { isChat: boolean; inChat: boolean; owner: string | null }
type GetJob = (id: string) => JobRecord | undefined

export function jobOwnership(getJob: GetJob, job: JobRecord, firstAdmin = firstAdminNow()): JobOwnership {
  const head = getJob(threadRootOf(job)) ?? job
  const isChat = job.purpose === 'chat' || head.purpose === 'chat'
  const chatJob = isChat || head.chatId === undefined ? undefined : getJob(head.chatId)
  const chat = chatJob === undefined ? undefined : getJob(threadRootOf(chatJob)) ?? chatJob
  return { isChat, inChat: isChat || chat !== undefined, owner: ownerOf(chat ?? head, firstAdmin) }
}

export function seesBot(principal: Principal, bot: Bot, firstAdmin = firstAdminNow()): boolean {
  if (!isMember(principal)) return true
  if (bot.kind === 'personal') return botOwnerOf(bot, firstAdmin) === principal.userId
  return botUsableBy({ ...bot, preset: null, projectDetails: [] }, principal.role)
}

export function ownsBot(principal: Principal, bot: Bot, firstAdmin = firstAdminNow()): boolean {
  return principal.via === 'open' || botOwnerOf(bot, firstAdmin) === principal.userId
}

export function attentionFor(principal: Principal, items: readonly AttentionItem[], getJob: GetJob, firstAdmin = firstAdminNow()): AttentionItem[] {
  if (principal.via === 'open') return [...items]
  return items.filter(item => {
    const chat = item.chatId === null ? undefined : getJob(item.chatId)
    if (chat === undefined || chat.purpose !== 'chat') return !isMember(principal)
    return ownerOf(chat, firstAdmin) === principal.userId
  })
}

export function pingsServerOwner(job: JobRecord, getJob: GetJob): boolean {
  const mode = currentTeam()?.mode()
  if (mode?.on !== true) return true
  const { inChat, owner } = jobOwnership(getJob, job, mode.firstAdmin)
  return !inChat || owner === mode.firstAdmin
}
