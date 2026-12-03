import { lastText } from './activity'
import { botUsableBy, readRemovedBots, resolveBot, type createBotStore, type ResolvedBot } from './bots'
import type { ChatQueue } from './chat-queue'
import { groupPrompt, speakersFor, type GroupBot, type PacketItem } from './group-route'
import type { Group, GroupStore } from './groups'
import type { PromptingMode } from './chat-bridge-core'
import { GROUP_REMOVED, type CreateJobResult, type GroupAsk, type GroupSaid, type JobManager, type JobRecord } from './jobs'
import { engineSupportsResume, type EngineResolver } from './jobs-engine-iface'
import { groupAsker, groupRootOf, threadChain, threadIsRunning, threadRootOf } from './threads'
import { buildTurnTree } from './thread-tree'
import { askerCanUseGroup, GROUP_PEOPLE_ONLY } from './ownership'
import { botStartFolder } from './tool-policy'
import { baseEngine } from './claude-accounts'
import { NO_ACTOR, OPEN_ACTOR } from './connectors/actor'
import { logSecrets, redactedHead } from './log-redaction'

export const NO_BOT_AWAKE = 'No bot in this group can answer right now.'
const LABEL_MAX = 60

export type GroupFlushDeps = {
  manager: JobManager
  resolver: EngineResolver
  queue: ChatQueue
  groups: GroupStore
  bots: ReturnType<typeof createBotStore>
  readLog: (id: string) => Promise<string>
  knownDirectories: () => string[]
  name(userId: string | null): Promise<string>
  wait: (root: JobRecord) => unknown
  needsYou?: (root: JobRecord, text: string) => Promise<void>
}

export type CastBot = GroupBot & { bot: ResolvedBot | null }
type QueueParts = { manager: Pick<JobManager, 'updateJob'>; queue?: Pick<ChatQueue, 'list' | 'remove'> }

export function groupRootsOf(jobs: readonly JobRecord[], groupId?: string): JobRecord[] {
  return jobs.filter(job => job.group !== undefined && threadRootOf(job) === job.id && (groupId === undefined || job.group === groupId))
}

async function clearRounds(rootId: string, deps: Pick<GroupFlushDeps, 'manager' | 'queue'>): Promise<void> {
  await deps.manager.updateJob(rootId, { queueBots: [] })
  for (const item of deps.queue.list(rootId)) await deps.queue.remove(rootId, item.id)
}

async function gone(rootId: string, deps: Pick<GroupFlushDeps, 'manager' | 'queue'>): Promise<'idle'> {
  await clearRounds(rootId, deps)
  return 'idle'
}

export async function endGroupChats(groupId: string, deps: Pick<GroupFlushDeps, 'manager' | 'queue'>): Promise<void> {
  const jobs = deps.manager.listJobs()
  for (const root of groupRootsOf(jobs, groupId)) await clearRounds(root.id, deps)
  await Promise.all(jobs.filter(job => job.status === 'running' && groupRootOf(job, deps.manager.getJob)?.group === groupId).map(job => deps.manager.killJob(job.id)))
}

export async function dropQueuedOf(userId: string, roots: readonly JobRecord[], deps: QueueParts): Promise<void> {
  for (const root of roots) {
    if (root.groupAsk?.by === userId && (root.queueBots?.length ?? 0) > 0) await deps.manager.updateJob(root.id, { queueBots: [] })
    for (const item of deps.queue?.list(root.id) ?? []) if (item.by === userId) await deps.queue?.remove(root.id, item.id)
  }
}

export async function endAskedBy(userId: string, roots: readonly JobRecord[], deps: QueueParts & { manager: Pick<JobManager, 'updateJob' | 'listJobs' | 'getJob' | 'killJob'> }): Promise<void> {
  await dropQueuedOf(userId, roots, deps)
  const ids = new Set(roots.map(root => root.id))
  const asked = deps.manager.listJobs().filter(job => {
    const head = job.status === 'running' ? groupRootOf(job, deps.manager.getJob) : undefined
    return head !== undefined && ids.has(head.id) && groupAsker(job, head, deps.manager.getJob) === userId
  })
  await Promise.all(asked.map(job => deps.manager.killJob(job.id)))
}
type Failure = { ok: false; status: number; error: string }

export async function groupCast(group: Group, bots: GroupFlushDeps['bots']): Promise<CastBot[]> {
  const removed = await readRemovedBots(bots.base)
  return Promise.all(group.bots.map(async id => {
    const bot = await resolveBot(bots, id)
    if ('unavailable' in bot) return { id, name: removed[id]?.name ?? id, awake: false, bot: null }
    return { id, name: bot.name, awake: bot.kind !== 'personal' && botUsableBy(bot, group.role), bot }
  }))
}

export function speakerSession(chain: readonly JobRecord[], botId: string): string | null {
  return chain.findLast(job => job.speaker === botId && typeof job.sessionId === 'string' && job.sessionId !== '')?.sessionId ?? null
}

