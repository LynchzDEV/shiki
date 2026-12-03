import { Elysia } from 'elysia'

export const COMPRESS_MIN_CHARS = 1024

const isJsonValue = (value: unknown): boolean =>
  Array.isArray(value) || (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype)

export function compressJson() {
  return new Elysia({ name: 'compress-json' }).mapResponse({ as: 'global' }, ({ responseValue, request, set }) => {
    if (!isJsonValue(responseValue)) return
    if (!(request.headers.get('accept-encoding') ?? '').includes('gzip')) return
    if (Object.keys(set.cookie ?? {}).length > 0) return
    const text = JSON.stringify(responseValue)
    if (text.length < COMPRESS_MIN_CHARS) return
    const headers = new Headers()
    for (const [name, value] of Object.entries(set.headers))
      if (typeof value === 'string' || typeof value === 'number') headers.set(name, String(value))
    headers.set('content-type', 'application/json; charset=utf-8')
    headers.set('content-encoding', 'gzip')
    headers.set('vary', 'accept-encoding')
    return new Response(Bun.gzipSync(text, { level: 4 }), { status: typeof set.status === 'number' ? set.status : 200, headers })
  })
}
