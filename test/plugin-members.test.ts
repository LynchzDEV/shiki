import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { pluginFolder, saveInstalled, type InstalledPlugin } from '../server/plugins/store'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

const OPEN = 'member-open'
const PLAIN = 'member-plain'

const SERVER = `
export default {
  methods: { whoami: (_params, ctx) => ctx.who },
  sockets: { echo: (peer, who) => ({ message: () => peer.send(JSON.stringify(who)), close() {} }) },
}
`

async function installProbe(id: string, change: Partial<InstalledPlugin> = {}): Promise<void> {
  const folder = pluginFolder(id)
  await mkdir(join(folder, 'src'), { recursive: true })
  await mkdir(join(folder, '.mc-build'), { recursive: true })
  await writeFile(join(folder, 'src', 'server.ts'), SERVER)
  await writeFile(join(folder, '.mc-build', 'screen.js'), 'export default { mount() {} }\n')
  await writeFile(join(folder, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  const now = new Date().toISOString()
  await saveInstalled({ id, name: `Probe ${id}`, version: '1.0.0', description: 'A probe.', runtime: 'trusted', source: { repo: 'file:///probe', ref: 'v1.0.0' }, commit: 'probe', permissions: { settings: true }, settingsFields: [{ key: 'token', label: 'Token', type: 'secret' }], server: 'src/server.ts', screen: 'src/screen.ts', icon: 'icon.svg', sockets: ['echo'], enabled: true, installedAt: now, updatedAt: now, ...change })
}

async function membersSetUp(): Promise<{ team: TeamApp; mai: string; aiko: string }> {
  const team = await teamApp()
  await installProbe(OPEN, { members: true })
  await installProbe(PLAIN)
  return { team, mai: await team.signIn('mai@kumo.co', 'long-password-2'), aiko: await team.signIn('aiko@kumo.co', 'long-password-1') }
}

const callAs = (team: TeamApp, cookie: string, id: string, method: string) => team.call('POST', `/api/plugins/${id}/call`, { cookie, body: { method, params: {} } })

const upgrade = (team: TeamApp, path: string, cookie: string): Promise<Response> => team.app.handle(new Request(`http://127.0.0.1:7777${path}`, {
  headers: { host: '127.0.0.1:7777', origin: 'http://127.0.0.1:7777', cookie, upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' },
}))

afterEach(closeTeamApps)

describe('a plugin open to team members', () => {
  test('a member sees only plugins open to members, an admin sees all', async () => {
    const { team, mai, aiko } = await membersSetUp()
    const listed = await team.call('GET', '/api/plugins', { cookie: mai })
    expect(listed.status).toBe(200)
    const { plugins } = await listed.json() as { plugins: Array<Record<string, unknown>> }
    expect(plugins.map(plugin => plugin.id)).toEqual([OPEN])
    expect(Object.keys(plugins[0]!).sort()).toEqual(['commit', 'description', 'enabled', 'icon', 'id', 'name', 'runtime', 'screen', 'state', 'updatedAt', 'version'])
    const all = await (await team.call('GET', '/api/plugins', { cookie: aiko })).json() as { plugins: Array<{ id: string }> }
    expect(all.plugins.map(plugin => plugin.id).sort()).toEqual([OPEN, PLAIN])
  })

  test('a member loads its screen and icon and calls it as themselves', async () => {
    const { team, mai } = await membersSetUp()
    expect((await team.call('GET', `/plugin-module/${OPEN}/screen.js`, { cookie: mai })).status).toBe(200)
    expect((await team.call('GET', `/api/plugins/${OPEN}/icon`, { cookie: mai })).status).toBe(200)
    const called = await callAs(team, mai, OPEN, 'whoami')
    expect(await called.json()).toEqual({ result: { userId: 'u-2', role: 'biz', team: true, via: 'screen' } })
  })

  test("a member still can't call a bot tool on it", async () => {
    const { team, mai } = await membersSetUp()
    const refused = await callAs(team, mai, OPEN, 'tool:whoami')
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Bot tools run only inside a bot turn.' })
  })

  test('a member opens its socket and the plugin sees who they are', async () => {
    const { team, mai } = await membersSetUp()
    const server = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    const port = server.server!.port!
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/plugin/${OPEN}/echo`, { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie: mai } } as unknown as string[])
      const answer = new Promise<string>(resolve => socket.addEventListener('message', event => resolve(String(event.data))))
      await new Promise(resolve => socket.addEventListener('open', resolve))
      socket.send('who')
      expect(JSON.parse(await answer)).toEqual({ userId: 'u-2', role: 'biz', team: true, via: 'screen' })
      socket.close()
    } finally {
      void server.stop(true)
    }
  })

  test('turning the plugin off closes the socket a member holds', async () => {
    const { team, mai, aiko } = await membersSetUp()
    const server = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    const port = server.server!.port!
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/plugin/${OPEN}/echo`, { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie: mai } } as unknown as string[])
      const closed = new Promise<number>(resolve => socket.addEventListener('close', event => resolve(event.code)))
      await new Promise(resolve => socket.addEventListener('open', resolve))
      expect((await team.call('PATCH', `/api/plugins/${OPEN}`, { cookie: aiko, body: { enabled: false } })).status).toBe(200)
      expect(await closed).toBe(4404)
    } finally {
      void server.stop(true)
    }
  })

  test('a member gets 403 on every route of a plugin that is not open to members', async () => {
    const { team, mai } = await membersSetUp()
    for (const response of [
      await team.call('GET', `/plugin-module/${PLAIN}/screen.js`, { cookie: mai }),
      await team.call('GET', `/api/plugins/${PLAIN}/icon`, { cookie: mai }),
      await callAs(team, mai, PLAIN, 'whoami'),
      await upgrade(team, `/ws/plugin/${PLAIN}/echo`, mai),
      await callAs(team, mai, 'not-installed', 'whoami'),
    ]) expect(response.status).toBe(403)
  })

  test('a members plugin that is turned off or isolated is closed to members', async () => {
    for (const change of [{ enabled: false }, { runtime: 'isolated' as const }]) {
      const team = await teamApp()
      await installProbe(OPEN, { members: true, ...change })
      const mai = await team.signIn('mai@kumo.co', 'long-password-2')
      expect((await callAs(team, mai, OPEN, 'whoami')).status).toBe(403)
      expect((await upgrade(team, `/ws/plugin/${OPEN}/echo`, mai)).status).toBe(403)
      expect((await team.call('GET', `/plugin-module/${OPEN}/screen.js`, { cookie: mai })).status).toBe(403)
      expect(await (await team.call('GET', '/api/plugins', { cookie: mai })).json()).toEqual({ plugins: [] })
      await closeTeamApps()
    }
  })

  test("a member can't reach settings, install, update or removal of any plugin", async () => {
    const { team, mai } = await membersSetUp()
    for (const id of [OPEN, PLAIN]) {
      for (const [method, path, body] of [
        ['GET', `/api/plugins/${id}/settings`, undefined],
        ['PUT', `/api/plugins/${id}/settings`, { key: 'token', value: 'a-long-enough-token-value' }],
        ['POST', `/api/plugins/${id}/update`, { commit: 'x' }],
        ['PATCH', `/api/plugins/${id}`, { enabled: false }],
        ['DELETE', `/api/plugins/${id}`, {}],
        ['POST', `/api/plugins/${id}/context`, { name: 'n', markdown: 'm', cwd: team.home }],
      ] as const) {
        const response = await team.call(method, path, { cookie: mai, ...(body === undefined ? {} : { body }) })
        expect(response.status, `${method} ${path}`).toBe(403)
      }
    }
    for (const path of ['/api/plugins/install', '/api/plugins/preview', '/api/plugins/add-link', '/api/plugins/marketplaces']) {
      expect((await team.call('POST', path, { cookie: mai, body: { repo: 'file:///x', ref: 'v1', commit: 'x', url: 'file:///x' } })).status, path).toBe(403)
    }
    for (const path of ['/api/plugins/catalog', '/api/plugins/marketplaces']) expect((await team.call('GET', path, { cookie: mai })).status, path).toBe(403)
  })
})
