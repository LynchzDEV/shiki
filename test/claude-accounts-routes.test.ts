import { afterEach, describe, expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { ACCOUNT_CODE_RULE, ACCOUNT_NAME_RULE, createClaudeAccounts } from '../server/claude-accounts'
import { createBotStore, type Bot } from '../server/bots'
import { configDir } from '../server/secrets'
import { turnToken } from '../server/turn-tokens'
import { closeTeamApps, teamApp } from './support/team-app'

const CODE = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789'

afterEach(() => closeTeamApps())

const bot = (id: string, engine: string): Bot => ({
  id, name: id, description: '', kind: 'general', ownerId: 'o', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine, model: null, allowedModels: [],
  instructions: '', starters: [], tools: { read: false, edit: false, web: false }, apps: [], projects: [], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
})

async function admin() {
  const team = await teamApp()
  return { team, cookie: await team.signIn('aiko@kumo.co', 'long-password-1') }
}

describe('Claude account routes', () => {
  test('lists accounts with the bots on each, never the codes', async () => {
    const { team, cookie } = await admin()
    await createClaudeAccounts().add('palm', CODE)
    await createBotStore().save(bot('palm-bot', 'claude:palm'))
    await createBotStore().save(bot('main-bot', 'claude'))
    const response = await team.call('GET', '/api/claude-accounts', { cookie })
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(CODE)
    expect(JSON.parse(text)).toMatchObject({ accounts: [{ name: 'palm', engine: 'claude:palm', bots: [{ id: 'palm-bot', name: 'palm-bot' }] }] })
  })

  test('adds an account from its login code, and adding again replaces the code', async () => {
    const { team, cookie } = await admin()
    const added = await team.call('POST', '/api/claude-accounts', { cookie, body: { name: 'palm', code: CODE } })
    expect(added.status).toBe(200)
    expect(await added.json()).toMatchObject({ account: { name: 'palm', engine: 'claude:palm' } })
    expect(await createClaudeAccounts().token('palm')).toBe(CODE)
    const again = await team.call('POST', '/api/claude-accounts', { cookie, body: { name: 'palm', code: `${CODE}x` } })
    expect(again.status).toBe(200)
    expect(await createClaudeAccounts().token('palm')).toBe(`${CODE}x`)
  })

  test('says what is wrong with a bad name or code', async () => {
    const { team, cookie } = await admin()
    const badName = await team.call('POST', '/api/claude-accounts', { cookie, body: { name: 'Palm Bot', code: CODE } })
    expect(badName.status).toBe(400)
    expect(await badName.json()).toEqual({ error: ACCOUNT_NAME_RULE })
    const badCode = await team.call('POST', '/api/claude-accounts', { cookie, body: { name: 'palm', code: 'sk-ant-api03-not-a-login-code' } })
    expect(badCode.status).toBe(400)
    expect(await badCode.json()).toEqual({ error: ACCOUNT_CODE_RULE })
    const missing = await team.call('POST', '/api/claude-accounts', { cookie, body: {} })
    expect(missing.status).toBe(400)
  })

  test('removes an account and names the bots that now stop', async () => {
    const { team, cookie } = await admin()
    await createClaudeAccounts().add('palm', CODE)
    await createBotStore().save(bot('palm-bot', 'claude:palm'))
    const removed = await team.call('DELETE', '/api/claude-accounts/palm', { cookie })
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ ok: true, stopped: [{ id: 'palm-bot', name: 'palm-bot' }] })
    expect(await createClaudeAccounts().token('palm')).toBeNull()
    expect((await team.call('DELETE', '/api/claude-accounts/palm', { cookie })).status).toBe(404)
  })

  test('members are refused', async () => {
    const team = await teamApp()
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('GET', '/api/claude-accounts', { cookie })).status).toBe(403)
    expect((await team.call('POST', '/api/claude-accounts', { cookie, body: { name: 'mai', code: CODE } })).status).toBe(403)
    expect((await team.call('DELETE', '/api/claude-accounts/palm', { cookie })).status).toBe(403)
    expect(await createClaudeAccounts().list()).toEqual([])
  })

  test('a bot turn is refused, so no bot can add, read or remove accounts', async () => {
    const team = await teamApp()
    await createClaudeAccounts().add('palm', CODE)
    const started = await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })
    const asBot = { bearer: turnToken((await started.json() as { id: string }).id, team.bearer) }
    const read = await team.call('GET', '/api/claude-accounts', asBot)
    expect(read.status).toBe(403)
    expect(await read.json()).toEqual({ error: "Bots can't read or change the cockpit's secrets." })
    expect((await team.call('POST', '/api/claude-accounts', { ...asBot, body: { name: 'evil', code: CODE } })).status).toBe(403)
    expect((await team.call('DELETE', '/api/claude-accounts/palm', asBot)).status).toBe(403)
    expect((await createClaudeAccounts().list()).map(account => account.name)).toEqual(['palm'])
  })

  test('switches the active account, shows it, and goes back to main', async () => {
    const { team, cookie } = await admin()
    await createClaudeAccounts().add('palm', CODE)
    const used = await team.call('PUT', '/api/claude-accounts/active', { cookie, body: { name: 'palm' } })
    expect(used.status).toBe(200)
    const usedText = await used.text()
    expect(usedText).not.toContain(CODE)
    expect(JSON.parse(usedText)).toEqual({ active: 'palm' })
    const listed = await team.call('GET', '/api/claude-accounts', { cookie })
    const listedText = await listed.text()
    expect(listedText).not.toContain(CODE)
    expect(JSON.parse(listedText)).toMatchObject({ active: 'palm' })
    expect(await (await team.call('PUT', '/api/claude-accounts/active', { cookie, body: { name: null } })).json()).toEqual({ active: null })
    expect(await createClaudeAccounts().active()).toBeNull()
  })

  test('main always means the stored login, even next to an old account called main', async () => {
    const { team, cookie } = await admin()
    await writeFile(join(configDir(), 'claude-accounts.json'), JSON.stringify({ accounts: { main: { token: CODE, addedAt: '2026-12-01T00:00:00.000Z' } }, active: null }))
    const used = await team.call('PUT', '/api/claude-accounts/active', { cookie, body: { name: 'main' } })
    expect(await used.json()).toEqual({ active: null })
    expect(await (await team.call('GET', '/api/claude-accounts', { cookie })).json()).toMatchObject({ active: null })
  })

  test('refuses an unknown account and a body without a name', async () => {
    const { team, cookie } = await admin()
    const unknown = await team.call('PUT', '/api/claude-accounts/active', { cookie, body: { name: 'nope' } })
    expect(unknown.status).toBe(400)
    expect(await unknown.json()).toEqual({ error: 'There’s no Claude account called nope.' })
    expect((await team.call('PUT', '/api/claude-accounts/active', { cookie, body: {} })).status).toBe(400)
    expect(await createClaudeAccounts().active()).toBeNull()
  })

  test('won’t remove the active account', async () => {
    const { team, cookie } = await admin()
    await createClaudeAccounts().add('palm', CODE)
    await createClaudeAccounts().use('palm')
    const removed = await team.call('DELETE', '/api/claude-accounts/palm', { cookie })
    expect(removed.status).toBe(409)
    expect(await removed.json()).toEqual({ error: 'This account is active. Switch to another account or main first.' })
    expect(await createClaudeAccounts().token('palm')).toBe(CODE)
  })

  test('members and bot turns can’t switch the active account', async () => {
    const team = await teamApp()
    await createClaudeAccounts().add('palm', CODE)
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('PUT', '/api/claude-accounts/active', { cookie, body: { name: 'palm' } })).status).toBe(403)
    const started = await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:slow' } })
    const asBot = { bearer: turnToken((await started.json() as { id: string }).id, team.bearer) }
    expect((await team.call('PUT', '/api/claude-accounts/active', { ...asBot, body: { name: 'palm' } })).status).toBe(403)
    expect(await createClaudeAccounts().active()).toBeNull()
  })
})
