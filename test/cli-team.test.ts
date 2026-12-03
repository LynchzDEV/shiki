import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-cli-team-config-'))
})

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true })
})

type Call = { method: string; path: string; search: string; body: Record<string, unknown> | undefined }

const NOW = Date.now()
const PEOPLE = [
  { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin', tempPassword: false, running: 0, lastActive: NOW - 120_000 },
  { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co', role: 'biz', tempPassword: false, running: 2, lastActive: NOW - 60_000 },
  { id: 'u-4', name: 'Tom Reyes', email: 'tom.reyes@kumo.co', role: 'po', tempPassword: false, running: 0, lastActive: null },
  { id: 'u-6', name: 'Jun Mori', email: 'jun@kumo.co', role: 'biz', tempPassword: true, running: 0, lastActive: null },
]
const USERS = { users: PEOPLE, removed: [{ id: 'u-5', name: 'Lena Park', email: 'lena@kumo.co', role: 'po', removedAt: '2026-11-28T00:00:00.000Z' }] }

function harness(reply: (call: Call) => Response | undefined = () => undefined, stdin = 'from stdin\n') {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: url.pathname, search: url.search, body: text === '' ? undefined : JSON.parse(text) as Record<string, unknown> }
      calls.push(call)
      if (call.method === 'GET' && call.path === '/api/users') return reply(call) ?? Response.json(USERS)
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

const status = (extra: Record<string, unknown>) => (call: Call) => call.path === '/api/auth/status'
  ? Response.json({ on: false, plugin: 'auth', pluginState: 'ok', users: 0, admins: 0, sessions: 0, firstAdmin: null, ...extra })
  : undefined

describe('shiki auth', () => {
  test('auth status prints the plugin state', async () => {
    const h = harness(status({ on: true, users: 6, admins: 1, sessions: 3, firstAdmin: 'u-1' }))
    expect(await main(['auth'], h.deps)).toBe(0)
    expect(h.out()).toContain('Team mode  on')
    expect(h.out()).toContain('Plugin     auth (ok)')
    expect(h.out()).toContain('People     6, 1 admin')
    expect(h.out()).toContain('Sessions   3')
    const same = harness(status({ on: true, users: 6, admins: 1, sessions: 3 }))
    expect(await main(['auth', 'status'], same.deps)).toBe(0)
    expect(same.out()).toBe(h.out())
  })

  test('auth status names the public address, or a dash when there is none', async () => {
    const withDomain = harness(status({ on: true, publicHost: 'kbot.example.com' }))
    expect(await main(['auth', 'status'], withDomain.deps)).toBe(0)
    expect(withDomain.out()).toContain('Address    https://kbot.example.com (Cloudflare Access)')
    const withGoogle = harness(status({ on: true, publicHost: 'kbot.example.com', publicGate: 'Google sign-in' }))
    expect(await main(['auth', 'status'], withGoogle.deps)).toBe(0)
    expect(withGoogle.out()).toContain('Address    https://kbot.example.com (Google sign-in)')
    const without = harness(status({ publicHost: null }))
    expect(await main(['auth', 'status'], without.deps)).toBe(0)
    expect(without.out()).toContain('Address    -')
  })

  test('auth on with no admins needs an email', async () => {
    const h = harness(status({ admins: 0 }))
    expect(await main(['auth', 'on'], h.deps)).toBe(2)
    expect(h.err()).toContain('shiki: team mode needs a first admin: shiki auth on --email you@example.com --password-stdin')
    expect(h.calls.some(call => call.path === '/api/auth/on')).toBe(false)
  })

  test('auth on sends the email and the password from stdin', async () => {
    const h = harness(status({ admins: 0 }), 'long-password-1\n')
    expect(await main(['auth', 'on', '--email', 'aiko@kumo.co', '--password-stdin', '--name', 'Aiko Sato'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.path === '/api/auth/on')?.body).toEqual({ email: 'aiko@kumo.co', password: 'long-password-1', name: 'Aiko Sato' })
    expect(h.out()).not.toContain('long-password-1')
  })

  test('auth on with an email but no --password-stdin is a usage error', async () => {
    const h = harness(status({ admins: 0 }))
    expect(await main(['auth', 'on', '--email', 'aiko@kumo.co'], h.deps)).toBe(2)
  })

  test('auth on with admins sends the owner', async () => {
    const h = harness(status({ users: 3, admins: 2 }))
    expect(await main(['auth', 'on', '--owner', 'aiko@kumo.co'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.path === '/api/auth/on')?.body).toEqual({ owner: 'aiko@kumo.co' })
    const refused = harness((call) => call.path === '/api/auth/on' ? Response.json({ error: 'Name the owner: shiki auth on --owner <admin email>.' }, { status: 409 }) : status({ users: 3, admins: 2 })(call))
    expect(await main(['auth', 'on'], refused.deps)).toBe(1)
    expect(refused.err()).toBe('Error: Name the owner: shiki auth on --owner <admin email>.\n')
  })

  test('auth off needs --yes', async () => {
    const h = harness()
    expect(await main(['auth', 'off'], h.deps)).toBe(2)
    expect(h.calls).toEqual([])
    const yes = harness()
    expect(await main(['auth', 'off', '--yes'], yes.deps)).toBe(0)
    expect(yes.calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST /api/auth/off'])
  })
})

describe('shiki users', () => {
  test('users list prints a table', async () => {
    const h = harness()
    expect(await main(['users'], h.deps)).toBe(0)
    const lines = h.out().trimEnd().split('\n')
    expect(lines[0]).toMatch(/^NAME\s+EMAIL\s+ROLE\s+RUNNING\s+LAST ACTIVE$/)
    expect(lines.find(line => line.startsWith('Mai Tanaka'))).toMatch(/mai@kumo\.co\s+biz\s+2\s+1m ago$/)
    expect(lines.find(line => line.startsWith('Jun Mori'))).toMatch(/never \(temporary password\)$/)
    const listed = harness()
    expect(await main(['users', 'list', '--json'], listed.deps)).toBe(0)
    expect(JSON.parse(listed.out())).toEqual(USERS)
  })

  test('users add prints the temporary password once', async () => {
    const h = harness((call) => {
      if (call.path === '/api/users/password') return Response.json({ password: 'plum-river-48' })
      if (call.method === 'POST' && call.path === '/api/users') return Response.json({ user: { id: 'u-7', name: 'Kenji Ito', email: 'kenji@kumo.co', role: 'admin', tempPassword: true } })
      return undefined
    })
    expect(await main(['users', 'add', 'kenji@kumo.co', '--name', 'Kenji Ito', '--role', 'admin'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')?.body).toEqual({ name: 'Kenji Ito', email: 'kenji@kumo.co', role: 'admin', password: 'plum-river-48' })
    expect(h.out()).toContain('Temporary password for kenji@kumo.co: plum-river-48')
    expect(h.out().split('plum-river-48').length).toBe(2)
  })

  test('users add needs a name and a known role', async () => {
    expect(await main(['users', 'add', 'kenji@kumo.co', '--role', 'admin'], harness().deps)).toBe(2)
    expect(await main(['users', 'add', 'kenji@kumo.co', '--name', 'Kenji', '--role', 'boss'], harness().deps)).toBe(2)
  })

  test('users add and reset take a password from stdin', async () => {
    const reply = (call: Call) => call.method === 'POST' && call.path === '/api/users'
      ? Response.json({ user: { id: 'u-7', email: 'kenji@kumo.co' } })
      : call.path === '/api/users/u-2/reset' ? Response.json({ user: { id: 'u-2', email: 'mai@kumo.co' } }) : undefined
    const added = harness(reply, 'a-much-longer-password\n')
    expect(await main(['users', 'add', 'kenji@kumo.co', '--name', 'Kenji Ito', '--role', 'biz', '--password-stdin'], added.deps)).toBe(0)
    expect(added.calls.find(call => call.method === 'POST')?.body?.password).toBe('a-much-longer-password')
    expect(added.calls.some(call => call.path === '/api/users/password')).toBe(false)
    expect(added.out()).not.toContain('a-much-longer-password')
    const reset = harness(reply, 'a-much-longer-password\n')
    expect(await main(['users', 'reset', 'mai@kumo.co', '--password-stdin'], reset.deps)).toBe(0)
    expect(reset.calls.find(call => call.path === '/api/users/u-2/reset')?.body).toEqual({ password: 'a-much-longer-password' })
    expect(reset.out()).not.toContain('a-much-longer-password')
    expect(reset.out()).toContain('signed out everywhere')
  })

  test('users role takes an email', async () => {
    const h = harness()
    expect(await main(['users', 'role', 'Tom.Reyes@kumo.co', 'dev'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'PUT')).toMatchObject({ path: '/api/users/u-4/role', body: { role: 'dev' } })
    const byId = harness()
    expect(await main(['users', 'role', 'u-2', 'po'], byId.deps)).toBe(0)
    expect(byId.calls.find(call => call.method === 'PUT')?.path).toBe('/api/users/u-2/role')
  })

  test('an unknown person is an error', async () => {
    const h = harness()
    expect(await main(['users', 'role', 'nobody@kumo.co', 'dev'], h.deps)).toBe(1)
    expect(h.err()).toBe('Error: That person isn’t in the list.\n')
  })

  test('users impact names the bots a role change stops', async () => {
    const h = harness((call) => call.path === '/api/users/u-4/impact' ? Response.json({ stops: [{ id: 'scribe', name: 'Sprint scribe', preset: 'PO preset' }] }) : undefined)
    expect(await main(['users', 'impact', 'tom.reyes@kumo.co', 'dev'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.path === '/api/users/u-4/impact')?.search).toBe('?role=dev')
    expect(h.out()).toBe('Moving tom.reyes@kumo.co to dev: Sprint scribe (PO preset) stops working.\n')
    const none = harness((call) => call.path === '/api/users/u-2/impact' ? Response.json({ stops: [] }) : undefined)
    expect(await main(['users', 'impact', 'mai@kumo.co', 'po'], none.deps)).toBe(0)
    expect(none.out()).toBe('Moving mai@kumo.co to po: no bots stop working.\n')
    expect(none.calls.some(call => call.method !== 'GET')).toBe(false)
    expect(await main(['users', 'impact', 'mai@kumo.co', 'boss'], harness().deps)).toBe(2)
  })

  test('users reset prints the new password', async () => {
    const h = harness((call) => call.path === '/api/users/u-2/reset' ? Response.json({ user: { id: 'u-2', email: 'mai@kumo.co' }, password: 'cedar-lamp-17' }) : undefined)
    expect(await main(['users', 'reset', 'mai@kumo.co'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')?.body).toEqual({})
    expect(h.out()).toBe('New password for mai@kumo.co: cedar-lamp-17. They are signed out everywhere.\n')
  })

  test('users list marks a removal or reset that was not confirmed, and remove sends it again', async () => {
    const pending = { users: [{ ...PEOPLE[1], resetUnconfirmed: true }, { id: 'u-5', name: 'Lena Park', email: 'lena@kumo.co', role: 'po', tempPassword: false, running: 0, lastActive: null, removalUnconfirmed: true }], removed: [] }
    const reply = (call: Call) => call.method === 'GET' && call.path === '/api/users' ? Response.json(pending) : call.method === 'DELETE' ? Response.json({ ok: true, removedBots: [] }) : undefined
    const h = harness(reply)
    expect(await main(['users'], h.deps)).toBe(0)
    const lines = h.out().trimEnd().split('\n')
    expect(lines.find(line => line.startsWith('Lena Park'))).toMatch(/never \(removal not confirmed\)$/)
    expect(lines.find(line => line.startsWith('Mai Tanaka'))).toMatch(/1m ago \(reset not confirmed\)$/)
    const again = harness(reply)
    expect(await main(['users', 'remove', 'lena@kumo.co', '--yes'], again.deps)).toBe(0)
    expect(again.calls.find(call => call.method === 'DELETE')?.path).toBe('/api/users/u-5')
  })

  test('users remove needs --yes', async () => {
    const h = harness()
    expect(await main(['users', 'remove', 'u-4'], h.deps)).toBe(2)
    expect(h.calls).toEqual([])
    const yes = harness((call) => call.method === 'DELETE' ? Response.json({ ok: true, removedBots: ['bot-9'] }) : undefined)
    expect(await main(['users', 'remove', 'tom.reyes@kumo.co', '--yes'], yes.deps)).toBe(0)
    expect(yes.calls.find(call => call.method === 'DELETE')?.path).toBe('/api/users/u-4')
    expect(yes.out()).toBe('Removed tom.reyes@kumo.co. Their bots were removed: bot-9. Their chats stay on this computer; nobody can open them in Shikidan.\n')
  })

  test('users stop ends a person’s running work and prints only a count', async () => {
    const h = harness((call) => call.path === '/api/users/u-2/stop-turns' ? Response.json({ stopped: 2 }) : undefined)
    expect(await main(['users', 'stop', 'mai@kumo.co'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')).toEqual({ method: 'POST', path: '/api/users/u-2/stop-turns', search: '', body: {} })
    expect(h.out()).toBe('Stopped 2.\n')
    const json = harness((call) => call.path === '/api/users/u-2/stop-turns' ? Response.json({ stopped: 0 }) : undefined)
    expect(await main(['users', 'stop', 'u-2', '--json'], json.deps)).toBe(0)
    expect(JSON.parse(json.out())).toEqual({ stopped: 0 })
    expect(await main(['users', 'stop', 'nobody@kumo.co'], harness().deps)).toBe(1)
  })

  test("the server's refusal is printed", async () => {
    const h = harness((call) => call.method === 'PUT' ? Response.json({ error: 'Make someone else admin first.' }, { status: 409 }) : undefined)
    expect(await main(['users', 'role', 'aiko@kumo.co', 'biz'], h.deps)).toBe(1)
    expect(h.err()).toBe('Error: Make someone else admin first.\n')
  })
})

describe('owners in lists', () => {
  const JOBS = [
    { id: 'job-a', status: 'done', engine: 'claude', startedAt: NOW - 1000, prompt: 'hello', owner: 'u-2' },
    { id: 'job-b', status: 'done', engine: 'claude', startedAt: NOW - 2000, prompt: 'there', owner: 'u-1' },
    { id: 'job-c', status: 'done', engine: 'claude', startedAt: NOW - 3000, prompt: 'gone', owner: 'u-5' },
  ]
  const jobsReply = (jobs: unknown[]) => (call: Call) => call.path === '/api/jobs' ? Response.json({ jobs }) : call.path === '/api/auth/me' ? Response.json({ user: null, userId: 'u-1' }) : undefined

  test('jobs shows no OWNER column and refuses --owner, as every listed job is yours', async () => {
    const h = harness(jobsReply(JOBS))
    expect(await main(['jobs'], h.deps)).toBe(0)
    expect(h.out().split('\n')[0]).toMatch(/^ID\s+STATUS\s+ENGINE\s+AGE\s+PROMPT$/)
    expect(h.calls.some(call => call.path === '/api/users')).toBe(false)
    expect(await main(['jobs', '--owner', 'me'], harness(jobsReply(JOBS)).deps)).toBe(2)
  })

  test('owner names fall back to ids when people cannot be listed', async () => {
    const reply = (call: Call) => call.path === '/api/users' ? Response.json({ error: 'Install and turn on the sign-in plugin first.' }, { status: 409 }) : call.path === '/api/terminals' ? Response.json({ sessions: [{ id: 't-1', engine: 'claude', createdAt: NOW, title: 'one', cwd: '/h', owner: 'u-2' }] }) : call.path === '/api/roster' ? Response.json({ pinned: [], terminals: [] }) : undefined
    const h = harness(reply)
    expect(await main(['terminals'], h.deps)).toBe(0)
    expect(h.out()).toContain('u-2')
  })

  test('terminals and bots show and filter owners; history refuses --owner', async () => {
    const reply = (call: Call) => {
      if (call.path === '/api/terminals') return Response.json({ sessions: [{ id: 't-1', engine: 'claude', createdAt: NOW, title: 'one', cwd: '/h', owner: 'u-2' }, { id: 't-2', engine: 'claude', createdAt: NOW, title: 'two', cwd: '/h', owner: 'u-1' }] })
      if (call.path === '/api/roster') return Response.json({ pinned: [], terminals: [] })
      if (call.path === '/api/bots') return Response.json({ bots: [{ id: 'b-1', name: 'Mine', kind: 'personal', engine: 'claude', power: 'read', roles: [], owner: 'u-2' }, { id: 'b-2', name: 'Shared', kind: 'preset', engine: 'claude', power: 'read', roles: ['biz'], owner: 'u-1' }], recent: [] })
      if (call.path === '/api/history') return Response.json({ items: [{ kind: 'chat', id: 'c-2', title: 'Ops', updatedAt: NOW, project: null, bot: 'shikidan', running: false, agents: [], owner: 'u-1' }] })
      return undefined
    }
    for (const argv of [['terminals'], ['bots']]) {
      const all = harness(reply)
      expect(await main(argv, all.deps)).toBe(0)
      expect(all.out()).toContain('OWNER')
      expect(all.out()).toContain('Mai Tanaka')
      const one = harness(reply)
      expect(await main([...argv, '--owner', 'u-1'], one.deps)).toBe(0)
      expect(one.out()).not.toContain('Mai Tanaka')
      expect(one.out()).toContain('Aiko Sato')
    }
    const history = harness(reply)
    expect(await main(['history'], history.deps)).toBe(0)
    expect(history.out()).toContain('Ops')
    expect(history.calls.some(call => call.path === '/api/users')).toBe(false)
    expect(await main(['history', '--owner', 'u-1'], harness(reply).deps)).toBe(2)
  })
})

describe('shiki users add with email', () => {
  test('says the invite was emailed, or why it was not', async () => {
    const reply = (invite: Record<string, unknown>) => (call: Call) => call.path === '/api/users/password'
      ? Response.json({ password: 'plum-river-48' })
      : call.path === '/api/users' ? Response.json({ user: { id: 'u-7', email: 'jun@kumo.co' }, ...invite }) : undefined
    const sent = harness(reply({ invite: 'sent' }))
    expect(await main(['users', 'add', 'jun@kumo.co', '--name', 'Jun Mori', '--role', 'po'], sent.deps)).toBe(0)
    expect(sent.out()).toBe('Temporary password for jun@kumo.co: plum-river-48\nEmailed them an invite with a link to choose their own password.\n')
    const failed = harness(reply({ invite: 'failed', inviteError: 'Resend refused the mail (403).' }))
    expect(await main(['users', 'add', 'jun@kumo.co', '--name', 'Jun Mori', '--role', 'po'], failed.deps)).toBe(0)
    expect(failed.out()).toBe('Temporary password for jun@kumo.co: plum-river-48\nCouldn’t email the invite: Resend refused the mail (403). Pass the password on yourself.\n')
    const off = harness(reply({ invite: 'off' }))
    expect(await main(['users', 'add', 'jun@kumo.co', '--name', 'Jun Mori', '--role', 'po'], off.deps)).toBe(0)
    expect(off.out()).toBe('Temporary password for jun@kumo.co: plum-river-48\nEmail isn’t set up; pass it on yourself.\n')
  })
})
