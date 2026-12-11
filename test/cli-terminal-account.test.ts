import { describe, expect, test } from 'bun:test'

import { main, type MainDeps } from '../cli/shiki'

type Call = { method: string; path: string; body: unknown }

function harness(reply: (call: Call) => Response) {
  const calls: Call[] = []
  let out = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const text = await request.text()
      const call = { method: request.method, path: new URL(request.url).pathname, body: text === '' ? undefined : JSON.parse(text) }
      calls.push(call)
      return reply(call)
    },
    stdout: (chunk) => { out += chunk },
    stderr: () => {},
    env: {},
    stdin: async () => '',
    cwd: '/work/here',
  }
  return { deps, calls, out: () => out }
}

describe('shiki terminal account', () => {
  test('moves a terminal to a named account and says so', async () => {
    const h = harness(() => Response.json({ id: 't1', account: 'personal' }))
    expect(await main(['terminal', 'account', 't1', 'personal'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/terminals/t1/account', body: { account: 'personal' } }])
    expect(h.out()).toBe('Terminal t1 now runs on Claude · personal.\n')
  })

  test('main goes back to the machine’s login', async () => {
    const h = harness(() => Response.json({ id: 't1', account: null }))
    expect(await main(['terminal', 'account', 't1', 'main'], h.deps)).toBe(0)
    expect(h.calls[0]?.body).toEqual({ account: null })
    expect(h.out()).toBe('Terminal t1 now runs on Claude (main).\n')
  })

  test('a refusal is reported with a failing exit code', async () => {
    const h = harness(() => Response.json({ error: 'Claude account gone was removed.' }, { status: 409 }))
    expect(await main(['terminal', 'account', 't1', 'gone'], h.deps)).not.toBe(0)
  })
})
