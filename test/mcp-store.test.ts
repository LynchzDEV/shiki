import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { logSecrets } from '../server/log-redaction'
import { checkServerUrl, createMcpStore, mcpServerId, mcpViews, parseServerLine, statusLabel } from '../server/mcp-store'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skd-mcp-store-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const add = (store: ReturnType<typeof createMcpStore>, name: string, secrets: Parameters<ReturnType<typeof createMcpStore>['add']>[0]['secrets'] = []) =>
  store.add({ name, line: 'npx @kumo/army-db-mcp --read-only', tools: [], by: 'u-1', secrets })

describe('parseServerLine', () => {
  test('reads a command with quotes', () => {
    expect(parseServerLine('npx @kumo/army-db-mcp --read-only')).toEqual({ transport: 'stdio', command: 'npx', args: ['@kumo/army-db-mcp', '--read-only'] })
    expect(parseServerLine(`node "my server.js" --x='a b'`)).toEqual({ transport: 'stdio', command: 'node', args: ['my server.js', '--x=a b'] })
  })

  test('reads an SSE URL', () => {
    expect(parseServerLine('https://mcp.figma.com/sse')).toEqual({ transport: 'sse', url: 'https://mcp.figma.com/sse' })
  })

  test('reads a Streamable HTTP URL', () => {
    expect(parseServerLine('https://mcp.sentry.dev/mcp')).toMatchObject({ transport: 'http' })
  })

  test("reads the CLI's quoting back", () => {
    expect(parseServerLine(`node 'my server.js' 'it'\\''s'`)).toEqual({ transport: 'stdio', command: 'node', args: ['my server.js', "it's"] })
  })

  test('keeps shell operators as arguments', () => {
    expect(parseServerLine('echo hi && rm -rf ~')).toEqual({ transport: 'stdio', command: 'echo', args: ['hi', '&&', 'rm', '-rf', '~'] })
  })

  test('refuses an empty or long line', () => {
    expect(parseServerLine('   ')).toEqual({ error: 'Enter a command or a URL.' })
    expect(parseServerLine('x'.repeat(1025))).toEqual({ error: 'That line is too long (1024 characters at most).' })
  })

  test('refuses an unclosed quote and a URL that does not parse', () => {
    expect(parseServerLine(`node "my server.js`)).toEqual({ error: 'A quote in that line is never closed.' })
    expect(parseServerLine('https://')).toEqual({ error: 'That URL doesn’t parse.' })
  })
})

describe('checkServerUrl', () => {
  const http = (url: string) => ({ transport: 'http' as const, url })

  test('refuses Shikidan itself', () => {
    for (const url of ['http://127.0.0.1:7798/api/jobs', 'http://localhost:7798/mcp', 'http://169.254.169.254:7798/', 'http://[::1]:7798/mcp', 'http://127.0.0.2:7798/', 'http://0.0.0.0:7798/', 'http://127.1:7798/', 'http://LOCALHOST.:7798/']) {
      expect(checkServerUrl(http(url), 7798, false)).toBe('That address is Shikidan itself.')
    }
    expect(checkServerUrl(http('http://127.0.0.1:9000/mcp'), 7798, false)).toBeNull()
    expect(checkServerUrl(http('http://127.0.0.1/mcp'), 80, false)).toBe('That address is Shikidan itself.')
  })

  test('refuses Shikidan behind IPv6 forms', () => {
    for (const url of ['http://[::ffff:127.0.0.1]:7798/', 'http://[::ffff:7f00:2]:7798/', 'http://[::ffff:169.254.169.254]:7798/', 'http://[::ffff:0.0.0.0]:7798/', 'http://[::]:7798/', 'http://[0:0:0:0:0:0:0:1]:7798/']) {
      expect(checkServerUrl(http(url), 7798, false)).toBe('That address is Shikidan itself.')
    }
    expect(checkServerUrl(http('http://[::ffff:8.8.8.8]:7798/'), 7798, false)).toBeNull()
    expect(checkServerUrl(http('http://[::ffff:127.0.0.1]:9000/mcp'), 7798, true)).toBeNull()
  })

  test('wants https with a token', () => {
    expect(checkServerUrl(http('http://mcp.example.com/mcp'), 7798, true)).toBe('Use https:// for a server that needs a token.')
    expect(checkServerUrl(http('http://127.0.0.1:9000/mcp'), 7798, true)).toBeNull()
    expect(checkServerUrl(http('https://mcp.example.com/mcp'), 7798, true)).toBeNull()
  })

  test('lets every command through', () => {
    expect(checkServerUrl({ transport: 'stdio', command: 'npx', args: [] }, 7798, true)).toBeNull()
  })
})

