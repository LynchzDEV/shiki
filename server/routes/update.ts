import { Elysia } from 'elysia'

import { gate } from '../gate'
import type { JobRecord } from '../jobs'
import { requestReader } from '../ownership'
import type { SelfUpdate } from '../self-update'
import { turnPrincipal } from '../turn-tokens'

export const UPDATE_PEOPLE_ONLY = 'Only an admin can update Shikidan.'

export type UpdateRouteDeps = {
  update: SelfUpdate
  getJob: (id: string) => JobRecord | undefined
  listJobs?: () => JobRecord[]
  openTerminals: () => number
}

export const othersRunning = (count: number): string => `${count} other repl${count === 1 ? 'y' : 'ies'} running`

export function updateRoutes(deps: UpdateRouteDeps): Elysia {
  const answer = async (request: Request) => {
    const status = { ...deps.update.status(), openTerminals: deps.openTerminals() }
    if (status.waitingFor.length === 0) return status
    const reader = await requestReader(request)
    if (reader === null) return status
    const mine = (deps.listJobs?.() ?? []).filter(job => job.status === 'running' && reader.job(job)).map(job => job.label).slice(0, status.waitingFor.length)
    const others = status.waitingFor.length - mine.length
    return { ...status, waitingFor: others > 0 ? [...mine, othersRunning(others)] : mine }
  }
  const refusal = (set: { status?: number | string }, error: unknown) => {
    set.status = 409
    return { error: error instanceof Error ? error.message : String(error) }
  }
  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(async ({ request, set }) => {
      if ((await turnPrincipal(request, deps.getJob)) === null) return
      set.status = 403
      return { error: UPDATE_PEOPLE_ONLY }
    })
    .get('/api/update', ({ request }) => answer(request))
    .post('/api/update/check', async ({ request }) => {
      await deps.update.check()
      return answer(request)
    })
    .post('/api/update', async ({ set, request }) => {
      try {
        await deps.update.apply()
        return answer(request)
      } catch (error) {
        return refusal(set, error)
      }
    })
    .delete('/api/update', ({ set, request }) => {
      try {
        deps.update.cancel()
        return answer(request)
      } catch (error) {
        return refusal(set, error)
      }
    }) as unknown as Elysia
}
