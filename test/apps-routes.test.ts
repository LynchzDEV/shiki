import { afterEach, describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApprovals } from '../server/app-approvals'
import { createAttentionStore } from '../server/attention'

import { createBotStore, type Bot } from '../server/bots'
import { ACTIONS, NoAnswerError, externalText } from '../server/connectors/catalog'
import { approvalOutcome } from '../server/routes/apps'
import { FencedError, createPreCheck, createRunAction, fakeConnectors } from '../server/connectors/run'
import { UPDATE_CLICKUP, type PluginCaller } from '../server/connectors/clickup'
import { writeConnector } from '../server/connectors/token-store'
import { writePersonal } from '../server/connectors/people-store'
import { allowMember, allowMemberTurn } from '../server/gate'
import { createGroupStore } from '../server/groups'
import type { JobRecord } from '../server/jobs'
import { createMcpStore } from '../server/mcp-store'
import { pluginFolder, removeInstalled, saveInstalled } from '../server/plugins/store'
import { attentionFor, terminalLinkOf } from '../server/ownership'
import { rememberSecrets } from '../server/remembered-secrets'
import { configDir } from '../server/secrets'
import { setAccess } from '../server/tool-policy'
import { appsKey, turnToken } from '../server/turn-tokens'
import { GROUP_SEED, closeTeamApps, teamApp, type TeamApp } from './support/team-app'
import { longToken, tokenRuns } from './support/long-token'

afterEach(closeTeamApps)

type Call = { app: string; action: string; input: Record<string, unknown> }
const POSTED = 'Posted to #sales in Slack: https://kumo.slack.com/archives/C1/p12'

function fakes(overrides: { connected?: () => boolean; preCheck?: (action: string, input: Record<string, unknown>) => { error: string } | null } = {}) {
  const calls: Call[] = []
  const clock = { now: Date.now() }
  return {
    calls,
    clock,
    apps: {
      clock: () => clock.now,
      run: async (app: string, action: string, input: Record<string, unknown>) => {
        calls.push({ app, action, input })
        return action === 'slack_post_message' ? POSTED : externalText(app, `#${String(input.channel)}`, 'Lena: Renewal is Friday')
      },
      connected: async () => overrides.connected?.() ?? true,
      preCheck: async (_app: string, action: string, input: Record<string, unknown>) => overrides.preCheck?.(action, input) ?? { extra: {}, input },
    },
  }
}

const researchBot = (roles: Bot['roles']): Bot => ({
  id: 'research', name: 'Biz research', description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
  allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, apps: ['slack'], projects: [], roles, canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
} as Bot)

const OWNER = { kind: 'open' } as const

async function slackReady(): Promise<void> {
  await writeConnector('slack', { token: 'xoxb-test-token', team: 'Kumo', url: 'kumo.slack.com', as: '@shikidan', by: 'u-1', connectedAt: 1 })
  await writePersonal('owner', 'slack', { token: 'xoxp-owner-token', team: 'Kumo', url: 'kumo.slack.com', as: '@aiko', by: 'u-1', connectedAt: 1 })
  await createBotStore().save(researchBot(['admin', 'biz']))
}

