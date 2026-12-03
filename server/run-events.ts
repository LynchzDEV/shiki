export type RunEvents = { changed(): void; subscribe(listener: () => void): () => void }

export function createRunEvents(): RunEvents {
  const listeners = new Set<() => void>()
  return {
    changed: () => { for (const listener of listeners) listener() },
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

export function eventStreamResponse(events: RunEvents, snapshot: () => unknown | Promise<unknown>, signal: AbortSignal, options: { debounceMs?: number; heartbeatMs?: number } = {}): Response {
  const encoder = new TextEncoder()
  let last = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let unsubscribe = () => {}
  let closed = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => { if (closed) return; closed = true; unsubscribe(); clearTimeout(timer); clearInterval(heartbeat); try { controller.close() } catch {} }
      signal.addEventListener('abort', close, { once: true })
      if (signal.aborted) { close(); return }
      const write = (text: string) => { if (closed || signal.aborted) return; try { controller.enqueue(encoder.encode(text)) } catch {} }
      let sending: Promise<void> = Promise.resolve()
      const send = () => {
        sending = sending.then(async () => { if (closed || signal.aborted) return; const text = JSON.stringify(await snapshot()); if (closed || signal.aborted || text === last) return; last = text; write(`data: ${text}\n\n`) }).catch(close)
      }
      send()
      unsubscribe = events.subscribe(() => { if (!timer) timer = setTimeout(() => { timer = undefined; send() }, options.debounceMs ?? 100) })
      heartbeat = setInterval(() => write(': ping\n\n'), options.heartbeatMs ?? 15000)
    },
    cancel() { closed = true; unsubscribe(); clearTimeout(timer); clearInterval(heartbeat) },
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' } })
}
