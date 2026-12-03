import { Elysia } from 'elysia'

import type { Approvals } from '../app-approvals'
import type { AttentionItem, AttentionStore } from '../attention'
import { gate, principalOf, staleOpen, type Principal } from '../gate'
import type { Group, GroupStore } from '../groups'
import { buildHistory, type HistoryItem } from '../history'
import { hiddenThread, type JobManager, type JobRecord } from '../jobs'
import { askingByChat } from '../bot-asks'
import { createQuotaCache } from '../quota'
import type { TerminalRegistry } from '../terminals'
import { listUserSessions } from '../transcripts'
import { createLatestReplies } from '../reply-preview'
import { attentionFor, canWriteChat, firstAdminNow, firstNameOf, isMember, isServerOwner, ownerOf, readsJob, requestReader } from '../ownership'
import { mayOpenTerminal, readPolicy } from '../tool-policy'
import { logSecrets, redactAll } from '../log-redaction'

const SESSION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const SESSION_LIMIT = 60

export type HistoryDeps = {
  manager: Pick<JobManager, 'listJobs'> & Partial<Pick<JobManager, 'getJob' | 'logPath'>>
  registry: Pick<TerminalRegistry, 'list' | 'ended'>
  attention?: Pick<AttentionStore, 'list'>
  approvals?: Pick<Approvals, 'pendingChats' | 'awaitingOthers'>
  groups?: Pick<GroupStore, 'listAny'>
  projectsDir?: string
  scanTtlMs?: number
  now?: () => number
}

function waitingChats(principal: Principal, items: readonly AttentionItem[], getJob: (id: string) => JobRecord | undefined, firstAdmin: string | null, groups: ReadonlyMap<string, Group>): Set<string> {
  const permissions = items.filter(item => item.kind === 'permission' && item.chatId !== null)
  return new Set(attentionFor(principal, permissions, getJob, firstAdmin, id => groups.get(id) ?? null).map(item => item.chatId!))
}

export function historyRoutes(deps: HistoryDeps) {
  const now = deps.now ?? Date.now
  const latestReplies = deps.manager.logPath === undefined ? async () => new Map<string, string>() : createLatestReplies(deps.manager.logPath)
  const scan = createQuotaCache(() => listUserSessions({ projectsDir: deps.projectsDir, since: now() - SESSION_WINDOW_MS, limit: SESSION_LIMIT }), deps.scanTtlMs ?? 10_000)
  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/history', async ({ request }) => {
      const principal = principalOf(request)
      const secrets = await logSecrets()
      const jobs = deps.manager.listJobs().map(job => ({ ...job, label: redactAll(job.label, secrets) }))
      const firstAdmin = firstAdminNow()
      const getJob = deps.manager.getJob ?? (() => undefined)
      const everyGroup = await deps.groups?.listAny() ?? []
      const groupMap = new Map(everyGroup.map(group => [group.id, group]))
      const groups = everyGroup.filter(group => group.deletedAt === undefined)
      const canWrite = (chatId: string) => {
        const root = getJob(chatId)
        return root !== undefined && canWriteChat(principal, root, root.group === undefined ? null : groupMap.get(root.group) ?? null)
      }
      const waiting = new Set([...waitingChats(principal, deps.attention?.list() ?? [], getJob, firstAdmin, groupMap), ...deps.approvals?.pendingChats(principal.userId, canWrite) ?? []])
      const waitingFor = new Map(await Promise.all([...deps.approvals?.awaitingOthers(principal.userId) ?? []].map(async ([chatId, approver]) => [chatId, await firstNameOf(approver) ?? 'the person who asked'] as const)))
      const liveTerminals = deps.registry.list()
      const endedTerminals = deps.registry.ended()
      const owners = new Map([...jobs, ...liveTerminals, ...endedTerminals].map((record) => [record.id, ownerOf(record, firstAdmin)]))
      const terminalRecords = new Map([...endedTerminals, ...liveTerminals].map(record => [record.id, record]))
      const reader = await requestReader(request)
      const shownTerminal = (item: HistoryItem): HistoryItem => {
        if (item.kind !== 'terminal' || reader === null) return item
        const record = terminalRecords.get(item.id)
        if (record !== undefined && reader.terminal(record)) return item
        return { kind: 'terminal', id: item.id, updatedAt: item.updatedAt, engine: item.engine, live: item.live, private: true }
      }
      const owned = (items: HistoryItem[]) => items.map(shownTerminal).map((item) => {
        const owner = item.kind === 'claude-history' ? null : owners.get(item.id) ?? null
        return owner === null ? item : { ...item, owner }
      })
      const groupOf = (id: string) => groupMap.get(id) ?? null
      const shown = jobs.filter(job => !hiddenThread(job) && readsJob(principal, job, getJob, groupOf))
      if (!isMember(principal)) {
        const sessions = isServerOwner(principal) ? await scan.get().catch(() => []) : []
        const replies = await latestReplies(shown)
        if (staleOpen(request)) return { items: [] }
        return { items: owned(buildHistory({ jobs: shown, sessionOwners: jobs, terminals: liveTerminals, ended: endedTerminals, sessions, waiting, waitingFor, asking: askingByChat(jobs), groups, replies })) }
      }
      const mine = (record: { owner?: string }) => ownerOf(record, firstAdmin) === principal.userId
      const ownChats = shown
      const terminalsAllowed = mayOpenTerminal(principal.role, await readPolicy())
      const terminals = terminalsAllowed ? liveTerminals.filter(mine) : []
      const ended = terminalsAllowed ? endedTerminals.filter(mine) : []
      return { items: owned(buildHistory({ jobs: ownChats, terminals, ended, sessions: [], waiting, waitingFor, asking: askingByChat(jobs), groups, replies: await latestReplies(ownChats) })) }
    })
}
