import { Elysia } from 'elysia'

import { gate } from '../gate'
import type { JobRecord } from '../jobs'
import type { SelfUpdate } from '../self-update'
import { turnPrincipal } from '../turn-tokens'

export const UPDATE_PEOPLE_ONLY = 'Only an admin can update Shikidan.'

export type UpdateRouteDeps = {
  update: SelfUpdate
  getJob: (id: string) => JobRecord | undefined
  openTerminals: () => number
}

export function updateRoutes(deps: UpdateRouteDeps): Elysia {
  const answer = () => ({ ...deps.update.status(), openTerminals: deps.openTerminals() })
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
    .get('/api/update', () => answer())
    .post('/api/update/check', async () => {
      await deps.update.check()
      return answer()
    })
    .post('/api/update', async ({ set }) => {
      try {
        await deps.update.apply()
        return answer()
      } catch (error) {
        return refusal(set, error)
      }
    })
    .delete('/api/update', ({ set }) => {
      try {
        deps.update.cancel()
        return answer()
      } catch (error) {
        return refusal(set, error)
      }
    }) as unknown as Elysia
}
