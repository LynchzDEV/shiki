import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { JobRecord } from '../server/jobs'
import { pluginFolder, saveInstalled, type InstalledPlugin } from '../server/plugins/store'
import { turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

const PROBE = 'sock-probe'

type Box = { opened: Array<{ name: string; args: number; peerKeys: string[]; who: unknown; ctxWho: unknown; ctxData: string }>; closed: number; reason: string; slowMs: number }

const box = (): Box => (globalThis as unknown as { __skdSocketProbe: Box }).__skdSocketProbe

const PROBE_SERVER = `
const box = () => globalThis.__skdSocketProbe
function record(name, args) {
  const [peer, who, ctx] = args
  box().opened.push({ name, args: args.length, peerKeys: Object.keys(peer).sort(), who, ctxWho: ctx.who, ctxData: ctx.data })
}
function echo(peer) {
  return {
    message(data) {
      if (data === 'throw') throw new Error('message boom')
      if (typeof data === 'string' && data.startsWith('close ')) return peer.close(Number(data.slice(6)), 'bye')
      peer.send(data)
    },
    close() { box().closed += 1 },
  }
}
export default {
  methods: { ping: () => 'pong' },
  sockets: {
    echo(...args) { record('echo', args); return echo(args[0]) },
    async slow(...args) { record('slow', args); await new Promise(resolve => setTimeout(resolve, box().slowMs)); return echo(args[0]) },
    refuse(...args) { record('refuse', args); args[0].close(4403, box().reason); return { message() {}, close() { box().closed += 1 } } },
    throws(...args) { record('throws', args); throw new Error('open boom') },
  },
}
`

async function installSocketProbe(id = PROBE, change: Partial<InstalledPlugin> = {}): Promise<void> {
  await mkdir(join(pluginFolder(id), 'src'), { recursive: true })
  await writeFile(join(pluginFolder(id), 'src', 'server.ts'), PROBE_SERVER)
  const now = new Date().toISOString()
  await saveInstalled({ id, name: 'Socket probe', version: '1.0.0', description: 'Echoes.', runtime: 'trusted', source: { repo: 'file:///probe', ref: 'v1.0.0' }, commit: 'probe', permissions: {}, settingsFields: [], server: 'src/server.ts', screen: 'src/screen.ts', sockets: ['echo', 'slow', 'refuse', 'throws', 'missing'], enabled: true, installedAt: now, updatedAt: now, ...change })
}

type Socket = { socket: WebSocket; opened: Promise<void>; closed: Promise<{ code: number; reason: string }>; received: unknown[]; next(): Promise<unknown> }

function openSocket(port: number, path: string, headers: Record<string, string> = {}): Socket {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, ...headers } } as unknown as string[])
  socket.binaryType = 'arraybuffer'
  const received: unknown[] = []
  const waiting: Array<(value: unknown) => void> = []
  socket.addEventListener('message', event => {
    const resolve = waiting.shift()
    if (resolve === undefined) received.push(event.data)
    else resolve(event.data)
  })
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve())
    socket.addEventListener('error', () => reject(new Error('socket errored before open')))
  })
  const closed = new Promise<{ code: number; reason: string }>(resolve => socket.addEventListener('close', event => resolve({ code: event.code, reason: event.reason })))
  const next = (): Promise<unknown> => received.length > 0 ? Promise.resolve(received.shift()) : new Promise(resolve => waiting.push(resolve))
  return { socket, opened, closed, received, next }
}

async function listening(team: TeamApp, work: (port: number) => Promise<void>): Promise<void> {
  const server = team.app.listen({ hostname: '127.0.0.1', port: 0 })
  try {
    await work(server.server!.port!)
  } finally {
    void server.stop(true)
  }
}

