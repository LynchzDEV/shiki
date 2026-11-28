import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { auditDirOf, SETTINGS_AUDIT } from '../server/audit-log'
import { createBotStore, type Bot } from '../server/bots'
import { createMcpPool, type McpPool } from '../server/mcp-pool'
import { createMcpStore, parseServerLine, type McpStore } from '../server/mcp-store'
import { mcpRoutes } from '../server/routes/mcp'
import { readPolicy, setAccess } from '../server/tool-policy'
import { APPS_PEOPLE_ONLY, turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp } from './support/team-app'

const FIXTURE = join(import.meta.dir, 'fixtures', 'fake-mcp-server.ts')
const LINE = `${process.execPath} ${FIXTURE}`
const PORT = 7798

let dir: string
let store: McpStore
let pool: McpPool
let app: Elysia

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-mcp-routes-'))
  process.env.SKD_CONFIG_DIR = dir
  store = createMcpStore(dir)
  pool = createMcpPool({ store, port: PORT })
  app = new Elysia().use(mcpRoutes({ store, pool, port: () => PORT, getJob: () => undefined }))
})

afterEach(async () => {
  await pool.stopAll()
  await closeTeamApps()
  delete process.env.SKD_CONFIG_DIR
  await rm(dir, { recursive: true, force: true })
})

