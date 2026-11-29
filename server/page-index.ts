import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import { normalizedText, sliceHtml, type IndexedPage, type ReadPage } from './html-pages'
import type { JobManager, JobRecord } from './jobs'
import { PageReadFailed, pageReader, PageReadTimeout, type PageReader } from './page-reader'
import { configDir } from './secrets'
import { endedNormally, indexable, turnText } from './threads'
import { atomicJson } from './workflows'

export const PAGES_INDEX_FILE = 'pages-index.json'
const BACKFILL_SAVE_EVERY = 200
const KEPT_SHOW_READS = 50
const INDEX_UNREADABLE = 'pages: index unreadable, rebuilding'

const indexFileSchema = z.object({
  version: z.literal(1),
  turns: z.record(z.string(), z.array(z.object({
    n: z.number().int().positive(),
    title: z.string().nullable(),
    spans: z.array(z.number().int().nonnegative()).nullable().optional(),
    textLength: z.number().int().nonnegative().optional(),
  }))),
})

export type PageIndexDeps = { manager: Pick<JobManager, 'listJobs' | 'getJob'>; readLog: (jobId: string) => Promise<string>; dir?: string; reader?: PageReader }
export type PageIndex = {
  entries(): Promise<ReadonlyMap<string, readonly IndexedPage[]>>
  add(job: JobRecord): Promise<void>
  html(job: JobRecord, n: number): Promise<string | null>
  backfill(): Promise<number>
  indexing(): boolean
  flush(): Promise<void>
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const stored = ({ html: _html, ...page }: ReadPage): IndexedPage => page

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
  const reader = deps.reader ?? pageReader
  const path = join(deps.dir ?? configDir(), PAGES_INDEX_FILE)
  const getJob = (id: string) => manager.getJob(id)
  const loaded = loadIndex(path)
  let saving = Promise.resolve()
  let dirty = false
  let running = false
  const showReads = new Map<string, Promise<ReadPage[]>>()

  async function read(job: JobRecord, text: string): Promise<ReadPage[]> {
    try {
      return await reader.read(text, endedNormally(job))
    } catch (error) {
      if (error instanceof PageReadTimeout) console.error(`pages: ${job.id} too slow to read for pages`)
      else if (error instanceof PageReadFailed) console.error(`pages: could not read the pages of ${job.id}: ${error.message}`)
      else throw error
      return []
    }
  }

  function readForShow(job: JobRecord, text: string): Promise<ReadPage[]> {
    const key = `${job.id}\u0000${Bun.hash(text)}`
    const kept = showReads.get(key)
    showReads.delete(key)
    const reading = kept ?? read(job, text)
    showReads.set(key, reading)
    if (showReads.size > KEPT_SHOW_READS) showReads.delete(showReads.keys().next().value!)
    if (kept === undefined) reading.catch(() => { if (showReads.get(key) === reading) showReads.delete(key) })
    return reading
  }

  async function pagesOf(job: JobRecord): Promise<IndexedPage[] | null> {
    const log = await readLog(job.id)
    if (log === '') return null
    return (await read(job, turnText(job, log))).map(stored)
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
    async html(job, n) {
      const turns = await loaded
      const page = turns.get(job.id)?.find((candidate) => candidate.n === n)
      if (page === undefined) return null
      const log = await readLog(job.id)
      if (log === '') return null
      const text = normalizedText(turnText(job, log))
      if (Array.isArray(page.spans) && page.textLength === text.length) return sliceHtml(text, page.spans)
      let pages: ReadPage[]
      try {
        pages = await readForShow(job, text)
      } catch {
        return null
      }
      const next = pages.map(stored)
      if (JSON.stringify(next) !== JSON.stringify(turns.get(job.id))) {
        turns.set(job.id, next)
        await save()
      }
      return pages.find((candidate) => candidate.n === n)?.html ?? null
    },
    indexing: () => running,
    async flush() {
      if (dirty) await save()
      await saving
    },
  }
}
