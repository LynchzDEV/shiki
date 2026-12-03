import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { copyFile, cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { clearPersonal, migrateOwnerSlot, personalRecord, personalSecretValues, readPeople, removePerson, slotOf, updatePersonal, writePersonal } from '../server/connectors/people-store'
import { readConnectorTokens, writeConnector } from '../server/connectors/token-store'
import { finishDriveSignIn } from '../server/connectors/drive'
import type { PluginCaller } from '../server/connectors/clickup'
import { claimClickup } from '../server/connectors/migrations'
import { setServerSetting } from '../server/plugins/settings'
import { createConnected, createRunAction } from '../server/connectors/run'
import { createApprovals } from '../server/app-approvals'
import { finishSlackSignIn } from '../server/connectors/slack'
import { logSecrets, redactAll } from '../server/log-redaction'
import { rememberedSecrets } from '../server/remembered-secrets'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skd-people-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const github = (token: string, by: string | null = 'u-2') => ({ token, as: 'mai', what: '1 repo', by, connectedAt: 1 })
const drive = (refreshToken: string, by: string | null = 'u-1') => ({ clientId: 'cid', clientSecret: 'client-secret-1', refreshToken, accessToken: `access-${refreshToken}`, expiresAt: 2, as: 'aiko@kumo.co', drives: [], by, connectedAt: 1 })

describe('personal connections', () => {
  test('each person keeps their own record in a separate 0600 file', async () => {
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1'), dir)
    await writePersonal('u-3', 'github', github('github_pat_ravi-token-1', 'u-3'), dir)
    expect((await personalRecord('u-2', 'github', dir))?.token).toBe('github_pat_mai-token-1')
    expect((await personalRecord('u-3', 'github', dir))?.token).toBe('github_pat_ravi-token-1')
    expect(await personalRecord('u-4', 'github', dir)).toBeUndefined()
    expect((await stat(join(dir, 'connector-people.json'))).mode & 0o777).toBe(0o600)
    expect(await readConnectorTokens(dir)).toEqual({})
  })

  test('a shared write with the old schema leaves the personal file alone', async () => {
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1'), dir)
    const before = await readFile(join(dir, 'connector-people.json'), 'utf8')
    await writeConnector('github', github('github_pat_shared-token-1', 'u-1'), dir)
    expect(await readFile(join(dir, 'connector-people.json'), 'utf8')).toBe(before)
  })

  test('a reconnect keeps the replaced login redacted after a restart', async () => {
    await writePersonal('u-2', 'github', github('github_pat_mai-old-token-1'), dir)
    await writePersonal('u-2', 'github', github('github_pat_mai-new-token-1'), dir)
    await writePersonal('owner', 'drive', drive('refresh-old-1'), dir)
    await writePersonal('owner', 'drive', drive('refresh-new-1'), dir)
    expect((await readPeople(dir)).retired).toEqual(expect.arrayContaining(['github_pat_mai-old-token-1', 'refresh-old-1', 'access-refresh-old-1']))
    expect((await readPeople(dir)).retired).not.toContain('github_pat_mai-new-token-1')
    const restarted = await mkdtemp(join(tmpdir(), 'skd-people-restart-'))
    const saved = process.env.SKD_CONFIG_DIR
    try {
      await copyFile(join(dir, 'connector-people.json'), join(restarted, 'connector-people.json'))
      process.env.SKD_CONFIG_DIR = restarted
      const shown = redactAll('old log: github_pat_mai-old-token-1 refresh-old-1 access-refresh-old-1', await logSecrets())
      expect(shown).not.toMatch(/mai-old-token|refresh-old-1/)
    } finally {
      if (saved === undefined) delete process.env.SKD_CONFIG_DIR
      else process.env.SKD_CONFIG_DIR = saved
      await rm(restarted, { recursive: true, force: true })
    }
  })

  test('replacing the shared GitHub token keeps the old one redacted after a restart', async () => {
    await writeConnector('github', github('github_pat_shared-old-token-1', 'u-1'), dir)
    await writeConnector('github', github('github_pat_shared-new-token-1', 'u-1'), dir)
    expect((await readPeople(dir)).retired).toContain('github_pat_shared-old-token-1')
    const restarted = await mkdtemp(join(tmpdir(), 'skd-people-restart-'))
    const saved = process.env.SKD_CONFIG_DIR
    try {
      for (const file of ['connector-people.json', 'connector-tokens.json']) await copyFile(join(dir, file), join(restarted, file))
      process.env.SKD_CONFIG_DIR = restarted
      const secrets = await logSecrets()
      expect(secrets).toContain('github_pat_shared-old-token-1')
      expect(redactAll('old log: github_pat_shared-old-token-1', secrets)).toBe('old log: [REDACTED]')
    } finally {
      if (saved === undefined) delete process.env.SKD_CONFIG_DIR
      else process.env.SKD_CONFIG_DIR = saved
      await rm(restarted, { recursive: true, force: true })
    }
  })

  test('a ClickUp claim whose token check fails keeps the rejected token redacted after the plugin token is replaced and the server restarts', async () => {
    const restarted = await mkdtemp(join(tmpdir(), 'skd-people-restart-'))
    const saved = process.env.SKD_CONFIG_DIR
    const rejecting: PluginCaller = { installed: () => true, enabled: () => true, capabilities: () => ['personal-token'], call: async () => { throw new Error("ClickUp didn't accept this token") } }
    try {
      process.env.SKD_CONFIG_DIR = dir
      await setServerSetting('clickup-board', 'token', 'pk_rejected_claim_123456')
      expect(await claimClickup(rejecting, 'u-1', dir)).toHaveProperty('error')
      await setServerSetting('clickup-board', 'token', 'pk_replacement_token_99999')
      await cp(dir, restarted, { recursive: true })
      process.env.SKD_CONFIG_DIR = restarted
      expect(redactAll('claim log: pk_rejected_claim_123456', await logSecrets())).toBe('claim log: [REDACTED]')
    } finally {
      if (saved === undefined) delete process.env.SKD_CONFIG_DIR
      else process.env.SKD_CONFIG_DIR = saved
      await rm(restarted, { recursive: true, force: true })
    }
  })

  test('replacing the ClickUp plugin token keeps the old one redacted after a restart', async () => {
    const restarted = await mkdtemp(join(tmpdir(), 'skd-people-restart-'))
    const saved = process.env.SKD_CONFIG_DIR
    try {
      process.env.SKD_CONFIG_DIR = dir
      await setServerSetting('clickup-board', 'token', 'pk_plugin_old_token_123456')
      await setServerSetting('clickup-board', 'token', 'pk_plugin_new_token_654321')
      await cp(dir, restarted, { recursive: true })
      process.env.SKD_CONFIG_DIR = restarted
      expect(redactAll('old log: pk_plugin_old_token_123456', await logSecrets())).toBe('old log: [REDACTED]')
    } finally {
      if (saved === undefined) delete process.env.SKD_CONFIG_DIR
      else process.env.SKD_CONFIG_DIR = saved
      await rm(restarted, { recursive: true, force: true })
    }
  })

  test('a Drive refresh retires the access token it replaces', async () => {
    await writePersonal('u-2', 'drive', drive('refresh-mai-1'), dir)
    const version = (await personalRecord('u-2', 'drive', dir))!.credentialVersion!
    expect(await updatePersonal('u-2', 'drive', version, record => ({ ...record, accessToken: 'access-fresh-1' }), dir)).toBe(true)
    expect((await readPeople(dir)).retired).toEqual(['access-refresh-mai-1'])
  })

  test('an explicit disconnect retires the tokens, turns the fallback off and bumps the epoch', async () => {
    await writePersonal('owner', 'drive', drive('refresh-owner-1'), dir)
    await clearPersonal('owner', 'drive', dir)
    const people = await readPeople(dir)
    expect(people.people.owner?.drive).toBeUndefined()
    expect(people.people.owner?.fallbackOff).toEqual(['drive'])
    expect(people.people.owner?.disconnectEpoch?.drive).toBe(1)
    expect(people.retired).toContain('refresh-owner-1')
    expect(await personalSecretValues(dir)).toContain('refresh-owner-1')
    await writePersonal('owner', 'drive', drive('refresh-owner-2'), dir)
    expect((await readPeople(dir)).people.owner?.fallbackOff).toEqual([])
  })

  test('a signed-out answer from a call that used the old token never marks the reconnected login signed out', async () => {
    let releaseOld = () => {}
    const oldAnswer = new Promise<void>(resolve => { releaseOld = resolve })
    const sent: Array<{ url: string; authorization: string | null; method: string }> = []
    const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
      const authorization = new Headers(init.headers).get('authorization')
      sent.push({ url: String(url), authorization, method: init.method ?? 'GET' })
      if (authorization === 'Bearer github_pat_mai-old-token-1') {
        await oldAnswer
        return Response.json({ message: 'Bad credentials' }, { status: 401 })
      }
      return Response.json(init.method === 'POST' ? { number: 7, html_url: 'https://github.com/kumo/app/issues/7' } : { items: [] })
    }) as unknown as typeof globalThis.fetch
    const deps = { fetch, plugins: async () => { throw new Error('no plugins here') }, dir, mode: () => ({ on: true, firstAdmin: 'u-1' }) }
    const mai = { kind: 'person', id: 'u-2' } as const
    await writePersonal('u-2', 'github', github('github_pat_mai-old-token-1'), dir)
    const run = createRunAction(deps)
    const searching = run('github', 'github_search', { query: 'renewal' }, mai).then(() => 'answered', (error: unknown) => String(error))
    while (!sent.some(entry => entry.authorization === 'Bearer github_pat_mai-old-token-1')) await Bun.sleep(2)
    await writePersonal('u-2', 'github', github('github_pat_mai-new-token-1'), dir)
    releaseOld()
    expect(await searching).toContain('GitHub is signed out')
    expect(await personalRecord('u-2', 'github', dir)).toMatchObject({ token: 'github_pat_mai-new-token-1' })
    expect((await personalRecord('u-2', 'github', dir))?.failure).toBeUndefined()
    const approvals = createApprovals({ run, connected: createConnected(deps), whose: () => mai })
    const opened = approvals.open({ jobId: 'j1', chatId: 'c1', app: 'github', action: 'github_create_issue', input: { repo: 'kumo/app', title: 'Renewal', body: 'Due soon' }, extra: {}, title: 'Open an issue', target: 'kumo/app', approver: null, test: false })!
    expect(await approvals.decide(opened.id, 'post')).toMatchObject({ state: 'posted' })
    expect(sent.filter(entry => entry.method === 'POST').map(entry => entry.authorization)).toEqual(['Bearer github_pat_mai-new-token-1'])
  })

  test('a person with no login of their own is not connected, so their approval never runs', async () => {
    const deps = { fetch: globalThis.fetch, plugins: async () => { throw new Error('no plugins here') }, dir, mode: () => ({ on: true, firstAdmin: 'u-1' }) }
    const ravi = { kind: 'person', id: 'u-3' } as const
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1'), dir)
    const connected = createConnected(deps)
    expect(await connected('github', ravi)).toBe(false)
    let runs = 0
    const approvals = createApprovals({ run: async () => { runs += 1; return 'posted' }, connected, whose: () => ravi })
    const opened = approvals.open({ jobId: 'j1', chatId: 'c1', app: 'github', action: 'github_create_issue', input: { repo: 'kumo/app', title: 'Renewal', body: 'Due soon' }, extra: {}, title: 'Open an issue', target: 'kumo/app', approver: null, test: false })!
    expect(await approvals.decide(opened.id, 'post')).toMatchObject({ state: 'failed', error: 'GitHub is signed out.' })
    expect(runs).toBe(0)
  })

  test('team mode turning on while an open-mode call reads its login refuses the send instead of using the owner’s login', async () => {
    const sent: Array<string | null> = []
    const fetch = (async (_url: string | URL | Request, init: RequestInit = {}) => {
      sent.push(new Headers(init.headers).get('authorization'))
      return Response.json({ items: [] })
    }) as unknown as typeof globalThis.fetch
    let reads = 0
    const onAfterFirstRead = () => ({ on: reads++ > 0, firstAdmin: 'u-1' })
    await writePersonal('owner', 'github', github('github_pat_aiko-token-1', 'u-1'), dir)
    const run = createRunAction({ fetch, plugins: async () => { throw new Error('no plugins here') }, dir, mode: onAfterFirstRead })
    await expect(run('github', 'github_search', { query: 'renewal' }, { kind: 'open' })).rejects.toThrow('Ask again so Shikidan knows whose GitHub to use')
    expect(sent).toEqual([])
  })

  test('an update applies only to the credential it started from', async () => {
    await writePersonal('u-2', 'drive', drive('refresh-mai-1', 'u-2'), dir)
    const first = (await personalRecord('u-2', 'drive', dir))!.credentialVersion!
    await writePersonal('u-2', 'drive', drive('refresh-mai-2', 'u-2'), dir)
    expect(await updatePersonal('u-2', 'drive', first, record => ({ ...record, accessToken: 'stale-access' }), dir)).toBe(false)
    expect((await personalRecord('u-2', 'drive', dir))?.refreshToken).toBe('refresh-mai-2')
    const second = (await personalRecord('u-2', 'drive', dir))!.credentialVersion!
    expect(await updatePersonal('u-2', 'drive', second, record => ({ ...record, accessToken: 'fresh-access' }), dir)).toBe(true)
    expect((await personalRecord('u-2', 'drive', dir))?.accessToken).toBe('fresh-access')
  })

  test('reading the shared file remembers its tokens, so provider text echoing one is redacted', async () => {
    const token = `github_pat_shared-disk-${crypto.randomUUID()}`
    await writeFile(join(dir, 'connector-tokens.json'), JSON.stringify({ github: github(token, 'u-1') }))
    expect((await readConnectorTokens(dir)).github?.token).toBe(token)
    expect(rememberedSecrets(dir)).toContain(token)
  })

  test('removing a person forgets their slot and keeps their tokens redacted', async () => {
    await writePersonal('u-2', 'github', github('github_pat_mai-token-1'), dir)
    await removePerson('u-2', dir)
    expect((await readPeople(dir)).people['u-2']).toBeUndefined()
    expect(await personalSecretValues(dir)).toContain('github_pat_mai-token-1')
  })

  test('the owner slot is the same with team mode off or on', () => {
    expect(slotOf('u-1', 'u-1')).toBe('owner')
    expect(slotOf('owner', null)).toBe('owner')
    expect(slotOf('u-2', 'u-1')).toBe('u-2')
  })
})