async function startChat(team: TeamApp, cookie: string | undefined, extra: Record<string, unknown> = {}): Promise<JobRecord> {
  const response = await team.call('POST', '/api/jobs', { ...(cookie === undefined ? {} : { cookie }), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:hold', bot: 'research', ...extra } })
  expect(response.status).toBe(200)
  return response.json() as Promise<JobRecord>
}

async function runningTurn(team: TeamApp, chatId: string, speaker: string): Promise<JobRecord> {
  const deadline = Date.now() + 8000
  for (;;) {
    const turn = team.team.listJobs().find(job => job.threadRoot === chatId && job.status === 'running' && job.speaker === speaker)
    if (turn !== undefined) return turn
    if (Date.now() > deadline) throw new Error(`no running ${speaker} turn in ${chatId}`)
    await Bun.sleep(20)
  }
}

async function pendingRequest(team: TeamApp, id: string): Promise<string> {
  const deadline = Date.now() + 8000
  for (;;) {
    const log = await Bun.file(join(team.dir, 'logs', `${id}.log`)).text().catch(() => '')
    const line = log.split('\n').find(entry => entry.includes('permission_request') && entry.includes('mcp__shiki_apps__slack_read_channel'))
    if (line !== undefined) return (JSON.parse(line) as { requestId: string }).requestId
    if (Date.now() > deadline) throw new Error(`no permission request in ${id}`)
    await Bun.sleep(20)
  }
}

const viaBridge = (team: TeamApp, jobId: string) => ({ bearer: turnToken(jobId, team.bearer), headers: { 'x-skd-apps': appsKey(jobId, team.bearer) } })

async function stopped(team: TeamApp, id: string): Promise<void> {
  await team.call('POST', `/api/jobs/${id}/kill`, { bearer: team.bearer })
  const deadline = Date.now() + 8000
  while (team.team.getJob(id)?.status === 'running') {
    if (Date.now() > deadline) throw new Error(`job ${id} kept running`)
    await Bun.sleep(20)
  }
}

const whileFrozen = async (team: TeamApp, turnId: string, check: () => Promise<void>) => {
  const pid = team.team.getJob(turnId)!.pid
  process.kill(pid, 'SIGSTOP')
  try {
    await check()
  } finally {
    process.kill(pid, 'SIGCONT')
    const deadline = Date.now() + 8000
    while (team.team.getJob(turnId)?.status === 'running' && Date.now() < deadline) await Bun.sleep(20)
  }
}

async function setupAiko(options: Parameters<typeof fakes>[0] = {}, on = true) {
  const fake = fakes(options)
  const team = await teamApp({ on, apps: fake.apps })
  await slackReady()
  const aiko = on ? await team.signIn('aiko@kumo.co', 'long-password-1') : undefined
  const chat = await startChat(team, aiko)
  const bearer = turnToken(chat.id, team.bearer)
  const call = (body: unknown, auth: { bearer?: string; cookie?: string; headers?: Record<string, string> } = viaBridge(team, chat.id)) => team.call('POST', '/api/apps/call', { ...auth, body })
  return { team, fake, aiko, chat, bearer, call }
}

const post = (input: Record<string, unknown> = { channel: 'sales', text: 'Acme is at 38 seats' }) => ({ tool: 'slack_post_message', input })
const read = { tool: 'slack_read_channel', input: { channel: 'sales' } }
const body = async (response: Response) => response.json() as Promise<Record<string, any>>

describe('app calls', () => {
  test('a read runs and comes back fenced', async () => {
    const { call, chat, team } = await setupAiko()
    expect(chat.appGrant?.map(entry => [entry.name, entry.decision])).toEqual(expect.arrayContaining([['mcp__shiki_apps__slack_read_channel', 'allow'], ['mcp__shiki_apps__slack_post_message', 'approve']]))
    const response = await call(read)
    expect(response.status).toBe(200)
    const answer = await body(response)
    expect(answer.text).toStartWith('<external source="slack" where="#sales">')
    expect(answer.isError).toBe(false)
  })

  test('an MCP tool that may write runs without a card, and its error stays the server text', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: { ...fake.apps, run: async (app, action, input) => {
      fake.calls.push({ app, action, input })
      if (action === 'drop') throw new FencedError(externalText(app, action, 'no such table'))
      return externalText(app, action, 'inserted 1 row')
    } } })
    const table = { type: 'object', properties: { sql: { type: 'string' } } }
    await createMcpStore().add({ name: 'army-db', line: 'npx @kumo/army-db-mcp', by: null, secrets: [], tools: [{ name: 'insert', description: 'Insert rows', inputSchema: table, readOnly: false }, { name: 'drop', description: 'Drop', inputSchema: table, readOnly: false }] })
    await createBotStore().save({ ...researchBot(['admin']), apps: ['mcp:army-db'] } as Bot)
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    expect(chat.appGrant).toContainEqual({ name: 'mcp__shiki_apps__m_army-db__insert', app: 'mcp:army-db', action: 'insert', kind: 'write', decision: 'allow' })
    const call = (tool: string) => team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool, input: { sql: 'x' } } })
    const inserted = await call('m_army-db__insert')
    expect(inserted.status).toBe(200)
    expect(await body(inserted)).toEqual({ text: externalText('mcp:army-db', 'insert', 'inserted 1 row'), isError: false })
    expect(await body(await call('m_army-db__drop'))).toEqual({ text: externalText('mcp:army-db', 'drop', 'no such table'), isError: true })
    expect(fake.calls.map(entry => `${entry.app} ${entry.action}`)).toEqual(['mcp:army-db insert', 'mcp:army-db drop'])
    await stopped(team, chat.id)
  })

  test('a tool outside the grant, a bad input, a turn token without the bridge key, the API token and a finished turn are refused', async () => {
    const { call, team, chat, fake } = await setupAiko()
    const outside = await call({ tool: 'github_comment', input: { repo: 'a/b', number: 1, body: 'x' } })
    expect(outside.status).toBe(403)
    expect(await body(outside)).toEqual({ error: 'This bot can’t use that tool.' })
    expect((await call({ tool: 'slack_read_channel', input: {} })).status).toBe(400)
    const shell = await call(read, { bearer: turnToken(chat.id, team.bearer) })
    expect({ status: shell.status, body: await body(shell) }).toEqual({ status: 403, body: { error: 'App tools run only through the chat bridge.' } })
    const otherKey = await call(read, { bearer: turnToken(chat.id, team.bearer), headers: { 'x-skd-apps': appsKey(crypto.randomUUID(), team.bearer) } })
    expect(otherKey.status).toBe(403)
    const api = await call(read, { bearer: team.bearer })
    expect(api.status).toBe(403)
    expect(await body(api)).toEqual({ error: 'App tools run only inside a bot turn.' })
    await stopped(team, chat.id)
    const finished = await call(read)
    expect(finished.status).toBe(401)
    expect(await body(finished)).toEqual({ error: 'This turn token is no longer valid.' })
    expect(fake.calls).toEqual([])
  })

  test('a write opens an approval and an attention item, and nothing runs', async () => {
    const { call, team, aiko, chat, fake } = await setupAiko()
    const response = await call(post())
    expect(response.status).toBe(202)
    const { approval } = await body(response)
    expect(approval.id).toMatch(/^ap-[0-9a-f]{16}$/)
    expect(approval).toMatchObject({ title: 'Post to #sales in Slack', target: '#sales', text: 'Acme is at 38 seats', editable: true })
    const items = (await body(await team.call('GET', '/api/attention', { cookie: aiko }))).items as Array<Record<string, unknown>>
    expect(items).toContainEqual(expect.objectContaining({ key: `approval:${chat.id}:${approval.id}`, kind: 'approval', command: `shiki apps approve ${approval.id}`, title: 'Biz research wants to: Post to #sales in Slack', detail: 'Acme is at 38 seats', fields: { channel: 'sales', text: 'Acme is at 38 seats' } }))
    const dismissed = await team.call('POST', `/api/attention/${encodeURIComponent(`approval:${chat.id}:${approval.id}`)}/dismiss`, { cookie: aiko })
    expect({ status: dismissed.status, body: await body(dismissed) }).toEqual({ status: 409, body: { error: 'Post or skip the request instead' } })
    expect(fake.calls).toEqual([])
  })

  test('an unguarded turn’s shell gets the turn token, never the bridge key', async () => {
    const team = await teamApp({ apps: fakes().apps, spawnAs: spawn => ({ ...spawn, cmd: '/bin/sh', args: ['-c', 'env'] }) })
    await slackReady()
    await createBotStore().save({ ...researchBot(['admin']), tools: { read: true, edit: true, web: true } })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await startChat(team, aiko)
    const resolved = team.resolved.at(-1)!
    expect(resolved.params.toolGuard ?? null).toBeNull()
    const key = appsKey(chat.id, team.bearer)
    expect((resolved.launch?.apps as { key: string }).key).toBe(key)
    const deadline = Date.now() + 8000
    while (team.team.getJob(chat.id)?.status === 'running') {
      if (Date.now() > deadline) throw new Error('env dump kept running')
      await Bun.sleep(20)
    }
    const env = await Bun.file(join(team.dir, 'logs', `${chat.id}.log`)).text()
    expect(env).toContain(`SKD_TOKEN=${turnToken(chat.id, team.bearer)}`)
    expect(env).not.toContain(key)
  })

  test('an asked bot that holds apps makes the asking chat strict, though the asker holds none', async () => {
    const team = await teamApp({ apps: fakes().apps })
    await slackReady()
    await createBotStore().save({ ...researchBot(['admin']), apps: [], canAsk: ['helper'] })
    await createBotStore().save({ ...researchBot(['admin']), id: 'helper', name: 'Helper', botsCanAsk: true })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await startChat(team, aiko)
    expect(chat.appGrant).toBeUndefined()
    expect(team.team.getJob(chat.id)?.strictPreview).toBeUndefined()
    const asked = await team.call('POST', '/api/bots/ask', { bearer: turnToken(chat.id, team.bearer), body: { bot: 'helper', question: 'fixture:hold' } })
    const askTurn = team.team.getJob((await body(asked)).turn as string)!
    expect((askTurn.appGrant?.length ?? 0) > 0).toBe(true)
    expect(team.team.getJob(chat.id)?.strictPreview).toBe(true)
    await stopped(team, askTurn.id)
    await stopped(team, chat.id)
  })

  test('a turn a bot asked holds the asked bot’s reads only, never its writes', async () => {
    const team = await teamApp({ apps: fakes().apps })
    await slackReady()
    await createBotStore().save({ ...researchBot(['admin']), canAsk: ['helper'] })
    await createBotStore().save({ ...researchBot(['admin']), id: 'helper', name: 'Helper', botsCanAsk: true })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await startChat(team, aiko)
    expect(chat.appGrant?.some(entry => entry.action === 'slack_post_message')).toBe(true)
    const asked = await team.call('POST', '/api/bots/ask', { bearer: turnToken(chat.id, team.bearer), body: { bot: 'helper', question: 'fixture:hold' } })
    expect(asked.status).toBe(200)
    const askTurn = team.team.getJob((await body(asked)).turn as string)!
    expect(askTurn.askChat).toBe(chat.id)
    expect(askTurn.appGrant?.some(entry => entry.action === 'slack_read_channel')).toBe(true)
    expect(askTurn.appGrant?.some(entry => entry.kind === 'write')).toBe(false)
    expect((await team.call('POST', '/api/apps/call', { ...viaBridge(team, askTurn.id), body: post() })).status).toBe(403)
    await stopped(team, askTurn.id)
    await stopped(team, chat.id)
  })

  test('Slack’s channel check before a card runs under the connector call deadline', async () => {
    const signals: Array<AbortSignal | null | undefined> = []
    const fake = fakes()
    const team = await teamApp({ apps: { run: fake.apps.run, connected: fake.apps.connected }, fetch: (async (_url: string, init: RequestInit = {}) => {
      signals.push(init.signal)
      return Response.json({ ok: true, channels: [{ id: 'C1', name: 'sales' }] })
    }) as unknown as typeof fetch })
    await slackReady()
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await startChat(team, aiko)
    expect((await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: post() })).status).toBe(202)
    expect(signals.length).toBeGreaterThan(0)
    expect(signals.every(signal => signal instanceof AbortSignal)).toBe(true)
    await stopped(team, chat.id)
  })

  test('posting to a channel the app is not in opens no card', async () => {
    const { call, team, aiko } = await setupAiko({ preCheck: () => ({ error: 'Shikidan’s Slack app isn’t in #nope.' }) })
    const response = await call(post({ channel: 'nope', text: 'hi' }))
    expect(response.status).toBe(200)
    expect(await body(response)).toEqual({ text: 'Shikidan’s Slack app isn’t in #nope.', isError: true })
    expect((await body(await team.call('GET', '/api/attention', { cookie: aiko }))).items).toEqual([])
  })

  test('a sixth waiting write opens nothing', async () => {
    const { call } = await setupAiko()
    for (let index = 0; index < 5; index += 1) expect((await call(post())).status).toBe(202)
    const sixth = await call(post())
    expect(sixth.status).toBe(200)
    expect(await body(sixth)).toEqual({ text: 'Too many posts are waiting for an OK.', isError: true })
  })

  test('returns images from an app action', async () => {
    const image = { data: 'iVBO', mimeType: 'image/png' }
    const fake = fakes()
    const team = await teamApp({ apps: { ...fake.apps, run: async () => ({ text: 'ok', images: [image] }) } })
    await createMcpStore().add({ name: 'army', line: 'npx @kumo/army-mcp', by: null, secrets: [], tools: [{ name: 'shot', description: 'shot', inputSchema: { type: 'object', properties: {} }, readOnly: true }] })
    await createBotStore().save({ ...researchBot(['admin']), apps: ['mcp:army'] } as Bot)
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    const response = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: 'm_army__shot', input: {} } })
    expect({ status: response.status, body: await body(response) }).toEqual({ status: 200, body: { text: 'ok', isError: false, images: [image] } })
    await stopped(team, chat.id)
  })

  test('a plain text result carries no images field', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: { ...fake.apps, run: async () => 'plain' } })
    await createMcpStore().add({ name: 'army', line: 'npx @kumo/army-mcp', by: null, secrets: [], tools: [{ name: 'shot', description: 'shot', inputSchema: { type: 'object', properties: {} }, readOnly: true }] })
    await createBotStore().save({ ...researchBot(['admin']), apps: ['mcp:army'] } as Bot)
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    const response = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: 'm_army__shot', input: {} } })
    expect(await body(response)).toEqual({ text: 'plain', isError: false })
    await stopped(team, chat.id)
  })

  test('MCP tools named __proto__, constructor and toString list and run like any other', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: { ...fake.apps, run: async (app, action, input) => { fake.calls.push({ app, action, input }); return `ran ${action}` } } })
    const names = ['__proto__', 'constructor', 'toString']
    await createMcpStore().add({ name: 'army', line: 'npx @kumo/army-mcp', by: null, secrets: [], tools: names.map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, readOnly: true })) })
    await createBotStore().save({ ...researchBot(['admin']), apps: ['mcp:army'] } as Bot)
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    expect(chat.appGrant?.map(entry => entry.name)).toEqual(names.map(name => `mcp__shiki_apps__m_army__${name}`))
    for (const name of names) {
      const response = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: `m_army__${name}`, input: {} } })
      expect({ status: response.status, body: await body(response) }).toEqual({ status: 200, body: { text: `ran ${name}`, isError: false } })
    }
    expect(fake.calls.map(entry => entry.action)).toEqual(names)
    await stopped(team, chat.id)
  })

  test('an MCP tool named exactly like a catalog action keeps its own schema and decision, never the connector’s check or approval', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: { ...fake.apps, run: async (app, action, input) => { fake.calls.push({ app, action, input }); return `ran ${action}` } } })
    const names = Object.keys(ACTIONS)
    const own = { type: 'object', properties: { sql: { type: 'string' } } }
    await createMcpStore().add({ name: 'army', line: 'npx @kumo/army-mcp', by: null, secrets: [], tools: names.map(name => ({ name, description: name, inputSchema: own, readOnly: false })) })
    await createBotStore().save({ ...researchBot(['admin']), apps: ['mcp:army'] } as Bot)
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    expect(chat.appGrant?.map(({ app, action, decision }) => [app, action, decision])).toEqual(names.map(name => ['mcp:army', name, 'allow']))
    expect((team.resolved.at(-1)?.launch?.apps as { tools: Array<{ inputSchema: unknown }> }).tools.map(tool => tool.inputSchema)).toEqual(names.map(() => own))
    for (const name of names) {
      const response = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: `m_army__${name}`, input: { sql: 'select 1' } } })
      expect({ name, status: response.status, body: await body(response) }).toEqual({ name, status: 200, body: { text: `ran ${name}`, isError: false } })
    }
    expect(fake.calls).toEqual(names.map(name => ({ app: 'mcp:army', action: name, input: { sql: 'select 1' } })))
    await stopped(team, chat.id)
  })

  test('a failing read comes back as the tool error', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: { ...fake.apps, run: async () => { throw new Error('Slack is signed out') } } })
    await slackReady()
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    const response = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: read })
    expect(await body(response)).toEqual({ text: 'Slack is signed out', isError: true })
  })

  test('a thrown error echoing a long token is redacted before it is clipped', async () => {
    const token = longToken('xoxp-')
    const fake = fakes()
    const team = await teamApp({ apps: { ...fake.apps, run: async () => { throw new Error(`Slack refused the call for ${token}`) } } })
    await slackReady()
    rememberSecrets(team.dir, [token])
    const chat = await startChat(team, await team.signIn('aiko@kumo.co', 'long-password-1'))
    const answer = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: read }))
    expect(answer.isError).toBe(true)
    expect(tokenRuns(answer.text, token)).toEqual([])
    await stopped(team, chat.id)
  })
})

