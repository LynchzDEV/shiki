import { Elysia } from 'elysia'

import type { AttentionStore } from '../attention'
import { gate, principalOf } from '../gate'
import type { Group, GroupStore } from '../groups'
import type { JobRecord } from '../jobs'
import { liveSignal } from '../live-connections'
import { attentionFor, firstAdminNow } from '../ownership'
import { eventStreamResponse } from '../run-events'

type GroupMap = ReadonlyMap<string, Group>

export function attentionRoutes(store: AttentionStore, getJob: (id: string) => JobRecord | undefined = () => undefined, groups?: GroupStore): Elysia {
  const groupMap = async (): Promise<GroupMap> => new Map((await groups?.list() ?? []).map(group => [group.id, group]))
  const visible = (request: Request, known: GroupMap) => attentionFor(principalOf(request), store.list(), getJob, firstAdminNow(), id => known.get(id) ?? null)
  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/attention', async ({ request }) => ({ items: visible(request, await groupMap()) }))
    .get('/api/attention/stream', async ({ request }) => {
      let known = await groupMap()
      const signal = liveSignal(request)
      const stop = store.subscribe(() => { void groupMap().then(next => { known = next }) })
      signal.addEventListener('abort', stop, { once: true })
      return eventStreamResponse(store, () => ({ items: visible(request, known) }), signal)
    })
    .post('/api/attention/:key/dismiss', async ({ params, set, request }) => {
      const key = decodeURIComponent(params.key)
      const item = visible(request, await groupMap()).find(entry => entry.key === key)
      if (item === undefined) { set.status = 404; return { error: 'Nothing waiting under that key' } }
      if (item.kind === 'permission') { set.status = 409; return { error: 'Answer the permission request instead' } }
      if (item.kind === 'approval') { set.status = 409; return { error: item.key.startsWith('settings:') ? 'Approve or skip the change instead' : 'Post or skip the request instead' } }
      await store.resolve(key)
      return { ok: true }
    })
}
