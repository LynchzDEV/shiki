import { SHIKIDAN_BOT_ID, createBotStore, madeFromBlank, type Bot } from './bots'
import { createProjectStore } from './projects'
import { readPolicy, setReadProjects, type Policy } from './tool-policy'

import { MEMBER_ROLES, type NamedBot, type ProjectUsers } from './project-access-wording'

export { MEMBER_ROLES, droppedReposLines, newReposLines, removedProjectLines, type MemberRole, type NamedBot, type ProjectUsers } from './project-access-wording'

const named = (bot: Bot): NamedBot => ({ id: bot.id, name: bot.name })
const byName = (a: Bot, b: Bot) => a.name.localeCompare(b.name)

export function projectUsers(id: string, bots: readonly Bot[], policy: Policy): ProjectUsers {
  const stored = bots.filter(bot => bot.id !== SHIKIDAN_BOT_ID)
  const direct = stored.filter(bot => bot.kind !== 'personal' && bot.projects.includes(id)).sort(byName)
  const presets = new Set(direct.filter(bot => bot.kind === 'preset').map(bot => bot.id))
  const personal = stored.filter(bot => madeFromBlank(bot) ? bot.projects.includes(id) : bot.kind === 'personal' && bot.presetId !== null && presets.has(bot.presetId)).sort(byName)
  return { bots: [...direct, ...personal].map(named), roles: MEMBER_ROLES.filter(role => policy[role].readProjects.includes(id)) }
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
