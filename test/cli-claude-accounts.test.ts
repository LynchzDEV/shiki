import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-cli-claude-accounts-'))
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

const CODE = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789'

describe('shiki claude-accounts', () => {
  test('lists accounts with the AI name to pick and the bots on each', async () => {
    const h = harness(() => Response.json({ accounts: [{ name: 'palm', addedAt: '2026-12-01T10:00:00.000Z', engine: 'claude:palm', bots: [{ id: 'palm-bot', name: 'Palm bot' }] }, { name: 'mac', addedAt: '2026-12-01T10:00:00.000Z', engine: 'claude:mac', bots: [] }] }))
    expect(await main(['claude-accounts'], h.deps)).toBe(0)
    expect(h.calls.map(call => `${call.method} ${call.path}`)).toEqual(['GET /api/claude-accounts'])
    for (const text of ['palm', 'claude:palm', 'Palm bot', 'claude:mac']) expect(h.out()).toContain(text)
  })

  test('says how to add one when there are none', async () => {
    const h = harness(() => Response.json({ accounts: [] }))
    expect(await main(['claude-accounts'], h.deps)).toBe(0)
    expect(h.out()).toContain('shiki claude-accounts add')
  })

  test('add reads the login code from stdin with - and says how to use it', async () => {
    const h = harness(() => Response.json({ account: { name: 'palm', engine: 'claude:palm' } }), `${CODE}\n`)
    expect(await main(['claude-accounts', 'add', 'palm', '-'], h.deps)).toBe(0)
    expect(h.calls[0]).toEqual({ method: 'POST', path: '/api/claude-accounts', body: { name: 'palm', code: CODE } })
    expect(h.out()).toContain('shiki bots edit <bot> --engine claude:palm')
  })

  test('add refuses an empty code', async () => {
    const h = harness(undefined, '\n')
    expect(await main(['claude-accounts', 'add', 'palm', '-'], h.deps)).not.toBe(0)
    expect(h.calls).toEqual([])
  })

  test('remove needs --yes and names the bots that stop', async () => {
    const refused = harness()
    expect(await main(['claude-accounts', 'remove', 'palm'], refused.deps)).not.toBe(0)
    expect(refused.calls).toEqual([])
    const h = harness(() => Response.json({ ok: true, stopped: [{ id: 'palm-bot', name: 'Palm bot' }] }))
    expect(await main(['claude-accounts', 'remove', 'palm', '--yes'], h.deps)).toBe(0)
    expect(h.calls[0]).toMatchObject({ method: 'DELETE', path: '/api/claude-accounts/palm' })
    expect(h.out()).toContain('Palm bot')
  })
})
