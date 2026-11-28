import type { AttentionItem } from './attention'
import { botUsableBy, type Bot } from './bots'
import { currentTeam, principalOf, type Principal } from './gate'
import type { Group } from './groups'
import type { JobRecord } from './jobs'
import { readRemovedUsers } from './removed-users'
import { groupAsker, groupRootOf, threadRootOf } from './threads'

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
export const GROUP_PEOPLE_ONLY = 'Only people in this group can write here.'
export const GROUP_NO_AGENTS = 'Group chats can’t start agents or workflows.'

const roleFits = (principal: Principal, group: Group): boolean => principal.role === 'admin' || principal.role === group.role

export function groupOwner(group: Group, firstAdmin = firstAdminNow()): string | null {
  return group.owner ?? firstAdmin
}

export function groupPeople(group: Group, firstAdmin = firstAdminNow()): string[] {
  if (group.owner !== null) return group.people
  return firstAdmin === null ? [] : [firstAdmin]
}

const inGroup = (principal: Principal, group: Group): boolean => principal.userId !== null && groupPeople(group).includes(principal.userId)

export function canUseGroup(principal: Principal, group: Group): boolean {
  return principal.via === 'open' || (roleFits(principal, group) && inGroup(principal, group))
}

export async function askerCanUseGroup(userId: string | null, group: Group): Promise<boolean> {
  const team = currentTeam()
  if (userId === null || team?.mode().on !== true) return true
  const role = await team.ownerRole(userId)
  return typeof role === 'string' && canUseGroup({ via: 'session', role, userId, user: null, sessionId: null, turn: null, chatId: null }, group)
}

export function canSeeGroup(principal: Principal, group: Group): boolean {
  return principal.via === 'open' || (roleFits(principal, group) && (principal.role === 'admin' || groupOwner(group) === principal.userId || inGroup(principal, group)))
}

export function canEditGroup(principal: Principal, group: Group): boolean {
  return principal.via === 'open' || principal.role === 'admin' || (principal.role === group.role && groupOwner(group) === principal.userId)
}

export const canDeleteGroupChat = canEditGroup

export function canReadChat(principal: Principal, root: JobRecord, group: Group | null): boolean {
  if (root.group === undefined) return canRead(principal, ownerOf(root, firstAdminNow()))
  if (principal.via === 'open' || principal.role === 'admin') return true
  return group !== null && roleFits(principal, group) && (ownerOf(root, firstAdminNow()) === principal.userId || inGroup(principal, group))
}

export function canWriteChat(principal: Principal, root: JobRecord, group: Group | null): boolean {
  if (root.group === undefined) return canWrite(principal, ownerOf(root, firstAdminNow()))
  return group !== null && group.deletedAt === undefined && canUseGroup(principal, group)
}

export function memberReadsJob(principal: Principal, job: JobRecord, getJob: GetJob, groupOf: (id: string) => Group | null, firstAdmin = firstAdminNow()): boolean {
  const { isChat, owner } = jobOwnership(getJob, job, firstAdmin)
  if (!isChat) return false
  const head = groupRootOf(job, getJob)
  return head === undefined ? owner === principal.userId : canReadChat(principal, head, groupOf(head.group!))
}

export function canStopGroupChat(principal: Principal, group: Group): boolean {
  return canUseGroup(principal, group) || principal.role === 'admin'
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

export async function firstNameOf(userId: string | null): Promise<string | null> {
  const team = currentTeam()
  const name = userId === null ? null : await team?.userName(userId) ?? (await readRemovedUsers(team?.dir))[userId]?.name
  return name?.split(' ')[0] ?? null
}

export async function onlyOwnerCanReply(owner: string | null): Promise<string> {
  return `Only ${await firstNameOf(owner) ?? 'its owner'} can reply.`
}

export async function onlyOwnerChangesGroup(group: Group): Promise<string> {
  return `Only ${await firstNameOf(groupOwner(group)) ?? 'its owner'} can change this group.`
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

export function attentionFor(principal: Principal, items: readonly AttentionItem[], getJob: GetJob, firstAdmin = firstAdminNow(), groupOf: (id: string) => Group | null = () => null): AttentionItem[] {
  if (principal.via === 'open') return [...items]
  return items.filter(item => {
    const chat = item.chatId === null ? undefined : getJob(item.chatId)
    if (chat === undefined || chat.purpose !== 'chat') return !isMember(principal)
    if (chat.group === undefined) return ownerOf(chat, firstAdmin) === principal.userId
    const group = groupOf(chat.group)
    if (group === null || group.deletedAt !== undefined || !canUseGroup(principal, group)) return false
    const job = (item.kind === 'permission' || item.kind === 'approval') && item.jobId !== null ? getJob(item.jobId) : undefined
    const asker = job === undefined ? null : groupAsker(job, chat, getJob)
    return asker === null || asker === principal.userId
  })
}

export function pingsServerOwner(job: JobRecord, getJob: GetJob): boolean {
  const mode = currentTeam()?.mode()
  if (mode?.on !== true) return true
  const head = groupRootOf(job, getJob)
  if (head !== undefined) return groupAsker(job, head, getJob) === mode.firstAdmin
  const { inChat, owner } = jobOwnership(getJob, job, mode.firstAdmin)
  return !inChat || owner === mode.firstAdmin
}
