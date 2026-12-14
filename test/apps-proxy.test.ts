import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'

import { APPS_TIMEOUT_MS, BRIDGE_WAIT_MS, SENDING_WAIT_MS, SEND_TIMEOUT_MS, appsCall, appsServer, runAppTool, type AppsDeps, type BridgeApps } from '../server/apps-proxy'
import { createApprovals } from '../server/app-approvals'
import { createAttentionStore } from '../server/attention'
import { approvalOutcome } from '../server/routes/apps'
import { MCP_CALL_MS, MCP_START_MS } from '../server/mcp-pool'
import { createBotStore, type Bot } from '../server/bots'
import { PERMISSION_WAIT_MS, runBridge, type BridgeLaunch, type BridgeQuery } from '../server/chat-bridge-core'
import { ACTIONS, CONNECTOR_CALL_MS, externalText } from '../server/connectors/catalog'
import { writeConnector } from '../server/connectors/token-store'
import type { JobRecord } from '../server/jobs'
import type { ToolGuard } from '../server/tool-guard'
import { appsKey } from '../server/turn-tokens'
import { closeTeamApps, teamApp } from './support/team-app'

const channel = { type: 'object', properties: { channel: { type: 'string' } }, required: ['channel'] }
const APPS: BridgeApps = {
  url: 'http://127.0.0.1:7812',
  token: 'skt_turn',
  key: 'bridge-key',
  test: false,
  tools: [
    { short: 'slack_read_channel', title: 'Slack', description: 'Read a channel', inputSchema: channel, write: false, decision: 'allow' },
    { short: 'slack_post_message', title: 'Slack', description: 'Post a message', inputSchema: { ...channel, properties: { ...channel.properties, text: { type: 'string' } } }, write: true, decision: 'approve' },
    { short: 'drive_search', title: 'Google Drive', description: 'Search', inputSchema: { type: 'object', properties: {} }, write: false, decision: 'ask' },
  ],
}
const FIELDS = { channel: 'sales', text: 'hi' }
const MAY_HAVE_POSTED = 'It may have been posted. Check before posting again.'
const APPROVAL = { approval: { id: 'ap-1', app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: 'hi', editable: true, editFields: ['text'], fields: FIELDS, hasHidden: {}, approver: 'u-2' } }

type Seen = { method: string; url: string; auth: string | null; key: string | null; body: unknown }

function fakeDeps(answers: Array<Response | Error>) {
  const seen: Seen[] = []
  const waits: number[] = []
  const lines: Array<Record<string, unknown>> = []
  const deps: AppsDeps = {
    fetch: (async (url: string, init: RequestInit = {}) => {
      seen.push({ method: init.method ?? 'GET', url, auth: new Headers(init.headers).get('authorization'), key: new Headers(init.headers).get('x-skd-apps'), body: init.body === undefined ? undefined : JSON.parse(String(init.body)) })
      const next = answers.length > 1 ? answers.shift()! : answers[0]!
      if (next instanceof Error) throw next
      return next.clone()
    }) as unknown as typeof fetch,
    waitMs: async (ms) => { waits.push(ms) },
    emit: (line) => { lines.push(line as Record<string, unknown>) },
    ask: async () => null,
  }
  return { deps, seen, waits, lines }
}

const json = (body: unknown, status = 200) => Response.json(body, { status })
const post = (deps: AppsDeps) => appsCall(APPS, 'slack_post_message', { channel: 'sales', text: 'hi' }, deps)

