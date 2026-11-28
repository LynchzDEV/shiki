import { Elysia } from 'elysia'

import type { AttentionStore } from '../attention'
import { gate, principalOf } from '../gate'
import type { JobRecord } from '../jobs'
import { liveSignal } from '../live-connections'
import { attentionFor } from '../ownership'
import { eventStreamResponse } from '../run-events'

export function attentionRoutes(store: AttentionStore, getJob: (id: string) => JobRecord | undefined = () => undefined): Elysia {
  const visible = (request: Request) => attentionFor(principalOf(request), store.list(), getJob)
  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/attention', ({ request }) => ({ items: visible(request) }))
    .get('/api/attention/stream', ({ request }) => eventStreamResponse(store, () => ({ items: visible(request) }), liveSignal(request)))
    .post('/api/attention/:key/dismiss', async ({ params, set, request }) => {
      const key = decodeURIComponent(params.key)
      const item = visible(request).find(entry => entry.key === key)
      if (item === undefined) { set.status = 404; return { error: 'Nothing waiting under that key' } }
      if (item.kind === 'permission') { set.status = 409; return { error: 'Answer the permission request instead' } }
      await store.resolve(key)
      return { ok: true }
    })
}
