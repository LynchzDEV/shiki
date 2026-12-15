import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { cp, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'

import { logSecrets, redactAll } from '../server/log-redaction'
import { getSetting, setServerSetting } from '../server/plugins/settings'
import { spawnChildProcess } from '../server/plugins/runtime-isolated'
import { createRuntimes } from '../server/plugins/runtimes'
import { getInstalled } from '../server/plugins/store'
import { pluginsRoutes } from '../server/routes/plugins'
import { commitFixture, createPluginRepo, fileUrl, fixtureSha, isolatedFixtureServer, isolatedManifest, TRIVIAL_SCREEN, trustedManifest } from './support/plugin-fixtures'

let configDir: string
let fixtureRoot: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-plugin-trusted-'))
  process.env.SKD_CONFIG_DIR = configDir
  fixtureRoot = await mkdtemp(join(tmpdir(), 'mc-plugin-trusted-repos-'))
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(fixtureRoot, { recursive: true, force: true })
})

const app = (): Elysia => new Elysia().use(pluginsRoutes())
const local = (init: RequestInit = {}) => ({ headers: { host: '127.0.0.1:7777', ...(init.headers ?? {}) }, ...init })
const request = (factory: () => Elysia, method: string, path: string, body?: unknown): Promise<Response> =>
  factory().handle(new Request(`http://127.0.0.1:7777${path}`, local({
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })))
const json = (method: string, path: string, body?: unknown): Promise<Response> => request(app, method, path, body)
const call = (method: string, params: unknown = {}): Promise<Response> =>
  json('POST', '/api/plugins/fixture-plugin/call', { method, params })

function serverModule(version: string): string {
  return `export default {
  methods: {
    echo: params => params,
    secret: async (_params, ctx) => ctx.settings.get('token'),
    boom: () => {
      throw new Error('boom')
    },
    refuse: () => {
      throw Object.assign(new Error('Only an admin can do that.'), { status: 403 })
    },
    badStatus: () => {
      throw Object.assign(new Error('odd'), { status: 200 })
    },
    never: () => new Promise(() => {}),
    version: () => ${JSON.stringify(version)},
    saveSetting: async (params, ctx) => {
      await ctx.settings.set(params.key, params.value)
      return 'saved'
    },
    dataPath: (_params, ctx) => ctx.data,
    whoami: (_params, ctx) => ctx.who,
    'tool:whoami': (_params, ctx) => ctx.who,
    slow: params => new Promise(resolve => setTimeout(() => resolve('late'), params.ms)),
    'tool:slow': params => new Promise(resolve => setTimeout(() => resolve('late'), params.ms)),
    leak: async (_params, ctx) => {
      const token = await ctx.settings.get('token')
      ctx.log('using ' + token)
      throw new Error('refused ' + token)
    },
  },
}
`
}

async function installTrusted(name: string, manifest: Record<string, unknown> = trustedManifest({ server: 'src/server.ts' }), version = 'v1'): Promise<string> {
  const source = await createPluginRepo(join(fixtureRoot, name), manifest, {
    files: { 'src/server.ts': serverModule(version), 'src/screen.ts': TRIVIAL_SCREEN },
    tag: 'v1.0.0',
  })
  const response = await json('POST', '/api/plugins/install', { repo: fileUrl(source), ref: 'v1.0.0', commit: await fixtureSha(source), trust: true })
  if (response.status !== 200) throw new Error(`install failed: ${await response.text()}`)
  return source
}

