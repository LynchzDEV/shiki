import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectorSignedOut, externalText } from '../server/connectors/catalog'
import { UPDATE_CLICKUP, checkClickupToken, clickupAction, clickupCaller, clickupPreCheck, clickupQuickStatus, clickupStatus, createClickupStatusCache, type PluginCaller } from '../server/connectors/clickup'
import { personalRecord, writePersonal } from '../server/connectors/people-store'
import { createPreCheck, createRunAction } from '../server/connectors/run'
import { markFailure, readConnectorTokens } from '../server/connectors/token-store'
import { getSetting, setServerSetting } from '../server/plugins/settings'
import type { InstalledPlugin } from '../server/plugins/store'
import { pluginSource, type SourceDeps } from '../server/queue-source'
import { longToken, tokenRuns } from './support/long-token'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skd-clickup-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

type Seen = { id: string; method: string; params: unknown }

function runtime(answer: (method: string, params: Record<string, unknown>) => unknown, plugin: { installed?: boolean; enabled?: boolean } = {}) {
  const calls: Seen[] = []
  const caller: PluginCaller = {
    installed: () => plugin.installed ?? true,
    enabled: () => plugin.enabled ?? true,
    call: async (id, method, params) => {
      calls.push({ id, method, params })
      return answer(method, params as Record<string, unknown>)
    },
  }
  return { caller, calls }
}

const fail = (message: string) => () => { throw new Error(message) }
const failure = async () => (await readConnectorTokens(dir)).clickup?.failure?.message
const personalRecordOf = (slot: string) => personalRecord(slot, 'clickup', dir)

describe('ClickUp status', () => {
  test('a missing or turned-off plugin is not connected', async () => {
    const missing = runtime(() => ({}), { installed: false })
    expect(await clickupStatus(missing.caller, dir)).toEqual({ status: 'not-connected', reason: 'plugin' })
    const off = runtime(() => ({}), { enabled: false })
    expect(await clickupStatus(off.caller, dir)).toEqual({ status: 'not-connected', reason: 'plugin' })
    expect([...missing.calls, ...off.calls]).toHaveLength(0)
  })

  test('a connected token names the email and workspace and clears a failure', async () => {
    await markFailure('clickup', 'ClickUp is signed out', dir)
    const { caller, calls } = runtime(() => ({ ok: true, user: { username: 'aiko', email: 'aiko@kumo.co' }, workspace: 'Kumo' }))
    expect(await clickupStatus(caller, dir)).toEqual({ status: 'connected', as: 'aiko@kumo.co', what: 'Workspace: Kumo' })
    expect(calls).toEqual([{ id: 'clickup-board', method: 'token.check', params: {} }])
    expect(await failure()).toBeUndefined()
  })

  test('a rejected token is signed out', async () => {
    const { caller } = runtime(fail("ClickUp didn't accept this token"))
    expect(await clickupStatus(caller, dir)).toEqual({ status: 'signed-out' })
    expect(await failure()).toBe('ClickUp is signed out')
  })

  test('no token reads as not connected and records it', async () => {
    const { caller } = runtime(fail('Connect ClickUp first'))
    expect(await clickupStatus(caller, dir)).toEqual({ status: 'not-connected', reason: 'settings' })
    await rm(join(dir, 'connector-tokens.json'))
    const failed = await clickupAction('clickup_read_task', { task: 'abc' }, caller, dir).catch((error: Error) => error)
    expect(failed).toBeInstanceOf(ConnectorSignedOut)
    expect((failed as Error).message).toBe('ClickUp isn’t connected')
    expect(await failure()).toBe('ClickUp isn’t connected')
  })
})

