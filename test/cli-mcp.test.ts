import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'
import { parseServerLine } from '../server/mcp-store'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-cli-mcp-'))
})

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true })
})

type Call = { method: string; path: string; body: unknown }

const tool = (name: string) => ({ name, description: '', inputSchema: { type: 'object' }, readOnly: true })
const ARMY = {
  id: 'army-db', name: 'army-db', line: 'npx @kumo/army-db-mcp --read-only', transport: 'stdio', tools: ['query', 'list_tables', 'describe', 'sample'].map(tool),
  addedAt: 1, addedBy: null, lastOk: 1, lastError: null, secretNames: [], status: 'Running',
}
const SENTRY = { ...ARMY, id: 'sentry', name: 'Sentry', line: 'https://mcp.sentry.dev/mcp', transport: 'http', tools: [tool('list_issues')], secretNames: ['Authorization'], status: 'Failing · token expired' }
const WARNING = 'Values shorter than 8 characters aren’t hidden from logs or bots.'

function harness(reply: (call: Call) => Response | undefined = () => undefined, stdin = '') {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: decodeURIComponent(url.pathname), body: text === '' ? undefined : JSON.parse(text) as unknown }
      calls.push(call)
      return reply(call) ?? Response.json({ ok: true })
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    stdin: async () => stdin,
  }
  return { deps, calls, out: () => out, err: () => err }
}

const added = (server: unknown) => Response.json({ server }, { status: 201 })

