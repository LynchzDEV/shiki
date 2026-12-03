import { Elysia } from 'elysia'

import { gate, openNow, principalOf, staleOpen } from '../gate'
import type { GroupStore } from '../groups'
import type { JobManager, JobRecord } from '../jobs'
import { readsJob } from '../ownership'
import type { PageIndex } from '../page-index'
import { chatFirst, findPage, inScope, PAGE_GONE, PAGE_NOT_FOUND, pageRows, parsePageId, searchRows, type PageRow, type PageScope } from '../pages'

export type PagesDeps = { manager: Pick<JobManager, 'getJob'>; index: Pick<PageIndex, 'entries' | 'indexing' | 'html'>; groups: Pick<GroupStore, 'listAny'> }

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const BAD_LIMIT = 'limit must be a whole number from 1 to 200'
const BAD_OFFSET = 'offset must be a whole number'
const BAD_VERSION = 'v must be a version number'
const WHOLE_NUMBER = /^\d+$/
const VERSION_NUMBER = /^[1-9]\d*$/

const wholeNumber = (value: string | undefined, fallback: number): number => value === undefined ? fallback : WHOLE_NUMBER.test(value) ? Number(value) : Number.NaN

export function pagesRoutes(deps: PagesDeps) {
  const getJob = (id: string) => deps.manager.getJob(id)

  async function readableRows(request: Request, scope: PageScope = {}): Promise<PageRow[]> {
    const principal = principalOf(request)
    const groups = new Map((await deps.groups.listAny()).map(group => [group.id, group]))
    const reads = (root: JobRecord) => inScope(root, scope) && (principal.via === 'open' ? openNow(principal) : readsJob(principal, root, getJob, id => groups.get(id) ?? null))
    return pageRows(await deps.index.entries(), getJob, reads)
  }

  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/pages', async ({ request, query, set }) => {
      const limit = wholeNumber(query.limit, DEFAULT_LIMIT)
      if (!(limit >= 1 && limit <= MAX_LIMIT)) {
        set.status = 400
        return { error: BAD_LIMIT }
      }
      const offset = wholeNumber(query.offset, 0)
      if (Number.isNaN(offset)) {
        set.status = 400
        return { error: BAD_OFFSET }
      }
      const scope = { ...(query.bot ? { bot: query.bot } : {}), ...(query.group ? { group: query.group } : {}) }
      const rows = chatFirst(searchRows(await readableRows(request, scope), query.q ?? ''), query.first || undefined)
      return { pages: rows.slice(offset, offset + limit), total: rows.length, indexing: deps.index.indexing(), scoped: true }
    })
    .get('/api/pages/:id', async ({ request, params, query, set }) => {
      if (query.v !== undefined && !VERSION_NUMBER.test(query.v)) {
        set.status = 400
        return { error: BAD_VERSION }
      }
      const found = findPage(await readableRows(request), params.id, query.v === undefined ? undefined : Number(query.v))
      if (found === null) {
        set.status = 404
        return { error: PAGE_NOT_FOUND }
      }
      const html = await deps.index.html(getJob(found.version.turn)!, parsePageId(found.version.id)!.n)
      if (staleOpen(request)) {
        set.status = 404
        return { error: PAGE_NOT_FOUND }
      }
      if (html === null) {
        set.status = 404
        return { error: PAGE_GONE }
      }
      return { page: found.row, version: found.version, html }
    })
}