describe('the ClickUp status cache', () => {
  const healthy = () => ({ ok: true, user: { username: 'aiko', email: 'aiko@kumo.co' }, workspace: 'Kumo' })
  const checks = (calls: Seen[]) => calls.filter(call => call.method === 'token.check').length

  test('100 status calls in a minute make at most one token.check', async () => {
    const clock = { now: 1_000 }
    const cache = createClickupStatusCache(() => clock.now)
    const { caller, calls } = runtime(healthy)
    const answers = await Promise.all(Array.from({ length: 50 }, () => cache.status(caller, dir)))
    for (let index = 0; index < 50; index += 1) { clock.now += 1_000; answers.push(await cache.status(caller, dir)) }
    expect(answers).toHaveLength(100)
    expect(new Set(answers.map(answer => JSON.stringify(answer)))).toEqual(new Set([JSON.stringify({ status: 'connected', as: 'aiko@kumo.co', what: 'Workspace: Kumo' })]))
    expect(checks(calls)).toBe(1)
    clock.now += 10_000
    await cache.status(caller, dir)
    expect(checks(calls)).toBe(2)
  })

  test('a signed-out token is checked once, not again each call', async () => {
    const cache = createClickupStatusCache(() => 1_000)
    const { caller, calls } = runtime(fail("ClickUp didn't accept this token"))
    for (let index = 0; index < 5; index += 1) expect(await cache.status(caller, dir)).toEqual({ status: 'signed-out' })
    expect(checks(calls)).toBe(1)
  })

  test('forget, a newly recorded failure and a turned-off plugin take effect at once', async () => {
    const cache = createClickupStatusCache(() => 1_000)
    const plugin = { enabled: true }
    const { caller, calls } = runtime(healthy, plugin)
    await cache.status(caller, dir)
    cache.forget()
    await cache.status(caller, dir)
    expect(checks(calls)).toBe(2)
    await markFailure('clickup', 'ClickUp is signed out', dir)
    await cache.status(caller, dir)
    expect(checks(calls)).toBe(3)
    plugin.enabled = false
    expect(await cache.status(caller, dir)).toEqual({ status: 'not-connected', reason: 'plugin' })
    expect(checks(calls)).toBe(3)
  })

  test('the quick status never calls the plugin and reads the recorded failure', async () => {
    const { caller, calls } = runtime(healthy)
    expect(await clickupQuickStatus(caller, dir)).toEqual({ status: 'connected', as: null, what: '' })
    await markFailure('clickup', 'ClickUp is signed out', dir)
    expect(await clickupQuickStatus(caller, dir)).toEqual({ status: 'signed-out' })
    await markFailure('clickup', 'ClickUp isn’t connected', dir)
    expect(await clickupQuickStatus(caller, dir)).toEqual({ status: 'not-connected', reason: 'settings' })
    expect(await clickupQuickStatus(runtime(healthy, { enabled: false }).caller, dir)).toEqual({ status: 'not-connected', reason: 'plugin' })
    expect(calls).toEqual([])
  })
})

