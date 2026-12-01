export const MEMBER_ROLES = ['biz', 'po', 'dev'] as const
export type MemberRole = typeof MEMBER_ROLES[number]
export type NamedBot = { id: string; name: string }
export type ProjectUsers = { bots: NamedBot[]; roles: MemberRole[] }

const ROLE_LABELS: Record<MemberRole, string> = { biz: 'Biz', po: 'PO', dev: 'Dev' }

const roleList = (roles: readonly string[]): string => roles.map(role => ROLE_LABELS[role as MemberRole] ?? role).join(', ')
const botList = (bots: readonly NamedBot[]): string => bots.map(bot => bot.name).join(', ')

export function newReposLines(users: ProjectUsers): string[] {
  return [
    users.bots.length > 0 ? `Now reading the new repos: ${botList(users.bots)}.` : '',
    users.roles.length > 0 ? `Roles that can read them too: ${roleList(users.roles)}.` : '',
  ].filter(line => line !== '')
}

export function droppedReposLines(users: ProjectUsers): string[] {
  return [
    users.bots.length > 0 ? `No longer reading the removed repos: ${botList(users.bots)}.` : '',
    users.roles.length > 0 ? `Roles that lose them too: ${roleList(users.roles)}.` : '',
  ].filter(line => line !== '')
}

export function removedProjectLines(users: ProjectUsers): string[] {
  return [
    users.bots.length > 0 ? `Bots using it lose it: ${botList(users.bots)}.` : '',
    users.roles.length > 0 ? `Roles that can read it lose it too: ${roleList(users.roles)}.` : '',
  ].filter(line => line !== '')
}