describe('appsCall', () => {
  test('a read returns the server text with the turn token and the short name', async () => {
    const fake = fakeDeps([json({ text: 'x', isError: false })])
    expect(await appsCall(APPS, 'slack_read_channel', { channel: 'sales' }, fake.deps)).toEqual({ text: 'x', isError: false })
    expect(fake.seen).toEqual([{ method: 'POST', url: 'http://127.0.0.1:7812/api/apps/call', auth: 'Bearer skt_turn', key: 'bridge-key', body: { tool: 'slack_read_channel', input: { channel: 'sales' } } }])
    expect(fake.lines).toEqual([])
  })

  test('a refused call is a tool error with the server reason, and a lost server is never retried', async () => {
    const refused = fakeDeps([json({ error: 'This bot can’t use that tool.' }, 403)])
    expect(await post(refused.deps)).toEqual({ text: 'This bot can’t use that tool.', isError: true })
    const lost = fakeDeps([new TypeError('fetch failed')])
    expect(await post(lost.deps)).toEqual({ text: 'Shikidan didn’t answer, so this may or may not have run. Check before trying again.', isError: true })
    expect(lost.seen).toHaveLength(1)
    expect(lost.waits).toEqual([])
  })

  test('a turn that is being stopped can’t open an approval, and the model is told the call wasn’t made', async () => {
    const stopping = fakeDeps([json({ error: 'This turn was stopped.' }, 409)])
    expect(await post(stopping.deps)).toEqual({ text: 'This turn was stopped. The call wasn’t made.', isError: true })
    expect(stopping.lines).toEqual([])
    expect(stopping.waits).toEqual([])
  })

  test('a write prints both approval lines and waits for the person', async () => {
    const fake = fakeDeps([json(APPROVAL, 202), json({ state: 'pending', text: 'hi' }), json({ state: 'pending', text: 'hi' }), json({ state: 'posted', text: 'hi there', fields: { channel: 'sales', text: 'hi there' }, result: 'Posted to #sales in Slack: https://x' })])
    expect(await post(fake.deps)).toEqual({ text: 'Posted to #sales in Slack: https://x', isError: false })
    expect(fake.lines).toEqual([
      { type: 'skd_app_approval', skd: true, approvalId: 'ap-1', app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: 'hi', editable: true, editFields: ['text'], fields: FIELDS, hasHidden: {}, approver: 'u-2', tool: 'mcp__shiki_apps__slack_post_message', input: { channel: 'sales', text: 'hi' }, test: false },
      { type: 'skd_app_approval_done', skd: true, approvalId: 'ap-1', state: 'posted', text: 'hi there', fields: { channel: 'sales', text: 'hi there' } },
    ])
    expect(fake.waits).toEqual([1500, 1500, 1500])
    expect(fake.seen.slice(1).map(entry => [entry.method, entry.url, entry.auth, entry.key])).toEqual(Array(3).fill(['GET', 'http://127.0.0.1:7812/api/apps/approvals/ap-1', 'Bearer skt_turn', 'bridge-key']))
  })

  test.each([
    ['skipped', { state: 'skipped', text: 'hi' }, { text: 'The person chose not to send this. Nothing was sent.', isError: false }],
    ['failed', { state: 'failed', text: 'hi', error: 'Slack is signed out.' }, { text: 'Sending failed: Slack is signed out.', isError: true }],
    ['expired', { state: 'expired', text: 'hi' }, { text: 'Nobody answered within 10 minutes, so nothing was sent.', isError: false }],
    ['test', { state: 'test', text: 'hi' }, { text: 'Test chat: nothing was sent.', isError: false }],
    ['unknown', { state: 'unknown', text: 'hi', error: 'Slack didn’t answer.' }, { text: MAY_HAVE_POSTED, isError: true }],
  ])('a %s answer gives the C20 tool result', async (_state, answer, result) => {
    const fake = fakeDeps([json(APPROVAL, 202), json(answer)])
    expect(await post(fake.deps)).toEqual(result)
    expect(fake.lines.at(-1)).toMatchObject({ type: 'skd_app_approval_done', state: answer.state, ...('error' in answer ? { error: answer.error } : {}) })
  })

  test('a 404 while waiting means Shikidan restarted', async () => {
    const fake = fakeDeps([json(APPROVAL, 202), json({ state: 'pending', text: 'hi' }), json({ error: 'There’s no request with that id.' }, 404)])
    expect(await post(fake.deps)).toEqual({ text: 'Shikidan restarted before anyone answered, so nothing was sent.', isError: false })
    expect(fake.lines.at(-1)).toEqual({ type: 'skd_app_approval_done', skd: true, approvalId: 'ap-1', state: 'expired', text: 'hi', fields: FIELDS })
  })

  test('a network error or a 5xx while waiting is retried', async () => {
    const fake = fakeDeps([json(APPROVAL, 202), new TypeError('fetch failed'), json({ error: 'busy' }, 503), json({ state: 'posted', text: 'hi', result: 'ok' })])
    expect(await post(fake.deps)).toEqual({ text: 'ok', isError: false })
    expect(fake.waits).toEqual([1500, 1500, 1500])
  })

  test('polls while the post is sending don’t count toward the 10-minute wait', async () => {
    const fake = fakeDeps([json(APPROVAL, 202), ...Array(419).fill(json({ state: 'pending', text: 'hi' })), ...Array(40).fill(json({ state: 'sending', text: 'hi' })), json({ state: 'posted', text: 'hi', result: 'Posted to #sales in Slack: https://x' })])
    expect(await post(fake.deps)).toEqual({ text: 'Posted to #sales in Slack: https://x', isError: false })
    expect(fake.waits).toHaveLength(460)
  })

  test('a send that never settles, or a Shikidan that vanishes mid-send, is reported as maybe posted, never as nothing sent', async () => {
    const stuck = fakeDeps([json(APPROVAL, 202), json({ state: 'sending', text: 'hi' })])
    expect(await post(stuck.deps)).toEqual({ text: MAY_HAVE_POSTED, isError: true })
    expect(stuck.waits.length * 1500).toBe(SENDING_WAIT_MS)
    expect(stuck.lines.at(-1)).toMatchObject({ type: 'skd_app_approval_done', state: 'unknown' })
    for (const lost of [json({ error: 'There’s no request with that id.' }, 404), new TypeError('fetch failed')]) {
      const fake = fakeDeps([json(APPROVAL, 202), json({ state: 'sending', text: 'hi' }), lost])
      expect(await post(fake.deps)).toEqual({ text: MAY_HAVE_POSTED, isError: true })
      expect(fake.lines.at(-1)).toMatchObject({ state: 'unknown' })
    }
  })

  test('waiting stops after 10 minutes 30 seconds', async () => {
    const fake = fakeDeps([json(APPROVAL, 202), json({ state: 'pending', text: 'hi' })])
    expect(await post(fake.deps)).toEqual({ text: 'Nobody answered within 10 minutes, so nothing was sent.', isError: false })
    expect(fake.waits).toHaveLength(420)
    expect(fake.seen).toHaveLength(421)
    expect(fake.lines.at(-1)).toMatchObject({ state: 'expired' })
  })
})