describe('the server’s ClickUp token replaced while a call is out', () => {
  let savedConfigDir: string | undefined
  beforeEach(() => { savedConfigDir = process.env.SKD_CONFIG_DIR; process.env.SKD_CONFIG_DIR = dir })
  afterEach(() => { if (savedConfigDir === undefined) delete process.env.SKD_CONFIG_DIR; else process.env.SKD_CONFIG_DIR = savedConfigDir })

  function heldRuntime(heldMethod: string, answer: () => unknown) {
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const { caller, calls } = runtime(async method => {
      if (method !== heldMethod) return { ok: true, user: { username: 'aiko', email: 'aiko@kumo.co' } }
      await held
      return answer()
    })
    const reached = async () => { while (!calls.some(call => call.method === heldMethod)) await Bun.sleep(2) }
    return { caller, release, reached }
  }

  test('a signed-out answer for the old plugin token never marks the new one signed out', async () => {
    await setServerSetting('clickup-board', 'token', 'pk_old_plugin_token_0001')
    const old = heldRuntime('task.dossier', fail("ClickUp didn't accept this token"))
    const reading = clickupAction('clickup_read_task', { task: '86abc' }, old.caller, dir).catch((error: unknown) => error)
    await old.reached()
    await setServerSetting('clickup-board', 'token', 'pk_new_plugin_token_0002')
    old.release()
    expect(await reading).toBeInstanceOf(ConnectorSignedOut)
    expect(await clickupQuickStatus(old.caller, dir)).toEqual({ status: 'connected', as: null, what: '' })
  })

  test('a signed-out answer for the old plugin token never overwrites the new token’s signed-out mark', async () => {
    await setServerSetting('clickup-board', 'token', 'pk_old_plugin_token_0005')
    const old = heldRuntime('task.dossier', fail("ClickUp didn't accept this token"))
    const reading = clickupAction('clickup_read_task', { task: '86abc' }, old.caller, dir).catch((error: unknown) => error)
    await old.reached()
    await setServerSetting('clickup-board', 'token', 'pk_new_plugin_token_0006')
    expect(await clickupStatus(runtime(fail("ClickUp didn't accept this token")).caller, dir)).toEqual({ status: 'signed-out' })
    old.release()
    expect(await reading).toBeInstanceOf(ConnectorSignedOut)
    expect(await clickupQuickStatus(old.caller, dir)).toEqual({ status: 'signed-out' })
  })

  test('a check the plugin ran against a replacement token records the replacement’s rejection', async () => {
    await setServerSetting('clickup-board', 'token', 'pk_old_plugin_token_0007')
    let replaced = false
    const plugin = runtime(async method => {
      if (method !== 'token.check') return {}
      if (!replaced) {
        replaced = true
        await setServerSetting('clickup-board', 'token', 'pk_new_plugin_token_0008')
      }
      if (await getSetting('clickup-board', 'token') === 'pk_new_plugin_token_0008') throw new Error("ClickUp didn't accept this token")
      return { ok: true, user: { username: 'aiko', email: 'aiko@kumo.co' } }
    })
    expect(await clickupStatus(plugin.caller, dir)).toEqual({ status: 'signed-out' })
    expect(await clickupQuickStatus(plugin.caller, dir)).toEqual({ status: 'signed-out' })
    expect(plugin.calls.filter(call => call.method === 'token.check')).toHaveLength(2)
  })

  test('a token that changes during the check and again during the recheck is checked twice at most, and nothing is recorded', async () => {
    await setServerSetting('clickup-board', 'token', 'pk_plugin_token_0009')
    let next = 10
    const plugin = runtime(async method => {
      if (method !== 'token.check') return {}
      await setServerSetting('clickup-board', 'token', `pk_plugin_token_00${next++}`)
      throw new Error("ClickUp didn't accept this token")
    })
    expect(await clickupStatus(plugin.caller, dir)).toEqual({ status: 'signed-out' })
    expect(plugin.calls.filter(call => call.method === 'token.check')).toHaveLength(2)
    expect(await failure()).toBeUndefined()
  })

  test('the status cache never holds a result from a check whose token kept changing', async () => {
    await setServerSetting('clickup-board', 'token', 'pk_plugin_token_0009')
    let next = 10
    let moving = true
    const plugin = runtime(async method => {
      if (method !== 'token.check') return {}
      if (moving) await setServerSetting('clickup-board', 'token', `pk_plugin_token_00${next++}`)
      throw new Error("ClickUp didn't accept this token")
    })
    const cache = createClickupStatusCache(() => 1_000)
    expect(await cache.status(plugin.caller, dir)).toEqual({ status: 'signed-out' })
    moving = false
    expect(await cache.status(plugin.caller, dir)).toEqual({ status: 'signed-out' })
    expect(plugin.calls.filter(call => call.method === 'token.check')).toHaveLength(3)
    expect(await cache.status(plugin.caller, dir)).toEqual({ status: 'signed-out' })
    expect(plugin.calls.filter(call => call.method === 'token.check')).toHaveLength(3)
  })

  test('a late success for the old plugin token never clears the new token’s failure', async () => {
    await setServerSetting('clickup-board', 'token', 'pk_old_plugin_token_0003')
    const answersFor = (token: string | null) => token === 'pk_old_plugin_token_0003' ? { ok: true, user: { username: 'aiko', email: 'aiko@kumo.co' } } : fail("ClickUp didn't accept this token")()
    let answered = 0
    const old = heldRuntime('token.check', async () => answersFor(answered++ === 0 ? 'pk_old_plugin_token_0003' : await getSetting('clickup-board', 'token')))
    const checking = clickupStatus(old.caller, dir)
    await old.reached()
    await setServerSetting('clickup-board', 'token', 'pk_new_plugin_token_0004')
    expect(await clickupStatus(runtime(fail("ClickUp didn't accept this token")).caller, dir)).toEqual({ status: 'signed-out' })
    old.release()
    expect(await checking).toEqual({ status: 'signed-out' })
    expect(await clickupQuickStatus(old.caller, dir)).toEqual({ status: 'signed-out' })
  })
})