describe('call route', () => {
  test('echo returns the params it was given', async () => {
    await installTrusted('echo')
    const response = await call('echo', { hello: 'world', n: 3 })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ result: { hello: 'world', n: 3 } })
  })

  test('a method can read a stored secret', async () => {
    await installTrusted('secret')
    await json('PUT', '/api/plugins/fixture-plugin/settings', { key: 'token', value: 'pk-trusted-secret' })
    const response = await call('secret')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ result: 'pk-trusted-secret' })
  })

  test('an unknown method is a 404 naming the method', async () => {
    await installTrusted('unknown')
    const response = await call('nope')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'No method nope' })
  })

  test('an inherited name like toString is not a method', async () => {
    await installTrusted('inherited')
    const response = await call('toString')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'No method toString' })
  })

  test('a method that never resolves times out', async () => {
    await installTrusted('never')
    const runtimes = await createRuntimes({ rpcTimeoutMs: 50 })
    const slowApp = (): Elysia => new Elysia().use(pluginsRoutes({ runtimes }))
    const response = await request(slowApp, 'POST', '/api/plugins/fixture-plugin/call', { method: 'never', params: {} })
    expect(response.status).toBe(504)
    expect(await response.json()).toEqual({ error: 'The plugin did not answer' })
  })

  test('a secret setting written to disk after start is redacted from the plugin’s log and its error', async () => {
    await installTrusted('leak')
    const token = `pk-disk-only-${crypto.randomUUID()}`
    await setServerSetting('fixture-plugin', 'token', token)
    const logged: string[] = []
    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) })
    const response = await call('leak').finally(() => log.mockRestore())
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'refused [REDACTED]' })
    expect(logged.join('\n')).toContain('using [REDACTED]')
    expect(logged.join('\n')).not.toContain(token)
  })

  test('a secret setting saved before a restart is redacted from logs before the plugin reads it again', async () => {
    await installTrusted('restart')
    const token = `pk-before-restart-${crypto.randomUUID()}`
    await setServerSetting('fixture-plugin', 'token', token)
    const restarted = await mkdtemp(join(tmpdir(), 'mc-plugin-trusted-restart-'))
    try {
      await cp(configDir, restarted, { recursive: true })
      process.env.SKD_CONFIG_DIR = restarted
      expect(redactAll(`plugin said ${token}`, await logSecrets())).toBe('plugin said [REDACTED]')
    } finally {
      process.env.SKD_CONFIG_DIR = configDir
      await rm(restarted, { recursive: true, force: true })
    }
  })

  test('a method can refuse with a 4xx status, and any other status stays 500', async () => {
    await installTrusted('refuse')
    const refused = await call('refuse')
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Only an admin can do that.' })
    const odd = await call('badStatus')
    expect(odd.status).toBe(500)
  })

  test('a throwing method is a 500 with its message', async () => {
    await installTrusted('boom')
    const response = await call('boom')
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'boom' })
  })

  test('an isolated plugin call spawns its runtime and reuses the process', async () => {
    const source = await createPluginRepo(join(fixtureRoot, 'isolated'), isolatedManifest({ server: 'src/server.ts', permissions: { sessions: ['chat'], settings: true } }), {
      files: { 'src/server.ts': isolatedFixtureServer({ echo: 'params => params' }), 'src/screen.ts': TRIVIAL_SCREEN },
      tag: 'v1.0.0',
    })
    await json('POST', '/api/plugins/install', { repo: fileUrl(source), ref: 'v1.0.0', commit: await fixtureSha(source) })
    let spawns = 0
    const runtimes = await createRuntimes({
      spawnSupervisor: options => {
        spawns += 1
        return spawnChildProcess([process.execPath, options.plugin.serverBundle], options.plugin.dataDir, { ...process.env, ...options.plugin.env })
      },
    })
    const isolatedApp = (): Elysia => new Elysia().use(pluginsRoutes({ runtimes }))
    const first = await request(isolatedApp, 'POST', '/api/plugins/fixture-plugin/call', { method: 'echo', params: { from: 'isolated' } })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ result: { from: 'isolated' } })
    const second = await request(isolatedApp, 'POST', '/api/plugins/fixture-plugin/call', { method: 'echo', params: {} })
    expect(second.status).toBe(200)
    expect(spawns).toBe(1)
    const installed = await getInstalled('fixture-plugin')
    if (installed !== null) {
      const handle = await runtimes.getRuntime(installed)
      if (handle.ok) await handle.runtime.dispose()
    }
  }, 10000)

  test('a disabled plugin stops answering on every route', async () => {
    await installTrusted('disabled')
    await json('PATCH', '/api/plugins/fixture-plugin', { enabled: false })

    const refused = await call('echo')
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'This plugin is turned off' })
    expect((await json('POST', '/api/plugins/fixture-plugin/context', { name: 'x', markdown: '# x' })).status).toBe(409)
    expect((await request(app, 'GET', '/plugin-module/fixture-plugin/screen.js')).status).toBe(404)
  })

  test('an uninstalled plugin is a 404', async () => {
    await installTrusted('uninstalled')
    await json('DELETE', '/api/plugins/fixture-plugin')
    const response = await call('echo')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'That plugin is not installed' })
  })
})

