import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectorSignedOut, externalText } from '../server/connectors/catalog'
import { clickupAction, clickupPreCheck, clickupQuickStatus, clickupStatus, createClickupStatusCache, type PluginCaller } from '../server/connectors/clickup'
import { markFailure, readConnectorTokens } from '../server/connectors/token-store'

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