describe('mcpServerId', () => {
  test('slugs the name', () => {
    expect(mcpServerId('Army DB!')).toBe('army-db')
    expect(mcpServerId('a very long server name that keeps going')).toBe('a-very-long-server-n')
    expect(mcpServerId('shiki')).toEqual({ error: 'That name is taken by Shikidan.' })
    expect(mcpServerId('slack')).toEqual({ error: 'That name is taken by Shikidan.' })
    expect(mcpServerId('42')).toEqual({ error: 'Start the name with a letter.' })
  })
})

describe('the store', () => {
  test('never returns secret values', async () => {
    const store = createMcpStore(dir)
    await add(store, 'Sentry', [{ kind: 'env', name: 'SENTRY_TOKEN', value: 's3cr3t' }])
    const views = await mcpViews(store)
    expect(views[0]!.secretNames).toEqual(['SENTRY_TOKEN'])
    expect(views[0]!.status).toBe('Running')
    expect(JSON.stringify(views)).not.toContain('s3cr3t')
    expect((await stat(join(dir, 'mcp-servers.json'))).mode & 0o777).toBe(0o600)
    expect(await store.secretValues()).toEqual(['s3cr3t'])
  })

  test('a second server with the same id is refused', async () => {
    const store = createMcpStore(dir)
    await add(store, 'army-db')
    await expect(add(store, 'Army-DB')).rejects.toThrow('There’s already a server called Army-DB.')
  })

  test('a bad secret name is refused', async () => {
    const store = createMcpStore(dir)
    await expect(add(store, 'Sentry', [{ kind: 'env', name: 'sentry token', value: 'x' }])).rejects.toThrow('Secret names for commands use A-Z, 0-9 and _.')
    await expect(add(store, 'Sentry', [{ kind: 'header', name: 'X Token', value: 'x' }])).rejects.toThrow('Header names use letters, digits and -.')
    expect(await store.list()).toEqual([])
  })

  test('a bad line is refused', async () => {
    const store = createMcpStore(dir)
    await expect(store.add({ name: 'Empty', line: ' ', tools: [], by: 'u-1', secrets: [] })).rejects.toThrow('Enter a command or a URL.')
  })

  test('secrets are set, replaced and unset by name', async () => {
    const store = createMcpStore(dir)
    const server = await add(store, 'Sentry')
    await store.setSecret(server.id, { kind: 'header', name: 'Authorization', value: 'Bearer one' })
    await store.setSecret(server.id, { kind: 'header', name: 'Authorization', value: 'Bearer two' })
    expect(await store.secrets(server.id)).toEqual([{ kind: 'header', name: 'Authorization', value: 'Bearer two', treatAs: 'secret' }])
    await store.unsetSecret(server.id, 'Authorization')
    expect(await store.secrets(server.id)).toEqual([])
    await expect(store.setSecret('nope', { kind: 'env', name: 'A', value: 'b' })).rejects.toThrow('There’s no server called nope.')
  })

  test('update keeps the id and parses a new line', async () => {
    const store = createMcpStore(dir)
    const server = await add(store, 'Army DB')
    const updated = await store.update(server.id, { name: 'Army database', line: 'https://mcp.example.com/sse' })
    expect(updated).toMatchObject({ id: 'army-db', name: 'Army database', transport: 'sse', url: 'https://mcp.example.com/sse' })
    expect(updated.command).toBeUndefined()
  })

  test('recordOk and recordError keep health', async () => {
    const store = createMcpStore(dir)
    const server = await add(store, 'Sentry')
    await store.recordError(server.id, '401 token expired\nat somewhere')
    expect((await store.get(server.id))!.lastError).toBe('401 token expired')
    const tools = [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' }, readOnly: true }]
    await store.recordOk(server.id, tools)
    const ok = (await store.get(server.id))!
    expect(ok.lastError).toBeNull()
    expect(typeof ok.lastOk).toBe('number')
    expect(ok.tools).toEqual(tools)
  })

  test('lastError is capped and the status never cuts an emoji in half', async () => {
    const store = createMcpStore(dir)
    const server = await add(store, 'Sentry')
    await store.recordError(server.id, 'x'.repeat(5000))
    expect((await store.get(server.id))!.lastError).toHaveLength(500)
    await store.recordError(server.id, `${'a'.repeat(39)}😀 broke`)
    expect(statusLabel((await store.get(server.id))!)).toBe(`Failing · ${'a'.repeat(39)}`)
  })

  test('values are secrets or settings, by name unless set', async () => {
    const store = createMcpStore(dir)
    const names = ['API_KEY', 'MY_TOKEN', 'CLIENT_SECRET', 'DB_PASSWORD', 'AUTH_MODE', 'DB_CRED', 'SESSION', 'COOKIE_JAR', 'DATABASE_URL', 'GH_PAT', 'SENTRY_DSN', 'JWT', 'PGPASSWORD', 'APIKEY', 'GITHUBTOKEN', 'MYSECRET', 'DEBUG', 'LEVEL', 'PORT', 'NODE_ENV', 'MAX_TOKENS']
    const server = await add(store, 'Army', [...names.map(name => ({ kind: 'env' as const, name, value: `${name.toLowerCase()}-value` })), { kind: 'header', name: 'X-Trace', value: 'trace-value' }, { kind: 'header', name: 'X-Api-Version', value: 'v2-2026-11-01', treatAs: 'setting' }, { kind: 'env', name: 'SESSION_ID', value: 'sess-value', treatAs: 'setting' }])
    expect(Object.fromEntries((await store.secrets(server.id)).map(secret => [secret.name, secret.treatAs]))).toEqual({
      API_KEY: 'secret', MY_TOKEN: 'secret', CLIENT_SECRET: 'secret', DB_PASSWORD: 'secret', AUTH_MODE: 'secret', DB_CRED: 'secret', SESSION: 'secret', COOKIE_JAR: 'secret',
      DATABASE_URL: 'secret', GH_PAT: 'secret', SENTRY_DSN: 'secret', JWT: 'secret', PGPASSWORD: 'secret', APIKEY: 'secret', GITHUBTOKEN: 'secret', MYSECRET: 'secret',
      DEBUG: 'setting', LEVEL: 'setting', PORT: 'setting', NODE_ENV: 'setting', MAX_TOKENS: 'setting', 'X-Trace': 'secret', 'X-Api-Version': 'setting', SESSION_ID: 'setting',
    })
    expect(await store.secretValues()).not.toContain('v2-2026-11-01')
    expect(await store.secretValues()).not.toContain('debug-value')
    expect(await store.secretValues()).not.toContain('sess-value')
    expect(await store.secretValues()).toContain('trace-value')
    await store.setSecret(server.id, { kind: 'env', name: 'DEBUG', value: 'debug-now-secret', treatAs: 'secret' })
    expect(await store.secretValues()).toContain('debug-now-secret')
  })

  test('remove drops the server and its secrets', async () => {
    const store = createMcpStore(dir)
    const server = await add(store, 'Sentry', [{ kind: 'env', name: 'SENTRY_TOKEN', value: 's3cr3t' }])
    await store.remove(server.id)
    expect(await store.list()).toEqual([])
    expect(await store.secretValues()).toEqual([])
  })

  test('job logs redact MCP secret values', async () => {
    const saved = process.env.SKD_CONFIG_DIR
    process.env.SKD_CONFIG_DIR = dir
    try {
      await add(createMcpStore(dir), 'Sentry', [{ kind: 'header', name: 'Authorization', value: 'Bearer s3cr3t-header' }])
      expect(await logSecrets()).toContain('Bearer s3cr3t-header')
    } finally {
      if (saved === undefined) delete process.env.SKD_CONFIG_DIR
      else process.env.SKD_CONFIG_DIR = saved
    }
  })

  test('a missing file reads as no servers', async () => {
    expect(await createMcpStore(join(dir, 'nowhere')).secretValues()).toEqual([])
  })
})