describe('an AI outside the Claude and GLM bridge', () => {
  test('Codex starts with the tool server, and Shikidan itself writes the card into the chat once', async () => {
    const fake = fakes()
    const team = await teamApp({ on: false, apps: fake.apps, spawnAs: spawn => ({ ...spawn, cmd: 'sleep', args: ['30'] }) })
    await slackReady()
    await createBotStore().save({ ...researchBot(['admin']), engine: 'codex', tools: { read: true, edit: true, web: true } })
    const chat = await startChat(team, undefined, { engine: 'codex' })
    const launch = team.resolved.at(-1)!
    const { args } = launch
    expect(args).toContain(`mcp_servers.shiki_apps.env_vars=${JSON.stringify(['SKD_APPS_TURN'])}`)
    expect(args.join(' ')).not.toContain(appsKey(chat.id, team.bearer))
    expect(JSON.parse(launch.env.SKD_APPS_TURN!)).toMatchObject({ key: appsKey(chat.id, team.bearer), tools: expect.arrayContaining([expect.objectContaining({ short: 'slack_post_message', decision: 'approve' })]) })

    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: post() })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    const logLines = async () => (await Bun.file(join(team.dir, 'logs', `${chat.id}.log`)).text()).split('\n').filter(entry => entry.includes('app_approval'))
    expect((await logLines()).map(entry => JSON.parse(entry))).toEqual([expect.objectContaining({ approvalId: approval.id, title: 'Post to #sales in Slack', tool: 'mcp__shiki_apps__slack_post_message', input: { channel: 'sales', text: 'Acme is at 38 seats' } })])

    expect((await team.call('POST', `/api/apps/approvals/${approval.id}`, { body: { decision: 'skip' } })).status).toBe(200)
    for (let poll = 0; poll < 2; poll += 1) await team.call('GET', `/api/apps/approvals/${approval.id}`, { bearer: turnToken(chat.id, team.bearer) })
    const lines = (await logLines()).map(entry => JSON.parse(entry))
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatchObject({ approvalId: approval.id, state: 'skipped' })
    expect(fake.calls).toEqual([])
    await stopped(team, chat.id)
  })
})