const call = (method: string, path: string, body?: unknown) => app.handle(new Request(`http://127.0.0.1:${PORT}${path}`, {
  method,
  headers: body === undefined ? {} : { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
}))
const json = async (response: Response) => response.json() as Promise<Record<string, any>>

async function addArmyDb(secrets: unknown[] = []): Promise<Response> {
  return call('POST', '/api/mcp', { name: 'Army DB', line: LINE, secrets })
}

describe('testing and adding servers', () => {
  test('POST /api/mcp/test lists tools without saving', async () => {
    const response = await call('POST', '/api/mcp/test', { line: LINE })
    expect(response.status).toBe(200)
    const body = await json(response)
    expect(body.ok).toBe(true)
    expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(['echo', 'fail', 'env', 'stderr'])
    expect(await store.list()).toEqual([])
  })

  test("a test that can't start says why", async () => {
    const body = await json(await call('POST', '/api/mcp/test', { line: 'definitely-not-a-command-xyz' }))
    expect(body.ok).toBe(false)
    expect(body.error).toMatch(/ENOENT|not found/)
  })

  test('POST /api/mcp re-tests and saves', async () => {
    const response = await addArmyDb()
    expect(response.status).toBe(201)
    const { server } = await json(response)
    expect(server).toMatchObject({ id: 'army-db', name: 'Army DB', line: LINE, status: 'Running', secretNames: [] })
    expect(server.tools).toHaveLength(4)
    expect((await json(await call('GET', '/api/mcp'))).servers.map((entry: { id: string }) => entry.id)).toEqual(['army-db'])
    expect(await readFile(join(auditDirOf(), `${SETTINGS_AUDIT}.jsonl`), 'utf8')).toContain('army-db')
  })

  test('a server that fails its test is not saved', async () => {
    const response = await call('POST', '/api/mcp', { name: 'broken', line: 'definitely-not-a-command-xyz' })
    expect(response.status).toBe(400)
    expect((await json(response)).error).toMatch(/^Can’t start or reach it: /)
    expect(await store.list()).toEqual([])
  })

  test('a reserved, taken or bad name is refused before anything runs', async () => {
    expect(await json(await call('POST', '/api/mcp', { name: 'slack', line: LINE }))).toEqual({ error: 'That name is taken by Shikidan.' })
    expect(await json(await call('POST', '/api/mcp', { name: '42', line: LINE }))).toEqual({ error: 'Start the name with a letter.' })
    await addArmyDb()
    const taken = await call('POST', '/api/mcp', { name: 'army db', line: 'definitely-not-a-command-xyz' })
    expect(taken.status).toBe(400)
    expect(await json(taken)).toEqual({ error: 'There’s already a server called army db.' })
  })

  test("Shikidan's own address is refused", async () => {
    for (const path of ['/api/mcp/test', '/api/mcp']) {
      const response = await call('POST', path, { name: 'self', line: `http://127.0.0.1:${PORT}/api/jobs` })
      expect(response.status).toBe(400)
      expect(await json(response)).toEqual({ error: 'That address is Shikidan itself.' })
    }
    expect(await json(await call('POST', '/api/mcp/test', { line: '   ' }))).toEqual({ error: 'Enter a command or a URL.' })
  })

  test('a server that needs a secret is added with it, and no answer holds the value', async () => {
    const response = await addArmyDb([{ kind: 'env', name: 'FAKE_MCP_SECRET', value: 's3cr3t-value-0001' }, { kind: 'env', name: 'LEVEL', value: 'debug-setting-01', treatAs: 'setting' }])
    expect(response.status).toBe(201)
    const text = await response.text()
    expect(text).not.toContain('s3cr3t-value-0001')
    expect(text).not.toContain('debug-setting-01')
    expect(JSON.parse(text).server.secretNames).toEqual(['FAKE_MCP_SECRET', 'LEVEL'])
    expect(await store.secrets('army-db')).toMatchObject([{ name: 'FAKE_MCP_SECRET', treatAs: 'secret' }, { name: 'LEVEL', treatAs: 'setting' }])
  })

  test('a bad secret name is refused', async () => {
    const response = await addArmyDb([{ kind: 'env', name: 'sentry token', value: 'x' }])
    expect(response.status).toBe(400)
    expect(await json(response)).toEqual({ error: 'Secret names for commands use A-Z, 0-9 and _.' })
    expect((await call('POST', '/api/mcp/test', { line: LINE, secrets: [{ kind: 'env', name: 'A=B', value: 'x' }] })).status).toBe(400)
  })
})

describe('changing servers', () => {
  test('a policy write that lands while a server is removed leaves no row behind', async () => {
    await addArmyDb()
    const racing: McpStore = { ...store, remove: async id => { await setAccess('dev', 'mcp:army-db', 'allowed').catch(() => undefined); return store.remove(id) } }
    const routes = new Elysia().use(mcpRoutes({ store: racing, pool, port: () => PORT, getJob: () => undefined }))
    const removed = await routes.handle(new Request(`http://127.0.0.1:${PORT}/api/mcp/army-db`, { method: 'DELETE', headers: { host: `127.0.0.1:${PORT}` } }))
    expect(removed.status).toBe(200)
    expect((await readPolicy()).dev.apps).toEqual({})
    await expect(setAccess('dev', 'mcp:army-db', 'allowed')).rejects.toThrow('Unknown role or tool.')
  })

  test('removing a server stops it and strips rows and switches', async () => {
    await addArmyDb()
    await setAccess('dev', 'mcp:army-db', 'allowed')
    const bots = createBotStore(dir)
    await bots.save({
      id: 'research', name: 'Research', description: '', kind: 'preset', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
      allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: false, web: false }, apps: ['mcp:army-db', 'slack'], projects: [], roles: ['admin'], canAsk: [],
      limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
    } as Bot)
    await call('POST', '/api/mcp/army-db/restart')
    expect(pool.running('army-db')).toBe(true)
    expect((await call('DELETE', '/api/mcp/army-db')).status).toBe(200)
    expect(pool.running('army-db')).toBe(false)
    expect((await readPolicy()).dev.apps).toEqual({})
    expect((await bots.get('research'))?.apps).toEqual(['slack'])
    expect(await store.list()).toEqual([])
    expect((await call('DELETE', '/api/mcp/army-db')).status).toBe(404)
  })

  test('a secret set from the API is never returned, and the running server stops so it takes the new value', async () => {
    await addArmyDb()
    await call('POST', '/api/mcp/army-db/restart')
    const set = await call('PUT', '/api/mcp/army-db/secrets/TOKEN', { kind: 'env', value: 'v1-secret-value' })
    expect(set.status).toBe(200)
    expect(await set.text()).not.toContain('v1-secret-value')
    expect(pool.running('army-db')).toBe(false)
    const listed = await (await call('GET', '/api/mcp')).text()
    expect(listed).toContain('"TOKEN"')
    expect(listed).not.toContain('v1-secret-value')
    expect((await call('DELETE', '/api/mcp/army-db/secrets/TOKEN')).status).toBe(200)
    expect((await json(await call('GET', '/api/mcp'))).servers[0].secretNames).toEqual([])
    expect((await call('PUT', '/api/mcp/nope/secrets/TOKEN', { kind: 'env', value: 'x' })).status).toBe(404)
  })

  test('the log is redacted', async () => {
    await addArmyDb([{ kind: 'env', name: 'FAKE_MCP_SECRET', value: 's3cr3t-value-0001' }])
    await call('POST', '/api/mcp/army-db/restart')
    const deadline = Date.now() + 3000
    let lines: string[] = []
    while (Date.now() < deadline && lines.length === 0) {
      lines = (await json(await call('GET', '/api/mcp/army-db/log'))).lines
      await Bun.sleep(20)
    }
    expect(lines).toContain('secret=[secret]')
    expect(lines.join('\n')).not.toContain('s3cr3t-value-0001')
  })

  test('restart answers with the status', async () => {
    await addArmyDb()
    expect(await json(await call('POST', '/api/mcp/army-db/restart'))).toEqual({ status: 'Running' })
    expect((await call('POST', '/api/mcp/nope/restart')).status).toBe(404)
  })

  test('an edit re-tests a new line, refuses one that fails, and renames without a test', async () => {
    await addArmyDb()
    await call('POST', '/api/mcp/army-db/restart')
    const renamed = await call('PUT', '/api/mcp/army-db', { name: 'Army' })
    expect((await json(renamed)).server).toMatchObject({ id: 'army-db', name: 'Army', line: LINE })
    expect(pool.running('army-db')).toBe(true)
    const broken = await call('PUT', '/api/mcp/army-db', { line: 'definitely-not-a-command-xyz' })
    expect(broken.status).toBe(400)
    expect((await store.get('army-db'))?.line).toBe(LINE)
    const moved = await call('PUT', '/api/mcp/army-db', { line: `${LINE} --x` })
    expect((await json(moved)).server.line).toBe(`${LINE} --x`)
    expect(pool.running('army-db')).toBe(false)
  })

  test('a token header needs https, by both side doors', async () => {
    await store.add({ name: 'remote', line: 'http://mcp.example.com/mcp', tools: [], by: null, secrets: [] })
    const header = await call('PUT', '/api/mcp/remote/secrets/Authorization', { kind: 'header', value: 'Bearer token-0001' })
    expect(header.status).toBe(400)
    expect(await json(header)).toEqual({ error: 'Use https:// for a server that needs a token.' })
    expect(await store.secrets('remote')).toEqual([])
    await store.add({ name: 'safe', line: 'https://mcp.example.com/mcp', tools: [], by: null, secrets: [{ kind: 'header', name: 'Authorization', value: 'Bearer token-0001' }] })
    const downgraded = await call('PUT', '/api/mcp/safe', { line: 'http://mcp.example.com/mcp' })
    expect(downgraded.status).toBe(400)
    expect(await json(downgraded)).toEqual({ error: 'Use https:// for a server that needs a token.' })
    expect((await call('POST', '/api/mcp/test', { line: 'http://mcp.example.com/mcp', secrets: [{ kind: 'header', name: 'Authorization', value: 'Bearer x' }] })).status).toBe(400)
  })

  test("the CLI's quoting comes back exactly", () => {
    const spec = parseServerLine(`node 'my server.js' '' 'it'\\''s' --x 'a b'`)
    expect(spec).toEqual({ transport: 'stdio', command: 'node', args: ['my server.js', '', "it's", '--x', 'a b'] })
  })
})