describe('a Post clicked late in the 10-minute window', () => {
  function lateClick(sendSeconds: number | null) {
    let now = 0
    const timers: Array<{ at: number; resolve: () => void }> = []
    let release: ((text: string) => void) | null = null
    const sent: Array<Record<string, unknown>> = []
    const approvals = createApprovals({
      run: async (_app, _action, input) => { sent.push(input); return await new Promise<string>(resolve => { release = resolve }) },
      connected: async () => true,
      whose: () => ({ kind: 'server' }),
      clock: () => now,
      timer: ms => new Promise(resolve => timers.push({ at: now + ms, resolve })),
    })
    let id = ''
    let clicked: Promise<unknown> | null = null
    const lines: Array<Record<string, unknown>> = []
    const deps: AppsDeps = {
      fetch: (async (_url: string, init: RequestInit = {}) => {
        if ((init.method ?? 'GET') === 'POST') {
          const approval = approvals.open({ jobId: 'turn', chatId: 'chat', app: 'slack', action: 'slack_post_message', input: { channel: 'sales', text: 'hi' }, extra: {}, title: 'Post to #sales in Slack', target: '#sales', approver: null, test: false })!
          id = approval.id
          return json({ approval: { id, app: 'slack', title: approval.title, target: '#sales', text: 'hi', editable: true, editFields: ['text'], fields: approval.fields } }, 202)
        }
        const approval = approvals.get(id)
        return approval === null ? json({ error: 'gone' }, 404) : json(approvalOutcome(approval))
      }) as unknown as typeof fetch,
      waitMs: async (ms) => {
        now += ms
        if (clicked === null && now >= 595_000) clicked = approvals.decide(id, 'post')
        if (sendSeconds !== null && now >= (595 + sendSeconds) * 1000) release?.('Posted to #sales in Slack: https://slack.test/p1')
        for (const timer of timers.filter(entry => entry.at <= now)) timer.resolve()
        await Bun.sleep(0)
      },
      emit: line => { lines.push(line as Record<string, unknown>) },
      ask: async () => null,
    }
    return { run: () => appsCall(APPS, 'slack_post_message', { channel: 'sales', text: 'hi' }, deps), lines, sent, clicked: () => clicked, now: () => now }
  }

  test('a slow provider that answers within the send minute is reported as posted', async () => {
    const late = lateClick(45)
    expect(await late.run()).toEqual({ text: 'Posted to #sales in Slack: https://slack.test/p1', isError: false })
    expect(late.lines.at(-1)).toMatchObject({ state: 'posted' })
    expect(late.sent).toHaveLength(1)
  })

  test('a provider that never answers is reported as maybe posted after the send minute, and nothing is retried', async () => {
    const late = lateClick(null)
    expect(await late.run()).toEqual({ text: MAY_HAVE_POSTED, isError: true })
    expect(((await late.clicked()) as { state: string }).state).toBe('unknown')
    expect(late.now()).toBeLessThan(APPS_TIMEOUT_MS)
    expect(late.sent).toHaveLength(1)
  })

  test('the tool outlives the preCheck call, the 10-minute card and the send minute', () => {
    expect(SENDING_WAIT_MS).toBeGreaterThan(SEND_TIMEOUT_MS)
    expect(APPS_TIMEOUT_MS).toBeGreaterThan(CONNECTOR_CALL_MS + BRIDGE_WAIT_MS)
  })
})

