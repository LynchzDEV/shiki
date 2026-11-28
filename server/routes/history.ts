import { Elysia } from 'elysia'

import type { AttentionStore } from '../attention'
import { requireLocal } from '../auth'
import { buildHistory } from '../history'
import { hiddenThread, type JobManager } from '../jobs'
import { askingByChat } from '../bot-asks'
import { createQuotaCache } from '../quota'
import type { TerminalRegistry } from '../terminals'
import { listUserSessions } from '../transcripts'

const SESSION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const SESSION_LIMIT = 60

export type HistoryDeps = {
  manager: Pick<JobManager, 'listJobs'>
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
    .onBeforeHandle(requireLocal)
    .get('/api/history', async () => {
      const sessions = await scan.get().catch(() => [])
      const waiting = new Set((deps.attention?.list() ?? []).flatMap(item => item.kind === 'permission' && item.chatId !== null ? [item.chatId] : []))
      const jobs = deps.manager.listJobs()
      return { items: buildHistory({ jobs: jobs.filter((job) => !hiddenThread(job)), terminals: deps.registry.list(), ended: deps.registry.ended(), sessions, waiting, asking: askingByChat(jobs) }) }
    })
}