describe('who reaches the MCP routes', () => {
  test("members can't test commands", async () => {
    const team = await teamApp()
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    for (const [method, path] of [['POST', '/api/mcp/test'], ['GET', '/api/mcp'], ['POST', '/api/mcp']] as const) {
      const response = await team.call(method, path, { cookie: mai, body: method === 'GET' ? undefined : { name: 'x', line: 'echo hi' } })
      expect(response.status).toBe(403)
    }
  })

  test('turn tokens reach no MCP route, team off and on', async () => {
    for (const on of [false, true]) {
      const team = await teamApp({ on })
      const cookie = on ? await team.signIn('aiko@kumo.co', 'long-password-1') : undefined
      const chat = await (await team.call('POST', '/api/jobs', { ...(cookie === undefined ? {} : { cookie }), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })).json() as { id: string }
      const bearer = turnToken(chat.id, team.bearer)
      try {
        for (const [method, path, body] of [['GET', '/api/mcp'], ['POST', '/api/mcp/test', { line: 'echo hi' }], ['POST', '/api/mcp', { name: 'x', line: 'echo hi' }], ['GET', '/api/mcp/x/log'], ['POST', '/api/mcp/x/restart'], ['PUT', '/api/mcp/x/secrets/A', { kind: 'env', value: 'v' }]] as const) {
          const response = await team.call(method, path, { bearer, ...(body === undefined ? {} : { body }) })
          expect(response.status).toBe(403)
          expect(await response.json()).toEqual({ error: APPS_PEOPLE_ONLY })
        }
      } finally {
        await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
        await closeTeamApps()
      }
    }
  })
})
