import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import { htmlBlocks, pageTitle, type IndexedPage } from './html-pages'
import type { JobManager, JobRecord } from './jobs'
import { configDir } from './secrets'
import { endedNormally, indexable, turnText } from './threads'
import { atomicJson } from './workflows'

export const PAGES_INDEX_FILE = 'pages-index.json'
const BACKFILL_SAVE_EVERY = 200
const INDEX_UNREADABLE = 'pages: index unreadable, rebuilding'

const indexFileSchema = z.object({
  version: z.literal(1),
  turns: z.record(z.string(), z.array(z.object({ n: z.number().int().positive(), title: z.string().nullable() }))),
})

export type PageIndexDeps = { manager: Pick<JobManager, 'listJobs' | 'getJob'>; readLog: (jobId: string) => Promise<string>; dir?: string }
export type PageIndex = {
  entries(): Promise<ReadonlyMap<string, readonly IndexedPage[]>>
  add(job: JobRecord): Promise<void>
  backfill(): Promise<number>
  indexing(): boolean
  flush(): Promise<void>
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

async function loadIndex(path: string): Promise<Map<string, IndexedPage[]>> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    console.error(INDEX_UNREADABLE)
    return new Map()
  }
  try {
    return new Map(Object.entries(indexFileSchema.parse(JSON.parse(raw)).turns))
  } catch {
    console.error(INDEX_UNREADABLE)
    return new Map()
  }
}

export function createPageIndex(deps: PageIndexDeps): PageIndex {
  const { manager, readLog } = deps
  const path = join(deps.dir ?? configDir(), PAGES_INDEX_FILE)
  const getJob = (id: string) => manager.getJob(id)
  const loaded = loadIndex(path)
  let saving = Promise.resolve()
  let dirty = false
  let running = false

  async function pagesOf(job: JobRecord): Promise<IndexedPage[] | null> {
    const log = await readLog(job.id)
    if (log === '') return null
    try {
      return htmlBlocks(turnText(job, log), endedNormally(job)).map(({ n, html }) => ({ n, title: pageTitle(html) }))
    } catch (error) {
      console.error(`pages: could not read the pages of ${job.id}: ${messageOf(error)}`)
      return []
    }
  }

  async function write(turns: Map<string, IndexedPage[]>): Promise<void> {
    for (const id of turns.keys()) {
      const job = getJob(id)
      if (job === undefined || !indexable(job, getJob)) turns.delete(id)
    }
    try {
      await atomicJson(path, { version: 1, turns: Object.fromEntries(turns) })
    } catch (error) {
      console.error(`pages: could not save the index: ${messageOf(error)}`)
    }
  }

  async function save(): Promise<void> {
    const turns = await loaded
    dirty = false
    saving = saving.then(() => write(turns))
    return saving
  }

  return {
    entries: () => loaded,
    async add(job) {
      const turns = await loaded
      if (!indexable(job, getJob)) return
      const pages = await pagesOf(job)
      if (pages === null) return
      turns.set(job.id, pages)
      await save()
    },
    async backfill() {
      running = true
      try {
        const turns = await loaded
        const missing = manager.listJobs()
          .filter((job) => !turns.has(job.id) && indexable(job, getJob))
          .sort((left, right) => right.startedAt - left.startedAt)
        let added = 0
        for (const job of missing) {
          try {
            const pages = await pagesOf(job)
            if (pages === null) continue
            turns.set(job.id, pages)
            dirty = true
            added += 1
            if (added % BACKFILL_SAVE_EVERY === 0) await save()
          } catch (error) {
            console.error(`pages: could not index ${job.id}: ${messageOf(error)}`)
          }
        }
        if (dirty) await save()
        return added
      } finally {
        running = false
      }
    },
    indexing: () => running,
    async flush() {
      if (dirty) await save()
      await saving
    },
  }
}
