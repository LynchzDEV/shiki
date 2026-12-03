import type { AttentionItem } from './attention'
import { botUsableBy, type Bot } from './bots'
import { currentTeam, openNow, principalOf, type Principal } from './gate'
import type { Group, GroupStore } from './groups'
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
  return principal.via === 'open' || principal.userId === owner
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

export function seesGroupChats(principal: Principal, group: Group | null): boolean {
  if (principal.via === 'open') return true
  return group !== null && group.deletedAt === undefined && roleFits(principal, group) && inGroup(principal, group)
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
  return seesGroupChats(principal, group)
}

export function canWriteChat(principal: Principal, root: JobRecord, group: Group | null): boolean {
  if (root.group === undefined) return canWrite(principal, ownerOf(root, firstAdminNow()))
  return group !== null && group.deletedAt === undefined && canUseGroup(principal, group)
}

export function readsJob(principal: Principal, job: JobRecord, getJob: GetJob, groupOf: GroupOf): boolean {
  return readsJobFrom(principal, job, jobSource(job, getJob), getJob, groupOf)
}

function readsJobFrom(principal: Principal, job: JobRecord, source: Source, getJob: GetJob, groupOf: GroupOf): boolean {
  if (principal.via === 'open') return true
  if (isMember(principal) && !jobOwnership(getJob, job).isChat) return false
  return readsSource(principal, source, getJob, groupOf)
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

export type TerminalLink = { id: string; owner?: string; sessionId: string | null; sourceChat?: string }
export type RunLink = { chatId?: string; terminalId?: string; sourceChat?: string }
export type Source =
  | { kind: 'standalone' }
  | { kind: 'missing' }
  | { kind: 'machine' }
  | { kind: 'chat'; root: JobRecord }
  | { kind: 'terminal'; terminal: TerminalLink }
  | { kind: 'job'; job: JobRecord; source: Source }
  | { kind: 'all'; parts: Source[] }
export type GroupOf = (id: string) => Group | null
type SourceLinks = {
  runOf(id: string): RunLink | undefined
  terminalOf(id: string): TerminalLink | undefined
  terminalOfSession(sessionId: string): TerminalLink | undefined
  liveTerminals(): TerminalLink[]
  jobOfSession(sessionId: string): JobRecord | undefined
  getJob: GetJob
  groups: Pick<GroupStore, 'listAny'>
}

export const MACHINE_SOURCE = 'machine'
const STANDALONE: Source = { kind: 'standalone' }
const MISSING: Source = { kind: 'missing' }
const MAX_LINKS = 12
let links: SourceLinks = { runOf: () => undefined, terminalOf: () => undefined, terminalOfSession: () => undefined, liveTerminals: () => [], jobOfSession: () => undefined, getJob: () => undefined, groups: { listAny: async () => [] } }

export async function groupLookup(groups: Pick<GroupStore, 'listAny'>): Promise<GroupOf> {
  const known = new Map((await groups.listAny()).map(group => [group.id, group]))
  return id => known.get(id) ?? null
}

export function useSourceLinks(next: Partial<SourceLinks>): void {
  links = { ...links, ...next }
}

function chatNamed(id: string, getJob: GetJob, depth: number): Source {
  if (depth > MAX_LINKS) return MISSING
  const named = getJob(id)
  const root = named === undefined ? undefined : getJob(threadRootOf(named))
  if (root === undefined) return MISSING
  const chat: Source = { kind: 'chat', root }
  return root.terminalId ? { kind: 'all', parts: [chat, terminalNamed(root.terminalId, getJob, depth + 1)] } : chat
}

export function namedSource(sourceChat: string, getJob: GetJob, depth = 0): Source {
  return sourceChat === MACHINE_SOURCE ? { kind: 'machine' } : chatNamed(sourceChat, getJob, depth)
}

function narrowedBy(sourceChat: string | undefined, live: Source, getJob: GetJob, depth: number): Source {
  return sourceChat === undefined ? live : { kind: 'all', parts: [namedSource(sourceChat, getJob, depth), live] }
}

export function terminalSource(terminal: TerminalLink, getJob: GetJob, depth = 0): Source {
  const job = terminal.sessionId === null ? undefined : links.jobOfSession(terminal.sessionId)
  if (job === undefined || job.terminalId === terminal.id) {
    return terminal.sourceChat === undefined ? { kind: 'terminal', terminal } : namedSource(terminal.sourceChat, getJob, depth)
  }
  return { kind: 'job', job, source: narrowedBy(terminal.sourceChat, jobSource(job, getJob, depth + 1), getJob, depth) }
}

function terminalNamed(id: string, getJob: GetJob, depth: number): Source {
  const terminal = links.terminalOf(id)
  return terminal === undefined ? MISSING : terminalSource(terminal, getJob, depth + 1)
}

export function runSource(run: RunLink, getJob: GetJob, depth = 0): Source {
  const parts = [
    ...(run.sourceChat === undefined ? [] : [namedSource(run.sourceChat, getJob, depth)]),
    ...(run.chatId === undefined ? [] : [chatNamed(run.chatId, getJob, depth)]),
    ...(run.terminalId === undefined ? [] : [terminalNamed(run.terminalId, getJob, depth)]),
  ]
  if (parts.length === 0) return STANDALONE
  if (parts.length === 1) return parts[0]!
  const chats = new Set(parts.flatMap(chatRoots).map(root => root.id))
  // two different chats: the MISSING part denies everyone in team mode while stops still reach both owners
  return { kind: 'all', parts: chats.size > 1 ? [...parts, MISSING] : parts }
}

function chatRoots(source: Source): JobRecord[] {
  if (source.kind === 'all') return source.parts.flatMap(chatRoots)
  if (source.kind === 'job') return chatRoots(source.source)
  return source.kind === 'chat' ? [source.root] : []
}

export function jobSource(job: JobRecord, getJob: GetJob, depth = 0): Source {
  if (depth > MAX_LINKS) return MISSING
  const head = threadRootOf(job) === job.id ? job : getJob(threadRootOf(job))
  if (head === undefined) return MISSING
  const linked = linkedSource(job, head, getJob, depth)
  if (!head.terminalId || linked.kind === 'missing') return linked
  const terminal = terminalNamed(head.terminalId, getJob, depth)
  return linked.kind === 'standalone' ? terminal : { kind: 'all', parts: [linked, terminal] }
}

function linkedSource(job: JobRecord, head: JobRecord, getJob: GetJob, depth: number): Source {
  return narrowedBy(job.sourceChat ?? head.sourceChat, liveSource(job, head, getJob, depth), getJob, depth)
}

function liveSource(job: JobRecord, head: JobRecord, getJob: GetJob, depth: number): Source {
  if (head.askChat !== undefined) return chatNamed(head.askChat, getJob, depth)
  if (head.purpose === 'chat' || job.purpose === 'chat') return { kind: 'chat', root: head }
  if (head.workflowRunId !== undefined) {
    const run = links.runOf(head.workflowRunId)
    return run === undefined ? MISSING : runSource(run, getJob, depth + 1)
  }
  const chatTurn = job.chatTurn ?? head.chatTurn
  const chat = head.chatId === undefined ? undefined : chatNamed(head.chatId, getJob, depth)
  const turn = chatTurn === undefined ? undefined : namedJobSource(chatTurn, getJob, depth)
  const reviewed = head.reviewOf === null ? undefined : namedJobSource(head.reviewOf, getJob, depth)
  return joined(joined(chat, turn), reviewed) ?? STANDALONE
}

function namedJobSource(id: string, getJob: GetJob, depth: number): Source {
  const target = getJob(id)
  return target === undefined ? MISSING : jobSource(target, getJob, depth + 1)
}

function joined(left: Source | undefined, right: Source | undefined): Source | undefined {
  if (left === undefined || right === undefined) return left ?? right
  if (left.kind === 'missing' || right.kind === 'missing') return MISSING
  const sameChat = left.kind === 'chat' && right.kind === 'chat' && left.root.id === right.root.id
  return sameChat ? left : { kind: 'all', parts: [left, right] }
}

export function stopsUnseen(principal: Principal): boolean {
  return principal.via !== 'open' && principal.via !== 'turn' && principal.role === 'admin'
}

export function isServerOwner(principal: Principal): boolean {
  return principal.via === 'open' || (principal.userId !== null && principal.userId === firstAdminNow())
}

export function seesOrdinaryTerminal(principal: Principal, terminal: { owner?: string }): boolean {
  return principal.via === 'open' || !isMember(principal) || ownerOf(terminal, firstAdminNow()) === principal.userId
}

export function chatFree(source: Source): boolean {
  if (source.kind === 'all') return source.parts.every(chatFree)
  if (source.kind === 'job') return chatFree(source.source)
  return source.kind === 'standalone' || source.kind === 'terminal'
}

export function chatOwnersOf(source: Source, firstAdmin: string | null): string[] {
  if (source.kind === 'all') return [...new Set(source.parts.flatMap(part => chatOwnersOf(part, firstAdmin)))]
  if (source.kind === 'job') return chatOwnersOf(source.source, firstAdmin)
  const owner = source.kind === 'chat' ? ownerOf(source.root, firstAdmin) : null
  return owner === null ? [] : [owner]
}

export function readsSource(principal: Principal, source: Source, getJob: GetJob, groupOf: GroupOf): boolean {
  if (principal.via === 'open') return true
  switch (source.kind) {
    case 'standalone': return principal.role === 'admin'
    case 'missing': return false
    case 'machine': return isServerOwner(principal)
    case 'chat': return canReadChat(principal, source.root, source.root.group === undefined ? null : groupOf(source.root.group))
    case 'terminal': return seesOrdinaryTerminal(principal, source.terminal)
    case 'job': return readsJobFrom(principal, source.job, source.source, getJob, groupOf)
    case 'all': return source.parts.every(part => readsSource(principal, part, getJob, groupOf))
  }
}

export type Reader = { job(job: JobRecord): boolean; run(run: RunLink): boolean; source(source: Source): boolean; terminal(terminal: TerminalLink): boolean; session(sessionId: string, transcriptExists: boolean): boolean }

export async function readerFor(principal: Principal): Promise<Reader> {
  const { getJob } = links
  const groupOf = principal.via === 'open' ? () => null : await groupLookup(links.groups)
  const source = (value: Source) => readsSource(principal, value, getJob, groupOf)
  const job = (record: JobRecord) => readsJob(principal, record, getJob, groupOf)
  const terminal = (record: TerminalLink) => source(terminalSource(record, getJob))
  return {
    job,
    run: run => !isMember(principal) && source(runSource(run, getJob)),
    source,
    terminal,
    session: (sessionId, transcriptExists) => {
      const tiedJob = links.jobOfSession(sessionId)
      if (tiedJob !== undefined) return job(tiedJob)
      const tiedTerminal = links.terminalOfSession(sessionId)
      if (tiedTerminal !== undefined) return terminal(tiedTerminal)
      return transcriptExists && source({ kind: 'machine' })
    },
  }
}

const READS_NOTHING: Reader = { job: () => false, run: () => false, source: () => false, terminal: () => false, session: () => false }

export async function requestReader(request: Request): Promise<Reader | null> {
  const principal = principalOf(request)
  if (openNow(principal)) return null
  return principal.via === 'open' ? READS_NOTHING : readerFor(principal)
}

export async function ownerReader(userId: string | null): Promise<Reader | null> {
  const team = currentTeam()
  const on = team?.mode().on === true
  const role = on ? await team!.ownerRole(userId ?? undefined) : 'admin'
  if (typeof role !== 'string') return null
  return readerFor({ via: on ? 'turn' : 'open', role, userId, user: null, sessionId: null, turn: null, chatId: null })
}

export function terminalLinkOf(id: string): TerminalLink | undefined {
  return links.terminalOf(id)
}

export const sourceLink = {
  job: (id: string): JobRecord | undefined => links.getJob(id),
  run: (id: string): RunLink | undefined => links.runOf(id),
}

export function sessionSource(sessionId: string, transcriptExists: boolean): Source | null {
  const job = links.jobOfSession(sessionId)
  if (job !== undefined) return jobSource(job, links.getJob)
  const terminal = links.terminalOfSession(sessionId)
  if (terminal !== undefined) return terminalSource(terminal, links.getJob)
  return transcriptExists ? { kind: 'machine' } : null
}

export function sourceChatOf(source: Source): { sourceChat?: string } {
  const sourceChat = savedSource(source)
  return sourceChat === undefined ? {} : { sourceChat }
}

const terminalsReading = (reads: (root: JobRecord) => boolean): string[] =>
  links.liveTerminals().filter(terminal => chatRoots(terminalSource(terminal, links.getJob)).some(reads)).map(terminal => terminal.id)

export const terminalsOfGroup = (groupId: string): string[] => terminalsReading(root => root.group === groupId)
export const chatTerminals = (): string[] => terminalsReading(() => true)

const rootIds = (source: Source): string[] => [...new Set(chatRoots(source).map(root => root.id))]

function savedSource(source: Source): string | undefined {
  if (source.kind === 'machine') return MACHINE_SOURCE
  const roots = rootIds(source)
  return roots.length === 1 ? roots[0] : undefined
}

export function runStartSource(chat: JobRecord | undefined, terminal: TerminalLink | undefined): { sourceChat?: string } | 'conflict' {
  const fromTerminal = terminal === undefined ? undefined : terminalSource(terminal, links.getJob)
  const fromChat = chat === undefined ? undefined : jobSource(chat, links.getJob)
  if (fromChat !== undefined && fromTerminal !== undefined && fromTerminal.kind !== 'terminal') {
    const [chatSide, terminalSide] = [rootIds(fromChat), rootIds(fromTerminal)]
    if (chatSide.length !== 1 || terminalSide.length !== 1 || chatSide[0] !== terminalSide[0]) return 'conflict'
  }
  const sourceChat = savedSource(fromChat ?? fromTerminal ?? STANDALONE)
  return sourceChat === undefined ? {} : { sourceChat }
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

export function attentionFor(principal: Principal, items: readonly AttentionItem[], getJob: GetJob, _firstAdmin = firstAdminNow(), groupOf: (id: string) => Group | null = () => null): AttentionItem[] {
  if (principal.via === 'open') return [...items]
  return items.filter(item => {
    const chat = item.chatId === null ? undefined : getJob(item.chatId)
    const started = item.jobId === null ? undefined : getJob(item.jobId)
    if ((item.chatId !== null && chat === undefined) || (item.jobId !== null && started === undefined)) return false
    if ([chat, started].some(job => job !== undefined && !readsJob(principal, job, getJob, groupOf))) return false
    if (chat?.purpose !== 'chat') return !isMember(principal)
    if (chat.group === undefined) return true
    const job = (item.kind === 'permission' || item.kind === 'approval') && item.jobId !== null ? getJob(item.jobId) : undefined
    const asker = job === undefined ? null : groupAsker(job, chat, getJob)
    return asker === null || asker === principal.userId
  })
}

export async function pingsServerOwner(job: JobRecord, getJob: GetJob): Promise<boolean> {
  const mode = currentTeam()?.mode()
  if (mode?.on !== true) return true
  const owner: Principal = { via: 'token', role: 'admin', userId: mode.firstAdmin, user: null, sessionId: null, turn: null, chatId: null }
  if (!readsJob(owner, job, getJob, await groupLookup(links.groups))) return false
  const head = groupRootOf(job, getJob)
  return head === undefined || groupAsker(job, head, getJob) === mode.firstAdmin
}