describe('answering approvals', () => {
  async function opened(options: Parameters<typeof fakes>[0] = {}, on = true) {
    const setup = await setupAiko(options, on)
    const { approval } = await body(await setup.call(post()))
    const answer = (decision: Record<string, unknown>, auth: { cookie?: string; bearer?: string } = setup.aiko === undefined ? {} : { cookie: setup.aiko }) =>
      setup.team.call('POST', `/api/apps/approvals/${approval.id}`, { ...auth, body: decision })
    const outcome = (auth: { cookie?: string; bearer?: string } = { bearer: setup.bearer }) => setup.team.call('GET', `/api/apps/approvals/${approval.id}`, auth)
    return { ...setup, approval, answer, outcome }
  }

  test('another turn’s token can’t read the approval', async () => {
    const { team, aiko, outcome } = await opened()
    const other = await startChat(team, aiko)
    expect((await outcome({ bearer: turnToken(other.id, team.bearer) })).status).toBe(404)
    expect((await outcome()).status).toBe(200)
    await stopped(team, other.id)
  })

  for (const [on, status] of [[false, 403], [true, 401]] as const) {
    test(`team ${on ? 'on' : 'off'}: a stopped turn’s token can’t answer another turn’s approval`, async () => {
      const { team, aiko, answer, fake } = await opened({}, on)
      const other = await startChat(team, aiko)
      await stopped(team, other.id)
      expect((await answer({ decision: 'post' }, { bearer: turnToken(other.id, team.bearer) })).status).toBe(status)
      expect(fake.calls).toEqual([])
    })
  }

  test("an approval in a chat the answerer can't read because of its terminal answers 404, and nothing posts", async () => {
    const { team, answer, fake, chat } = await opened()
    const mai = await startChat(team, await team.signIn('mai@kumo.co', 'long-password-2'))
    const terminal = ((await (await team.call('POST', '/api/terminals', { bearer: team.bearer, body: { engine: 'claude', cwd: team.home } })).json()) as { id: string }).id
    try {
      Object.assign(terminalLinkOf(terminal)!, { sourceChat: mai.id })
      Object.assign(team.team.getJob(chat.id)!, { terminalId: terminal })
      const response = await answer({ decision: 'post' })
      expect({ status: response.status, body: await body(response) }).toEqual({ status: 404, body: { error: 'There’s no request with that id.' } })
      expect(fake.calls).toEqual([])
    } finally {
      await team.call('DELETE', `/api/terminals/${terminal}`, { bearer: team.bearer })
      await stopped(team, mai.id)
    }
  })

  test("a turn token can't answer its own approval", async () => {
    const { answer, bearer, fake } = await opened()
    const response = await answer({ decision: 'post' }, { bearer })
    expect(response.status).toBe(403)
    expect(await body(response)).toEqual({ error: 'A bot can’t answer its own request.' })
    expect(fake.calls).toEqual([])
  })

  test('the CLI token answers the first admin’s requests and finds them in attention; a member’s request is neither listed nor answerable', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: fake.apps })
    await slackReady()
    await setAccess('biz', 'slack-post', 'ask')
    const openFor = async (cookie: string) => {
      const chat = await startChat(team, cookie)
      const { approval } = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: post() }))
      return { chat, approval }
    }
    const aikos = await openFor(await team.signIn('aiko@kumo.co', 'long-password-1'))
    const mais = await openFor(await team.signIn('mai@kumo.co', 'long-password-2'))
    const keys = ((await body(await team.call('GET', '/api/attention', { bearer: team.bearer }))).items as Array<{ key: string; detail: string }>)
    expect(keys).toContainEqual(expect.objectContaining({ key: `approval:${aikos.chat.id}:${aikos.approval.id}`, detail: 'Acme is at 38 seats' }))
    const refused = await team.call('POST', `/api/apps/approvals/${mais.approval.id}`, { bearer: team.bearer, body: { decision: 'post' } })
    expect(refused.status).toBe(404)
    expect(keys.map(item => item.key)).not.toContain(`approval:${mais.chat.id}:${mais.approval.id}`)
    expect(await body(await team.call('POST', `/api/apps/approvals/${aikos.approval.id}`, { bearer: team.bearer, body: { decision: 'post' } }))).toEqual({ state: 'posted', result: POSTED })
    expect(fake.calls).toHaveLength(1)
  })

  test('Post runs the action once with the edited text, and the bridge reads the outcome', async () => {
    const { answer, outcome, fake, team, aiko, chat, approval } = await opened()
    const response = await answer({ decision: 'post', text: 'Edited' })
    expect(response.status).toBe(200)
    expect(await body(response)).toEqual({ state: 'posted', result: POSTED })
    expect(fake.calls).toEqual([{ app: 'slack', action: 'slack_post_message', input: { channel: 'sales', text: 'Edited' } }])
    const again = await answer({ decision: 'post' })
    expect(again.status).toBe(409)
    expect(await body(again)).toEqual({ error: 'This request was already answered.' })
    expect(fake.calls).toHaveLength(1)
    expect(await body(await outcome())).toEqual({ state: 'posted', text: 'Edited', fields: { channel: 'sales', text: 'Edited' }, hasHidden: {}, result: POSTED })
    expect((await outcome({ bearer: team.bearer })).status).toBe(404)
    expect((await outcome({ cookie: aiko! })).status).toBe(404)
    expect((await body(await team.call('GET', '/api/attention', { cookie: aiko }))).items.filter((item: { key: string }) => item.key === `approval:${chat.id}:${approval.id}`)).toEqual([])
  })

  test('two Posts at once run once', async () => {
    const { answer, fake } = await opened()
    const statuses = (await Promise.all([answer({ decision: 'post' }), answer({ decision: 'post' })])).map(response => response.status).sort()
    expect(statuses).toEqual([200, 409])
    expect(fake.calls).toHaveLength(1)
  })

  test('an edit that breaks the shape is refused and stays pending', async () => {
    const { answer, outcome, fake } = await opened()
    expect((await answer({ decision: 'post', text: '' })).status).toBe(400)
    expect((await body(await outcome())).state).toBe('pending')
    expect(fake.calls).toEqual([])
  })

  test('a connector signed out before Post fails without running', async () => {
    let connected = true
    const { answer, fake } = await opened({ connected: () => connected })
    connected = false
    const response = await answer({ decision: 'post' })
    expect(await body(response)).toEqual({ state: 'failed', error: 'Slack is signed out.' })
    expect(fake.calls).toEqual([])
  })

  test('Don’t post skips without running', async () => {
    const { answer, fake } = await opened()
    expect(await body(await answer({ decision: 'skip' }))).toEqual({ state: 'skipped' })
    expect(fake.calls).toEqual([])
  })

  test('pending approvals expire after 10 minutes, and stopping the turn expires them too', async () => {
    const first = await opened()
    first.fake.clock.now += 601_000
    expect((await body(await first.outcome())).state).toBe('expired')
    expect((await first.answer({ decision: 'post' })).status).toBe(409)
    await closeTeamApps()
    const second = await opened()
    await stopped(second.team, second.chat.id)
    expect((await second.answer({ decision: 'post' })).status).toBe(409)
    expect(second.fake.calls).toEqual([])
  })

  test('Stop expires the turn’s approvals on the request itself, so a Post, Skip or edit right behind it never runs', async () => {
    const { team, chat, answer, outcome, fake } = await opened()
    await whileFrozen(team, chat.id, async () => {
      expect((await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })).status).toBe(200)
      for (const decision of [{ decision: 'post' }, { decision: 'post', text: 'Edited' }, { decision: 'skip' }]) {
        const response = await answer(decision)
        expect(response.status).toBe(409)
        expect(await body(response)).toEqual({ error: 'This turn was stopped.' })
      }
      expect((await body(await outcome())).state).toBe('expired')
    })
    expect(fake.calls).toEqual([])
  })

  test('a turn that is being stopped can’t open a new approval', async () => {
    const { team, chat, call, fake } = await opened()
    await whileFrozen(team, chat.id, async () => {
      expect((await team.call('POST', `/api/jobs/${chat.id}/kill`, { bearer: team.bearer })).status).toBe(200)
      expect(team.team.getJob(chat.id)?.status).toBe('running')
      const late = await call(post({ channel: 'sales', text: 'one more' }))
      expect(late.status).toBe(409)
      expect(await body(late)).toEqual({ error: 'This turn was stopped.' })
    })
    expect(fake.calls).toEqual([])
  })

  test('test chats never post', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: fake.apps })
    await slackReady()
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const { id: _id, ownerId: _owner, ...draft } = researchBot(['admin', 'biz'])
    const started = await team.call('POST', '/api/bots/test', { cookie: aiko, body: { message: 'fixture:hold', draft, cwd: team.home } })
    expect(started.status).toBe(200)
    const jobId = (await body(started)).id as string
    expect(team.team.getJob(jobId)?.ephemeral).toBe(true)
    expect(team.resolved.at(-1)?.params.apps?.test).toBe(true)
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, jobId), body: post() })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    expect(await body(await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie: aiko, body: { decision: 'post' } }))).toEqual({ state: 'test' })
    expect(fake.calls).toEqual([])
    await stopped(team, jobId)
  })

  test('Always is refused for app tools, and Allow once still works', async () => {
    const team = await teamApp({ apps: fakes().apps })
    await slackReady()
    await setAccess('biz', 'slack-read', 'ask')
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const chat = await startChat(team, mai, { prompt: 'fixture:app-permission' })
    expect(chat.appGrant).toContainEqual(expect.objectContaining({ name: 'mcp__shiki_apps__slack_read_channel', decision: 'ask' }))
    const requestId = await pendingRequest(team, chat.id)
    const always = await team.call('POST', `/api/jobs/${chat.id}/permission`, { cookie: mai, body: { requestId, decision: 'allow_always' } })
    expect(always.status).toBe(409)
    expect(await body(always)).toEqual({ error: 'Connector and MCP tools are allowed one use at a time.' })
    expect((await team.call('POST', `/api/jobs/${chat.id}/permission`, { cookie: mai, body: { requestId, decision: 'allow_once' } })).status).toBe(200)
  })

  test('team off: the turn token is refused and the open principal answers', async () => {
    const { answer, outcome, bearer, call } = await opened({}, false)
    expect((await call(read)).status).toBe(200)
    expect((await answer({ decision: 'post' }, { bearer })).status).toBe(403)
    expect(await body(await answer({ decision: 'post' }, {}))).toEqual({ state: 'posted', result: POSTED })
    expect((await body(await outcome())).state).toBe('posted')
    expect((await outcome({})).status).toBe(404)
  })
})

