import { ROLE_NAMES, SHIKIDAN_BOT_ID, createBotStore, type Bot } from './bots'
import { createProjectStore } from './projects'
import { readPolicy, setReadProjects, type Policy } from './tool-policy'

export const MEMBER_ROLES = ['biz', 'po', 'dev'] as const
export type MemberRole = typeof MEMBER_ROLES[number]
export type NamedBot = { id: string; name: string }
export type ProjectUsers = { bots: NamedBot[]; roles: MemberRole[] }

const named = (bot: Bot): NamedBot => ({ id: bot.id, name: bot.name })
const byName = (a: Bot, b: Bot) => a.name.localeCompare(b.name)

export function projectUsers(id: string, bots: readonly Bot[], policy: Policy): ProjectUsers {
  const stored = bots.filter(bot => bot.id !== SHIKIDAN_BOT_ID)
  const direct = stored.filter(bot => bot.kind !== 'personal' && bot.projects.includes(id)).sort(byName)
  const presets = new Set(direct.filter(bot => bot.kind === 'preset').map(bot => bot.id))
  const personal = stored.filter(bot => bot.kind === 'personal' && bot.presetId !== null && presets.has(bot.presetId)).sort(byName)
  return { bots: [...direct, ...personal].map(named), roles: MEMBER_ROLES.filter(role => policy[role].readProjects.includes(id)) }
}

const roleList = (roles: readonly string[]): string => roles.map(role => ROLE_NAMES[role as MemberRole] ?? role).join(', ')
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

export async function removeProjectEverywhere(id: string, base: string, step: (name: string) => Promise<void> = async () => {}): Promise<NamedBot[]> {
  const bots = createBotStore(base)
  const removedFrom: NamedBot[] = []
  for (const bot of await bots.list()) {
    if (bot.id === SHIKIDAN_BOT_ID || !bot.projects.includes(id)) continue
    await bots.save({ ...bot, projects: bot.projects.filter(other => other !== id) })
    removedFrom.push(named(bot))
    await step(`bot ${bot.id}`)
  }
  const policy = await readPolicy(base)
  for (const role of MEMBER_ROLES) {
    if (!policy[role].readProjects.includes(id)) continue
    await setReadProjects(role, policy[role].readProjects.filter(other => other !== id), base)
    await step(`role ${role}`)
  }
  await createProjectStore(base).remove(id)
  return removedFrom
}
