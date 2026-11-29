import { readPages } from './html-pages'

declare var self: Worker

self.onmessage = ({ data }: MessageEvent<{ text: string; complete: boolean }>) => {
  try {
    postMessage({ pages: readPages(data.text, data.complete) })
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