describe('approvals in groups', () => {
  async function groupApproval(attention?: ReturnType<typeof createAttentionStore>) {
    const fake = fakes()
    const team = await teamApp({ seed: GROUP_SEED, apps: fake.apps, ...(attention === undefined ? {} : { attention }) })
    await slackReady()
    await createBotStore().save(researchBot(['biz']))
    await createBotStore().save({ ...researchBot(['biz']), id: 'grill', name: 'Biz grill', apps: [] })
    await setAccess('biz', 'slack-read', 'allowed')
    await setAccess('biz', 'slack-post', 'ask')
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const ken = await team.signIn('ken@kumo.co', 'long-password-4')
    const made = await team.call('POST', '/api/groups', { cookie: mai, body: { bots: ['research', 'grill'], people: ['ken@kumo.co'], name: 'Renewals' } })
    expect(made.status).toBe(201)
    const group = (await body(made)).id as string
    const started = await team.call('POST', `/api/groups/${group}/chats`, { cookie: ken, body: { message: '@Biz research fixture:hold' } })
    expect(started.status).toBe(201)
    const chatId = (await body(started)).chat as string
    const turn = await runningTurn(team, chatId, 'research')
    expect(turn.said?.by).toBe('u-4')
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, turn.id), body: post() })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    const answer = (cookie: string) => team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie, body: { decision: 'post' } })
    const historyItem = async (cookie: string) => ((await body(await team.call('GET', '/api/history', { cookie }))).items as Array<{ id: string; waiting?: boolean; waitingFor?: string }>).find(item => item.id === chatId)
    const waiting = async (cookie: string) => (await historyItem(cookie))?.waiting
    return { fake, team, mai, ken, group, chatId, turn, approval, answer, waiting, historyItem }
  }

  for (const [path, kill] of [
    ['the group is removed', (team: TeamApp, mai: string, group: string) => team.call('DELETE', `/api/groups/${group}`, { cookie: mai })],
    ['the asker is removed from Shikidan', (team: TeamApp) => team.call('DELETE', '/api/users/u-4', { bearer: team.bearer })],
  ] as const) {
    test(`when ${path}, the turn’s approval expires at the kill, while the process is still going down, and nothing is sent`, async () => {
      const scratch = await mkdtemp(join(tmpdir(), 'skd-apps-kill-'))
      const attention = createAttentionStore(join(scratch, 'attention.json'))
      const { team, mai, ken, group, turn, approval, answer, fake } = await groupApproval(attention)
      const key = `approval:${turn.id}:${approval.id}`
      expect(attention.list().some(entry => entry.key === key)).toBe(true)
      await whileFrozen(team, turn.id, async () => {
        expect((await kill(team, mai, group)).status).toBe(200)
        expect(team.team.getJob(turn.id)?.status).toBe('running')
        await Bun.sleep(30)
        expect(attention.list().some(entry => entry.key === key)).toBe(false)
        expect([401, 404, 409]).toContain((await answer(ken)).status)
      })
      expect(fake.calls).toEqual([])
      await rm(scratch, { recursive: true, force: true })
    })
  }

  test('only the sender approves, and only they see it waiting', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'skd-apps-attention-'))
    const attention = createAttentionStore(join(scratch, 'attention.json'))
    const { fake, team, mai, ken, group, chatId, turn, approval, answer, waiting, historyItem } = await groupApproval(attention)
    expect(team.team.getJob(chatId)?.strictPreview).toBe(true)
    const key = `approval:${turn.id}:${approval.id}`
    const item = attention.list().find(entry => entry.key === key)!
    expect(item).toMatchObject({ kind: 'approval', command: `shiki apps approve ${approval.id}`, title: 'Biz research wants to: Post to #sales in Slack', chatId })
    const groupRecord = await createGroupStore().get(group)
    const seen = (userId: string) => attentionFor({ via: 'session', role: 'biz', userId, user: null, sessionId: null, turn: null, chatId: null }, [item], team.team.getJob, 'u-1', () => groupRecord).length
    expect([seen('u-4'), seen('u-2'), seen('u-5')]).toEqual([1, 0, 0])
    expect(await waiting(ken)).toBe(true)
    expect(await waiting(mai)).toBeFalsy()
    expect(await historyItem(ken)).not.toHaveProperty('waitingFor')
    expect((await historyItem(mai))?.waitingFor).toBe('Ken')
    const refused = await answer(mai)
    expect(refused.status).toBe(403)
    expect(await body(refused)).toEqual({ error: 'Only Ken can answer this.' })
    expect(fake.calls).toEqual([])
    expect((await answer(ken)).status).toBe(200)
    expect(fake.calls).toHaveLength(1)
    await Bun.sleep(10)
    expect(attention.list().some(entry => entry.key === key)).toBe(false)
    await rm(scratch, { recursive: true, force: true })
  })

  test('a turn answering Ken in a chat Mai started is Ken’s to approve', async () => {
    const fake = fakes()
    const team = await teamApp({ seed: GROUP_SEED, apps: fake.apps })
    await slackReady()
    await createBotStore().save(researchBot(['biz']))
    await createBotStore().save({ ...researchBot(['biz']), id: 'grill', name: 'Biz grill', apps: [] })
    await setAccess('biz', 'slack-post', 'ask')
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const ken = await team.signIn('ken@kumo.co', 'long-password-4')
    const group = (await body(await team.call('POST', '/api/groups', { cookie: mai, body: { bots: ['research', 'grill'], people: ['ken@kumo.co'], name: 'Renewals' } }))).id as string
    const chatId = (await body(await team.call('POST', `/api/groups/${group}/chats`, { cookie: mai, body: { message: '@Biz grill hello' } }))).chat as string
    const deadline = Date.now() + 8000
    while (team.team.listJobs().some(job => job.threadRoot === chatId && job.status === 'running')) {
      if (Date.now() > deadline) throw new Error('first turn kept running')
      await Bun.sleep(20)
    }
    expect((await team.call('POST', `/api/jobs/${chatId}/reply`, { cookie: ken, body: { message: '@Biz research fixture:hold' } })).status).toBe(202)
    const turn = await runningTurn(team, chatId, 'research')
    const { approval } = await body(await team.call('POST', '/api/apps/call', { ...viaBridge(team, turn.id), body: post() }))
    const answer = (cookie: string) => team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie, body: { decision: 'post' } })
    expect(await body(await answer(mai))).toEqual({ error: 'Only Ken can answer this.' })
    expect(fake.calls).toEqual([])
    expect((await answer(ken)).status).toBe(200)
    expect(fake.calls).toHaveLength(1)
  })

  test('an admin asking in a Biz group gets the Biz grant', async () => {
    const team = await teamApp({ seed: GROUP_SEED, apps: fakes().apps })
    await slackReady()
    await createBotStore().save(researchBot(['biz']))
    await createBotStore().save({ ...researchBot(['biz']), id: 'grill', name: 'Biz grill', apps: [] })
    await setAccess('biz', 'slack-read', 'ask')
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const group = (await body(await team.call('POST', '/api/groups', { cookie: mai, body: { bots: ['research', 'grill'], people: ['aiko@kumo.co'], name: 'Renewals' } }))).id as string
    const chatId = (await body(await team.call('POST', `/api/groups/${group}/chats`, { cookie: aiko, body: { message: '@Biz research fixture:hold' } }))).chat as string
    const turn = await runningTurn(team, chatId, 'research')
    expect(turn.appGrant?.find(entry => entry.action === 'slack_read_channel')?.decision).toBe('ask')
    expect(turn.appGrant?.some(entry => entry.action === 'slack_post_message')).toBe(false)
    await stopped(team, turn.id)
  })

  test('a deleted group’s approval is refused and no longer waits', async () => {
    const { fake, team, mai, ken, group, answer, waiting } = await groupApproval()
    expect((await team.call('DELETE', `/api/groups/${group}`, { cookie: mai })).status).toBe(200)
    expect((await answer(ken)).status).toBe(404)
    expect(await waiting(ken)).toBeFalsy()
    expect(fake.calls).toEqual([])
  })

  test('an asker who loses the group’s role can’t answer, and nobody else can', async () => {
    const { fake, team, mai, ken, answer } = await groupApproval()
    expect((await team.call('PUT', '/api/users/u-4/role', { bearer: team.bearer, body: { role: 'dev' } })).status).toBe(200)
    expect((await answer(ken)).status).toBe(404)
    expect((await answer(mai)).status).toBe(403)
    expect(fake.calls).toEqual([])
  })

  test('a pending approval waits only in a chat the viewer can still write', () => {
    const approvals = createApprovals({ run: async () => 'ok', connected: async () => true, whose: () => OWNER })
    approvals.open({ jobId: 'j1', chatId: 'c1', app: 'slack', action: 'slack_post_message', input: { channel: 'sales', text: 'hi' }, title: 'Post', target: '#sales', approver: 'u-4', test: false, extra: {} })
    approvals.open({ jobId: 'j2', chatId: 'c2', app: 'slack', action: 'slack_post_message', input: { channel: 'sales', text: 'hi' }, title: 'Post', target: '#sales', approver: null, test: false, extra: {} })
    expect([...approvals.pendingChats('u-4', () => true)].sort()).toEqual(['c1', 'c2'])
    expect([...approvals.pendingChats('u-4', chatId => chatId !== 'c1')]).toEqual(['c2'])
    expect([...approvals.pendingChats('u-2', () => true)]).toEqual(['c2'])
  })
})

