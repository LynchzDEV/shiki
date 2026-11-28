import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-cli-connectors-'))
})

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true })
})

type Call = { method: string; path: string; body: unknown }

const access = (biz: string, po: string, dev: string) => ({ biz, po, dev })
const SLACK = {
  id: 'slack', name: 'Slack', mono: 'S', tone: 'sakura', status: 'connected', as: '@shikidan', what: 'kumo.slack.com', failedAt: null, failure: null,
  rows: [{ row: 'slack-read', label: 'Slack · read', sub: '', access: access('allowed', 'allowed', 'ask') }, { row: 'slack-post', label: 'Slack · post', sub: '', access: access('ask', 'off', 'ask') }],
  bots: Array.from({ length: 6 }, (_, index) => ({ id: `b${index}`, look: { kind: 'kumo', palette: 'sky' } })),
}
const DRIVE = { id: 'drive', name: 'Google Drive', mono: 'D', tone: 'mint', status: 'not-connected', as: null, what: 'Not connected', failedAt: null, failure: null, rows: [{ row: 'drive', label: 'Google Drive', sub: '', access: access('off', 'off', 'off') }], bots: [] }
const CLICKUP = { id: 'clickup', name: 'ClickUp', mono: 'C', tone: 'lilac', status: 'signed-out', as: null, what: 'Plugin needs its token', failedAt: 1, failure: 'token expired', rows: [{ row: 'clickup', label: 'ClickUp', sub: '', access: access('ask', 'off', 'off') }], bots: [{ id: 'x', look: {} }] }
const GITHUB = { id: 'github', name: 'GitHub', mono: 'G', tone: 'paper', status: 'not-connected', as: null, what: 'Not connected', failedAt: null, failure: null, rows: [{ row: 'github', label: 'GitHub', sub: '', access: access('off', 'off', 'off') }], bots: [] }

function harness(reply: (call: Call) => Response | undefined = () => undefined, stdin = '') {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: url.pathname, body: text === '' ? undefined : JSON.parse(text) as unknown }
      calls.push(call)
      return reply(call) ?? Response.json({ ok: true })
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    stdin: async () => stdin,
    pollMs: 1,
  }
  return { deps, calls, out: () => out, err: () => err }
}

const cards = (...connectors: unknown[]) => Response.json({ connectors })

