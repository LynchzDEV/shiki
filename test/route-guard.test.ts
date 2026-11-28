import { afterAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApp } from '../server/index'

const OPEN_TO_FRAMES = new Set(['GET /api/health', 'GET /sw.js', 'GET /js/:file', 'GET /queue/:id/files/*', 'GET /*'])
const FRAME_SHAPED = [
  { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' },
  { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'empty', origin: 'null' },
]

const dir = await mkdtemp(join(tmpdir(), 'skd-route-guard-'))
afterAll(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(dir, { recursive: true, force: true })
})

test('every route refuses a request from a preview frame or a page it hopped to, except the few meant for frames', async () => {
  process.env.SKD_CONFIG_DIR = dir
  const app = await createApp()
  const routes = (app as unknown as { routes: Array<{ method: string; path: string }> }).routes.filter(route => !['OPTIONS', 'HEAD', 'WS'].includes(route.method))
  expect(routes.length).toBeGreaterThan(100)
  const open: string[] = []
  for (const route of routes) {
    if (OPEN_TO_FRAMES.has(`${route.method} ${route.path}`)) continue
    const method = route.method === 'ALL' ? 'POST' : route.method
    const path = route.path.replace(/:[A-Za-z]+/g, 'x').replace(/\*/g, 'x')
    for (const headers of FRAME_SHAPED) {
      const response = await app.handle(new Request(`http://127.0.0.1:7777${path}`, { method, headers: { host: '127.0.0.1:7777', ...headers }, ...(method === 'GET' ? {} : { body: '{}' }) }))
      if (response.status !== 403) open.push(`${response.status} ${route.method} ${route.path}`)
    }
  }
  expect(open).toEqual([])
}, 30_000)
