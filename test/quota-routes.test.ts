import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { createApp } from '../server/index'
import { quotaCache, quotaRoutes } from '../server/routes/quota'
import { createClaudeAccounts } from '../server/claude-accounts'
import type { QuotaComposite } from '../server/quota'

let dir: string
let app: Elysia

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mc-quota-routes-'))
  process.env.SKD_CONFIG_DIR = dir
  app = await createApp()
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(dir, { recursive: true, force: true })
})

function rebound(path: string): Request {
  return new Request(`http://rebind.example${path}`)
}

describe('quota routes are mounted and guarded', () => {
  test('GET /api/quota refuses a rebinding host', async () => {
    const response = await app.handle(rebound('/api/quota'))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'local access only' })
  })

  test('GET /api/sessions/external refuses a rebinding host', async () => {
    const response = await app.handle(rebound('/api/sessions/external'))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'local access only' })
  })

  test('GET /api/sessions/external serves the injected owned-pid-aware list', async () => {
    const session = { pid: 7, engine: 'codex' as const, etime: '00:20', cwdHint: null }
    const routes = new Elysia().use(quotaRoutes({ externalSessions: async () => [session] }))
    const response = await routes.handle(new Request('http://127.0.0.1:7777/api/sessions/external', { headers: { host: '127.0.0.1:7777' } }))
    expect(await response.json()).toEqual({ sessions: [session] })
  })
})

test('GET /api/quota names the active Claude account on every read, past the cache', async () => {
  const cached = spyOn(quotaCache, 'get').mockResolvedValue({ claude: { available: false, reason: 'x' } } as unknown as QuotaComposite)
  try {
    const routes = new Elysia().use(quotaRoutes({ externalSessions: async () => [] }))
    const read = async () => (await (await routes.handle(new Request('http://127.0.0.1:7777/api/quota', { headers: { host: '127.0.0.1:7777' } }))).json()) as { claude: { account: string | null } }
    expect((await read()).claude.account).toBeNull()
    await createClaudeAccounts(dir).add('palm', 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789')
    await createClaudeAccounts(dir).use('palm')
    expect((await read()).claude).toEqual({ available: false, reason: 'x', account: 'palm' })
  } finally {
    cached.mockRestore()
  }
})
