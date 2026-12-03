import { describe, expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import { compressJson } from '../server/compress-json'

const large = { items: Array.from({ length: 100 }, (_, i) => ({ i, text: 'row text' })) }
const gzipAccepted = { 'accept-encoding': 'gzip, deflate, br' }
const get = (app: Elysia, path: string, headers: Record<string, string> = gzipAccepted) =>
  app.handle(new Request(`http://localhost${path}`, { headers }))

describe('compressJson', () => {
  test('gzips a large JSON answer when the request accepts gzip', async () => {
    const app = new Elysia().use(compressJson()).get('/big', () => large)
    const res = await get(app, '/big')
    expect(res.headers.get('content-encoding')).toBe('gzip')
    expect(res.headers.get('vary')).toBe('accept-encoding')
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await res.arrayBuffer()))))).toEqual(large)
  })

  test('leaves a large JSON answer plain without accept-encoding gzip', async () => {
    const app = new Elysia().use(compressJson()).get('/big', () => large)
    const res = await get(app, '/big', {})
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(await res.json()).toEqual(large)
  })

  test('leaves a JSON answer under 1024 characters plain', async () => {
    const app = new Elysia().use(compressJson()).get('/small', () => ({ ok: true }))
    const res = await get(app, '/small')
    expect(res.headers.get('content-encoding')).toBeNull()
  })

  test('keeps the status of a large error answer', async () => {
    const app = new Elysia().use(compressJson()).get('/conflict', ({ set }) => { set.status = 409; return large })
    const res = await get(app, '/conflict')
    expect(res.status).toBe(409)
    expect(res.headers.get('content-encoding')).toBe('gzip')
  })

  test('keeps headers the handler set', async () => {
    const app = new Elysia().use(compressJson()).get('/h', ({ set }) => { set.headers['x-kept'] = 'yes'; return large })
    const res = await get(app, '/h')
    expect(res.headers.get('x-kept')).toBe('yes')
    expect(res.headers.get('content-encoding')).toBe('gzip')
  })

  test('never touches Response or string answers', async () => {
    const app = new Elysia().use(compressJson())
      .get('/r', () => new Response('x'.repeat(5000)))
      .get('/s', () => 'y'.repeat(5000))
    const r = await get(app, '/r')
    const s = await get(app, '/s')
    expect(r.headers.get('content-encoding')).toBeNull()
    expect(s.headers.get('content-encoding')).toBeNull()
    expect(await r.text()).toBe('x'.repeat(5000))
    expect(await s.text()).toBe('y'.repeat(5000))
  })

  test('applies to routes of plugins used after it', async () => {
    const app = new Elysia().use(compressJson()).use(new Elysia().get('/p', () => large))
    const res = await get(app, '/p')
    expect(res.headers.get('content-encoding')).toBe('gzip')
  })
})
