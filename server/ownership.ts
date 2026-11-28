import type { Bot } from './bots'
import { currentTeam, principalOf, type Principal } from './gate'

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
  const name = owner === null ? null : await currentTeam()?.userName(owner)
  return `Only ${name?.split(' ')[0] ?? 'its owner'} can reply.`
}
