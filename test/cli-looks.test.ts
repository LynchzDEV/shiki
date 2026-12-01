import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string
beforeEach(async () => { configDir = await mkdtemp(join(tmpdir(), 'skd-cli-looks-')) })
afterEach(async () => { await rm(configDir, { recursive: true, force: true }) })

type Call = { method: string; path: string; body: Record<string, unknown> | undefined }
const SHAPE = { d: 'M10 10L90 10L50 90Z', f: [50, 50], e: 10, es: 1, spec: [40, 30], parts: [] }
const KIND = 'c-0123456789abcdef'

function harness(reply: (call: Call) => Response | undefined = () => undefined) {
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
    stdin: async () => 'a frog\n',
    cwd: '/work/here',
  }
  return { deps, calls, out: () => out, err: () => err }
}

describe('shiki looks', () => {
  test('lists my characters with their words', async () => {
    const h = harness(() => Response.json({ looks: [{ kind: KIND, shape: SHAPE, prompt: 'a round cat', createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() }] }))
    expect(await main(['looks'], h.deps)).toBe(0)
    expect(h.calls[0]).toMatchObject({ method: 'GET', path: '/api/looks' })
    expect(h.out()).toContain(KIND)
    expect(h.out()).toContain('a round cat')
    expect(h.out()).toMatch(/a round cat\s+3h\n/)
  })

  test('says so when there are none', async () => {
    const h = harness(() => Response.json({ looks: [] }))
    expect(await main(['looks'], h.deps)).toBe(0)
    expect(h.out()).toBe('No characters yet. Make one with: shiki looks make "<description>"\n')
  })

  test('make asks the AI, saves it to My characters and prints how to use it', async () => {
    const h = harness(call => call.path === '/api/looks/make' ? Response.json({ kind: KIND, shape: SHAPE }) : Response.json({ kind: KIND }))
    expect(await main(['looks', 'make', 'a round cat'], h.deps)).toBe(0)
    expect(h.calls.map(call => [call.method, call.path, call.body])).toEqual([
      ['POST', '/api/looks/make', { description: 'a round cat' }],
      ['POST', '/api/looks', { shape: SHAPE, prompt: 'a round cat' }],
    ])
    expect(h.out()).toBe(`Made ${KIND} and saved it to My characters.\nPut it on a bot with: shiki bots edit <bot> --character ${KIND}\n`)
  })

  test('make reads the description from stdin with -', async () => {
    const h = harness(call => call.path === '/api/looks/make' ? Response.json({ kind: KIND, shape: SHAPE }) : Response.json({ kind: KIND }))
    expect(await main(['looks', 'make', '-'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toEqual({ description: 'a frog' })
  })

  test("make prints the server's plain error and saves nothing", async () => {
    const h = harness(() => Response.json({ error: 'Couldn’t make that one, try other words.' }, { status: 422 }))
    expect(await main(['looks', 'make', 'a cat'], h.deps)).toBe(1)
    expect(h.err()).toContain('Couldn’t make that one, try other words.')
    expect(h.calls).toHaveLength(1)
  })

  test('remove takes it off My characters', async () => {
    const h = harness()
    expect(await main(['looks', 'remove', KIND], h.deps)).toBe(0)
    expect(h.calls[0]).toMatchObject({ method: 'DELETE', path: `/api/looks/${KIND}` })
    expect(h.out()).toBe(`Removed ${KIND} from My characters. Bots that use it keep it.\n`)
  })

  test('bots show prints a custom character readably', async () => {
    const bot = { id: 'bot-1', name: 'Grill', description: '', kind: 'preset', look: { kind: KIND, palette: 'sky', shape: SHAPE }, tools: {}, limits: {}, power: 'talk', usable: true, unavailable: null }
    const h = harness(() => Response.json({ bot }))
    expect(await main(['bots', 'show', 'bot-1'], h.deps)).toBe(0)
    expect(h.out()).toContain(`custom character (${KIND}) · sky`)
  })
})