describe('runAppTool', () => {
  test('the tool outlives a full Asks-first card plus the slowest MCP start and call, so a late Allow is never an unreported run', () => {
    expect(APPS_TIMEOUT_MS).toBeGreaterThan(PERMISSION_WAIT_MS + MCP_START_MS + MCP_CALL_MS)
  })

  test('an ask tool runs only after the person allows it, through the bridge’s own prompt', async () => {
    const asked: Array<[string, unknown]> = []
    const refused = fakeDeps([json({ text: 'found', isError: false })])
    refused.deps.ask = async (name, input) => { asked.push([name, input]); return 'The person said no.' }
    expect(await runAppTool(APPS, 'drive_search', { query: 'q' }, refused.deps)).toEqual({ text: 'The person said no.', isError: true })
    expect(refused.seen).toEqual([])
    const allowed = fakeDeps([json({ text: 'found', isError: false })])
    allowed.deps.ask = async (name, input) => { asked.push([name, input]); return null }
    expect(await runAppTool(APPS, 'drive_search', { query: 'q' }, allowed.deps)).toEqual({ text: 'found', isError: false })
    expect(asked).toEqual([['mcp__shiki_apps__drive_search', { query: 'q' }], ['mcp__shiki_apps__drive_search', { query: 'q' }]])
  })

  test('appsCall keeps images from the server answer', async () => {
    const image = { data: 'iVBO', mimeType: 'image/png' }
    const fake = fakeDeps([json({ text: 'ok', isError: false, images: [image] })])
    expect(await appsCall(APPS, 'slack_read_channel', { channel: 'sales' }, fake.deps)).toEqual({ text: 'ok', isError: false, images: [image] })
  })

  test('allow and approve tools never ask', async () => {
    const fake = fakeDeps([json({ text: 'x', isError: false })])
    fake.deps.ask = async () => { throw new Error('asked') }
    expect(await runAppTool(APPS, 'slack_read_channel', { channel: 'sales' }, fake.deps)).toEqual({ text: 'x', isError: false })
  })
})

