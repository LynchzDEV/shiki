import { lexable, normalizedText, type ReadPage } from './html-pages'

const PAGE_READ_TIMEOUT_MS = 2000
const READER_STOPPED = 'the page reader stopped'
const WORKER_URL = new URL('./page-reader-worker.ts', import.meta.url).href

export class PageReadTimeout extends Error {}
export class PageReadFailed extends Error {}

export type PageReader = { read(text: string, complete: boolean): Promise<ReadPage[]> }
type PageReaderOptions = { timeoutMs?: number; workerUrl?: string }
type Reply = { pages: ReadPage[] } | { error: string }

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
      current.onmessage = ({ data }: MessageEvent<Reply>) => {
        settle()
        if ('error' in data) reject(new PageReadFailed(data.error))
        else resolve(data.pages)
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
