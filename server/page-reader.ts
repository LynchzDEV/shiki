import { z } from 'zod'

import { lexable, normalizedText, type ReadPage } from './html-pages'

const PAGE_READ_TIMEOUT_MS = 2000
const READER_STOPPED = 'the page reader stopped'
const WORKER_URL = new URL('./page-reader-worker.ts', import.meta.url).href

export class PageReadTimeout extends Error {}
export class PageReadFailed extends Error {}

export type PageReader = { read(text: string, complete: boolean): Promise<ReadPage[]> }
type PageReaderOptions = { timeoutMs?: number; workerUrl?: string }
const replySchema = z.union([
  z.object({
    pages: z.array(z.object({
      n: z.number().int().positive(),
      title: z.string().nullable(),
      closed: z.boolean(),
      complete: z.boolean(),
      spans: z.array(z.number().int().nonnegative()).nullable(),
      textLength: z.number().int().nonnegative(),
      html: z.string(),
    })),
  }),
  z.object({ error: z.string() }),
])

export function createPageReader(options: PageReaderOptions = {}): PageReader {
  const timeoutMs = options.timeoutMs ?? PAGE_READ_TIMEOUT_MS
  let worker: Worker | null = null
  let fail: ((error: Error) => void) | null = null
  let queue: Promise<unknown> = Promise.resolve()

  function spawn(): Worker {
    const spawned = new Worker(options.workerUrl ?? WORKER_URL, { ref: false })
    spawned.addEventListener('close', () => {
      if (worker !== spawned) return
      worker = null
      fail?.(new Error(READER_STOPPED))
    })
    return spawned
  }

  function ask(text: string, complete: boolean): Promise<ReadPage[]> {
    const current = worker ??= spawn()
    return new Promise<ReadPage[]>((resolve, reject) => {
      const timer = setTimeout(() => stop(new PageReadTimeout(`reading pages took over ${timeoutMs} ms`)), timeoutMs)
      const settle = () => {
        clearTimeout(timer)
        fail = null
      }
      const stop = (error: Error) => {
        settle()
        current.terminate()
        if (worker === current) worker = null
        reject(error)
      }
      fail = stop
      current.onerror = () => stop(new Error(READER_STOPPED))
      current.onmessageerror = () => stop(new Error(READER_STOPPED))
      current.onmessage = ({ data }: MessageEvent<unknown>) => {
        const reply = replySchema.safeParse(data)
        if (!reply.success) return stop(new Error(READER_STOPPED))
        settle()
        if ('error' in reply.data) reject(new PageReadFailed(reply.data.error))
        else resolve(reply.data.pages)
      }
      current.postMessage({ text, complete })
    })
  }

  return {
    read(text, complete) {
      const normalized = normalizedText(text)
      if (!lexable(normalized)) return Promise.resolve([])
      const reading = queue.then(() => ask(normalized, complete))
      queue = reading.catch(() => {})
      return reading
    },
  }
}

export const pageReader = createPageReader()