describe('appsServer', () => {
  async function connected(deps: AppsDeps) {
    const config = appsServer(APPS, deps)
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await config.instance.connect(serverSide)
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(clientSide)
    return { config, client }
  }

  test('lists the granted tools with their JSON schemas, loaded up front', async () => {
    const { config, client } = await connected(fakeDeps([json({ text: 'x', isError: false })]).deps)
    expect(config).toMatchObject({ type: 'sdk', name: 'shiki_apps', timeout: 900_000 })
    const { tools } = await client.listTools()
    expect(tools.map(entry => entry.name)).toEqual(['slack_read_channel', 'slack_post_message', 'drive_search'])
    expect(tools[0]!.inputSchema.required).toContain('channel')
    expect(tools.every(entry => entry._meta?.['anthropic/alwaysLoad'] === true)).toBe(true)
    expect(tools.map(entry => entry.annotations?.readOnlyHint)).toEqual([true, false, true])
    await client.close()
  })

  test('the catalog’s own zod schemas list cleanly', async () => {
    const tools = Object.entries(ACTIONS).map(([short, action]) => ({ short, title: action.app, description: action.description, inputSchema: z.toJSONSchema(action.input, { io: 'input' }) as Record<string, unknown>, write: action.kind === 'write', decision: 'allow' as const }))
    const config = appsServer({ ...APPS, tools }, fakeDeps([json({ text: 'x', isError: false })]).deps)
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await config.instance.connect(serverSide)
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(clientSide)
    const listed = await client.listTools()
    expect(listed.tools.map(entry => entry.name)).toEqual(Object.keys(ACTIONS))
    expect(listed.tools.find(entry => entry.name === 'slack_post_message')!.inputSchema.required).toEqual(['channel', 'text'])
    await client.close()
  })

  test('a call returns the server text as tool content', async () => {
    const fake = fakeDeps([json({ text: 'x', isError: false })])
    const { client } = await connected(fake.deps)
    expect(await client.callTool({ name: 'slack_read_channel', arguments: { channel: 'sales' } })).toEqual({ content: [{ type: 'text', text: 'x' }], isError: false })
    expect(fake.seen[0]!.body).toEqual({ tool: 'slack_read_channel', input: { channel: 'sales' } })
    await client.close()
  })

  test('appsServer passes images to the engine', async () => {
    const image = { data: 'iVBO', mimeType: 'image/png' }
    const { client } = await connected(fakeDeps([json({ text: 'ok', isError: false, images: [image] })]).deps)
    expect(await client.callTool({ name: 'slack_read_channel', arguments: { channel: 'sales' } })).toEqual({ content: [{ type: 'text', text: 'ok' }, { type: 'image', data: 'iVBO', mimeType: 'image/png' }], isError: false })
    await client.close()
  })
})

const INIT = { type: 'system', subtype: 'init', session_id: 's1', slash_commands: [], tools: [] }
const RESULT = { type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1, duration_ms: 1, session_id: 's1' }

function launchWith(overrides: Partial<BridgeLaunch>): BridgeLaunch {
  return {
    prompt: 'hi', images: [], resumeSessionId: null, forkSession: false, resumeSessionAt: null, model: null, permissionMode: 'ask', appendSystemPrompt: '',
    disallowedTools: [], allowedTools: [], claudePath: '/usr/bin/true', toolGuard: null, botName: null, ask: null, apps: null, ...overrides,
  }
}

async function optionsFor(overrides: Partial<BridgeLaunch>): Promise<Options> {
  let captured: Options | undefined
  const query: BridgeQuery = ({ options }) => {
    captured = options
    return Object.assign((async function* () { yield INIT as unknown as SDKMessage; yield RESULT as unknown as SDKMessage })(), {
      interrupt: async () => undefined, supportedCommands: async () => [], getContextUsage: async () => ({ percentage: 1, totalTokens: 1, maxTokens: 2 }) as never,
    })
  }
  await runBridge(launchWith(overrides), { query, write: () => {}, controls: (async function* () {})(), readFile: async () => new Uint8Array(), signal: new AbortController().signal, waitMs: async () => {} })
  return captured!
}