const upgrade = (team: TeamApp, path: string, headers: Record<string, string> = {}): Promise<Response> => team.app.handle(new Request(`http://127.0.0.1:7777${path}`, {
  headers: { host: '127.0.0.1:7777', origin: 'http://127.0.0.1:7777', upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
}))

beforeEach(() => {
  Object.assign(globalThis, { __skdSocketProbe: { opened: [], closed: 0, reason: 'No desktop for you', slowMs: 50 } satisfies Box })
})

afterEach(closeTeamApps)

describe('a plugin screen socket', () => {
  test('echoes text and binary through the plugin socket', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    await listening(team, async port => {
      const live = openSocket(port, `/ws/plugin/${PROBE}/echo`)
      await live.opened
      live.socket.send('hello')
      expect(await live.next()).toBe('hello')
      live.socket.send(new Uint8Array([0, 1, 2, 255, 123, 34]))
      expect([...new Uint8Array(await live.next() as ArrayBuffer)]).toEqual([0, 1, 2, 255, 123, 34])
      live.socket.close()
      await live.closed
      await Bun.sleep(20)
      expect(box().closed).toBe(1)
    })
  })

  test('the handler gets only peer, who and ctx, and a query changes nothing', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    await listening(team, async port => {
      const live = openSocket(port, `/ws/plugin/${PROBE}/echo?userId=u-9&role=biz&via=bot`)
      await live.opened
      live.socket.send('ping')
      await live.next()
      const [opened] = box().opened
      const who = { userId: null, role: 'admin', team: false, via: 'screen' }
      expect(opened).toMatchObject({ name: 'echo', args: 3, peerKeys: ['close', 'send'], who, ctxWho: who })
      expect(opened!.ctxData).toEndWith(join('plugin-data', PROBE, 'files'))
      live.socket.close()
    })
  })

  test('passes who for a signed-in admin', async () => {
    const team = await teamApp()
    await installSocketProbe()
    const cookie = await team.signIn('kenji@kumo.co', 'long-password-4')
    await listening(team, async port => {
      const live = openSocket(port, `/ws/plugin/${PROBE}/echo`, { cookie })
      await live.opened
      live.socket.send('ping')
      await live.next()
      expect(box().opened[0]!.who).toEqual({ userId: 'u-4', role: 'admin', team: true, via: 'screen' })
      live.socket.close()
    })
  })

  test('messages sent before a slow handler is ready arrive in order', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    await listening(team, async port => {
      const live = openSocket(port, `/ws/plugin/${PROBE}/slow`)
      await live.opened
      for (const text of ['one', 'two', 'three']) live.socket.send(text)
      expect([await live.next(), await live.next(), await live.next()]).toEqual(['one', 'two', 'three'])
      live.socket.close()
    })
  })

  test('closing before a slow handler is ready still closes its session once', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    await listening(team, async port => {
      const live = openSocket(port, `/ws/plugin/${PROBE}/slow`)
      await live.opened
      live.socket.close()
      await live.closed
      await Bun.sleep(box().slowMs + 40)
      expect(box().closed).toBe(1)
    })
  })
})