describe('a person’s ClickUp login replaced while a call is out', () => {
  test('a rejected answer for the old personal token never marks the reconnected login signed out', async () => {
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const { caller, calls } = runtime(async (_method, params) => {
      if (params.token === 'pk_mai_old_token_0001') await held
      throw new Error("ClickUp didn't accept this token")
    })
    const mai = { kind: 'person', id: 'u-2' } as const
    await writePersonal('u-2', 'clickup', { token: 'pk_mai_old_token_0001', as: 'mai', what: '', by: 'u-2', connectedAt: 1 }, dir)
    const run = createRunAction({ fetch, plugins: async () => ({ ...caller, capabilities: () => ['personal-token'] }), dir, mode: () => ({ on: true, firstAdmin: 'u-1' }) })
    const reading = run('clickup', 'clickup_read_task', { task: '86abc' }, mai).catch((error: unknown) => error)
    while (!calls.some(call => (call.params as Record<string, unknown>).token === 'pk_mai_old_token_0001')) await Bun.sleep(2)
    await writePersonal('u-2', 'clickup', { token: 'pk_mai_new_token_0002', as: 'mai', what: '', by: 'u-2', connectedAt: 2 }, dir)
    release()
    expect(await reading).toBeInstanceOf(ConnectorSignedOut)
    expect((await personalRecordOf('u-2'))?.token).toBe('pk_mai_new_token_0002')
    expect((await personalRecordOf('u-2'))?.failure).toBeUndefined()
  })
})

describe('ClickUp actions', () => {
  test('clickup_read_task takes a task URL', async () => {
    const { caller, calls } = runtime(() => ({ markdown: '# Renewal\nCall them.', tasksFetched: 1, truncated: false, images: [] }))
    const text = await clickupAction('clickup_read_task', { task: 'https://app.clickup.com/t/86d3j4f8q' }, caller, dir)
    expect(calls).toEqual([{ id: 'clickup-board', method: 'task.dossier', params: { taskId: '86d3j4f8q' } }])
    expect(text).toContain('<external source="clickup" where="86d3j4f8q">')
    expect(text).toContain('Call them.')
  })

  test('a call with a rejected token signs ClickUp out', async () => {
    const { caller } = runtime(fail("ClickUp didn't accept this token"))
    await expect(clickupAction('clickup_comment', { task: 'abc', text: 'x' }, caller, dir)).rejects.toBeInstanceOf(ConnectorSignedOut)
    expect(await failure()).toBe('ClickUp is signed out')
  })

  test('clickup_comment posts through the plugin', async () => {
    const { caller, calls } = runtime(() => ({ url: 'https://app.clickup.com/t/abc' }))
    expect(await clickupAction('clickup_comment', { task: 'abc', text: 'Booked.' }, caller, dir)).toBe(externalText('clickup', 'abc', 'Commented on abc in ClickUp: https://app.clickup.com/t/abc'))
    expect(calls[0]).toEqual({ id: 'clickup-board', method: 'connector.comment', params: { taskId: 'abc', text: 'Booked.' } })
  })

  test('a bad list never reaches the plugin', async () => {
    const { caller, calls } = runtime(() => ({ id: '901234', name: 'Renewals' }))
    await expect(clickupPreCheck({ list: '../901234', name: 'x', description: '' }, caller, dir)).rejects.toThrow()
    await expect(clickupAction('clickup_create_task', { list: '../901234', name: 'x', description: '' }, caller, dir)).rejects.toThrow()
    await expect(clickupAction('clickup_read_task', { task: '../team' }, caller, dir)).rejects.toThrow()
    expect(calls).toHaveLength(0)
    for (const list of ['901234', 'https://app.clickup.com/9012/v/li/901234']) {
      expect(await clickupPreCheck({ list, name: 'x', description: '' }, caller, dir)).toMatchObject({ input: { list: '901234' } })
    }
  })

  test('the card names the list, and Post creates in the resolved id', async () => {
    const { caller, calls } = runtime(method => method === 'connector.list' ? { id: '901234', name: 'Renewals' } : { id: 't9', url: 'https://app.clickup.com/t/t9' })
    const checked = await clickupPreCheck({ list: '901234', name: 'Renewal call', description: '' }, caller, dir)
    expect(checked).toEqual({ extra: { listName: 'Renewals' }, input: { list: '901234', name: 'Renewal call', description: '' } })
    expect(calls[0]).toEqual({ id: 'clickup-board', method: 'connector.list', params: { list: '901234' } })
    if ('error' in checked) throw new Error(checked.error)
    expect(await clickupAction('clickup_create_task', checked.input, caller, dir)).toBe(externalText('clickup', '901234', 'Created Renewal call in ClickUp: https://app.clickup.com/t/t9'))
    expect(calls[1]).toEqual({ id: 'clickup-board', method: 'connector.create', params: { listId: '901234', name: 'Renewal call', description: '' } })
  })

  test('a list the plugin cannot resolve is an error before any card', async () => {
    const { caller } = runtime(fail("That doesn't look like a ClickUp list or board link"))
    expect(await clickupPreCheck({ list: 'https://app.clickup.com/9012/v/x/1', name: 'x', description: '' }, caller, dir)).toEqual({ error: "That doesn't look like a ClickUp list or board link" })
  })

  test('an unexpected plugin answer is refused', async () => {
    const { caller } = runtime(() => ({ id: '../x', name: 'Renewals' }))
    expect(await clickupPreCheck({ list: '901234', name: 'x', description: '' }, caller, dir)).toEqual({ error: 'clickup-board returned an unexpected connector.list result' })
  })
})

