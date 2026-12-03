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

  test('use switches Shiki, roles and flows to an account, and main goes back to the login', async () => {
    const h = harness(call => Response.json({ active: call.body?.name ?? null }))
    expect(await main(['claude-accounts', 'use', 'palm'], h.deps)).toBe(0)
    expect(await main(['claude-accounts', 'use', 'main'], h.deps)).toBe(0)
    expect(h.calls).toEqual([
      { method: 'PUT', path: '/api/claude-accounts/active', body: { name: 'palm' } },
      { method: 'PUT', path: '/api/claude-accounts/active', body: { name: null } },
    ])
    expect(h.out()).toContain('Shiki, roles and flows now run on Claude account palm.')
    expect(h.out()).toContain('back on this machine’s Claude login')
  })

  test('use says why a switch was refused', async () => {
    const h = harness(() => Response.json({ error: 'There’s no Claude account called nope.' }, { status: 400 }))
    expect(await main(['claude-accounts', 'use', 'nope'], h.deps)).not.toBe(0)
    expect(h.err()).toContain('There’s no Claude account called nope.')
  })

  test('the list marks the active account, and --json carries it', async () => {
    const doc = { accounts: [{ name: 'palm', engine: 'claude:palm', bots: [] }, { name: 'mac', engine: 'claude:mac', bots: [] }], active: 'palm' }
    const h = harness(() => Response.json(doc))
    expect(await main(['claude-accounts'], h.deps)).toBe(0)
    expect(h.out()).toContain('Active: palm')
    expect(h.out()).toMatch(/palm\s.*\*/)
    const json = harness(() => Response.json(doc))
    expect(await main(['claude-accounts', '--json'], json.deps)).toBe(0)
    expect(JSON.parse(json.out())).toMatchObject({ active: 'palm' })
    const main_ = harness(() => Response.json({ ...doc, active: null }))
    expect(await main(['claude-accounts'], main_.deps)).toBe(0)
    expect(main_.out()).toContain('Active: main (this machine’s Claude login)')
  })

  test('an old account called main is listed with a note', async () => {
    const h = harness(() => Response.json({ accounts: [{ name: 'main', engine: 'claude:main', bots: [] }], active: null }))
    expect(await main(['claude-accounts'], h.deps)).toBe(0)
    expect(h.out()).toContain('only bots pinned to it use it; use main means this machine’s login')
  })

  test('removing the active account says to switch first', async () => {
    const h = harness(() => Response.json({ error: 'This account is active. Switch to another account or main first.' }, { status: 409 }))
    expect(await main(['claude-accounts', 'remove', 'palm', '--yes'], h.deps)).not.toBe(0)
    expect(h.err()).toContain('Switch to another account or main first.')
  })

  test('status shows which Claude account is in use', async () => {
    const quota = (account: string | null) => ({ claude: { available: true, fiveHourPct: 10, source: 'ccstatusline cache', account } })
    for (const [account, line] of [['palm', 'claude account: palm'], [null, 'claude account: main']] as const) {
      const h = harness(call => call.path === '/api/quota' ? Response.json(quota(account)) : undefined)
      expect(await main(['status'], h.deps)).toBe(0)
      expect(h.out()).toContain(line)
      expect(h.out()).toContain('ccstatusline cache, account not verified')
    }
  })

  test('the man page covers use', async () => {
    const page = await Bun.file(join(import.meta.dir, '..', 'man', 'shiki.1')).text()
    expect(page).toContain('shiki claude\\-accounts use')
  })
})