const guard = (extra: Partial<ToolGuard> = {}): ToolGuard => ({ botName: 'Mali', tools: { read: 'off', edit: 'off', web: 'off' }, projects: [], cwd: '/tmp', ...extra })
const ASK = { url: 'http://127.0.0.1:7812', token: 'skt_turn', bots: [{ id: 'super-dev', name: 'Super Dev', description: '' }] }
const FULL = (short: string) => `mcp__shiki_apps__${short}`

describe('launchOptions', () => {
  test('adds shiki_apps next to shiki and goes strict when guarded', async () => {
    const options = await optionsFor({ toolGuard: guard(), ask: ASK, apps: APPS })
    expect(Object.keys(options.mcpServers ?? {})).toEqual(['shiki', 'shiki_apps'])
    expect(options.strictMcpConfig).toBe(true)
    expect((options.mcpServers?.shiki_apps as { timeout?: number }).timeout).toBe(900_000)
    expect(options.allowedTools).toEqual(['mcp__shiki__ask_bot'])
  })

  test('a guarded turn without apps is strict too, and no MCP server is added for nothing', async () => {
    const options = await optionsFor({ toolGuard: guard() })
    expect(options.strictMcpConfig).toBe(true)
    expect(options.mcpServers).toBeUndefined()
  })

  test('unguarded turns pre-allow every app tool, since the bridge asks for ask tools itself', async () => {
    const options = await optionsFor({ apps: APPS, allowedTools: ['Bash(ls)'] })
    expect(options.strictMcpConfig).toBeUndefined()
    expect(options.allowedTools).toEqual(['Bash(ls)', FULL('slack_read_channel'), FULL('slack_post_message'), FULL('drive_search')])
  })

  test('a web-only guard counts as unguarded', async () => {
    const options = await optionsFor({ toolGuard: guard({ webOnly: true }), apps: APPS })
    expect(options.strictMcpConfig).toBeUndefined()
    expect(options.allowedTools).toContain(FULL('slack_post_message'))
  })
})