describe('personal ClickUp logins', () => {
  const capable = (answer: (method: string, params: Record<string, unknown>) => unknown, capabilities: string[] = ['personal-token']) => {
    const made = runtime(answer)
    return { ...made, caller: { ...made.caller, capabilities: () => capabilities } }
  }
  const answers = (method: string) => method === 'task.dossier' ? { markdown: 'task body' } : method === 'connector.list' ? { id: '901', name: 'Sales' } : { url: 'https://app.clickup.com/t/86abc', id: '86abc' }
  const mai = { kind: 'person', id: 'u-2' } as const
  const ravi = { kind: 'person', id: 'u-3' } as const
  const OFF = () => ({ on: true, firstAdmin: 'u-1' })

  test('the build queue’s calls through the installed plugin carry no token, even between the owner’s personal calls', async () => {
    await writePersonal('owner', 'clickup', { token: 'pk_owner_token_123456', as: 'aiko', what: '', by: 'u-1', connectedAt: 1 }, dir)
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const reply = (method: string) => method === 'source.item' ? { title: 'Renewal', url: 'https://app.clickup.com/t/86abc', contextMarkdown: '# task' } : method === 'source.post' ? { commentId: 'c1' } : answers(method)
    const installed = { id: 'clickup-board', enabled: true, capabilities: ['personal-token'] } as unknown as InstalledPlugin
    const sourceDeps: SourceDeps = {
      installed: async () => installed,
      runtimes: async () => ({ getRuntime: async () => ({ ok: true as const, runtime: { call: async (method: string, params: unknown) => { calls.push({ method, params: params as Record<string, unknown> }); return { ok: true as const, result: reply(method) } }, dispose: async () => {} } }) }) as never,
    }
    const run = createRunAction({ fetch, plugins: () => clickupCaller(sourceDeps), dir, mode: () => ({ on: false, firstAdmin: null }) })
    const queue = pluginSource('clickup-board', sourceDeps)
    const owner = { kind: 'open' } as const
    await run('clickup', 'clickup_read_task', { task: '86abc' }, owner)
    await queue.item({ id: '86abc' })
    await run('clickup', 'clickup_comment', { task: '86abc', text: 'hi' }, owner)
    await queue.post({ id: '86abc', kind: 'update', lines: ['Done'] })
    expect(calls.map(call => call.method)).toEqual(['task.dossier', 'source.item', 'connector.comment', 'source.post'])
    expect(calls.filter(call => call.method.startsWith('source.')).map(call => call.params)).toEqual([{ id: '86abc' }, { id: '86abc', kind: 'update', lines: ['Done'] }])
    for (const call of calls.filter(entry => !entry.method.startsWith('source.'))) expect(call.params).toMatchObject({ token: 'pk_owner_token_123456', personal: true })
  })

  test('each call carries the person’s own token with personal: true, and a person without one sends nothing', async () => {
    await writePersonal('u-2', 'clickup', { token: 'pk_mai_token_123456', as: 'mai', what: '', by: 'u-2', connectedAt: 1 }, dir)
    const plugin = capable(answers)
    const run = createRunAction({ fetch, plugins: async () => plugin.caller, dir, mode: OFF })
    const check = createPreCheck({ fetch, plugins: async () => plugin.caller, dir, mode: OFF })
    await run('clickup', 'clickup_read_task', { task: '86abc' }, mai)
    await check('clickup', 'clickup_create_task', { list: '901', name: 'Renew', description: 'Call' }, mai)
    await run('clickup', 'clickup_comment', { task: '86abc', text: 'hi' }, mai)
    await run('clickup', 'clickup_create_task', { list: '901', name: 'Renew', description: 'Call' }, mai)
    expect(plugin.calls.map(call => [call.method, (call.params as Record<string, unknown>).token, (call.params as Record<string, unknown>).personal])).toEqual([
      ['task.dossier', 'pk_mai_token_123456', true], ['connector.list', 'pk_mai_token_123456', true], ['connector.comment', 'pk_mai_token_123456', true], ['connector.create', 'pk_mai_token_123456', true],
    ])
    plugin.calls.length = 0
    await expect(run('clickup', 'clickup_read_task', { task: '86abc' }, ravi)).rejects.toThrow('Connect ClickUp first')
    expect(plugin.calls).toEqual([])
  })

  test('a plugin without the personal-token capability gets nothing and the person is told to update it', async () => {
    await writePersonal('u-2', 'clickup', { token: 'pk_mai_token_123456', as: 'mai', what: '', by: 'u-2', connectedAt: 1 }, dir)
    const plugin = capable(answers, [])
    const run = createRunAction({ fetch, plugins: async () => plugin.caller, dir, mode: OFF })
    await expect(run('clickup', 'clickup_read_task', { task: '86abc' }, mai)).rejects.toThrow(UPDATE_CLICKUP)
    expect(plugin.calls).toEqual([])
  })

  test('a server call never carries a token', async () => {
    const plugin = capable(answers)
    await clickupAction('clickup_read_task', { task: '86abc' }, plugin.caller, dir)
    expect(plugin.calls[0]?.params).toEqual({ taskId: '86abc' })
  })

  test('the token check uses the candidate token', async () => {
    const plugin = capable(() => ({ ok: true, user: { username: 'mai', email: 'mai@kumo.co' }, workspace: 'Kumo' }))
    expect(await checkClickupToken(plugin.caller, 'pk_candidate_1234')).toEqual({ as: 'mai@kumo.co', what: 'Workspace: Kumo' })
    expect(plugin.calls[0]?.params).toEqual({ token: 'pk_candidate_1234', personal: true })
  })

  test('a plugin error echoing the token is redacted on the token check and the precheck', async () => {
    const token = longToken('pk_')
    const plugin = capable(() => { throw new Error(`ClickUp refused ${token}`) })
    const checked = await checkClickupToken(plugin.caller, token)
    expect('error' in checked && tokenRuns(checked.error, token)).toEqual([])
    const prechecked = await clickupPreCheck({ list: '901234', name: 'x', description: '' }, plugin.caller, dir, { token, mark: async () => {} })
    expect('error' in prechecked && tokenRuns(prechecked.error, token)).toEqual([])
  })
})