describe('bot tools and who is asking', () => {
  const BOT_WHO = { userId: 'u-1', role: 'admin', team: true, via: 'bot' } as const

  test('a tool: call outlives the 30 s screen timeout', async () => {
    await installTrusted('tool-timeout')
    const runtimes = await createRuntimes({ rpcTimeoutMs: 20, toolTimeoutMs: 200 })
    const handle = await runtimes.getRuntime((await getInstalled('fixture-plugin'))!)
    if (!handle.ok) throw new Error(handle.error)
    expect(await handle.runtime.call('tool:slow', { ms: 100 }, BOT_WHO)).toEqual({ ok: true, result: 'late' })
    expect(await handle.runtime.call('slow', { ms: 100 })).toEqual({ ok: false, status: 504, error: 'The plugin did not answer' })
    expect(await handle.runtime.call('tool:slow', { ms: 400 }, BOT_WHO)).toEqual({ ok: false, status: 504, error: 'The plugin did not answer' })
  })

  test('a call carries who into the context, and a call that names nobody gets a who with no power', async () => {
    await installTrusted('who')
    const runtimes = await createRuntimes()
    const handle = await runtimes.getRuntime((await getInstalled('fixture-plugin'))!)
    if (!handle.ok) throw new Error(handle.error)
    expect(await handle.runtime.call('whoami', {}, BOT_WHO)).toEqual({ ok: true, result: BOT_WHO })
    expect(await handle.runtime.call('whoami', {})).toEqual({ ok: true, result: { userId: null, role: 'biz', team: true, via: 'cli' } })
  })

  test('the screen route passes who with team mode off, and refuses tool: methods', async () => {
    await installTrusted('who-route')
    const screen = await call('whoami')
    expect(await screen.json()).toEqual({ result: { userId: null, role: 'admin', team: false, via: 'screen' } })
    const refused = await call('tool:whoami')
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Bot tools run only inside a bot turn.' })
  })
})

describe('server context', () => {
  test('the server part may store an undeclared key while the settings route may not', async () => {
    await installTrusted('server-settings')

    const refused = await json('PUT', '/api/plugins/fixture-plugin/settings', { key: 'boards', value: '[]' })
    expect(refused.status).toBe(400)

    const saved = await call('saveSetting', { key: 'boards', value: '[]' })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ result: 'saved' })
  })

  test('an invalid key from the server part is a 500', async () => {
    await installTrusted('bad-key')
    const response = await call('saveSetting', { key: 'not allowed!', value: 'x' })
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Invalid setting key: not allowed!' })
  })

  test('ctx.data is a private folder under plugin-data', async () => {
    await installTrusted('data')
    const response = await call('dataPath')
    const { result } = await response.json()
    expect(result).toBe(join(configDir, 'plugin-data', 'fixture-plugin', 'files'))
    const info = await stat(result)
    expect(info.isDirectory()).toBe(true)
    expect(info.mode & 0o777).toBe(0o700)
  })

  test('a reserved server-setting key round trips and clears', async () => {
    await installTrusted('reserved-key')

    await setServerSetting('fixture-plugin', '__proto__', 'stored-value')
    await setServerSetting('fixture-plugin', 'ordinary', 'kept')
    expect(await getSetting('fixture-plugin', '__proto__')).toBe('stored-value')
    expect(await getSetting('fixture-plugin', 'ordinary')).toBe('kept')

    const stored = JSON.parse(await readFile(join(configDir, 'plugin-settings', 'fixture-plugin.json'), 'utf8'))
    expect(Object.getOwnPropertyDescriptor(stored, '__proto__')?.value).toBe('stored-value')

    await setServerSetting('fixture-plugin', '__proto__', null)
    expect(await getSetting('fixture-plugin', '__proto__')).toBeNull()
  })

  test('a declared reserved key round trips through the settings route', async () => {
    await installTrusted('declared-reserved', trustedManifest({
      server: 'src/server.ts',
      settings: [
        { key: 'token', label: 'Token', type: 'secret' },
        { key: '__proto__', label: 'Reserved', type: 'text' },
      ],
    }))

    const saved = await json('PUT', '/api/plugins/fixture-plugin/settings', { key: '__proto__', value: 'declared-value' })
    expect(saved.status).toBe(200)

    const view = await (await json('GET', '/api/plugins/fixture-plugin/settings')).json()
    expect(view.values['__proto__']).toBe('declared-value')
    expect(view.configured['__proto__']).toBe(true)
  })
})