describe('refusals before the plugin sees the socket', () => {
  test('refuses a turn token, team off and on', async () => {
    for (const on of [false, true]) {
      const team = await teamApp({ on })
      await installSocketProbe()
      const cookie = on ? await team.signIn('aiko@kumo.co', 'long-password-1') : undefined
      const chat = await (await team.call('POST', '/api/jobs', { ...(cookie === undefined ? {} : { cookie }), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold' } })).json() as JobRecord
      const refused = await upgrade(team, `/ws/plugin/${PROBE}/echo`, { authorization: `Bearer ${turnToken(chat.id, team.bearer)}` })
      expect(refused.status).toBe(403)
      await closeTeamApps()
    }
    expect(box().opened).toEqual([])
  })

  test('refuses another origin', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    expect((await upgrade(team, `/ws/plugin/${PROBE}/echo`, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await upgrade(team, `/ws/plugin/${PROBE}/echo`, { origin: 'http://127.0.0.1:5173' })).status).toBe(403)
    expect(box().opened).toEqual([])
  })

  test('refuses a signed-out request', async () => {
    const team = await teamApp()
    await installSocketProbe()
    expect((await upgrade(team, `/ws/plugin/${PROBE}/echo`)).status).toBe(401)
    expect(box().opened).toEqual([])
  })

  test('a member is refused a plugin that is not open to members', async () => {
    const team = await teamApp()
    await installSocketProbe()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await upgrade(team, `/ws/plugin/${PROBE}/echo`, { cookie })).status).toBe(403)
    expect(box().opened).toEqual([])
  })
})

describe('close codes', () => {
  test('closes with 1011 when the handler throws, and the server keeps answering', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    await listening(team, async port => {
      const live = openSocket(port, `/ws/plugin/${PROBE}/throws`)
      await live.opened
      expect((await live.closed).code).toBe(1011)
      const again = openSocket(port, `/ws/plugin/${PROBE}/echo`)
      await again.opened
      again.socket.send('still here')
      expect(await again.next()).toBe('still here')
      again.socket.close()
    })
  })

  test('closes with 1011 when a message throws', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    await listening(team, async port => {
      const live = openSocket(port, `/ws/plugin/${PROBE}/echo`)
      await live.opened
      live.socket.send('throw')
      expect((await live.closed).code).toBe(1011)
    })
  })

  test('codes the handler closes with reach the browser unchanged', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    await listening(team, async port => {
      for (const code of [1000, 1011, 4404, 4403]) {
        const live = openSocket(port, `/ws/plugin/${PROBE}/echo`)
        await live.opened
        live.socket.send(`close ${code}`)
        expect(await live.closed).toEqual({ code, reason: 'bye' })
      }
      const refused = openSocket(port, `/ws/plugin/${PROBE}/refuse`)
      expect(await refused.closed).toEqual({ code: 4403, reason: 'No desktop for you' })
    })
  })

  test('a refusal with a long reason keeps its code', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    box().reason = 'ไม่มีเดสก์ท็อปสำหรับคุณ '.repeat(20)
    await listening(team, async port => {
      const refused = openSocket(port, `/ws/plugin/${PROBE}/refuse`)
      const closed = await refused.closed
      expect(closed.code).toBe(4403)
      expect(new TextEncoder().encode(closed.reason).length).toBeLessThanOrEqual(123)
      expect(box().reason.startsWith(closed.reason)).toBe(true)
    })
  })

  test('closes with 4404 for an unknown plugin, a disabled plugin, an isolated plugin or an unknown socket name', async () => {
    const team = await teamApp({ on: false })
    await installSocketProbe()
    await installSocketProbe('sock-off', { enabled: false })
    await installSocketProbe('sock-isolated', { runtime: 'isolated' })
    await listening(team, async port => {
      for (const path of ['/ws/plugin/not-installed/echo', '/ws/plugin/sock-off/echo', '/ws/plugin/sock-isolated/echo', `/ws/plugin/${PROBE}/missing`, `/ws/plugin/${PROBE}/nope`, `/ws/plugin/${PROBE}/Echo`]) {
        const live = openSocket(port, path)
        expect((await live.closed).code, path).toBe(4404)
      }
    })
    expect(box().opened).toEqual([])
  })

  test('signing out closes the socket with 4401', async () => {
    const team = await teamApp()
    await installSocketProbe()
    const cookie = await team.signIn('aiko@kumo.co', 'long-password-1')
    await listening(team, async port => {
      const live = openSocket(port, `/ws/plugin/${PROBE}/echo`, { cookie })
      await live.opened
      await team.call('POST', '/api/auth/logout', { cookie })
      expect((await live.closed).code).toBe(4401)
      await Bun.sleep(20)
      expect(box().closed).toBe(1)
    })
  })
})

describe('turning a plugin off', () => {
  test.each([
    ['turning it off', 'PATCH', { enabled: false }],
    ['uninstalling it', 'DELETE', {}],
  ] as const)('%s closes its open sockets with 4404 and ends their sessions', async (_label, method, body) => {
    const team = await teamApp()
    await installSocketProbe()
    const cookie = await team.signIn('aiko@kumo.co', 'long-password-1')
    await listening(team, async port => {
      const live = [openSocket(port, `/ws/plugin/${PROBE}/echo`, { cookie }), openSocket(port, `/ws/plugin/${PROBE}/slow`, { cookie })]
      await Promise.all(live.map(socket => socket.opened))
      expect((await team.call(method, `/api/plugins/${PROBE}`, { cookie, body })).status).toBe(200)
      expect((await Promise.all(live.map(socket => socket.closed))).map(closed => closed.code)).toEqual([4404, 4404])
      await Bun.sleep(box().slowMs + 40)
      expect(box().closed).toBe(2)
    })
  })

  test('another plugin keeps its sockets', async () => {
    const team = await teamApp()
    await installSocketProbe()
    await installSocketProbe('sock-other')
    const cookie = await team.signIn('aiko@kumo.co', 'long-password-1')
    await listening(team, async port => {
      const other = openSocket(port, '/ws/plugin/sock-other/echo', { cookie })
      await other.opened
      await team.call('PATCH', `/api/plugins/${PROBE}`, { cookie, body: { enabled: false } })
      other.socket.send('still here')
      expect(await other.next()).toBe('still here')
      other.socket.close()
    })
  })
})
