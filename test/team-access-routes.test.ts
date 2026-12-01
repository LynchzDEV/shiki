import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { allowMember, allowMemberTurn } from '../server/gate'
import { closeUser } from '../server/live-connections'
import { createQueueStore } from '../server/queue-store'
import { queueRoutes } from '../server/routes/queue'
import { CLOSE_SIGNED_OUT } from '../server/routes/terminals'
import { turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

const PUBLIC_ROUTES = ['GET /api/health', 'GET /js/:file', 'GET /sw.js', 'GET /', 'GET /lanes', 'GET /dispatch', 'GET /terminals', 'GET /review', 'GET /settings', 'GET /studio', 'POST /api/auth/login', 'POST /api/auth/forgot', 'POST /api/auth/reset', 'GET /reset', 'GET /connect/drive/callback', 'GET /*']

const routeKey = (route: { method: string; path: string }) => `${route.method} ${route.path}`
const filled = (path: string) => path.replaceAll(/:[a-zA-Z]+/g, 'x').replace('*', 'x')
const httpRoutes = (team: TeamApp) => team.app.routes.filter(route => route.method !== 'WS')

describe('team mode on: every entry point is gated', () => {
  test('team on: no session gives 401 on GET /api/jobs', async () => {
    const team = await teamApp()
    const response = await team.call('GET', '/api/jobs')
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'Sign in first.' })
  })

  test('every route answers 401 without credentials', async () => {
    const team = await teamApp()
    const keys = new Set(httpRoutes(team).map(routeKey))
    expect(PUBLIC_ROUTES.filter(key => !keys.has(key))).toEqual([])
    const leaks: string[] = []
    for (const route of httpRoutes(team)) {
      if (PUBLIC_ROUTES.includes(routeKey(route))) continue
      const response = await team.call(route.method, filled(route.path))
      if (response.status !== 401 || response.headers.get('x-skd-auth') !== 'signin') leaks.push(`${routeKey(route)} → ${response.status}`)
    }
    expect(leaks).toEqual([])
    const listening = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    try {
      const callback = await fetch(`http://127.0.0.1:${listening.server!.port}/connect/drive/callback`)
      expect(callback.status).toBe(400)
      expect(await callback.text()).toContain('Sign-in failed: this sign-in link is no longer valid. Close this tab and try again from Shikidan.')
    } finally {
      await listening.stop(true)
    }
  })

  test('a member reaches only the allowlisted routes', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    const leaks: string[] = []
    for (const route of httpRoutes(team)) {
      if (PUBLIC_ROUTES.includes(routeKey(route)) || allowMember(route.path, route.method, 'biz')) continue
      const response = await team.call(route.method, filled(route.path), { cookie })
      const body = await response.json().catch(() => null)
      if (response.status !== 403 || response.headers.get('x-skd-auth') !== 'role' || (body as { error?: string } | null)?.error !== 'Admins only.') leaks.push(`${routeKey(route)} → ${response.status}`)
    }
    expect(leaks).toEqual([])
  })

  test('the member allowlist is exactly this list, so widening it needs a deliberate change here', async () => {
    const team = await teamApp()
    const allowed = new Map<string, string[]>()
    for (const route of [...team.app.routes].sort((a, b) => routeKey(a).localeCompare(routeKey(b)))) {
      const who = [...(['biz', 'dev', 'po'] as const).filter(role => allowMember(route.path, route.method, role)), ...(allowMemberTurn(route.path, route.method) ? ['turn'] : [])]
      if (who.length > 0) allowed.set(routeKey(route), who)
    }
    expect([...allowed].map(([key, who]) => `${key} ${who.join(',')}`).sort()).toEqual([
    'DELETE /api/bots/:id biz,dev,po',
    'DELETE /api/groups/:id biz,dev,po',
    'DELETE /api/jobs/:id/queue/:itemId biz,dev,po',
    'DELETE /api/looks/:kind biz,dev,po',
    'DELETE /api/terminals/:id dev',
    'GET /api/apps/approvals/:id turn',
    'GET /api/auth/me biz,dev,po',
    'GET /api/bots biz,dev,po',
    'GET /api/bots/:id biz,dev,po',
    'GET /api/bots/asks biz,dev,po,turn',
    'GET /api/bots/asks/:turn biz,dev,po,turn',
    'GET /api/chat/files biz,dev,po',
    'GET /api/connectors biz,dev,po',
    'GET /api/groups biz,dev,po',
    'GET /api/groups/:id biz,dev,po',
    'GET /api/history biz,dev,po',
    'GET /api/jobs biz,dev,po',
    'GET /api/jobs/:id/activity biz,dev,po',
    'GET /api/jobs/:id/commands biz,dev,po',
    'GET /api/jobs/:id/export.md biz,dev,po',
    'GET /api/jobs/:id/images/:n biz,dev,po',
    'GET /api/jobs/:id/live biz,dev,po',
    'GET /api/jobs/:id/log biz,dev,po',
    'GET /api/jobs/:id/queue biz,dev,po',
    'GET /api/jobs/:id/stream biz,dev,po',
    'GET /api/jobs/:id/thread biz,dev,po',
    'GET /api/looks biz,dev,po',
    'GET /api/models biz,dev,po',
    'GET /api/pages biz,dev,po',
    'GET /api/pages/:id biz,dev,po',
    'GET /api/policy biz,dev,po',
    'GET /api/projects biz,dev,po',
    'GET /api/providers biz,dev,po',
    'GET /api/roster biz,dev,po',
    'GET /api/terminals dev',
    'GET /api/terminals/:id/thread dev',
    'PATCH /api/jobs/:id biz,dev,po',
    'PATCH /api/terminals/:id dev',
    'POST /api/apps/approvals/:id biz,dev,po',
    'POST /api/apps/call turn',
    'POST /api/auth/logout biz,dev,po',
    'POST /api/auth/password biz,dev,po',
    'POST /api/bots biz,dev,po',
    'POST /api/bots/ask turn',
    'POST /api/bots/test biz,dev,po',
    'POST /api/chat/drops biz,dev,po',
    'POST /api/groups biz,dev,po',
    'POST /api/groups/:id/chats biz,dev,po',
    'POST /api/jobs biz,dev,po',
    'POST /api/jobs/:id/kill biz,dev,po',
    'POST /api/jobs/:id/permission biz,dev,po',
    'POST /api/jobs/:id/reply biz,dev,po',
    'POST /api/looks biz,dev,po',
    'POST /api/looks/make biz,dev,po',
    'POST /api/terminals dev',
    'POST /api/terminals/drops dev',
    'PUT /api/bots/:id biz,dev,po',
    'PUT /api/groups/:id biz,dev,po',
    'PUT /api/roster biz,dev,po',
    'WS /ws/terminal/:id dev',
    ].sort())
  })

  test('a biz user cannot call /api/plugins', async () => {
    const team = await teamApp()
    const response = await team.call('POST', '/api/plugins/clickup-board/call', { cookie: await team.signIn('mai@kumo.co', 'long-password-2'), body: { method: 'x' } })
    expect(response.status).toBe(403)
  })

  test('a dev user opens a terminal only after the switch is on', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('ravi@kumo.co', 'long-password-3')
    const refused = await team.call('POST', '/api/terminals', { cookie, body: {} })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Terminals are off for your role.' })
    expect((await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })).status).toBe(200)
    expect((await team.call('POST', '/api/terminals', { cookie, body: {} })).status).not.toBe(403)
  })

  test('a failing plugin refuses browser requests once the cache expires, while the CLI token works', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('GET', '/api/jobs', { cookie })).status).toBe(200)
    team.fake.fail(true)
    expect((await team.call('GET', '/api/jobs', { cookie })).status).toBe(200)
    team.clock.now += 31_000
    const refused = await team.call('GET', '/api/jobs', { cookie })
    expect(refused.status).toBe(503)
    expect(await refused.json()).toEqual({ error: 'Sign-in is unavailable.' })
    expect(refused.headers.get('set-cookie')).toBeNull()
    expect((await team.call('GET', '/api/jobs', { bearer: team.bearer })).status).toBe(200)
  })

  test('a disabled plugin shuts the gate on the next request', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('GET', '/api/jobs', { cookie })).status).toBe(200)
    team.fake.disable()
    expect((await team.call('GET', '/api/jobs', { cookie })).status).toBe(503)
  })

  test('a session request with a foreign Origin is refused', async () => {
    const team = await teamApp()
    const response = await team.call('GET', '/api/jobs', { cookie: await team.signIn('aiko@kumo.co', 'long-password-1'), headers: { origin: 'http://evil.example' } })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'local access only' })
  })

  test('team mode off keeps today’s open access', async () => {
    const team = await teamApp({ on: false })
    expect((await team.call('GET', '/api/jobs')).status).toBe(200)
    expect((await team.call('GET', '/api/secrets')).status).toBe(200)
  })

  test('an open stream ends when its person is closed', async () => {
    const team = await teamApp()
    const response = await team.call('GET', '/api/attention/stream', { cookie: await team.signIn('aiko@kumo.co', 'long-password-1') })
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    await reader.read()
    closeUser('u-1')
    const ended = await Promise.race([(async () => { while (!(await reader.read()).done) {} return true })(), Bun.sleep(2000).then(() => false)])
    expect(ended).toBe(true)
  })
})

