import { readRemovedBots, resolveBot, type Bot, type createBotStore } from './bots'
import { groupCast } from './group-flush'
import type { Group, GroupStore } from './groups'
import type { JobRecord } from './jobs'

export const REMOVED_GROUP = 'Removed group'
const DEFAULT_LOOK: Bot['look'] = { kind: 'mochi', palette: 'paper' }

type BotStore = ReturnType<typeof createBotStore>
export type BotView = { id: string; name: string; look: Bot['look']; awake: boolean }
export type ThreadGroup = { id: string; name: string; removed: boolean; owner: string | null; bots: BotView[]; people: { id: string; name: string }[]; speakers: Record<string, string>; chats: number }

export async function groupBotViews(group: Group, bots: BotStore): Promise<BotView[]> {
  const removed = await readRemovedBots(bots.base)
  return (await groupCast(group, bots)).map(entry => ({ id: entry.id, name: entry.name, look: entry.bot?.look ?? removed[entry.id]?.look ?? DEFAULT_LOOK, awake: entry.awake }))
}

async function sleepingViews(ids: readonly string[], bots: BotStore): Promise<BotView[]> {
  const removed = await readRemovedBots(bots.base)
  return Promise.all(ids.map(async id => {
    const bot = await resolveBot(bots, id)
    const found = 'unavailable' in bot ? removed[id] : bot
    return { id, name: found?.name ?? id, look: found?.look ?? DEFAULT_LOOK, awake: false }
  }))
}

export const groupChatCount = (jobs: readonly JobRecord[], groupId: string): number =>
  jobs.filter(job => job.group === groupId && job.threadRoot === job.id && job.deletedAt === undefined).length

export async function threadGroup(root: JobRecord | undefined, chain: readonly JobRecord[], deps: { groups: GroupStore; bots: BotStore; jobs: readonly JobRecord[]; people(group: Group): string[]; name(userId: string): Promise<string> }): Promise<ThreadGroup | null> {
  if (root?.group === undefined) return null
  const group = await deps.groups.getAny(root.group)
  const speakers = Object.fromEntries(chain.flatMap(job => job.speaker === undefined ? [] : [[job.id, job.speaker]]))
  const base = { id: root.group, speakers, chats: groupChatCount(deps.jobs, root.group) }
  if (group === null) return { ...base, name: REMOVED_GROUP, removed: true, owner: null, bots: await sleepingViews([...new Set(Object.values(speakers))], deps.bots), people: [] }
  const people = await Promise.all(deps.people(group).map(async id => ({ id, name: await deps.name(id) })))
  if (group.deletedAt !== undefined) return { ...base, name: REMOVED_GROUP, removed: true, owner: group.owner, bots: await sleepingViews(group.bots, deps.bots), people }
  return { ...base, name: group.name, removed: false, owner: group.owner, bots: await groupBotViews(group, deps.bots), people }
}