describe('a chat turn that holds apps', () => {
  afterEach(closeTeamApps)

  async function bridgeChat(attention?: ReturnType<typeof createAttentionStore>) {
    const calls: Array<{ app: string; action: string; input: Record<string, unknown> }> = []
    const posted = externalText('slack', '#sales', 'Posted to #sales in Slack: https://x')
    const team = await teamApp({ apps: {
      run: async (app, action, input) => { calls.push({ app, action, input }); return posted },
      connected: async () => true,
      preCheck: async (_app, _action, input) => ({ extra: {}, input }),
    }, ...(attention === undefined ? {} : { attention }) })
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: request => team.app.handle(request) })
    const port = process.env.SKD_PORT
    process.env.SKD_PORT = String(server.port)
    let chatId: string | null = null
    const close = async () => {
      if (chatId !== null) await team.call('POST', `/api/jobs/${chatId}/kill`, { bearer: team.bearer })
      server.stop(true)
      if (port === undefined) delete process.env.SKD_PORT
      else process.env.SKD_PORT = port
    }
    try {
      await writeConnector('slack', { token: 'xoxb-test-token', team: 'Kumo', url: 'kumo.slack.com', as: '@shikidan', by: 'u-1', connectedAt: 1 })
      await createBotStore().save({
        id: 'research', name: 'Biz research', description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
        allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, apps: ['slack'], projects: [], roles: ['admin'], canAsk: [],
        limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
      } as Bot)
      const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
      const started = await team.call('POST', '/api/jobs', { cookie: aiko, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'fixture:app-post', bot: 'research' } })
      expect(started.status).toBe(200)
      const chat = await started.json() as JobRecord
      chatId = chat.id
      const logPath = join(team.dir, 'logs', `${chat.id}.log`)
      const logLine = async (type: string) => {
        const deadline = Date.now() + 10_000
        for (;;) {
          const log = await Bun.file(logPath).text().catch(() => '')
          const line = log.split('\n').find(entry => entry.includes(`"type":"${type}"`))
          if (line !== undefined) return JSON.parse(line) as Record<string, unknown>
          if (Date.now() > deadline) throw new Error(`no ${type} line in ${chat.id}`)
          await Bun.sleep(50)
        }
      }
      return { team, aiko, chat, calls, posted, logPath, logLine, close }
    } catch (error) {
      await close()
      throw error
    }
  }

  test('gets a turn token, never a connector token, and the fake bridge waits for the person to post', async () => {
    const { team, aiko, chat, calls, posted, logPath, logLine, close } = await bridgeChat()
    try {
      const resolved = team.resolved.at(-1)!
      expect(resolved.params.apps?.token).toMatch(/^skt_/)
      expect(resolved.params.apps?.test).toBe(false)
      expect((resolved.launch?.apps as BridgeApps).tools.map(entry => entry.short)).toEqual(chat.appGrant!.map(entry => entry.name.replace('mcp__shiki_apps__', '')))
      expect(JSON.stringify(resolved.launch)).not.toContain('xoxb-')
      const key = appsKey(chat.id, team.bearer)
      expect((resolved.launch?.apps as BridgeApps).key).toBe(key)

      const opened = await logLine('skd_app_approval')
      expect(opened).toMatchObject({ app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: 'hi', editable: true, editFields: ['text'], fields: { channel: 'sales', text: 'hi' }, test: false })
      expect(calls).toEqual([])
      const answered = await team.call('POST', `/api/apps/approvals/${String(opened.approvalId)}`, { cookie: aiko, body: { decision: 'post' } })
      expect(await answered.json()).toEqual({ state: 'posted', result: posted })
      expect(await logLine('skd_app_approval_done')).toMatchObject({ approvalId: opened.approvalId, state: 'posted' })
      const log = await Bun.file(logPath).text()
      expect(log).toContain('Posted to #sales in Slack: https://x')
      expect(log).not.toContain(key)
      expect(calls).toEqual([{ app: 'slack', action: 'slack_post_message', input: { channel: 'sales', text: 'hi' } }])
    } finally {
      await close()
    }
  }, 20_000)

  test('a turn whose finish fails expires its approval: the card reads expired and Post never runs', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'skd-apps-finish-'))
    const attention = createAttentionStore(join(scratch, 'attention.json'))
    const { team, aiko, chat, calls, logPath, logLine, close } = await bridgeChat(attention)
    try {
      const opened = await logLine('skd_app_approval')
      const bell = () => attention.list().some(entry => entry.key === `approval:${chat.id}:${String(opened.approvalId)}`)
      expect(bell()).toBe(true)
      await rename(logPath, `${logPath}.moved`)
      await mkdir(join(logPath, 'not-a-log'), { recursive: true })
      process.kill(team.team.getJob(chat.id)!.pid, 'SIGTERM')
      const deadline = Date.now() + 10_000
      while (team.team.getJob(chat.id)?.status === 'running' && Date.now() < deadline) await Bun.sleep(25)
      expect(team.team.getJob(chat.id)?.status).toBe('failed')
      await rm(logPath, { recursive: true, force: true })
      await rename(`${logPath}.moved`, logPath)
      const thread = await (await team.call('GET', `/api/jobs/${chat.id}/thread`, { cookie: aiko })).json() as { messages: Array<{ kind: string; approvalId?: string; state?: string }> }
      expect(thread.messages.filter(message => message.kind === 'approval').map(message => [message.approvalId, message.state])).toEqual([[opened.approvalId, 'expired']])
      expect(bell()).toBe(false)
      const answered = await team.call('POST', `/api/apps/approvals/${String(opened.approvalId)}`, { cookie: aiko, body: { decision: 'post' } })
      expect(answered.status).toBe(409)
      expect(calls).toEqual([])
    } finally {
      await close()
      await rm(scratch, { recursive: true, force: true })
    }
  }, 20_000)
})
