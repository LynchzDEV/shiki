import { Elysia } from 'elysia'

import type { AttentionStore } from '../attention'
import { gate, principalOf } from '../gate'
import { buildHistory, type HistoryItem } from '../history'
import { hiddenThread, type JobManager } from '../jobs'
import { askingByChat } from '../bot-asks'
import { createQuotaCache } from '../quota'
import type { TerminalRegistry } from '../terminals'
import { listUserSessions } from '../transcripts'
import { firstAdminNow, isMember, jobOwnership, ownerOf } from '../ownership'
import { mayOpenTerminal, readPolicy } from '../tool-policy'

const SESSION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const SESSION_LIMIT = 60

export type HistoryDeps = {
  manager: Pick<JobManager, 'listJobs'> & Partial<Pick<JobManager, 'getJob'>>
  registry: Pick<TerminalRegistry, 'list' | 'ended'>
  attention?: Pick<AttentionStore, 'list'>
  projectsDir?: string
  scanTtlMs?: number
  now?: () => number
}

export function historyRoutes(deps: HistoryDeps) {
  const now = deps.now ?? Date.now
  const scan = createQuotaCache(() => listUserSessions({ projectsDir: deps.projectsDir, since: now() - SESSION_WINDOW_MS, limit: SESSION_LIMIT }), deps.scanTtlMs ?? 10_000)
  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/history', async ({ request }) => {
      const principal = principalOf(request)
      const waiting = new Set((deps.attention?.list() ?? []).flatMap(item => item.kind === 'permission' && item.chatId !== null ? [item.chatId] : []))
      const jobs = deps.manager.listJobs()
      const firstAdmin = firstAdminNow()
      const owners = new Map([...jobs, ...deps.registry.list(), ...deps.registry.ended()].map((record) => [record.id, ownerOf(record, firstAdmin)]))
      const owned = (items: HistoryItem[]) => items.map((item) => {
        const owner = item.kind === 'claude-history' ? null : owners.get(item.id) ?? null
        return owner === null ? item : { ...item, owner }
      })
      if (!isMember(principal)) {
        const sessions = await scan.get().catch(() => [])
        return { items: owned(buildHistory({ jobs: jobs.filter((job) => !hiddenThread(job)), terminals: deps.registry.list(), ended: deps.registry.ended(), sessions, waiting, asking: askingByChat(jobs) })) }
      }
      const getJob = deps.manager.getJob ?? (() => undefined)
      const mine = (record: { owner?: string }) => ownerOf(record, firstAdmin) === principal.userId
      const ownChats = jobs.filter((job) => {
        const { isChat, owner } = jobOwnership(getJob, job, firstAdmin)
        return !hiddenThread(job) && isChat && owner === principal.userId
      })
      const terminalsAllowed = mayOpenTerminal(principal.role, await readPolicy())
      const terminals = terminalsAllowed ? deps.registry.list().filter(mine) : []
      const ended = terminalsAllowed ? deps.registry.ended().filter(mine) : []
      return { items: owned(buildHistory({ jobs: ownChats, terminals, ended, sessions: [], waiting, asking: askingByChat(jobs) })) }
    })
}