describe('shiki connectors', () => {
  test('shiki connectors shows status lines', async () => {
    const h = harness(() => cards(SLACK, DRIVE, CLICKUP, GITHUB))
    expect(await main(['connectors'], h.deps)).toBe(0)
    const lines = h.out().trimEnd().split('\n')
    expect(lines[0]).toMatch(/^NAME\s+STATUS\s+WHERE\s+ALLOWED FOR$/)
    expect(lines[1]).toMatch(/^Slack\s+Connected as @shikidan\s+kumo\.slack\.com\s+Biz, PO, Dev$/)
    expect(lines[2]).toMatch(/^Google Drive\s+Not connected\s+Not connected\s+none$/)
    expect(lines[3]).toMatch(/^ClickUp\s+Needs signing in again\s+Plugin needs its token\s+Biz$/)
    expect(h.calls).toEqual([{ method: 'GET', path: '/api/connectors', body: undefined }])
  })

  test('shiki connectors show <id>', async () => {
    const h = harness(() => cards(SLACK, DRIVE, CLICKUP, GITHUB))
    expect(await main(['connectors', 'show', 'slack'], h.deps)).toBe(0)
    expect(h.out()).toBe('Slack\nStatus: Connected as @shikidan\nWhere: kumo.slack.com\nAllowed for: Biz, PO, Dev\nUsed by: 6 bots\n')
    const one = harness(() => cards(SLACK, DRIVE, CLICKUP, GITHUB))
    expect(await main(['connectors', 'show', 'clickup'], one.deps)).toBe(0)
    expect(one.out()).toContain('Used by: 1 bot\n')
    expect(one.out()).toContain('Problem: token expired\n')
    const none = harness(() => cards(SLACK))
    expect(await main(['connectors', 'show', 'notion'], none.deps)).toBe(1)
    expect(none.err()).toContain('There’s no connector called notion.')
  })

  test('connect slack reads the token from stdin', async () => {
    const h = harness((call) => call.method === 'POST' ? Response.json({ connector: SLACK }) : undefined, 'xoxb-t\n')
    const argv = ['connectors', 'connect', 'slack', '--roles', 'biz']
    expect(await main(argv, h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/connectors/slack', body: { token: 'xoxb-t', roles: ['biz'] } }])
    expect(argv.join(' ')).not.toContain('xoxb-t')
    expect(h.out()).toBe('Slack is connected as @shikidan.\n')
  })

  test('connect github takes several roles and refuses a role it does not know', async () => {
    const h = harness((call) => call.method === 'POST' ? Response.json({ connector: { ...GITHUB, status: 'connected', as: 'kumo-bot' } }) : undefined, 'github_pat_x\n')
    expect(await main(['connectors', 'connect', 'github', '--roles', 'po,dev'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toEqual({ token: 'github_pat_x', roles: ['po', 'dev'] })
    const bad = harness(undefined, 'github_pat_x\n')
    expect(await main(['connectors', 'connect', 'github', '--roles', 'admin'], bad.deps)).toBe(2)
    expect(bad.calls).toEqual([])
    const empty = harness(undefined, '\n')
    expect(await main(['connectors', 'connect', 'slack'], empty.deps)).toBe(1)
    expect(empty.err()).toContain('Paste the token on stdin.')
    expect(empty.calls).toEqual([])
    const clickup = harness()
    expect(await main(['connectors', 'connect', 'clickup'], clickup.deps)).toBe(2)
  })

  test("connect slack prints Slack's refusal", async () => {
    const h = harness(() => Response.json({ error: 'Sign-in failed: Slack said invalid_auth.' }, { status: 400 }), 'xoxb-bad\n')
    expect(await main(['connectors', 'connect', 'slack'], h.deps)).toBe(1)
    expect(h.err()).toContain('Sign-in failed: Slack said invalid_auth.')
  })

  test('connect drive prints the URL and waits', async () => {
    let polls = 0
    const h = harness((call) => {
      if (call.method === 'POST') return Response.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=c' })
      expect(call.path).toBe('/api/connectors/drive')
      polls += 1
      return Response.json({ connector: polls < 3 ? DRIVE : { ...DRIVE, status: 'connected', as: 'aiko@kumo.co' } })
    }, 'client-secret-1\n')
    expect(await main(['connectors', 'connect', 'drive', '--client-id', 'client-1', '--roles', 'biz,po'], h.deps)).toBe(0)
    expect(h.calls[1]).toEqual({ method: 'POST', path: '/api/connectors/drive/start', body: { clientId: 'client-1', clientSecret: 'client-secret-1', roles: ['biz', 'po'] } })
    expect(h.out()).toBe('Open this on this computer: https://accounts.google.com/o/oauth2/v2/auth?client_id=c\nGoogle Drive is connected as aiko@kumo.co.\n')
    expect(polls).toBe(3)
  })

  test('connect drive needs a client id, and refuses while Drive is connected', async () => {
    const missing = harness(undefined, 's\n')
    expect(await main(['connectors', 'connect', 'drive'], missing.deps)).toBe(2)
    expect(missing.err()).toContain('--client-id')
    const connected = harness(() => Response.json({ connector: { ...DRIVE, status: 'connected', as: 'aiko@kumo.co' } }), 's\n')
    expect(await main(['connectors', 'connect', 'drive', '--client-id', 'c'], connected.deps)).toBe(1)
    expect(connected.err()).toContain('Google Drive is already connected as aiko@kumo.co. Disconnect it first: shiki connectors disconnect drive --yes')
    expect(connected.calls.map(call => call.method)).toEqual(['GET'])
  })

  test('shiki connectors slack-manifest', async () => {
    const h = harness(() => new Response('{"display_information":{"name":"Shikidan"}}', { headers: { 'content-type': 'text/plain' } }))
    expect(await main(['connectors', 'slack-manifest'], h.deps)).toBe(0)
    expect(h.out()).toBe('{"display_information":{"name":"Shikidan"}}\n')
    expect(h.calls[0]!.path).toBe('/api/connectors/slack/manifest')
  })

  test('shiki connectors drives', async () => {
    const h = harness(() => Response.json({ connector: DRIVE }))
    expect(await main(['connectors', 'drives', 'Sales', 'Product'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'PUT', path: '/api/connectors/drive/drives', body: { names: ['Sales', 'Product'] } }])
    expect(h.out()).toBe('Drive is limited to Sales, Product.\n')
  })

  test('shiki connectors disconnect', async () => {
    const h = harness()
    expect(await main(['connectors', 'disconnect', 'slack'], h.deps)).toBe(1)
    expect(h.err()).toContain('Add --yes to disconnect Slack.')
    expect(h.calls).toEqual([])
    expect(await main(['connectors', 'disconnect', 'slack', '--yes'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'DELETE', path: '/api/connectors/slack', body: undefined }])
    expect(h.out()).toBe('Disconnected Slack.\n')
    const github = harness()
    expect(await main(['connectors', 'disconnect', 'github', '--yes'], github.deps)).toBe(0)
    expect(github.out()).toBe('Disconnected GitHub. Also delete the token on GitHub.\n')
  })
})