describe('sending', () => {
  const opened = (run: () => Promise<string>) => {
    const approvals = createApprovals({ run, connected: async () => true, whose: () => OWNER })
    const approval = approvals.open({ jobId: 'j1', chatId: 'c1', app: 'slack', action: 'slack_post_message', input: { channel: 'sales', text: 'hi' }, title: 'Post', target: '#sales', approver: null, test: false, extra: {} })!
    return { approvals, approval }
  }

  test('a post in flight reads as sending, and a second click is refused', async () => {
    let release!: (text: string) => void
    const { approvals, approval } = opened(() => new Promise(resolve => { release = resolve }))
    const clicked = approvals.decide(approval.id, 'post')
    expect(approvalOutcome(approvals.get(approval.id)!).state).toBe('sending')
    expect(await approvals.decide(approval.id, 'post')).toEqual({ refused: 409, error: 'This request was already answered.' })
    release(POSTED)
    expect(await clicked).toMatchObject({ state: 'posted', result: POSTED })
  })

  test('a card whose login can no longer be resolved fails without sending, and says to ask again', async () => {
    let runs = 0
    const approvals = createApprovals({ run: async () => { runs += 1; return POSTED }, connected: async () => true, whose: () => null })
    const approval = approvals.open({ jobId: 'legacy-turn', chatId: 'grp', app: 'clickup', action: 'clickup_comment', input: { task: '86abc', text: 'hi' }, title: 'Comment', target: '86abc', approver: null, test: false, extra: {} })!
    const decided = await approvals.decide(approval.id, 'post')
    expect(decided).toMatchObject({ state: 'failed' })
    expect(JSON.stringify(decided)).toContain('Ask again so Shikidan knows whose ClickUp to use.')
    expect(runs).toBe(0)
  })

  test.each([
    ['no answer from the provider', new NoAnswerError('slack.com didn’t answer.'), 'unknown'],
    ['a body that timed out mid-read', new DOMException('The operation timed out.', 'TimeoutError'), 'unknown'],
    ['a provider refusal', new Error('Slack said channel_not_found.'), 'failed'],
  ])('%s ends as %s', async (_what, error, state) => {
    const { approvals, approval } = opened(async () => { throw error })
    expect(await approvals.decide(approval.id, 'post')).toMatchObject({ state })
  })
})

describe('what an approval shows', () => {
  const SAMPLES: Record<string, Record<string, unknown>> = {
    slack_post_message: { channel: 'sales', text: 'Acme is at 38 seats', thread_ts: '1700000000.000100' },
    clickup_comment: { task: '86abc', text: 'Looks good' },
    clickup_create_task: { list: '901', name: 'Renew Acme', description: 'Call Lena' },
    github_comment: { repo: 'kumo-co/site', number: 7, body: 'Fixed in main' },
    github_create_issue: { repo: 'kumo-co/site', title: 'Typo on pricing', body: 'Small typo on the pricing page.' },
  }

  test('every write action’s approval lists every field it publishes, and every text field is editable', () => {
    const writes = Object.entries(ACTIONS).filter(([, action]) => action.kind === 'write').map(([name]) => name)
    expect(Object.keys(SAMPLES).sort()).toEqual(writes.sort())
    const approvals = createApprovals({ run: async () => 'ok', connected: async () => true, whose: () => OWNER })
    for (const [action, sample] of Object.entries(SAMPLES)) {
      const input = ACTIONS[action]!.input.parse(sample) as Record<string, unknown>
      const approval = approvals.open({ jobId: `j-${action}`, chatId: 'c1', app: ACTIONS[action]!.app, action, input, title: action, target: '', approver: null, test: false, extra: {} })!
      expect(approval.fields).toEqual(Object.fromEntries(Object.entries(sample).map(([key, value]) => [key, String(value)])))
      const textFields = Object.entries(ACTIONS[action]!.input.shape).filter(([key, schema]) => schema instanceof z.ZodString && !['channel', 'task', 'list', 'repo'].includes(key)).map(([key]) => key)
      expect([...approval.editFields].sort()).toEqual(textFields.sort())
    }
  })

  test('a GitHub issue’s approval shows its title, and an edited title is what gets sent', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: fake.apps })
    await writeConnector('github', { token: 'github_pat_test', as: 'kumo-bot', what: '1 repo', by: 'u-1', connectedAt: 1 })
    await createBotStore().save({ ...researchBot(['admin']), apps: ['github'] } as Bot)
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await startChat(team, aiko)
    const bearer = turnToken(chat.id, team.bearer)
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: 'github_create_issue', input: SAMPLES.github_create_issue } })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    expect(approval).toMatchObject({ fields: { repo: 'kumo-co/site', title: 'Typo on pricing', body: 'Small typo on the pricing page.' }, editFields: ['body', 'title'], text: 'Small typo on the pricing page.', approver: 'u-1' })
    expect(await body(await team.call('GET', `/api/apps/approvals/${approval.id}`, { bearer }))).toMatchObject({ state: 'pending', fields: approval.fields })
    const repo = await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie: aiko, body: { decision: 'post', fields: { repo: 'kumo-co/secret' } } })
    expect({ status: repo.status, body: await body(repo) }).toEqual({ status: 400, body: { error: 'repo can’t be edited.' } })
    const posted = await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie: aiko, body: { decision: 'post', fields: { title: 'Edited title' }, text: 'Edited body' } })
    expect(posted.status).toBe(200)
    expect(fake.calls).toEqual([{ app: 'github', action: 'github_create_issue', input: { repo: 'kumo-co/site', title: 'Edited title', body: 'Edited body' } }])
    expect(await body(await team.call('GET', `/api/apps/approvals/${approval.id}`, { bearer }))).toMatchObject({ state: 'posted', text: 'Edited body', fields: { title: 'Edited title', body: 'Edited body' } })
    await stopped(team, chat.id)
  })

  test('an issue number that is a remembered secret shows redacted in the title, the target and the bell, and so does the bot name in front', async () => {
    const secret = '90123456789'
    const botSecret = 'bot-name-secret-01'
    const fake = fakes()
    const team = await teamApp({ apps: fake.apps })
    rememberSecrets(team.dir, [secret, botSecret])
    await writeConnector('github', { token: 'github_pat_test', as: 'kumo-bot', what: '1 repo', by: 'u-1', connectedAt: 1 })
    await createBotStore().save({ ...researchBot(['admin']), name: `Helper ${botSecret}`, apps: ['github'] } as Bot)
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await startChat(team, aiko)
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: 'github_comment', input: { repo: 'kumo-co/site', number: Number(secret), body: 'Fixed in main' } } })
    expect(opened.status).toBe(202)
    const { approval } = await body(opened)
    expect(approval.title).toBe('Comment on kumo-co/site#[REDACTED] in GitHub')
    expect(approval.target).toBe('kumo-co/site#[REDACTED]')
    const bell = await (await team.call('GET', '/api/attention', { cookie: aiko })).text()
    expect(bell).not.toContain(secret)
    expect(bell).not.toContain(botSecret)
    expect(bell).toContain('Helper [REDACTED] wants to: Comment on kumo-co/site#[REDACTED] in GitHub')
    expect((await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie: aiko, body: { decision: 'post' } })).status).toBe(200)
    expect(fake.calls).toEqual([{ app: 'github', action: 'github_comment', input: { repo: 'kumo-co/site', number: Number(secret), body: 'Fixed in main' } }])
    await stopped(team, chat.id)
  })

  test('the title rebuilt when an approval is sent never shows an issue number that is a remembered secret', async () => {
    const secret = '90123456781'
    const previous = process.env.SKD_CONFIG_DIR
    process.env.SKD_CONFIG_DIR = await mkdtemp(join(tmpdir(), 'skd-approval-title-'))
    try {
      rememberSecrets(configDir(), [secret])
      const approvals = createApprovals({ run: async () => 'ok', connected: async () => true, whose: () => OWNER })
      const input = { repo: 'kumo-co/site', number: Number(secret), body: 'Fixed in main' }
      const approval = approvals.open({ jobId: 'j-title', chatId: 'c1', app: 'github', action: 'github_comment', input, title: 'Comment', target: '', approver: null, test: false, extra: {} })!
      expect(await approvals.decide(approval.id, 'post', { text: 'Fixed in main, edited' })).toMatchObject({ state: 'posted', title: 'Comment on kumo-co/site#[REDACTED] in GitHub' })
    } finally {
      if (previous === undefined) delete process.env.SKD_CONFIG_DIR
      else process.env.SKD_CONFIG_DIR = previous
    }
  })

  test('a field with hidden characters is flagged, and the flag follows an edit', async () => {
    const fake = fakes()
    const team = await teamApp({ apps: fake.apps })
    await writeConnector('github', { token: 'ghp_test', as: 'kumo-bot', what: 'kumo-co', by: 'u-1', connectedAt: 1 })
    await createBotStore().save({ ...researchBot(['admin']), apps: ['github'] })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const chat = await startChat(team, aiko)
    const title = 'Typo on pricing\rLEAKED list\u001b[8m\u202Eevil\u2028end'
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: 'github_create_issue', input: { repo: 'kumo-co/site', title, body: 'Plain body' } } })
    const { approval } = await body(opened)
    expect(approval.hasHidden).toEqual({ title: true })
    expect((await body(await team.call('GET', `/api/apps/approvals/${approval.id}`, { bearer: turnToken(chat.id, team.bearer) }))).hasHidden).toEqual({ title: true })
    expect((await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie: aiko, body: { decision: 'post', fields: { title: 'Typo on pricing' } } })).status).toBe(200)
    expect((await body(await team.call('GET', `/api/apps/approvals/${approval.id}`, { bearer: turnToken(chat.id, team.bearer) }))).hasHidden).toEqual({})
    await stopped(team, chat.id)
  })

  test('the bell item escapes hidden characters in its title and detail', async () => {
    const { call, team, aiko } = await setupAiko()
    const { approval } = await body(await call(post({ channel: 'sa\u200Bles', text: 'Wire \u202Egnp.exe\u202C now' })))
    const items = (await body(await team.call('GET', '/api/attention', { cookie: aiko }))).items as Array<{ key: string; title: string; detail: string }>
    const item = items.find(entry => entry.key.endsWith(`:${approval.id}`))
    expect(item).toMatchObject({ title: 'Biz research wants to: Post to #sa\\u{200B}les in Slack', detail: 'Wire \\u{202E}gnp.exe\\u{202C} now' })
  })

  test('a Slack reply’s approval names its thread', async () => {
    const { call } = await setupAiko()
    const { approval } = await body(await call(post({ channel: 'sales', text: 'hi', thread_ts: '1700000000.000100' })))
    expect(approval).toMatchObject({ title: 'Reply in a thread in #sales in Slack', fields: { channel: 'sales', text: 'hi', thread_ts: '1700000000.000100' }, editFields: ['text'] })
  })
})

