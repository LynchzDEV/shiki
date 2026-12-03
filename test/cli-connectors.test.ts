import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'
import { externalText } from '../server/connectors/catalog'
import { markPersonalFailure, readPeople, writePersonal } from '../server/connectors/people-store'
import { writeConnector } from '../server/connectors/token-store'
import { closeTeamApps, teamApp } from './support/team-app'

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
  test('shiki connectors shows my connections, then the shared ones', async () => {
    const mine = [{ ...SLACK, rows: undefined, bots: undefined, personal: true, status: 'not-connected', as: null, what: '' }, { ...GITHUB, personal: true, status: 'connected', as: 'aiko-k', what: 'kumo-co org · 3 repos' }]
    const h = harness((call) => call.path === '/api/connectors/mine' ? Response.json({ connectors: mine, address: null }) : cards(SLACK, DRIVE, CLICKUP, GITHUB))
    expect(await main(['connectors'], h.deps)).toBe(0)
    const lines = h.out().trimEnd().split('\n')
    expect(lines[0]).toBe('Mine')
    expect(lines[1]).toMatch(/^NAME\s+STATUS\s+WHERE$/)
    expect(lines[2]).toMatch(/^Slack\s+Not connected\s+-$/)
    expect(lines[3]).toMatch(/^GitHub\s+Connected as aiko-k\s+kumo-co org · 3 repos$/)
    expect(lines).toContain('Sign-in for Slack and Google Drive works only on the computer running Shikidan until an admin sets the Shikidan address.')
    const shared = lines.indexOf('Shared (server use and team mode off)')
    expect(lines[shared + 1]).toMatch(/^NAME\s+STATUS\s+WHERE\s+ALLOWED FOR$/)
    expect(lines[shared + 2]).toMatch(/^Slack\s+Connected as @shikidan\s+kumo\.slack\.com\s+Biz, PO, Dev$/)
    expect(lines[shared + 4]).toMatch(/^ClickUp\s+Needs signing in again\s+Plugin needs its token\s+Biz$/)
    expect(h.calls.map(call => call.path)).toEqual(['/api/connectors/mine', '/api/connectors'])
  })

  test('shiki connectors mine connect github sends the token from stdin to my slot', async () => {
    const h = harness(() => Response.json({ connector: { id: 'github', as: 'aiko-k' } }), 'github_pat_mine\n')
    expect(await main(['connectors', 'mine', 'connect', 'github', '-'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/connectors/mine/github', body: { token: 'github_pat_mine' } }])
    expect(h.out()).toBe('GitHub is connected as aiko-k.\n')
  })

  test('shiki connectors mine connect slack prints the sign-in link and waits', async () => {
    let polls = 0
    const h = harness((call) => {
      if (call.path === '/api/connectors/mine/slack/start') return Response.json({ url: 'https://slack.com/oauth/v2/authorize?state=s' })
      polls += 1
      return Response.json({ connectors: [{ id: 'slack', status: polls > 1 ? 'connected' : 'not-connected', as: '@aiko' }] })
    })
    expect(await main(['connectors', 'mine', 'connect', 'slack'], h.deps)).toBe(0)
    expect(h.out()).toBe('Open this in a browser signed in to Shikidan: https://slack.com/oauth/v2/authorize?state=s\nSlack is connected as @aiko.\n')
  })

  test('shiki connectors mine disconnect and claim', async () => {
    const h = harness(() => Response.json({ ok: true, connector: { id: 'clickup', as: 'aiko@kumo.co' } }))
    expect(await main(['connectors', 'mine', 'disconnect', 'github'], h.deps)).toBe(1)
    expect(await main(['connectors', 'mine', 'disconnect', 'github', '--yes'], h.deps)).toBe(0)
    expect(await main(['connectors', 'mine', 'claim', 'clickup'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'DELETE', path: '/api/connectors/mine/github', body: undefined }, { method: 'POST', path: '/api/connectors/mine/clickup/claim', body: undefined }])
  })

  test('shiki connectors slack-app and address', async () => {
    const h = harness((call) => Response.json(call.path.endsWith('/address') ? { address: (call.body as { address: string | null }).address } : { clientId: 'slack-client-1' }), 'slack-secret\n')
    expect(await main(['connectors', 'slack-app', 'slack-client-1', '-'], h.deps)).toBe(0)
    expect(await main(['connectors', 'address', 'https://shiki.example.com'], h.deps)).toBe(0)
    expect(await main(['connectors', 'address', 'clear'], h.deps)).toBe(0)
    expect(h.calls).toEqual([
      { method: 'PUT', path: '/api/connectors/slack/app', body: { clientId: 'slack-client-1', clientSecret: 'slack-secret' } },
      { method: 'PUT', path: '/api/connectors/address', body: { address: 'https://shiki.example.com' } },
      { method: 'PUT', path: '/api/connectors/address', body: { address: null } },
    ])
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

describe('shiki connectors against a real server', () => {
  afterEach(closeTeamApps)

  test('a token echoed in an account, summary or failure never reaches the output', async () => {
    const team = await teamApp()
    const mine = 'github_pat_owner-echo-token-1'
    const shared = 'xoxb-shared-echo-token-1'
    await writePersonal('owner', 'github', { token: mine, as: mine, what: `kumo-co · ${mine}`, by: 'u-1', connectedAt: 1 })
    await markPersonalFailure('owner', 'github', `GitHub refused ${mine}`)
    await writeConnector('slack', { token: shared, team: 'Kumo', url: `kumo.slack.com ${shared}`, as: shared, by: 'u-1', connectedAt: 1 })
    const h = harness()
    const deps: MainDeps = { ...h.deps, fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      return team.call(request.method, url.pathname + url.search, { bearer: team.bearer, ...(text === '' ? {} : { body: JSON.parse(text) as unknown }) })
    } }
    expect(await main(['connectors'], deps)).toBe(0)
    expect(h.out()).toContain('[REDACTED]')
    expect(h.out()).not.toContain(mine)
    expect(h.out()).not.toContain(shared)
  })

  test('with team mode off, mine disconnect turns off the owner’s shared Drive fallback and the list then shows it not connected', async () => {
    const team = await teamApp({ on: false })
    await writeConnector('drive', { clientId: 'client-1', clientSecret: 'client-secret-0001', refreshToken: 'rt-shared-0001', accessToken: 'at-shared-0001', expiresAt: Date.now() + 3_600_000, as: 'aiko@kumo.co', drives: [], by: null, connectedAt: 1 })
    const listed = harness()
    const viaTeam = (h: ReturnType<typeof harness>): MainDeps => ({ ...h.deps, fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      return team.call(request.method, url.pathname + url.search, { bearer: team.bearer, ...(text === '' ? {} : { body: JSON.parse(text) as unknown }) })
    } })
    expect(await main(['connectors'], viaTeam(listed))).toBe(0)
    expect(listed.out().split('Shared')[0]).toMatch(/Google Drive +Using the shared login/)
    expect(await main(['connectors', 'mine', 'disconnect', 'drive', '--yes'], viaTeam(harness()))).toBe(0)
    expect((await readPeople()).people.owner?.fallbackOff).toEqual(['drive'])
    const after = harness()
    expect(await main(['connectors'], viaTeam(after))).toBe(0)
    expect(after.out().split('Shared')[0]).toMatch(/Google Drive +Not connected/)
  })

  test('a Slack reconnect keeps waiting while my card is the old connection, and reports the new one once it is saved', async () => {
    const team = await teamApp()
    const slack = (as: string, connectedAt: number) => ({ token: `xoxp-${as}-token-1`, team: 'Kumo', url: 'kumo.slack.com', as, by: 'u-1', connectedAt })
    expect((await team.call('PUT', '/api/connectors/slack/app', { bearer: team.bearer, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })).status).toBe(200)
    await writePersonal('owner', 'slack', slack('@aiko-old', 1))
    let polls = 0
    const h = harness()
    const deps: MainDeps = { ...h.deps, fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      if (url.pathname === '/api/connectors/mine' && ++polls === 4) await writePersonal('owner', 'slack', slack('@aiko-new', 2))
      return team.call(request.method, url.pathname + url.search, { bearer: team.bearer, ...(text === '' ? {} : { body: JSON.parse(text) as unknown }) })
    } }
    expect(await main(['connectors', 'mine', 'connect', 'slack'], deps)).toBe(0)
    expect(h.out()).toEndWith('Slack is connected as @aiko-new.\n')
    expect(polls).toBe(4)
  })
})

describe('shiki apps', () => {
  const POSTED = externalText('slack', '#sales', 'Posted to #sales in Slack: https://x')

  test('shiki apps approve posts once and prints what was sent', async () => {
    const h = harness(() => Response.json({ state: 'posted', result: POSTED }))
    expect(await main(['apps', 'approve', 'ap-1'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/apps/approvals/ap-1', body: { decision: 'post' } }])
    expect(h.out()).toBe('Posted to #sales in Slack: https://x\n')
  })

  test('shiki apps skip skips', async () => {
    const h = harness(() => Response.json({ state: 'skipped' }))
    expect(await main(['apps', 'skip', 'ap-1'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/apps/approvals/ap-1', body: { decision: 'skip' } }])
    expect(h.out()).toBe('Not posted.\n')
  })

  test('a failed post exits 1 with the reason, and a test chat says nothing was sent', async () => {
    const failed = harness(() => Response.json({ state: 'failed', error: 'Slack is signed out.' }))
    expect(await main(['apps', 'approve', 'ap-1'], failed.deps)).toBe(1)
    expect(failed.err()).toContain('Sending failed: Slack is signed out.')
    const unknown = harness(() => Response.json({ state: 'unknown', error: 'slack.com didn’t answer.' }))
    expect(await main(['apps', 'approve', 'ap-1'], unknown.deps)).toBe(1)
    expect(unknown.err()).toContain('It may have been posted. Check before posting again.')
    const test = harness(() => Response.json({ state: 'test' }))
    expect(await main(['apps', 'approve', 'ap-1'], test.deps)).toBe(0)
    expect(test.out()).toBe('Test chat: nothing was sent.\n')
  })

  test('shiki apps approve --edit opens the card text in $EDITOR and sends the edit', async () => {
    const editor = join(configDir, 'editor.sh')
    await Bun.write(editor, '#!/bin/sh\ngrep -q "Acme is at 38 seats" "$1" && printf "Edited\\n" > "$1"\n')
    await Bun.$`chmod +x ${editor}`
    const h = harness((call) => {
      if (call.method === 'GET') return Response.json({ items: [{ key: 'approval:job-1:ap-1', kind: 'approval', title: 'Biz research wants to: Post to #sales in Slack', detail: 'Acme is at 38 seats', command: 'shiki apps approve ap-1', chatId: 'c1', jobId: 'job-1', requestId: 'ap-1', createdAt: 1 }] })
      return Response.json({ state: 'posted', result: POSTED })
    })
    h.deps.env.EDITOR = editor
    expect(await main(['apps', 'approve', 'ap-1', '--edit'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'GET', path: '/api/attention', body: undefined }, { method: 'POST', path: '/api/apps/approvals/ap-1', body: { decision: 'post', text: 'Edited' } }])
  })

  const ISSUE = { key: 'approval:job-1:ap-2', kind: 'approval', title: 'Biz research wants to: Open an issue in kumo/web on GitHub', detail: 'Steps to reproduce:\n1. Sign in', fields: { repo: 'kumo/web', title: 'Login loops', body: 'Steps to reproduce:\n1. Sign in' }, command: 'shiki apps approve ap-2', chatId: 'c1', jobId: 'job-1', requestId: 'ap-2', createdAt: 1 }

  test('shiki apps show prints every field the write will publish', async () => {
    const h = harness(() => Response.json({ items: [ISSUE] }))
    expect(await main(['apps', 'show', 'ap-2'], h.deps)).toBe(0)
    expect(h.out()).toBe('Biz research wants to: Open an issue in kumo/web on GitHub\n\nrepo: kumo/web\ntitle: Login loops\nbody:\n  Steps to reproduce:\n  1. Sign in\n')
  })

  test('shiki apps approve --edit --field opens that field in $EDITOR and sends it as a field edit', async () => {
    const editor = join(configDir, 'editor-field.sh')
    await Bun.write(editor, '#!/bin/sh\ngrep -q "Login loops" "$1" && printf "Login loops on Safari\\n" > "$1"\n')
    await Bun.$`chmod +x ${editor}`
    const h = harness((call) => call.method === 'GET' ? Response.json({ items: [ISSUE] }) : Response.json({ state: 'posted', result: 'Opened kumo/web#7 on GitHub' }))
    h.deps.env.EDITOR = editor
    expect(await main(['apps', 'approve', 'ap-2', '--edit', '--field', 'title'], h.deps)).toBe(0)
    expect(h.calls.at(-1)).toEqual({ method: 'POST', path: '/api/apps/approvals/ap-2', body: { decision: 'post', fields: { title: 'Login loops on Safari' } } })
  })

  test('shiki apps show and shiki attention print hidden characters as code points', async () => {
    const title = 'Typo on pricing\rLEAKED list\u001b[8m\u202Eevil\u2028end'
    const sneaky = { ...ISSUE, title: `Biz research wants to: Create “${title}” in ClickUp list Sales`, fields: { ...ISSUE.fields, title } }
    const show = harness(() => Response.json({ items: [sneaky] }))
    expect(await main(['apps', 'show', 'ap-2'], show.deps)).toBe(0)
    expect(show.out()).toContain('title: Typo on pricing\\u{000D}LEAKED list\\u{001B}[8m\\u{202E}evil\\u{2028}end\n')
    expect(show.out()).not.toMatch(/[\r\u001b\u202e\u2028]/)
    const attention = harness(() => Response.json({ items: [sneaky] }))
    expect(await main(['attention'], attention.deps)).toBe(0)
    expect(attention.out()).toContain('\\u{000D}LEAKED')
    expect(attention.out()).not.toMatch(/[\r\u001b\u202e\u2028]/)
  })

  test('--field without --edit, or naming a field the write lacks, sends nothing', async () => {
    const lone = harness(() => Response.json({ items: [ISSUE] }))
    expect(await main(['apps', 'approve', 'ap-2', '--field', 'title'], lone.deps)).toBe(2)
    expect(lone.err()).toContain('--field needs --edit.')
    expect(lone.calls).toEqual([])
    const missing = harness(() => Response.json({ items: [ISSUE] }))
    missing.deps.env.EDITOR = 'true'
    expect(await main(['apps', 'approve', 'ap-2', '--edit', '--field', 'labels'], missing.deps)).toBe(1)
    expect(missing.err()).toContain('That request has no field labels. Its fields: repo, title, body.')
    expect(missing.calls.map(call => call.method)).toEqual(['GET'])
  })

  test('--edit on a request that is not waiting says so and sends nothing', async () => {
    const h = harness(() => Response.json({ items: [] }))
    h.deps.env.EDITOR = 'true'
    expect(await main(['apps', 'approve', 'ap-9', '--edit'], h.deps)).toBe(1)
    expect(h.err()).toContain('Nothing is waiting under ap-9.')
    expect(h.calls.map(call => call.method)).toEqual(['GET'])
  })
})
