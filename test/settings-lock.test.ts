import { describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Elysia } from 'elysia'

import { createBotStore } from '../server/bots'
import { SettingsFrozen, freezeSettings, settingsScope, settingsWrite, withSettingsLock } from '../server/settings-lock'

const bot = (id: string) => ({
  id, name: id, description: '', kind: 'general', ownerId: 'owner', presetId: null, look: { kind: 'mochi', palette: 'paper' },
  engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false },
  apps: [], projects: [], roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
})

describe('settings lock', () => {
  test('a store write inside a request without the lock throws', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skd-lock-'))
    const app = new Elysia().use(settingsScope).post('/unlocked', async () => {
      try { await createBotStore(base).save(bot('loose')); return 'saved' } catch (error) { return (error as Error).message }
    }).post('/locked', () => withSettingsLock(async () => { await createBotStore(base).save(bot('held')); return 'saved' }))
    expect(await (await app.handle(new Request('http://localhost/unlocked', { method: 'POST' }))).text()).toBe('A settings write ran outside the settings lock.')
    expect(await (await app.handle(new Request('http://localhost/locked', { method: 'POST' }))).text()).toBe('saved')
    expect(await createBotStore(base).get('loose')).toBeNull()
  })

  test('a write outside any request takes the lock itself', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skd-lock-'))
    await createBotStore(base).save(bot('fixture'))
    expect((await createBotStore(base).get('fixture'))?.id).toBe('fixture')
  })

  test('the lock is re-entrant and runs one holder at a time', async () => {
    const order: string[] = []
    const first = withSettingsLock(async () => {
      order.push('first in')
      await withSettingsLock(async () => { order.push('nested') })
      await Bun.sleep(20)
      order.push('first out')
    })
    const second = withSettingsLock(async () => { order.push('second') })
    await Promise.all([first, second])
    expect(order).toEqual(['first in', 'nested', 'first out', 'second'])
  })

  test('a frozen config folder refuses every write except the approval being applied', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skd-lock-'))
    freezeSettings(base, () => 'sa-stuck')
    await expect(withSettingsLock(() => createBotStore(base).save(bot('blocked')))).rejects.toBeInstanceOf(SettingsFrozen)
    expect((await withSettingsLock(() => createBotStore(base).save(bot('applier')), 'sa-stuck')).id).toBe('applier')
    freezeSettings(base, () => null)
    expect(await settingsWrite(base, async () => 'free')).toBe('free')
  })

  test('a frozen write inside a request answers 503 with the retry command', async () => {
    const base = await mkdtemp(join(tmpdir(), 'skd-lock-'))
    freezeSettings(base, () => 'sa-stuck')
    const app = new Elysia().use(settingsScope).post('/edit', () => withSettingsLock(() => createBotStore(base).save(bot('x'))))
    const response = await app.handle(new Request('http://localhost/edit', { method: 'POST' }))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'A change is half-applied. Fix it with shiki approvals retry sa-stuck' })
  })
})