export function lastSpeaker(chain: readonly JobRecord[]): string | null {
  return chain.findLast(job => job.speaker !== undefined && job.status !== 'running')?.speaker ?? null
}

export async function groupItems(chain: readonly JobRecord[], speaker: string, current: GroupAsk, readLog: (id: string) => Promise<string>, name: (userId: string | null) => Promise<string>, botName: (id: string) => string): Promise<PacketItem[]> {
  const isCurrent = (said: GroupSaid, job: JobRecord) => said.by === current.by && said.text === current.text && job.startedAt >= current.at
  const items: PacketItem[] = []
  const answer = async (job: JobRecord) => {
    if (job.speaker === undefined || job.speaker === speaker || job.status === 'running') return
    const text = lastText(await readLog(job.id))
    if (text !== '') items.push({ kind: 'bot', from: botName(job.speaker), text })
  }
  const lastOwn = chain.findLastIndex(job => job.speaker === speaker)
  const own = chain[lastOwn]
  if (own !== undefined) for (const job of chain.slice(0, lastOwn)) if ((job.endedAt ?? Infinity) > own.startedAt) await answer(job)
  for (const job of chain.slice(lastOwn + 1)) {
    if (job.said !== undefined && !isCurrent(job.said, job)) items.push({ kind: 'person', from: await name(job.said.by), text: job.said.text })
    await answer(job)
  }
  return items
}

async function packetPeople(group: Group, name: GroupFlushDeps['name']): Promise<string[] | null> {
  return group.owner === null ? null : Promise.all(group.people.map(name))
}

type Turn = { root: JobRecord | null; group: Group; cast: CastBot[]; speaker: string; ask: GroupAsk; said?: GroupSaid; skipped: string[] }

async function startSpeaker(turn: Turn, deps: GroupFlushDeps): Promise<CreateJobResult | Failure> {
  const created = await createSpeaker(turn, deps)
  if (!created.ok) return created
  const group = await deps.groups.get(turn.group.id)
  if (group !== null && await askerCanUseGroup(turn.ask.by, group)) return created
  await deps.manager.killJob(created.job.id)
  return group === null ? { ok: false, status: 409, error: GROUP_REMOVED } : { ok: false, status: 403, error: GROUP_PEOPLE_ONLY }
}

async function createSpeaker(turn: Turn, deps: GroupFlushDeps): Promise<CreateJobResult | Failure> {
  const bot = turn.cast.find(entry => entry.id === turn.speaker)?.bot
  if (bot === null || bot === undefined) return { ok: false, status: 409, error: NO_BOT_AWAKE }
  const start = await botStartFolder(bot, turn.group.role, deps.knownDirectories)
  if (!start.ok) return { ok: false, status: 409, error: start.error }
  const jobs = deps.manager.listJobs()
  const chain = turn.root === null ? [] : threadChain(jobs, turn.root.id)
  const nameOf = (id: string) => turn.cast.find(entry => entry.id === id)?.name ?? id
  const secrets = await logSecrets()
  const prompt = groupPrompt({
    groupName: turn.group.name,
    speaker: bot.name,
    others: turn.cast.filter(entry => entry.id !== turn.speaker).map(entry => entry.name),
    people: await packetPeople(turn.group, deps.name),
    items: await groupItems(chain, turn.speaker, turn.ask, deps.readLog, deps.name, nameOf),
    ask: { from: await deps.name(turn.ask.by), text: turn.ask.text },
    secrets,
  })
  const fields = { engine: baseEngine(bot.engine), cwd: start.path, prompt, purpose: 'chat' as const, source: 'user' as const, speaker: turn.speaker, skipped: turn.skipped, sender: turn.ask.by, actor: turn.ask.actor ?? (turn.ask.by === null ? NO_ACTOR : { kind: 'person' as const, id: turn.ask.by }), ...(turn.said === undefined ? {} : { said: turn.said }), ...(turn.ask.mode === undefined ? {} : { askedMode: turn.ask.mode }) }
  if (turn.root === null) {
    const label = redactedHead((turn.ask.text.split('\n')[0] ?? '').trim(), LABEL_MAX, secrets)
    return deps.manager.createJob({ ...fields, label, group: turn.group.id, bot: turn.speaker, groupAsk: turn.ask, queueBots: [], ...(turn.ask.by === null ? {} : { owner: turn.ask.by }), ...(start.project === undefined ? {} : { project: start.project }) }, deps.resolver)
  }
  const last = buildTurnTree(turn.root.id, jobs).turns.at(-1)
  const session = engineSupportsResume(baseEngine(bot.engine)) ? speakerSession(chain, turn.speaker) : null
  return deps.manager.createJob({
    ...fields,
    label: turn.root.label,
    threadRoot: turn.root.id,
    edit: turn.root.edit ?? false,
    project: turn.root.project ?? null,
    ...(last === undefined ? {} : { parentJobId: last.id, prevTurnId: last.id }),
    ...(session === null ? {} : { resumeSessionId: session }),
  }, deps.resolver)
}

