import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-cli-update-'))
  process.env.SKD_CONFIG_DIR = configDir
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
})

type Call = { method: string; path: string; body: Record<string, unknown> | undefined }

function harness(reply: (call: Call) => Response | undefined = () => undefined, stdin = '') {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: url.pathname, body: text === '' ? undefined : JSON.parse(text) as Record<string, unknown> }
      calls.push(call)
      return reply(call) ?? Response.json({ ok: true })
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    stdin: async () => stdin,
    cwd: '/work/here',
  }
  return { deps, calls, out: () => out, err: () => err }
}

const status = (fields: Record<string, unknown>) => Response.json({ phase: 'current', ref: 'origin/main', current: 'a'.repeat(40), target: 'a'.repeat(40), changes: [], reason: null, waitingFor: [], checkedAt: 1, lastUpdate: null, openTerminals: 0, ...fields })

describe('shiki update', () => {
  test('checks and lists what is new', async () => {
    const h = harness(() => status({ phase: 'available', target: 'b'.repeat(40), changes: [{ sha: 'b'.repeat(40), title: 'feat: new thing' }], openTerminals: 2 }))
    expect(await main(['update'], h.deps)).toBe(0)
    expect(h.calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST /api/update/check'])
    for (const text of ['1 new on origin/main', 'feat: new thing', 'shiki update apply', 'closes 2 open terminal']) expect(h.out()).toContain(text)
  })

  test('says how to turn it on when it is off', async () => {
    const h = harness(() => status({ phase: 'off', ref: null }))
    expect(await main(['update'], h.deps)).toBe(0)
    expect(h.out()).toContain('SKD_UPDATE_REF')
  })

  test('apply needs --yes, then waits for running replies', async () => {
    const refused = harness(() => status({ phase: 'available', changes: [{ sha: 'b'.repeat(40), title: 'x' }] }))
    expect(await main(['update', 'apply'], refused.deps)).not.toBe(0)
    expect(refused.calls.map(call => call.path)).toEqual(['/api/update/check'])
    expect(refused.err()).toContain('--yes')
    const h = harness(() => status({ phase: 'waiting', waitingFor: ['Aiko · Shiki'] }))
    expect(await main(['update', 'apply', '--yes'], h.deps)).toBe(0)
    expect(h.calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST /api/update'])
    expect(h.out()).toContain('Aiko · Shiki')
  })

  test('cancel stops waiting', async () => {
    const h = harness(() => status({ phase: 'available' }))
    expect(await main(['update', 'cancel'], h.deps)).toBe(0)
    expect(h.calls.map(call => `${call.method} ${call.path}`)).toEqual(['DELETE /api/update'])
  })
})