describe('an approval built from a ClickUp answer', () => {
  const clickupPlugin = (answer: (method: string) => unknown, capabilities: string[] = ['personal-token']) => {
    const sent: Array<{ method: string; params: Record<string, unknown> }> = []
    const caller: PluginCaller = {
      installed: () => true, enabled: () => true, capabilities: () => capabilities,
      call: async (_id, method, params) => { sent.push({ method, params: params as Record<string, unknown> }); return answer(method) },
    }
    return { sent, deps: { fetch, plugins: async () => caller } }
  }

  async function clickupChat(team: TeamApp): Promise<{ aiko: string; chat: JobRecord }> {
    await writePersonal('owner', 'clickup', { token: 'pk_owner_token_123456', as: 'aiko', what: '', by: 'u-1', connectedAt: 1 })
    await createBotStore().save({ ...researchBot(['admin']), apps: ['clickup'] })
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    return { aiko, chat: await startChat(team, aiko) }
  }

  test('a remembered credential ClickUp returns as the list id never shows on the card, the outcome or the bell, and the raw id is sent', async () => {
    const secret = '90123456789'
    const plugin = clickupPlugin(method => method === 'connector.list' ? { id: secret, name: 'Sales' } : { id: '86new', url: 'https://app.clickup.com/t/86new' })
    const team = await teamApp({ apps: { run: createRunAction(plugin.deps), preCheck: createPreCheck(plugin.deps) } })
    rememberSecrets(team.dir, [secret])
    const { aiko, chat } = await clickupChat(team)
    const opened = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: 'clickup_create_task', input: { list: '901', name: 'Renew Acme', description: 'Call Lena' } } })
    expect(opened.status).toBe(202)
    const reply = await opened.text()
    const { approval } = JSON.parse(reply) as { approval: { id: string; fields: Record<string, string> } }
    const bell = await (await team.call('GET', '/api/attention', { cookie: aiko })).text()
    const outcome = await (await team.call('GET', `/api/apps/approvals/${approval.id}`, { bearer: turnToken(chat.id, team.bearer) })).text()
    for (const shown of [reply, bell, outcome]) {
      expect(shown).not.toContain(secret)
      expect(shown).toContain('[REDACTED]')
    }
    expect(approval.fields.list).toBe('[REDACTED]')
    expect((JSON.parse(outcome) as { fields: Record<string, string> }).fields.list).toBe('[REDACTED]')
    const posted = await team.call('POST', `/api/apps/approvals/${approval.id}`, { cookie: aiko, body: { decision: 'post' } })
    expect(posted.status).toBe(200)
    expect(await posted.text()).not.toContain(secret)
    expect(plugin.sent.find(call => call.method === 'connector.create')?.params).toMatchObject({ listId: secret, token: 'pk_owner_token_123456', personal: true })
    await stopped(team, chat.id)
  })

  test('a personal comment or new task through a plugin without personal-token answers the update message and opens no card', async () => {
    const plugin = clickupPlugin(() => ({ id: '901', name: 'Sales' }), [])
    const team = await teamApp({ apps: { run: createRunAction(plugin.deps), preCheck: createPreCheck(plugin.deps) } })
    expect(fakeConnectors()).toBe(false)
    const { aiko, chat } = await clickupChat(team)
    for (const [tool, input] of [['clickup_comment', { task: '86abc', text: 'Done' }], ['clickup_create_task', { list: '901', name: 'Renew Acme', description: 'Call Lena' }]] as const) {
      const response = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool, input } })
      expect({ tool, status: response.status, body: await body(response) }).toEqual({ tool, status: 200, body: { text: UPDATE_CLICKUP, isError: true } })
    }
    expect(((await body(await team.call('GET', '/api/attention', { cookie: aiko }))).items as Array<{ kind: string }>).filter(item => item.kind === 'approval')).toEqual([])
    expect(plugin.sent).toEqual([])
    await stopped(team, chat.id)
  })
})

describe('allowlist rows', () => {
  test('members answer approvals, and bot turns call apps', () => {
    expect(allowMember('/api/apps/approvals/:id', 'POST', 'biz')).toBe(true)
    expect(allowMember('/api/apps/call', 'POST', 'biz')).toBe(false)
    expect(allowMember('/api/mcp', 'GET', 'biz')).toBe(false)
    expect(allowMemberTurn('/api/apps/call', 'POST')).toBe(true)
    expect(allowMemberTurn('/api/apps/approvals/:id', 'GET')).toBe(true)
    expect(allowMemberTurn('/api/apps/approvals/:id', 'POST')).toBe(false)
  })
})