async function startTogether(root: JobRecord, group: Group, cast: CastBot[], speakers: readonly string[], ask: GroupAsk, deps: GroupFlushDeps): Promise<void> {
  for (const speaker of speakers) {
    const created = await startSpeaker({ root, group, cast, speaker, ask, skipped: [] }, deps)
    if (created.ok) continue
    if (created.error === GROUP_REMOVED || created.error === GROUP_PEOPLE_ONLY) return
    await deps.needsYou?.(root, `Needs you: ${created.error}`)
  }
}

export async function startGroupChat(group: Group, input: { text: string; by: string | null; mode?: PromptingMode }, deps: GroupFlushDeps): Promise<{ ok: true; chat: string } | Failure> {
  const cast = await groupCast(group, deps.bots)
  const { speakers, skipped } = speakersFor({ text: input.text, bots: cast, lead: group.lead, lastSpeaker: null })
  const [first, ...rest] = speakers
  if (first === undefined) return { ok: false, status: 409, error: NO_BOT_AWAKE }
  const ask = { by: input.by, text: input.text, at: Date.now(), ...(input.mode === undefined ? {} : { mode: input.mode }), ...(input.by === null ? { actor: OPEN_ACTOR } : {}) }
  const created = await startSpeaker({ root: null, group, cast, speaker: first, ask, said: { by: input.by, text: input.text }, skipped }, deps)
  if (!created.ok) return created
  await startTogether(created.job, group, cast, rest, ask, deps)
  return { ok: true, chat: created.job.id }
}

export async function flushGroup(root: JobRecord, deps: GroupFlushDeps): Promise<'waiting' | 'started' | 'idle'> {
  if (threadIsRunning(threadChain(deps.manager.listJobs(), root.id))) {
    deps.wait(root)
    return 'waiting'
  }
  if (root.group === undefined) return 'idle'
  const group = await deps.groups.get(root.group)
  if (group === null) return gone(root.id, deps)
  const cast = await groupCast(group, deps.bots)
  const awake = (id: string) => cast.some(entry => entry.id === id && entry.awake)
  const current = deps.manager.getJob(root.id) ?? root
  const queued = current.queueBots ?? []
  const refused = async (error: string) => { await deps.needsYou?.(current, `Needs you: ${error}`) }
  const askerLeft = async (by: string) => {
    await dropQueuedOf(by, [deps.manager.getJob(root.id) ?? current], deps)
    return flushGroup(root, deps)
  }

  if (queued.length > 0) {
    const next = queued.findIndex(awake)
    const speaker = next === -1 ? undefined : queued[next]
    if (speaker !== undefined && current.groupAsk !== undefined) {
      await deps.manager.updateJob(root.id, { queueBots: queued.slice(next + 1) })
      const created = await startSpeaker({ root: current, group, cast, speaker, ask: current.groupAsk, skipped: queued.slice(0, next) }, deps)
      if (created.ok) return 'started'
      if (created.error === GROUP_REMOVED) return gone(root.id, deps)
      if (created.error === GROUP_PEOPLE_ONLY) return askerLeft(current.groupAsk.by!)
      await deps.manager.updateJob(root.id, { queueBots: queued })
      await refused(created.error)
      return 'idle'
    }
    await deps.manager.updateJob(root.id, { queueBots: [] })
  }

  const item = await deps.queue.takeOne(root.id)
  if (item === null) return 'idle'
  const chain = threadChain(deps.manager.listJobs(), root.id)
  const { speakers, skipped } = speakersFor({ text: item.text, bots: cast, lead: group.lead, lastSpeaker: lastSpeaker(chain) })
  const [first, ...rest] = speakers
  if (first === undefined) {
    await refused(`no bot in ${group.name} could answer`)
    return flushGroup(root, deps)
  }
  const by = item.by ?? null
  const ask = { by, text: item.text, at: Date.now(), ...(item.mode === undefined ? {} : { mode: item.mode }), ...(item.by === undefined ? { actor: NO_ACTOR } : item.by === null ? { actor: OPEN_ACTOR } : {}) }
  await deps.manager.updateJob(root.id, { groupAsk: ask, queueBots: [] })
  const created = await startSpeaker({ root: current, group, cast, speaker: first, ask, said: { by, text: item.text }, skipped }, deps)
  if (created.ok) {
    await startTogether(deps.manager.getJob(root.id) ?? current, group, cast, rest, ask, deps)
    return 'started'
  }
  if (created.error === GROUP_REMOVED) return gone(root.id, deps)
  if (created.error === GROUP_PEOPLE_ONLY) return askerLeft(by!)
  await deps.queue.restore(root.id, [item])
  await deps.manager.updateJob(root.id, { groupAsk: current.groupAsk, queueBots: current.queueBots })
  await refused(created.error)
  return 'idle'
}