describe('owner migration', () => {
  test('copies the owner’s own shared GitHub and Drive once, not Slack or another admin’s', async () => {
    await writeConnector('github', github('github_pat_shared-owner-1', 'u-1'), dir)
    await writeConnector('drive', drive('refresh-shared-1', null), dir)
    await writeConnector('slack', { token: 'xoxb-shared-1', team: 'Kumo', url: 'kumo.slack.com', as: '@shikidan', by: 'u-1', connectedAt: 1 }, dir)
    await migrateOwnerSlot('u-1', dir)
    const owner = (await readPeople(dir)).people.owner
    expect(owner?.github?.token).toBe('github_pat_shared-owner-1')
    expect(owner?.drive?.refreshToken).toBe('refresh-shared-1')
    expect(owner?.slack).toBeUndefined()
    const once = await readFile(join(dir, 'connector-people.json'), 'utf8')
    await migrateOwnerSlot('u-1', dir)
    expect(await readFile(join(dir, 'connector-people.json'), 'utf8')).toBe(once)
    expect((await readConnectorTokens(dir)).github?.token).toBe('github_pat_shared-owner-1')
  })

  test('a shared record made by another admin is not copied', async () => {
    await writeConnector('github', github('github_pat_kenji-1', 'u-4'), dir)
    await migrateOwnerSlot('u-1', dir)
    expect((await readPeople(dir)).people.owner?.github).toBeUndefined()
    expect((await readPeople(dir)).migratedAt).not.toBeNull()
  })
})

