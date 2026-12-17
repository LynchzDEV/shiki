import { afterEach, describe, expect, test } from 'bun:test'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { createAttentionStore } from '../server/attention'
import { createBotStore } from '../server/bots'
import { allowMember, allowMemberTurn, gate, memberPluginRoute } from '../server/gate'
import { LOGS_DIR, TEAM_MODE_CHANGED, type JobRecord } from '../server/jobs'
import { closeUser, liveSignal } from '../server/live-connections'
import { createQueueStore } from '../server/queue-store'
import { readApiToken, writeConfig } from '../server/secrets'
import { queueRoutes } from '../server/routes/queue'
import { CLOSE_SIGNED_OUT } from '../server/routes/terminals'
import { NO_CHAT_HOME } from '../server/tool-policy'
import { turnToken } from '../server/turn-tokens'
import { holdReads } from './support/fifo-hold'
import { initScratchGitRepo } from './support/scratch-git-repo'
import { closeTeamApps, cookieOf, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

const PUBLIC_ROUTES = ['GET /api/health', 'GET /js/:file', 'GET /sw.js', 'GET /', 'GET /lanes', 'GET /dispatch', 'GET /terminals', 'GET /review', 'GET /settings', 'GET /studio', 'POST /api/auth/login', 'POST /api/auth/forgot', 'POST /api/auth/reset', 'GET /reset', 'GET /sign-in', 'GET /connect/drive/callback', 'GET /connect/slack/callback', 'GET /*']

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
      const who = [...(['biz', 'dev', 'po'] as const).filter(role => allowMember(route.path, route.method, role)), ...(allowMemberTurn(route.path, route.method) ? ['turn'] : []), ...(memberPluginRoute(route.path, route.method) ? ['members-plugin'] : [])]
      if (who.length > 0) allowed.set(routeKey(route), who)
    }
    expect([...allowed].map(([key, who]) => `${key} ${who.join(',')}`).sort()).toEqual([
    'DELETE /api/bots/:id biz,dev,po',
    'DELETE /api/connectors/mine/:id biz,dev,po',
    'DELETE /api/groups/:id biz,dev,po',
    'DELETE /api/jobs/:id/queue/:itemId biz,dev,po',
    'DELETE /api/looks/:kind biz,dev,po',
    'DELETE /api/tasks/:id biz,dev,po',
    'DELETE /api/terminals/:id dev',
    'GET /api/apps/approvals/:id turn',
    'GET /api/auth/me biz,dev,po',
    'GET /api/bots biz,dev,po',
    'GET /api/bots/:id biz,dev,po',
    'GET /api/bots/:id/ais biz,dev,po',
    'GET /api/bots/asks biz,dev,po,turn',
    'GET /api/bots/asks/:turn biz,dev,po,turn',
    'GET /api/chat/files biz,dev,po',
    'GET /api/connectors biz,dev,po',
    'GET /api/connectors/mine biz,dev,po',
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
    'GET /api/jobs/:id/tasks biz,dev,po',
    'GET /api/jobs/:id/thread biz,dev,po',
    'GET /api/looks biz,dev,po',
    'GET /api/models biz,dev,po',
    'GET /api/pages biz,dev,po',
    'GET /api/pages/:id biz,dev,po',
    'GET /api/plugins biz,dev,po',
    'GET /api/plugins/:id/icon members-plugin',
    'GET /api/policy biz,dev,po',
    'GET /api/projects biz,dev,po',
    'GET /api/providers biz,dev,po',
    'GET /api/roster biz,dev,po',
    'GET /api/tasks biz,dev,po',
    'GET /api/terminals dev',
    'GET /api/terminals/sessions dev',
    'GET /api/terminals/:id/thread dev',
    'GET /connect/drive/finish biz,dev,po',
    'GET /connect/slack/finish biz,dev,po',
    'GET /plugin-module/:id/screen.js members-plugin',
    'PATCH /api/jobs/:id biz,dev,po',
    'PATCH /api/tasks/:id biz,dev,po',
    'PATCH /api/terminals/:id dev',
    'POST /api/apps/approvals/:id biz,dev,po',
    'POST /api/apps/call turn',
    'POST /api/auth/logout biz,dev,po',
    'POST /api/auth/password biz,dev,po',
    'POST /api/bots biz,dev,po',
    'POST /api/bots/ask turn',
    'POST /api/bots/tasks turn',
    'POST /api/bots/test biz,dev,po',
    'POST /api/chat/drops biz,dev,po',
    'POST /api/connectors/mine/clickup biz,dev,po',
    'POST /api/connectors/mine/drive/start biz,dev,po',
    'POST /api/connectors/mine/github biz,dev,po',
    'POST /api/connectors/mine/slack/start biz,dev,po',
    'POST /api/groups biz,dev,po',
    'POST /api/groups/:id/chats biz,dev,po',
    'POST /api/jobs biz,dev,po',
    'POST /api/jobs/:id/kill biz,dev,po',
    'POST /api/jobs/:id/permission biz,dev,po',
    'POST /api/jobs/:id/read biz,dev,po',
    'POST /api/jobs/:id/reply biz,dev,po',
    'POST /api/jobs/:id/tasks biz,dev,po',
    'POST /api/looks biz,dev,po',
    'POST /api/looks/make biz,dev,po',
    'POST /api/plugins/:id/call members-plugin',
    'POST /api/tasks/:id/run biz,dev,po',
    'POST /api/terminals dev',
    'POST /api/terminals/drops dev',
    'PUT /api/bots/:id biz,dev,po',
    'PUT /api/groups/:id biz,dev,po',
    'PUT /api/roster biz,dev,po',
    'WS /ws/plugin/:id/:name members-plugin',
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

  test('a request let in just before team mode turned on gets a stream that is already closed', async () => {
    const team = await teamApp({ on: false })
    const request = new Request('http://127.0.0.1/api/attention/stream')
    expect(await gate({ request, set: { headers: {} }, route: '/api/attention/stream' })).toBeUndefined()
    expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
    expect(liveSignal(request).aborted).toBe(true)
  })

  test('a job log read let in before team mode turned on answers hidden once it is on', async () => {
    const team = await teamApp({ on: false })
    const chat = await (await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    for (let tries = 0; tries < 200 && team.team.getJob(chat.id)?.status === 'running'; tries++) await Bun.sleep(25)
    const log = await holdReads(join(team.dir, LOGS_DIR, `${chat.id}.log`))
    const reading = team.call('GET', `/api/jobs/${chat.id}/log`)
    await log.parked()
    expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
    await log.release(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'ZEBRA-HELD-LOG' }] } })}\n`)
    const response = await reading
    expect({ status: response.status, body: await response.text() }).toEqual({ status: 404, body: JSON.stringify({ error: 'job not found' }) })
  })

  const turnOn = async (team: TeamApp) => expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
  const finishedChat = async (team: TeamApp): Promise<JobRecord> => {
    const chat = await (await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
    for (let tries = 0; tries < 200 && team.team.getJob(chat.id)?.status === 'running'; tries++) await Bun.sleep(25)
    return chat
  }

  test('a history read let in before team mode turned on lists nothing once it is on', async () => {
    const team = await teamApp({ on: false })
    const chat = await finishedChat(team)
    const log = await holdReads(join(team.dir, LOGS_DIR, `${chat.id}.log`))
    const reading = team.call('GET', '/api/history')
    await log.parked()
    await turnOn(team)
    await log.release(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'ZEBRA-HELD-HISTORY' }] } })}\n`)
    const response = await reading
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 200, body: { items: [] } })
  })

  test('a group list let in before team mode turned on counts no chats once it is on', async () => {
    const team = await teamApp({ on: false })
    for (const id of ['one', 'two']) {
      await createBotStore().save({
        id, name: id, description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
        allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [],
        limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
      })
    }
    const group = (await (await team.call('POST', '/api/groups', { body: { bots: ['one', 'two'], name: 'Pair' } })).json() as { id: string }).id
    expect((await team.call('POST', `/api/groups/${group}/chats`, { body: { message: 'hello' } })).status).toBe(201)
    for (let tries = 0; tries < 200 && team.team.listJobs().some(job => job.status === 'running'); tries++) await Bun.sleep(25)
    expect(((await (await team.call('GET', '/api/groups')).json()) as { groups: Array<{ chats: number }> }).groups.map(shown => shown.chats)).toEqual([1])
    const removed = await holdReads(join(team.dir, 'bots-removed.json'))
    const reading = team.call('GET', '/api/groups')
    await removed.parked()
    await turnOn(team)
    await removed.release('{}')
    const response = await reading
    expect(((await response.json()) as { groups: Array<{ chats: number }> }).groups.map(shown => shown.chats)).toEqual([0])
  })

  test('a chat file list let in before team mode turned on answers hidden once it is on', async () => {
    const team = await teamApp({ on: false })
    await writeFile(join(team.home, 'OKAPI-PLAN.md'), 'plan')
    const chat = await finishedChat(team)
    const configFile = join(team.dir, 'config.json')
    const saved = await Bun.file(configFile).text()
    const config = await holdReads(configFile)
    const reading = team.call('GET', `/api/chat/files?root=${chat.id}&q=`)
    await config.parked()
    await turnOn(team)
    await config.release(saved)
    await writeFile(configFile, saved)
    const response = await reading
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 404, body: { error: 'job not found' } })
  })

  test('a chat asked for while team mode turned on is refused and never made', async () => {
    const team = await teamApp({ on: false })
    await createBotStore().save({
      id: 'okapi', name: 'Okapi', description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
      allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [],
      limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
    })
    const botFile = join(team.dir, 'bots', 'okapi.json')
    const saved = await Bun.file(botFile).text()
    const bot = await holdReads(botFile)
    const making = team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', bot: 'okapi', prompt: 'OKAPI-HELD-CHAT' } })
    await bot.parked()
    await turnOn(team)
    await bot.release(saved)
    await writeFile(botFile, saved)
    const response = await making
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 409, body: { error: TEAM_MODE_CHANGED } })
    expect(team.team.listJobs().some(job => job.prompt.includes('OKAPI-HELD-CHAT'))).toBe(false)
  })

  test('a reply sent while team mode turned on is sent, and the answer hides it', async () => {
    const team = await teamApp({ on: false })
    await createBotStore().save({
      id: 'okapi', name: 'Okapi', description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
      allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin'], canAsk: [],
      limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
    })
    const chat = await (await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', bot: 'okapi', prompt: 'hi' } })).json() as JobRecord
    for (let tries = 0; tries < 200 && team.team.listJobs().some(job => job.threadRoot === chat.id && job.status === 'running'); tries++) await Bun.sleep(25)
    const botFile = join(team.dir, 'bots', 'okapi.json')
    const saved = await Bun.file(botFile).text()
    const bot = await holdReads(botFile)
    const replying = team.call('POST', `/api/jobs/${chat.id}/reply`, { body: { message: 'OKAPI-HELD-REPLY' } })
    await bot.parked()
    await turnOn(team)
    await bot.release(saved)
    await writeFile(botFile, saved)
    const response = await replying
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 404, body: { error: 'job not found' } })
    expect(team.team.listJobs().some(job => job.threadRoot === chat.id && job.prompt.includes('OKAPI-HELD-REPLY'))).toBe(true)
  })

  test('a run retried while team mode turned on is retried, and the answer hides it', async () => {
    const team = await teamApp({ on: false })
    await writeConfig({ flowApproval: false })
    const repo = join(team.home, 'repo')
    await initScratchGitRepo(repo)
    const run = await (await team.call('POST', '/api/studio/runs', { body: { cwd: repo, request: 'look', label: 'Okapi held run' } })).json() as { id: string }
    const runOf = async (cookie?: string) => (await team.call('GET', `/api/studio/runs/${run.id}`, cookie === undefined ? {} : { cookie })).json() as Promise<{ status: string; attempts: unknown[] }>
    for (let tries = 0; tries < 200 && (await runOf()).status !== 'blocked'; tries++) await Bun.sleep(25)
    const before = (await runOf()).attempts.length
    const configFile = join(team.dir, 'config.json')
    const saved = await Bun.file(configFile).text()
    const config = await holdReads(configFile)
    const retrying = team.call('POST', `/api/studio/runs/${run.id}/retry`)
    await config.parked()
    await turnOn(team)
    await config.release(saved)
    await writeFile(configFile, saved)
    const response = await retrying
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 404, body: { error: 'Run not found' } })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    for (let tries = 0; tries < 200 && (await runOf(aiko)).attempts.length === before; tries++) await Bun.sleep(25)
    expect((await runOf(aiko)).attempts.length).toBeGreaterThan(before)
  })

  test('turning team mode on closes every stream opened while it was off, and none of them carries what comes after', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'skd-open-streams-'))
    const attention = createAttentionStore(join(scratch, 'attention.json'))
    const team = await teamApp({ on: false, attention })
    const repo = join(team.home, 'repo')
    await mkdir(repo)
    await initScratchGitRepo(repo)
    const chat = await (await team.call('POST', '/api/jobs', { body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold' } })).json() as JobRecord
    try {
      const streams = await Promise.all(['/api/attention/stream', `/api/studio/events?chat=${chat.id}`, `/api/jobs/${chat.id}/stream`].map(path => team.call('GET', path)))
      expect(streams.map(stream => stream.status)).toEqual([200, 200, 200])
      const decoder = new TextDecoder()
      const untilClosed = async (stream: Response): Promise<string> => {
        const reader = stream.body!.getReader()
        let text = ''
        const deadline = Date.now() + 2000
        for (;;) {
          const next = await Promise.race([reader.read(), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)])
          if (next === null) return `${text}[still open]`
          if (next.done) return text
          text += decoder.decode(next.value)
        }
      }
      const turnedOn = await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })
      expect(turnedOn.status).toBe(200)
      const aiko = cookieOf(turnedOn)
      await attention.raise({ key: 'needs:zebra', kind: 'needs', title: 'ZEBRA-ATTENTION', detail: 'ZEBRA-ATTENTION', command: null, chatId: chat.id, jobId: null, requestId: null })
      expect((await team.call('POST', '/api/jobs', { cookie: aiko, body: { engine: 'claude', cwd: repo, prompt: 'p', label: 'ZEBRA-RUN', chat: chat.id } })).status).toBe(200)
      await appendFile(join(team.dir, LOGS_DIR, `${chat.id}.log`), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'ZEBRA-LOG' }] } })}\n`)
      const seen = await Promise.all(streams.map(untilClosed))
      expect(seen.map(text => text.includes('ZEBRA') || text.endsWith('[still open]'))).toEqual([false, false, false])
    } finally {
      for (const job of team.team.listJobs()) if (job.status === 'running') await team.call('POST', `/api/jobs/${job.id}/kill`, { bearer: team.bearer })
      await rm(scratch, { recursive: true, force: true })
    }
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

  test('turning team mode on closes a terminal socket opened while it was off', async () => {
    const team = await teamApp({ on: false })
    await withTerminal(team, { cookie: '' }, async (port, id) => {
      const socket = openSocket(port, id, '')
      await socket.opened
      expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
      expect(await Promise.race([socket.closed, Bun.sleep(2000).then(() => 'still open')])).toBe(CLOSE_SIGNED_OUT)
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


test('only admins receive usage from a chat thread, and only from their own', async () => {
  const lines = [
    { type: 'skd_context', skd: true, percentage: 51 },
    { type: 'result', subtype: 'success', result: 'Done', total_cost_usd: 21.62 },
  ].map(line => JSON.stringify(line)).join('\n')
  const team = await teamApp({ spawnAs: () => ({ cmd: 'echo', args: [lines], env: {} }) })
  const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
  const start = async (init: { cookie?: string; bearer?: string }) => {
    const created = await team.call('POST', '/api/jobs', { ...init, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })
    expect(created.status).toBe(200)
    return `/api/jobs/${(await created.json() as { id: string }).id}/thread`
  }
  const own = await start({ bearer: team.bearer })
  const thread = await start({ cookie })
  let admin = await (await team.call('GET', own, { bearer: team.bearer })).json()
  for (let tries = 0; tries < 50 && admin.running; tries++) {
    await Bun.sleep(20)
    admin = await (await team.call('GET', own, { bearer: team.bearer })).json()
  }
  expect(admin.usage).toEqual({ contextPercent: 51, costUsd: 21.62 })
  expect((await team.call('GET', thread, { bearer: team.bearer })).status).toBe(404)
  const member = await team.call('GET', thread, { cookie })
  expect(member.status).toBe(200)
  expect(await member.json()).not.toHaveProperty('usage')
})

describe('Chat home in team mode comes only from the configured folder', () => {
  type Setup = { team: TeamApp; folder: string; aiko: { cookie: string }; mai: { cookie: string }; askingChat: string; group: string; terminal: string }

  async function setup(options: { on?: boolean } = {}): Promise<Setup> {
    const team = await teamApp(options)
    const aiko = { cookie: options.on === false ? '' : await team.signIn('aiko@kumo.co', 'long-password-1') }
    const mai = { cookie: options.on === false ? '' : await team.signIn('mai@kumo.co', 'long-password-2') }
    for (const [id, name] of [['m', 'Market research'], ['b', 'Biz grill bot']] as const) {
      await createBotStore().save({
        id, name, description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
        allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['biz', 'po', 'dev'], canAsk: [],
        limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
      })
    }
    const folder = join(team.home, 'OKAPI-PRIVATE-TERMINAL')
    await mkdir(folder)
    const opened = await team.call('POST', '/api/terminals', { ...aiko, body: { engine: 'claude', cwd: folder } })
    expect(opened.status).toBe(200)
    const created = await opened.json() as { terminal?: { id: string }; id?: string }
    const asking = await team.call('POST', '/api/jobs', { ...aiko, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold' } })
    expect(asking.status).toBe(200)
    const made = await team.call('POST', '/api/groups', { ...mai, body: { bots: ['m', 'b'], people: [], name: 'Launch review' } })
    expect(made.status).toBe(201)
    await writeConfig({ chatHome: null })
    return { team, folder, aiko, mai, askingChat: (await asking.json() as JobRecord).id, group: (await made.json() as { id: string }).id, terminal: created.terminal?.id ?? created.id! }
  }

  async function cleanup(t: Setup): Promise<void> {
    for (const job of t.team.team.listJobs()) if (job.status === 'running') await t.team.call('POST', `/api/jobs/${job.id}/kill`, { bearer: t.team.bearer })
    await t.team.call('DELETE', `/api/terminals/${t.terminal}`, { bearer: t.team.bearer })
  }

  const memberChat = (t: Setup) => t.team.call('POST', '/api/jobs', { ...t.mai, body: { purpose: 'chat', engine: 'claude', prompt: 'hello' } })
  const botAsk = async (t: Setup) => t.team.call('POST', '/api/bots/ask', { bearer: turnToken(t.askingChat, await readApiToken()), body: { bot: 'm', question: 'what changed?' } })
  const groupTurn = (t: Setup) => t.team.call('POST', `/api/groups/${t.group}/chats`, { ...t.mai, body: { message: '@Market research hello' } })
  const jobCount = (t: Setup) => t.team.team.listJobs().length

  test("no configured Chat home: nobody is shown one, not even the person whose private terminal sits under it", async () => {
    const t = await setup()
    try {
      for (const [who, answer] of [[t.aiko, [200, { ok: false, reason: 'none' }]], [t.mai, [403, { error: 'Admins only.' }]]] as const) {
        const response = await t.team.call('GET', '/api/chat/home', who)
        const text = await response.text()
        expect([response.status, JSON.parse(text)]).toEqual(answer)
        expect(text).not.toContain('OKAPI')
      }
      const repos = await (await t.team.call('GET', '/api/projects/repos', t.aiko)).text()
      expect(JSON.parse(repos)).toEqual({ home: null, repos: [], truncated: false })
      expect(await (await t.team.call('GET', '/api/chat/files?root=', t.aiko)).text()).not.toContain('OKAPI')
    } finally {
      await cleanup(t)
    }
  })

  test('no configured Chat home: a Shiki chat, a bot ask and a group turn are refused and start nothing', async () => {
    const t = await setup()
    try {
      const before = jobCount(t)
      const chat = await memberChat(t)
      expect([chat.status, await chat.json()]).toEqual([400, { error: NO_CHAT_HOME }])
      const ask = await botAsk(t)
      expect([ask.status, await ask.json()]).toEqual([409, { error: NO_CHAT_HOME }])
      const turn = await groupTurn(t)
      expect([turn.status, await turn.json()]).toEqual([409, { error: NO_CHAT_HOME }])
      expect(jobCount(t)).toBe(before)
    } finally {
      await cleanup(t)
    }
  })

  test('no configured Chat home: changing a chat’s project asks for Chat home first', async () => {
    const t = await setup()
    try {
      const changed = await t.team.call('PATCH', `/api/jobs/${t.askingChat}`, { ...t.aiko, body: { project: t.folder } })
      expect([changed.status, await changed.json()]).toEqual([400, { error: NO_CHAT_HOME }])
      expect(t.team.team.getJob(t.askingChat)?.project ?? null).toBeNull()
    } finally {
      await cleanup(t)
    }
  })

  test('with Chat home configured, the same starts run in it', async () => {
    const t = await setup()
    try {
      await writeConfig({ chatHome: t.team.home })
      expect(await (await t.team.call('GET', '/api/chat/home', t.aiko)).json()).toEqual({ ok: true, path: t.team.home, source: 'config' })
      const chat = await memberChat(t)
      expect(chat.status).toBe(200)
      expect((await chat.json() as JobRecord).cwd).toBe(t.team.home)
      const ask = await botAsk(t)
      expect(ask.status).toBe(200)
      expect(t.team.team.getJob((await ask.json() as { thread: string }).thread)?.cwd).toBe(t.team.home)
      const turn = await groupTurn(t)
      expect(turn.status).toBe(201)
      expect(t.team.team.getJob((await turn.json() as { chat: string }).chat)?.cwd).toBe(t.team.home)
    } finally {
      await cleanup(t)
    }
  })

  test('team mode off with no configured Chat home still works it out from every known folder', async () => {
    const t = await setup({ on: false })
    try {
      await t.team.call('POST', `/api/jobs/${t.askingChat}/kill`, { bearer: t.team.bearer })
      for (const job of t.team.team.listJobs()) Object.assign(job, { cwd: t.folder })
      expect(await (await t.team.call('GET', '/api/chat/home')).json()).toEqual({ ok: true, path: t.folder, source: 'derived' })
      const chat = await t.team.call('POST', '/api/jobs', { body: { purpose: 'chat', bot: 'shikidan', engine: 'claude', prompt: 'hello' } })
      expect(chat.status).toBe(200)
      expect((await chat.json() as JobRecord).cwd).toBe(t.folder)
    } finally {
      await cleanup(t)
    }
  })
})