describe('context route', () => {
  test('writes the task context and returns its path', async () => {
    await installTrusted('context')
    const session = await mkdtemp(join(homedir(), '.mc-context-route-'))
    try {
      Bun.spawnSync(['git', 'init', '-q', session])
      const response = await json('POST', '/api/plugins/fixture-plugin/context', { name: 'Task plan', markdown: '# Do it\n', cwd: session })
      expect(response.status).toBe(200)
      const { path } = await response.json()
      expect(path).toContain(join(await realpath(session), '.shikidan', 'context', 'fixture-plugin'))
      expect(path).toMatch(/task-plan\.md$/)
      expect(await readFile(path, 'utf8')).toBe('# Do it\n')
      expect(await readFile(join(session, '.git', 'info', 'exclude'), 'utf8')).toContain('/.shikidan/')
      expect(Bun.spawnSync(['git', '-C', session, 'status', '--porcelain']).stdout.toString()).toBe('')
    } finally {
      await rm(session, { recursive: true, force: true })
    }
  })

  test('a session folder that is not a git repo still gets its task context', async () => {
    await installTrusted('context-plain')
    const session = await mkdtemp(join(homedir(), '.mc-context-plain-'))
    try {
      const response = await json('POST', '/api/plugins/fixture-plugin/context', { name: 'Task plan', markdown: '# Plain\n', cwd: session })
      expect(response.status).toBe(200)
      const { path } = await response.json()
      expect(path).toContain(join(await realpath(session), '.shikidan', 'context', 'fixture-plugin'))
      expect(await readFile(path, 'utf8')).toBe('# Plain\n')
    } finally {
      await rm(session, { recursive: true, force: true })
    }
  })

  test('the context route needs a folder under home', async () => {
    await installTrusted('context-cwd')
    expect((await json('POST', '/api/plugins/fixture-plugin/context', { name: 'x', markdown: 'y' })).status).toBe(400)
    expect((await json('POST', '/api/plugins/fixture-plugin/context', { name: 'x', markdown: 'y', cwd: '/definitely/not/here' })).status).toBe(400)
  })

  test('a plugin without the sessions permission is a 403', async () => {
    await installTrusted('no-sessions', trustedManifest({ server: 'src/server.ts', permissions: { settings: true } }))
    const response = await json('POST', '/api/plugins/fixture-plugin/context', { name: 'Task plan', markdown: '# Do it', cwd: homedir() })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'This plugin did not ask to start sessions' })
  })
})

describe('plugin module route', () => {
  test('serves the built screen of an enabled trusted plugin', async () => {
    await installTrusted('screen')
    const response = await request(app, 'GET', '/plugin-module/fixture-plugin/screen.js')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/javascript')
    expect(await response.text()).toContain('mount')
  })

  test('an isolated plugin has no plugin module', async () => {
    const source = await createPluginRepo(join(fixtureRoot, 'isolated-screen'), isolatedManifest(), { files: { 'src/screen.ts': TRIVIAL_SCREEN }, tag: 'v1.0.0' })
    await json('POST', '/api/plugins/install', { repo: fileUrl(source), ref: 'v1.0.0', commit: await fixtureSha(source) })
    expect((await request(app, 'GET', '/plugin-module/fixture-plugin/screen.js')).status).toBe(404)
  })
})

describe('trusted update needs a restart', () => {
  test('keeps the old module until Shikidan restarts', async () => {
    const source = await installTrusted('restart')
    expect(await (await call('version')).json()).toEqual({ result: 'v1' })

    await commitFixture(source, {
      'mc-plugin.json': `${JSON.stringify(trustedManifest({ version: '2.0.0', server: 'src/server.ts' }), null, 2)}\n`,
      'src/server.ts': serverModule('v2'),
    }, { tag: 'v2.0.0' })
    const updated = await json('POST', '/api/plugins/fixture-plugin/update', { ref: 'v2.0.0', commit: await fixtureSha(source) })
    expect(updated.status).toBe(200)

    expect(await (await call('version')).json()).toEqual({ result: 'v1' })
    const listed = await (await json('GET', '/api/plugins')).json()
    expect(listed.plugins[0].restartRequired).toBe(true)

    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'support', 'plugin-call.ts'), 'fixture-plugin', 'version'], {
      env: { ...process.env, SKD_CONFIG_DIR: configDir },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited])
    expect(exitCode).toBe(0)
    expect(stdout.trim()).toBe('"v2"')

    const registry = JSON.parse(await readFile(join(configDir, 'plugins.json'), 'utf8'))
    expect(registry.plugins[0].restartRequired).toBeUndefined()
  }, 10000)

  test('keeps the old module when the update renames the server entry', async () => {
    const source = await installTrusted('restart-renamed')
    expect(await (await call('version')).json()).toEqual({ result: 'v1' })

    await commitFixture(source, {
      'mc-plugin.json': `${JSON.stringify(trustedManifest({ version: '2.0.0', server: 'src/new-server.ts' }), null, 2)}\n`,
      'src/new-server.ts': serverModule('v2'),
    }, { tag: 'v2.0.0' })
    const updated = await json('POST', '/api/plugins/fixture-plugin/update', { ref: 'v2.0.0', commit: await fixtureSha(source) })
    expect(updated.status).toBe(200)

    expect(await (await call('version')).json()).toEqual({ result: 'v1' })
    const listed = await (await json('GET', '/api/plugins')).json()
    expect(listed.plugins[0].restartRequired).toBe(true)

    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'support', 'plugin-call.ts'), 'fixture-plugin', 'version'], {
      env: { ...process.env, SKD_CONFIG_DIR: configDir },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited])
    expect(exitCode).toBe(0)
    expect(stdout.trim()).toBe('"v2"')

    const registry = JSON.parse(await readFile(join(configDir, 'plugins.json'), 'utf8'))
    expect(registry.plugins[0].restartRequired).toBeUndefined()
  }, 10000)
})