describe('a credential Shikidan receives is retired on disk before the next call', () => {
  let previous: string | undefined
  beforeEach(() => {
    previous = process.env.SKD_CONFIG_DIR
    process.env.SKD_CONFIG_DIR = dir
  })
  afterEach(async () => {
    await closeTeamApps()
    process.env.SKD_CONFIG_DIR = previous
  })

  const retiredOnDisk = (at: string): string[] => {
    try { return (JSON.parse(readFileSync(join(at, 'connector-people.json'), 'utf8')) as { retired: string[] }).retired } catch { return [] }
  }

  test('Drive tokens from a sign-in whose drive list then fails', async () => {
    const access = `ya29.exchange-${crypto.randomUUID()}`
    const refresh = `1//refresh-${crypto.randomUUID()}`
    let atUserInfo: string[] = []
    const google = (async (url: string | URL | Request) => {
      const at = String(url)
      if (at.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600 })
      if (at.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
        atUserInfo = retiredOnDisk(dir)
        return Response.json({ email: 'aiko@kumo.co' })
      }
      return new Response('{}', { status: 500 })
    }) as unknown as typeof fetch
    const pending = { clientId: 'cid', clientSecret: 'client-secret-1', verifier: 'verifier-1', by: 'u-1' }
    expect(await finishDriveSignIn({ code: 'the-code', pending, port: 7798 }, { fetch: google })).toMatchObject({ error: 'Google refused the sign-in.' })
    expect(atUserInfo).toEqual(expect.arrayContaining([access, refresh]))
    expect(retiredOnDisk(dir)).toEqual(expect.arrayContaining([access, refresh]))
  })

  test('a refreshed Drive access token whose save loses the version check', async () => {
    const fresh = `ya29.fresh-${crypto.randomUUID()}`
    await writePersonal('u-2', 'drive', drive(`refresh-${crypto.randomUUID()}`, 'u-2'), dir)
    const google = (async (url: string | URL | Request) => {
      if (!String(url).startsWith('https://oauth2.googleapis.com/token')) return Response.json({ files: [] })
      await writePersonal('u-2', 'drive', drive(`refresh-${crypto.randomUUID()}`, 'u-2'), dir)
      return Response.json({ access_token: fresh, expires_in: 3600 })
    }) as unknown as typeof fetch
    const run = createRunAction({ fetch: google, plugins: async () => { throw new Error('no plugins here') }, dir, mode: () => ({ on: true, firstAdmin: 'u-1' }) })
    await run('drive', 'drive_search', { query: 'renewal' }, { kind: 'person', id: 'u-2' })
    expect((await personalRecord('u-2', 'drive', dir))?.accessToken).not.toBe(fresh)
    expect(retiredOnDisk(dir)).toContain(fresh)
  })

  test('failed shared GitHub and Slack candidates', async () => {
    const githubToken = `github_pat_shared-${crypto.randomUUID()}`
    const slackToken = `xoxb-shared-${crypto.randomUUID()}`
    const atCheck: Record<string, string[]> = {}
    let team: TeamApp | undefined
    team = await teamApp({ fetch: (async (url: string | URL | Request) => {
      const at = String(url)
      if (at.startsWith('https://api.github.com/')) {
        atCheck.github = retiredOnDisk(team!.dir)
        return Response.json({ message: 'Bad credentials' }, { status: 401 })
      }
      if (at.startsWith('https://slack.com/api/auth.test')) {
        atCheck.slack = retiredOnDisk(team!.dir)
        return Response.json({ ok: false, error: 'invalid_auth' })
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    expect((await team.call('POST', '/api/connectors/github', { cookie: aiko, body: { token: githubToken, roles: [] } })).status).toBe(400)
    expect((await team.call('POST', '/api/connectors/slack', { cookie: aiko, body: { token: slackToken, roles: [] } })).status).toBe(400)
    expect(atCheck).toEqual({ github: expect.arrayContaining([githubToken]), slack: expect.arrayContaining([slackToken]) })
    expect(retiredOnDisk(team.dir)).toEqual(expect.arrayContaining([githubToken, slackToken]))
  })

  test('a personal GitHub candidate and a personal Slack sign-in token', async () => {
    const githubToken = `github_pat_mine-${crypto.randomUUID()}`
    const slackToken = `xoxp-mine-${crypto.randomUUID()}`
    const atCheck: Record<string, string[]> = {}
    let team: TeamApp | undefined
    team = await teamApp({ fetch: (async (url: string | URL | Request) => {
      atCheck.github = retiredOnDisk(team!.dir)
      return String(url).startsWith('https://api.github.com/') ? Response.json({ message: 'Bad credentials' }, { status: 401 }) : new Response('{}', { status: 404 })
    }) as unknown as typeof fetch })
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    expect((await team.call('POST', '/api/connectors/mine/github', { cookie: mai, body: { token: githubToken } })).status).toBe(400)
    expect(atCheck.github).toEqual(expect.arrayContaining([githubToken]))
    const slack = (async (url: string | URL | Request) => {
      if (String(url).endsWith('/oauth.v2.access')) return Response.json({ ok: true, authed_user: { access_token: slackToken } })
      atCheck.slack = retiredOnDisk(team!.dir)
      return Response.json({ ok: false, error: 'invalid_auth' })
    }) as unknown as typeof fetch
    expect(await finishSlackSignIn({ code: 'the-code', clientId: 'cid', clientSecret: 'secret-1', redirectUri: 'http://127.0.0.1:7798/connect/slack/callback' }, { fetch: slack })).toMatchObject({ token: slackToken })
    expect(atCheck.slack).toEqual(expect.arrayContaining([slackToken]))
  })
})