describe('shiki mcp', () => {
  test('shiki mcp lists servers', async () => {
    const h = harness(() => Response.json({ servers: [ARMY, SENTRY] }))
    expect(await main(['mcp'], h.deps)).toBe(0)
    const lines = h.out().trimEnd().split('\n')
    expect(lines[0]).toMatch(/^ID\s+STATUS\s+TOOLS\s+LINE$/)
    expect(lines[1]).toMatch(/^army-db\s+Running\s+4\s+npx @kumo\/army-db-mcp --read-only$/)
    expect(lines[2]).toMatch(/^sentry\s+Failing · token expired\s+1\s+https:\/\/mcp\.sentry\.dev\/mcp$/)
  })

  test('shiki mcp show', async () => {
    const h = harness(() => Response.json({ servers: [ARMY, SENTRY] }))
    expect(await main(['mcp', 'show', 'army-db'], h.deps)).toBe(0)
    expect(h.out()).toBe('army-db\nLine: npx @kumo/army-db-mcp --read-only\nStatus: Running\nTools: query, list tables, describe, sample\nSecrets: none\n')
    const named = harness(() => Response.json({ servers: [ARMY, SENTRY] }))
    expect(await main(['mcp', 'show', 'sentry'], named.deps)).toBe(0)
    expect(named.out()).toBe('Sentry (sentry)\nLine: https://mcp.sentry.dev/mcp\nStatus: Failing · token expired\nTools: list issues\nSecrets: Authorization\n')
    const missing = harness(() => Response.json({ servers: [] }))
    expect(await main(['mcp', 'show', 'nope'], missing.deps)).toBe(1)
    expect(missing.err()).toContain('There’s no server called nope.')
  })

  test('shiki mcp add tests then adds', async () => {
    const h = harness(() => added(ARMY))
    expect(await main(['mcp', 'add', 'army-db', '--', 'npx', '@kumo/army-db-mcp', '--read-only'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/mcp', body: { name: 'army-db', line: 'npx @kumo/army-db-mcp --read-only' } }])
    expect(h.out()).toBe('Added army-db: 4 tools (query, list tables, …).\n')
    expect(h.err()).toBe('')
  })

  test('shiki mcp add reads named secrets from stdin', async () => {
    const h = harness(() => added(SENTRY), 'Bearer t\n')
    expect(await main(['mcp', 'add', 'sentry', '--header', 'Authorization', '--', 'https://mcp.sentry.dev/mcp'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toEqual({ name: 'sentry', line: 'https://mcp.sentry.dev/mcp', secrets: [{ kind: 'header', name: 'Authorization', value: 'Bearer t' }] })
    expect(h.out()).toBe('Added sentry: 1 tool (list issues).\n')
    const two = harness(() => added(ARMY), 'first-secret-value\nsecond-secret-value\n')
    expect(await main(['mcp', 'add', 'army-db', '--env', 'B_TOKEN', '--env', 'A_TOKEN', '--', 'npx', 'army'], two.deps)).toBe(0)
    expect((two.calls[0]!.body as { secrets: unknown }).secrets).toEqual([{ kind: 'env', name: 'B_TOKEN', value: 'first-secret-value' }, { kind: 'env', name: 'A_TOKEN', value: 'second-secret-value' }])
  })

  test('a short secret prints the warning and is still sent; a setting does not warn', async () => {
    const h = harness(() => added(ARMY), '4f2a9\n')
    expect(await main(['mcp', 'add', 'army-db', '--env', 'API_TOKEN', '--', 'npx', 'army'], h.deps)).toBe(0)
    expect(h.err()).toBe(`${WARNING}\n`)
    expect(h.calls).toHaveLength(1)
    const setting = harness(() => added(ARMY), 'info\n')
    expect(await main(['mcp', 'add', 'army-db', '--env', 'LOG_LEVEL', '--', 'npx', 'army'], setting.deps)).toBe(0)
    expect(setting.err()).toBe('')
    const marked = harness(() => added(ARMY), 'abc\n')
    expect(await main(['mcp', 'add', 'army-db', '--env', 'API_TOKEN', '--setting', '--', 'npx', 'army'], marked.deps)).toBe(0)
    expect(marked.err()).toBe('')
    expect((marked.calls[0]!.body as { secrets: unknown }).secrets).toEqual([{ kind: 'env', name: 'API_TOKEN', value: 'abc', treatAs: 'setting' }])
  })

  test('missing stdin values, mixed kinds and a missing line are refused before sending', async () => {
    const short = harness(undefined, 'only-one-value\n')
    expect(await main(['mcp', 'add', 'x', '--env', 'A_TOKEN', '--env', 'B_TOKEN', '--', 'npx', 'x'], short.deps)).toBe(1)
    expect(short.err()).toContain('Expected 2 values on stdin, one line per name; got 1.')
    const mixed = harness(undefined, 'a\nb\n')
    expect(await main(['mcp', 'add', 'x', '--env', 'A', '--header', 'B', '--', 'npx', 'x'], mixed.deps)).toBe(2)
    const noLine = harness()
    expect(await main(['mcp', 'add', 'x'], noLine.deps)).toBe(2)
    expect([...short.calls, ...mixed.calls, ...noLine.calls]).toEqual([])
  })

  test('shiki mcp add keeps argv quoting', async () => {
    const h = harness(() => added(ARMY))
    expect(await main(['mcp', 'add', 'local', '--', 'node', 'my server.js', '--x', 'a b', "it's", ''], h.deps)).toBe(0)
    const { line } = h.calls[0]!.body as { line: string }
    expect(line).toBe(`node 'my server.js' --x 'a b' 'it'\\''s' ''`)
    expect(parseServerLine(line)).toEqual({ transport: 'stdio', command: 'node', args: ['my server.js', '--x', 'a b', "it's", ''] })
  })

  test('a URL with a query string goes as a URL, unquoted', async () => {
    const h = harness(() => added(SENTRY))
    expect(await main(['mcp', 'add', 'sentry', '--', 'https://mcp.example.com/mcp?project=1&x=2'], h.deps)).toBe(0)
    const { line } = h.calls[0]!.body as { line: string }
    expect(line).toBe('https://mcp.example.com/mcp?project=1&x=2')
    expect(parseServerLine(line)).toEqual({ transport: 'http', url: 'https://mcp.example.com/mcp?project=1&x=2' })
  })

  test('shiki mcp test', async () => {
    const h = harness(() => Response.json({ ok: true, tools: ARMY.tools }))
    expect(await main(['mcp', 'test', '--', 'npx', '@kumo/army-db-mcp'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/mcp/test', body: { line: 'npx @kumo/army-db-mcp' } }])
    expect(h.out()).toBe('Connected. Offers 4 tools: query, list tables, describe, …\n')
    const failed = harness(() => Response.json({ ok: false, error: 'spawn npx ENOENT' }))
    expect(await main(['mcp', 'test', '--', 'npx', 'nope'], failed.deps)).toBe(1)
    expect(failed.err()).toBe('Can’t start or reach it: spawn npx ENOENT\n')
  })

  test('shiki mcp edit', async () => {
    const h = harness(() => Response.json({ server: ARMY }))
    expect(await main(['mcp', 'edit', 'army-db', '--name', 'Army DB'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'PUT', path: '/api/mcp/army-db', body: { name: 'Army DB' } }])
    expect(h.out()).toBe('Saved army-db.\n')
    const moved = harness(() => Response.json({ server: ARMY }))
    expect(await main(['mcp', 'edit', 'army-db', '--', 'npx', 'army', '--read-only'], moved.deps)).toBe(0)
    expect(moved.calls[0]!.body).toEqual({ line: 'npx army --read-only' })
    const nothing = harness()
    expect(await main(['mcp', 'edit', 'army-db'], nothing.deps)).toBe(2)
    expect(nothing.calls).toEqual([])
  })

  test('shiki mcp remove', async () => {
    const h = harness()
    expect(await main(['mcp', 'remove', 'army-db'], h.deps)).toBe(1)
    expect(h.err()).toContain('Add --yes to remove army-db.')
    expect(h.calls).toEqual([])
    expect(await main(['mcp', 'remove', 'army-db', '--yes'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'DELETE', path: '/api/mcp/army-db', body: undefined }])
    expect(h.out()).toBe('Removed army-db.\n')
  })

  test('shiki mcp restart', async () => {
    const h = harness(() => Response.json({ status: 'Running' }))
    expect(await main(['mcp', 'restart', 'army-db'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/mcp/army-db/restart', body: undefined }])
    expect(h.out()).toBe('army-db: Running\n')
  })

  test('shiki mcp log', async () => {
    const h = harness(() => Response.json({ lines: ['start', 'secret=[secret]'] }))
    expect(await main(['mcp', 'log', 'army-db'], h.deps)).toBe(0)
    expect(h.calls[0]).toEqual({ method: 'GET', path: '/api/mcp/army-db/log', body: undefined })
    expect(h.out()).toBe('start\nsecret=[secret]\n')
    const empty = harness(() => Response.json({ lines: [] }))
    expect(await main(['mcp', 'log', 'army-db'], empty.deps)).toBe(0)
    expect(empty.out()).toBe('army-db has no log lines yet.\n')
  })

  test('shiki mcp secret set reads the value from stdin', async () => {
    const h = harness(() => Response.json({ server: SENTRY }), 'sntrys_long_value\n')
    expect(await main(['mcp', 'secret', 'set', 'sentry', 'SENTRY_TOKEN'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'PUT', path: '/api/mcp/sentry/secrets/SENTRY_TOKEN', body: { kind: 'env', value: 'sntrys_long_value' } }])
    expect(h.out()).toBe('Saved SENTRY_TOKEN for sentry.\n')
    const header = harness(() => Response.json({ server: SENTRY }), 'Bearer t\n')
    expect(await main(['mcp', 'secret', 'set', 'sentry', 'Authorization', '--header'], header.deps)).toBe(0)
    expect(header.calls[0]!.body).toEqual({ kind: 'header', value: 'Bearer t' })
    const short = harness(() => Response.json({ server: SENTRY }), 'abc\n')
    expect(await main(['mcp', 'secret', 'set', 'sentry', 'Authorization', '--header'], short.deps)).toBe(0)
    expect(short.err()).toBe(`${WARNING}\n`)
    expect(short.calls).toHaveLength(1)
    const setting = harness(() => Response.json({ server: SENTRY }), 'abc\n')
    expect(await main(['mcp', 'secret', 'set', 'sentry', 'X-Region', '--header', '--setting'], setting.deps)).toBe(0)
    expect(setting.calls[0]!.body).toEqual({ kind: 'header', value: 'abc', treatAs: 'setting' })
    expect(setting.err()).toBe('')
    const empty = harness(undefined, '')
    expect(await main(['mcp', 'secret', 'set', 'sentry', 'SENTRY_TOKEN'], empty.deps)).toBe(1)
    expect(empty.calls).toEqual([])
  })

  test('shiki mcp secret unset', async () => {
    const h = harness(() => Response.json({ server: SENTRY }))
    expect(await main(['mcp', 'secret', 'unset', 'sentry', 'SENTRY_TOKEN'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'DELETE', path: '/api/mcp/sentry/secrets/SENTRY_TOKEN', body: undefined }])
    expect(h.out()).toBe('Removed SENTRY_TOKEN from sentry.\n')
  })
})