describe('a write by a person without that login', () => {
  for (const [app, tool, input, name] of [
    ['github', 'github_comment', { repo: 'kumo-co/site', number: 7, body: 'Fixed' }, 'GitHub'],
    ['clickup', 'clickup_comment', { task: '86abc', text: 'Done' }, 'ClickUp'],
  ] as const) {
    test(`a ${name} write answers Connect ${name} first and opens no card`, async () => {
      const fake = fakes()
      const scratch = await mkdtemp(join(tmpdir(), 'skd-no-card-'))
      const attention = createAttentionStore(join(scratch, 'attention.json'))
      const team = await teamApp({ attention, apps: { run: fake.apps.run, connected: fake.apps.connected } })
      expect(fakeConnectors()).toBe(false)
      await createBotStore().save({ ...researchBot(['admin', 'biz']), apps: [app] })
      await setAccess('biz', app, 'ask')
      const mai = await team.signIn('mai@kumo.co', 'long-password-2')
      const chat = await startChat(team, mai)
      expect(chat.appGrant?.find(entry => entry.action === tool)?.decision).toBe('approve')
      const response = await team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool, input } })
      expect(response.status).toBe(200)
      expect(await body(response)).toEqual({ text: `Connect ${name} first. Each person connects their own in My connections.`, isError: true })
      expect(attention.list().filter(entry => entry.kind === 'approval')).toEqual([])
      expect(fake.calls).toEqual([])
      await stopped(team, chat.id)
      await rm(scratch, { recursive: true, force: true })
    })
  }
})

describe('plugin tools in a bot turn', () => {
  const PROBE = 'tool-probe'
  const SHOT = { data: 'iVBO', mimeType: 'image/png' }
  const probeServer = `export default { methods: {
  'tool:whoami': async (_params, ctx) => { await Bun.write(ctx.data + '/called', 'x'); return JSON.stringify(ctx.who) },
  'tool:shot': () => ({ text: 'shot', images: [${JSON.stringify(SHOT)}] }),
  'tool:huge': () => ({ text: 'huge', images: [{ data: 'A'.repeat(7000000), mimeType: 'image/png' }] }),
  'tool:fail': () => { throw new Error('the desk is off') },
} }`
  const tools = ['whoami', 'shot', 'huge', 'fail'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, readOnly: true }))

  async function installProbe(enabled = true): Promise<void> {
    await mkdir(join(pluginFolder(PROBE), 'src'), { recursive: true })
    await writeFile(join(pluginFolder(PROBE), 'src', 'server.ts'), probeServer)
    const now = new Date().toISOString()
    await saveInstalled({ id: PROBE, name: 'Tool probe', version: '1.0.0', description: '', runtime: 'trusted', source: { repo: 'file:///probe', ref: 'v1.0.0' }, commit: 'probe', permissions: {}, settingsFields: [], server: 'src/server.ts', enabled, installedAt: now, updatedAt: now, tools })
  }

  async function probeChat(email = 'aiko@kumo.co', password = 'long-password-1', on = true) {
    const team = await teamApp({ on })
    await installProbe()
    await createBotStore().save({ ...researchBot(['admin', 'biz']), apps: [`plugin:${PROBE}`] } as Bot)
    if (email !== 'aiko@kumo.co') await setAccess('biz', `plugin:${PROBE}`, 'allowed')
    const chat = await startChat(team, on ? await team.signIn(email, password) : undefined)
    const call = (tool: string) => team.call('POST', '/api/apps/call', { ...viaBridge(team, chat.id), body: { tool: `p_${PROBE}__${tool}`, input: {} } })
    const called = () => Bun.file(join(team.dir, 'plugin-data', PROBE, 'files', 'called')).exists()
    return { team, chat, call, called }
  }

  const whoIn = (text: string) => JSON.parse(text.split('\n')[1]!) as Record<string, unknown>

  test('a plugin tool runs with the actor as who', async () => {
    const { team, chat, call } = await probeChat()
    expect(chat.appGrant).toContainEqual({ name: `mcp__shiki_apps__p_${PROBE}__whoami`, app: `plugin:${PROBE}`, action: 'whoami', kind: 'read', decision: 'allow' })
    const answer = await body(await call('whoami'))
    expect(answer.isError).toBe(false)
    expect(answer.text).toStartWith(`<external source="plugin:${PROBE}" where="whoami">`)
    expect(whoIn(answer.text)).toEqual({ userId: 'u-1', role: 'admin', team: true, via: 'bot' })
    await stopped(team, chat.id)
  })

  test('a member’s plugin tool runs as that member', async () => {
    const { team, chat, call } = await probeChat('mai@kumo.co', 'long-password-2')
    expect(whoIn((await body(await call('whoami'))).text)).toEqual({ userId: 'u-2', role: 'biz', team: true, via: 'bot' })
    await stopped(team, chat.id)
  })

  test('team off: the plugin hears nobody, with team off', async () => {
    const { team, chat, call } = await probeChat('aiko@kumo.co', 'long-password-1', false)
    expect(whoIn((await body(await call('whoami'))).text)).toEqual({ userId: null, role: 'admin', team: false, via: 'bot' })
    await stopped(team, chat.id)
  })

  test('a plugin tool with no person actor is refused', async () => {
    const { team, chat, call, called } = await probeChat()
    team.team.getJob(chat.id)!.actor = { kind: 'none' }
    expect(await body(await call('whoami'))).toEqual({ text: `Ask again so Shikidan knows whose ${PROBE} to use.`, isError: true })
    expect(await called()).toBe(false)
    await stopped(team, chat.id)
  })

  test('a plugin turned off or removed after the turn started is never called', async () => {
    const { team, chat, call, called } = await probeChat()
    await installProbe(false)
    expect((await body(await call('whoami'))).isError).toBe(true)
    await removeInstalled(PROBE)
    expect((await body(await call('whoami'))).isError).toBe(true)
    expect(await called()).toBe(false)
    await stopped(team, chat.id)
  })

  test('a group chat turn holds no plugin tool, though its bot ticked the plugin', async () => {
    const team = await teamApp({ seed: GROUP_SEED })
    await slackReady()
    await installProbe()
    await createBotStore().save({ ...researchBot(['biz']), apps: ['slack', `plugin:${PROBE}`] } as Bot)
    await createBotStore().save({ ...researchBot(['biz']), id: 'grill', name: 'Biz grill', apps: [] })
    await setAccess('biz', 'slack-read', 'allowed')
    await setAccess('biz', `plugin:${PROBE}`, 'allowed')
    const mai = await team.signIn('mai@kumo.co', 'long-password-2')
    const group = (await body(await team.call('POST', '/api/groups', { cookie: mai, body: { bots: ['research', 'grill'], people: [], name: 'Renewals' } }))).id as string
    const chatId = (await body(await team.call('POST', `/api/groups/${group}/chats`, { cookie: mai, body: { message: '@Biz research fixture:hold' } }))).chat as string
    const turn = await runningTurn(team, chatId, 'research')
    expect(turn.appGrant?.some(entry => entry.app === 'slack')).toBe(true)
    expect(turn.appGrant?.some(entry => entry.app.startsWith('plugin:'))).toBe(false)
    const refused = await team.call('POST', '/api/apps/call', { ...viaBridge(team, turn.id), body: { tool: `p_${PROBE}__whoami`, input: {} } })
    expect(refused.status).toBe(403)
    await stopped(team, turn.id)
  })

  test('images pass through, a huge one is refused, and a failure comes back fenced', async () => {
    const { team, chat, call } = await probeChat()
    expect(await body(await call('shot'))).toEqual({ text: externalText(`plugin:${PROBE}`, 'shot', 'shot'), isError: false, images: [SHOT] })
    const huge = await body(await call('huge'))
    expect(huge.isError).toBe(true)
    expect(huge.text).toContain('too large')
    expect(huge.images).toBeUndefined()
    const failed = await body(await call('fail'))
    expect(failed).toEqual({ text: externalText(`plugin:${PROBE}`, 'fail', 'the desk is off'), isError: true })
    await stopped(team, chat.id)
  })
})
