import { readPages } from '../../server/html-pages'

declare var self: Worker

self.onmessage = ({ data }: MessageEvent<{ text: string; complete: boolean }>) => {
  if (data.text.endsWith('THROW')) throw new Error('worker broke')
  if (data.text.endsWith('EXIT')) process.exit(1)
  if (data.text.endsWith('LATER')) setTimeout(() => process.exit(1), 10)
  if (data.text.endsWith('ODD')) postMessage('not a reply')
  else if (data.text.endsWith('BENT')) postMessage({ pages: [{ n: 'one' }] })
  else if (data.text.endsWith('FAIL')) postMessage({ error: 'could not read' })
  else postMessage({ pages: readPages(data.text, data.complete) })
}
