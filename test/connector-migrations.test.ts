import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PluginCaller } from '../server/connectors/clickup'
import { claimClickup, migrateConnectors } from '../server/connectors/migrations'
import { createRunAction } from '../server/connectors/run'
import { personalRecord } from '../server/connectors/people-store'
import { setServerSetting } from '../server/plugins/settings'
import { rememberedSecrets } from '../server/remembered-secrets'

let dir: string
const saved = process.env.SKD_CONFIG_DIR
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-migrate-'))
  process.env.SKD_CONFIG_DIR = dir
})
afterEach(async () => {
  if (saved === undefined) delete process.env.SKD_CONFIG_DIR
  else process.env.SKD_CONFIG_DIR = saved
  await rm(dir, { recursive: true, force: true })
})

describe('ClickUp owner copy', () => {
  test('a team-off install copies the plugin token into the owner’s slot once', async () => {
    await setServerSetting('clickup-board', 'token', 'pk_owner_token_123456')
    await migrateConnectors(null, dir)
    expect((await personalRecord('owner', 'clickup', dir))?.token).toBe('pk_owner_token_123456')
    expect(rememberedSecrets(dir)).toContain('pk_owner_token_123456')
    await setServerSetting('clickup-board', 'token', 'pk_replaced_token_99999')
    await migrateConnectors(null, dir)
    expect((await personalRecord('owner', 'clickup', dir))?.token).toBe('pk_owner_token_123456')
  })

  test('an install where team mode was ever on copies nothing', async () => {
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ on: false, plugin: 'auth', firstAdmin: 'u-1' }))
    await setServerSetting('clickup-board', 'token', 'pk_owner_token_123456')
    await migrateConnectors('u-1', dir)
    expect(await personalRecord('owner', 'clickup', dir)).toBeUndefined()
  })

  test('the marker is written even with no token, so a later token is never copied', async () => {
    await migrateConnectors(null, dir)
    await setServerSetting('clickup-board', 'token', 'pk_later_token_123456')
    await migrateConnectors(null, dir)
    expect(await personalRecord('owner', 'clickup', dir)).toBeUndefined()
  })
})

describe('ClickUp chats only ever use the token in the person’s own slot', () => {
  const OWNER = { kind: 'open' } as const
  const SERVER = { kind: 'server' } as const
  const OFF = () => ({ on: false, firstAdmin: null })
  const read = { task: '86abc' }

  function plugin() {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const caller: PluginCaller = {
      installed: () => true,
      enabled: () => true,
      capabilities: () => ['personal-token'],
      call: async (_id, method, params) => {
        calls.push({ method, params: params as Record<string, unknown> })
        return method === 'token.check' ? { ok: true, user: { email: 'aiko@kumo.co', username: 'aiko' }, workspace: 'Kumo' } : { markdown: 'task body' }
      },
    }
    return { caller, calls }
  }
  const tokensSent = (calls: Array<{ params: Record<string, unknown> }>) => calls.map(call => [call.params.token ?? null, call.params.personal ?? null])

  test('after an upgrade the owner’s chat carries the copied token, and a later replacement reaches only the queue', async () => {
    const { caller, calls } = plugin()
    const run = createRunAction({ fetch, plugins: async () => caller, dir, mode: OFF })
    await setServerSetting('clickup-board', 'token', 'pk_owner_token_123456')
    await migrateConnectors(null, dir)
    await run('clickup', 'clickup_read_task', read, OWNER)
    await setServerSetting('clickup-board', 'token', 'pk_replaced_token_99999')
    await migrateConnectors(null, dir)
    await run('clickup', 'clickup_read_task', read, OWNER)
    await run('clickup', 'clickup_read_task', read, SERVER)
    expect(tokensSent(calls)).toEqual([['pk_owner_token_123456', true], ['pk_owner_token_123456', true], [null, null]])
  })

  test('where team mode was ever on, the owner connects ClickUp first, and claiming the plugin’s token makes it work', async () => {
    const { caller, calls } = plugin()
    const run = createRunAction({ fetch, plugins: async () => caller, dir, mode: OFF })
    await writeFile(join(dir, 'auth.json'), JSON.stringify({ on: false, plugin: 'auth', firstAdmin: 'u-1' }))
    await setServerSetting('clickup-board', 'token', 'pk_owner_token_123456')
    await migrateConnectors('u-1', dir)
    await expect(run('clickup', 'clickup_read_task', read, OWNER)).rejects.toThrow('Connect ClickUp first')
    expect(calls).toEqual([])
    expect(await claimClickup(caller, 'u-1', dir)).toEqual({ as: 'aiko@kumo.co', what: 'Workspace: Kumo' })
    await run('clickup', 'clickup_read_task', read, OWNER)
    expect(calls.at(-1)?.params).toMatchObject({ token: 'pk_owner_token_123456', personal: true })
  })

  test('a token replaced outside the settings route after the marker exists is never used by a chat', async () => {
    const { caller, calls } = plugin()
    const run = createRunAction({ fetch, plugins: async () => caller, dir, mode: OFF })
    await migrateConnectors(null, dir)
    await setServerSetting('clickup-board', 'token', 'pk_outside_token_123456')
    await migrateConnectors(null, dir)
    await expect(run('clickup', 'clickup_read_task', read, OWNER)).rejects.toThrow('Connect ClickUp first')
    expect(calls).toEqual([])
  })

  test('a call paused after its slot read carries the slot token even if the plugin token changes meanwhile', async () => {
    const { caller, calls } = plugin()
    let resume = () => {}
    const paused = new Promise<void>(resolve => { resume = resolve })
    let reached = false
    const run = createRunAction({ fetch, plugins: async () => { reached = true; await paused; return caller }, dir, mode: OFF })
    await setServerSetting('clickup-board', 'token', 'pk_owner_token_123456')
    await migrateConnectors(null, dir)
    const call = run('clickup', 'clickup_read_task', read, OWNER)
    while (!reached) await Bun.sleep(1)
    await setServerSetting('clickup-board', 'token', 'pk_replaced_token_99999')
    resume()
    await call
    expect(calls.map(entry => entry.method)).toEqual(['task.dossier'])
    expect(calls[0]?.params).toMatchObject({ token: 'pk_owner_token_123456', personal: true })
  })
})