describe('the terminal socket in team mode', () => {
  type Socket = { opened: Promise<void>; closed: Promise<number> }

  function openSocket(port: number, id: string, cookie: string, authorization?: string): Socket {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal/${id}`, { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie, ...(authorization === undefined ? {} : { authorization }) } } as unknown as string[])
    let resolveClosed: (code: number) => void = () => {}
    const closed = new Promise<number>(resolve => { resolveClosed = resolve })
    const opened = new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('socket errored before open')))
    })
    socket.addEventListener('close', event => resolveClosed(event.code))
    return { opened, closed }
  }

  async function withTerminal(team: TeamApp, owner: { cookie: string }, work: (port: number, id: string) => Promise<void>): Promise<void> {
    const listening = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    const port = listening.server!.port!
    const created = await (await team.call('POST', '/api/terminals', { ...owner, body: { engine: 'claude', cwd: team.home } })).json() as { terminal?: { id: string }; id?: string }
    const id = created.terminal?.id ?? created.id!
    try {
      await work(port, id)
    } finally {
      await team.call('DELETE', `/api/terminals/${id}`, { bearer: team.bearer })
      void listening.stop(true)
    }
  }

  test('the terminal socket refuses biz and lets an allowed dev in', async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
    const ravi = await team.signIn('ravi@kumo.co', 'long-password-3')
    await withTerminal(team, { cookie: ravi }, async (port, id) => {
      await expect(openSocket(port, id, await team.signIn('mai@kumo.co', 'long-password-2')).opened).rejects.toBeDefined()
      await expect(openSocket(port, id, '').opened).rejects.toBeDefined()
      await openSocket(port, id, ravi).opened
    })
  })

  test("a turn token never attaches to a terminal, even in an admin's chat", async () => {
    const team = await teamApp()
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await (await team.call('POST', '/api/jobs', { cookie: aiko, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })).json() as { id: string }
    try {
      await withTerminal(team, { cookie: aiko }, async (port, id) => {
        expect((await team.call('GET', '/api/auth/me', { bearer: turnToken(chat.id, team.bearer) })).status).toBe(200)
        await expect(openSocket(port, id, '', `Bearer ${turnToken(chat.id, team.bearer)}`).opened).rejects.toBeDefined()
        await openSocket(port, id, aiko).opened
      })
    } finally {
      await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
    }
  })

  test("signing out closes that browser's socket and streams, not the person's other browsers", async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
    const here = await team.signIn('ravi@kumo.co', 'long-password-3')
    const there = await team.signIn('ravi@kumo.co', 'long-password-3')
    await withTerminal(team, { cookie: here }, async (port, id) => {
      const leaving = openSocket(port, id, here)
      const staying = openSocket(port, id, there)
      await Promise.all([leaving.opened, staying.opened])
      const chat = await (await team.call('POST', '/api/jobs', { cookie: here, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold' } })).json() as { id: string }
      try {
        const leavingStream = await team.call('GET', `/api/jobs/${chat.id}/stream`, { cookie: here })
        const stayingStream = await team.call('GET', `/api/jobs/${chat.id}/stream`, { cookie: there })
        expect([leavingStream.status, stayingStream.status]).toEqual([200, 200])
        const ends = (stream: Response) => (async () => { const reader = stream.body!.getReader(); while (!(await reader.read()).done) {} return 'ended' })()
        const leavingEnd = ends(leavingStream)
        const stayingEnd = ends(stayingStream)
        expect((await team.call('POST', '/api/auth/logout', { cookie: here })).status).toBe(200)
        expect(await leaving.closed).toBe(CLOSE_SIGNED_OUT)
        expect(await Promise.race([leavingEnd, Bun.sleep(2000).then(() => 'open')])).toBe('ended')
        expect(await Promise.race([stayingEnd, staying.closed.then(() => 'closed'), Bun.sleep(300).then(() => 'open')])).toBe('open')
      } finally {
        await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })
      }
    })
  })

  test("a dev's socket closes with 4401 when they are closed", async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
    const ravi = await team.signIn('ravi@kumo.co', 'long-password-3')
    await withTerminal(team, { cookie: ravi }, async (port, id) => {
      const socket = openSocket(port, id, ravi)
      await socket.opened
      closeUser('u-3')
      expect(await socket.closed).toBe(CLOSE_SIGNED_OUT)
    })
  })
})

describe('sandboxed mockup files in team mode', () => {
  test('a mockup file by id prefix needs a session in team mode', async () => {
    await teamApp()
    const folder = await mkdtemp(join(tmpdir(), 'skd-team-mockup-'))
    try {
      await mkdir(join(folder, 'visualizer'))
      await writeFile(join(folder, 'visualizer', 'index.html'), '<p>mock</p>')
      const store = createQueueStore(join(folder, 'queue.json'))
      const item = await store.add({ source: 'clickup-board', externalId: '1', title: 'Task 1', url: 'u', repo: '/repo', flowId: null }, 'end')
      await store.update(item.id, { worktree: folder })
      const app = new Elysia().use(queueRoutes(store, {} as Parameters<typeof queueRoutes>[1]))
      const get = (path: string) => app.handle(new Request(`http://127.0.0.1:7777${path}`))
      expect((await get(`/queue/${item.id.slice(0, 8)}/files/index.html`)).status).toBe(401)
      expect((await get(`/queue/${item.id}/files/index.html`)).status).toBe(200)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})


test('only admins receive usage from a chat thread', async () => {
  const lines = [
    { type: 'skd_context', skd: true, percentage: 51 },
    { type: 'result', subtype: 'success', result: 'Done', total_cost_usd: 21.62 },
  ].map(line => JSON.stringify(line)).join('\n')
  const team = await teamApp({ spawnAs: () => ({ cmd: 'echo', args: [lines], env: {} }) })
  const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
  const created = await team.call('POST', '/api/jobs', { cookie, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })
  expect(created.status).toBe(200)
  const { id } = await created.json() as { id: string }
  const thread = `/api/jobs/${id}/thread`
  let admin = await (await team.call('GET', thread, { bearer: team.bearer })).json()
  for (let tries = 0; tries < 50 && admin.running; tries++) {
    await Bun.sleep(20)
    admin = await (await team.call('GET', thread, { bearer: team.bearer })).json()
  }
  expect(admin.usage).toEqual({ contextPercent: 51, costUsd: 21.62 })
  const member = await team.call('GET', thread, { cookie })
  expect(member.status).toBe(200)
  expect(await member.json()).not.toHaveProperty('usage')
})
