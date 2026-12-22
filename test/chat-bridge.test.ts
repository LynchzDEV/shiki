import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { HookCallbackMatcher, Options, PermissionResult, PermissionUpdate, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import {
  chatModeOptions,
  guardHookFor,
  fakeQuery,
  makeSpawner,
  parseControl,
  runBridge,
  settingsPermissionMode,
  type BridgeControl,
  type BridgeLaunch,
  type BridgeQuery,
} from '../server/chat-bridge-core'
import type { ToolGuard } from '../server/tool-guard'
import { leakedRun } from './support/account-code'

const FIXTURES = join(import.meta.dir, 'fixtures', 'chat-bridge')

type Line = Record<string, unknown>

const guardOf = (tools: Partial<ToolGuard['tools']>): ToolGuard => ({
  botName: 'Mali',
  tools: { read: 'off', edit: 'off', web: 'off', ...tools },
  projects: [],
  cwd: '/tmp',
})

const preToolUse = (toolName: string, input: Record<string, unknown>) =>
  ({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: input, tool_use_id: 't1', session_id: '', transcript_path: '', cwd: '' }) as never

async function runHook(options: Options | undefined, toolName: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const matchers = options?.hooks?.PreToolUse as HookCallbackMatcher[]
  return (await matchers[0].hooks[0](preToolUse(toolName, input), 't1', { signal: new AbortController().signal })) as Record<string, unknown>
}

const GLUED_ASK_CODE = 'sk-ant-oat01-TESTqzxg7k9m0123456789bcdfgh'

function baseLaunch(overrides: Partial<BridgeLaunch> = {}): BridgeLaunch {
  return {
    prompt: 'fixture:tools',
    images: [],
    resumeSessionId: null,
    forkSession: false,
    resumeSessionAt: null,
    model: null,
    permissionMode: 'ask',
    appendSystemPrompt: 'RULES',
    disallowedTools: [],
    allowedTools: [],
    claudePath: '/usr/bin/true',
    toolGuard: null,
    botName: null,
    ask: null,
    apps: null,
    ...overrides,
  }
}

function controlQueue(): AsyncIterable<BridgeControl> & { push(control: BridgeControl): void; end(): void } {
  const pending: BridgeControl[] = []
  const waiters: Array<(result: IteratorResult<BridgeControl>) => void> = []
  let done = false
  return {
    push(control) {
      const waiter = waiters.shift()
      if (waiter === undefined) pending.push(control)
      else waiter({ value: control, done: false })
    },
    end() {
      done = true
      for (const waiter of waiters) waiter({ value: undefined as never, done: true })
      waiters.length = 0
    },
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<BridgeControl>> {
          const value = pending.shift()
          if (value !== undefined) return Promise.resolve({ value, done: false })
          if (done) return Promise.resolve({ value: undefined as never, done: true })
          return new Promise((resolve) => waiters.push(resolve))
        },
      }
    },
  }
}

type Harness = { lines: Line[]; controls: ReturnType<typeof controlQueue>; controller: AbortController }

function harness(): Harness {
  return { lines: [], controls: controlQueue(), controller: new AbortController() }
}

async function bridgeRun(launch: BridgeLaunch, h: Harness, query: BridgeQuery, overrides: Partial<Parameters<typeof runBridge>[1]> = {}): Promise<number> {
  return runBridge(launch, {
    query,
    write: (line) => h.lines.push(line as Line),
    controls: h.controls,
    readFile: async () => new Uint8Array(),
    signal: h.controller.signal,
    ...overrides,
  })
}

const byType = (h: Harness, type: string): Line[] => h.lines.filter((line) => line.type === type)

async function firstPrompt(prompt: AsyncIterable<SDKUserMessage>): Promise<SDKUserMessage | undefined> {
  return (await prompt[Symbol.asyncIterator]().next()).value
}

const INIT: SDKMessage = { type: 'system', subtype: 'init', session_id: '11111111-1111-4111-8111-111111111111' } as SDKMessage

function resultLine(isError: boolean): SDKMessage {
  return { type: 'result', subtype: isError ? 'error_during_execution' : 'success', is_error: isError, result: 'done', total_cost_usd: 0.42 } as SDKMessage
}

function recordingQuery(messages: SDKMessage[], captured: { options?: Options; prompt?: SDKUserMessage }, extras: Partial<Pick<ReturnType<BridgeQuery>, 'supportedCommands' | 'getContextUsage'>> = {}): BridgeQuery {
  return ({ prompt, options }) => {
    captured.options = options
    const stream = {
      async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
        captured.prompt = await firstPrompt(prompt)
        for (const message of messages) yield message
      },
      interrupt: async () => undefined,
      supportedCommands: extras.supportedCommands ?? (async () => [{ name: 'review', description: 'Review the current changes', argumentHint: '' }]),
      getContextUsage: extras.getContextUsage ?? (async () => ({ percentage: 62, totalTokens: 124_000, maxTokens: 200_000 }) as never),
    }
    return stream
  }
}

type AskOptions = { suggestions?: PermissionUpdate[]; suppressAlwaysAllowRule?: boolean; title?: string }

function permissionQuery(toolName: string, input: Record<string, unknown>, ask: AskOptions, decisions: PermissionResult[]): BridgeQuery {
  return ({ prompt, options }) => {
    const stream = {
      async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
        await firstPrompt(prompt)
        yield INIT
        yield { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: toolName, input }] }, uuid: '22222222-2222-4222-8222-222222222222', parent_tool_use_id: null } as SDKMessage
        decisions.push((await options.canUseTool?.(toolName, input, {
          signal: new AbortController().signal,
          toolUseID: 't1',
          requestId: 'r1',
          ...(ask.suggestions === undefined ? {} : { suggestions: ask.suggestions }),
          ...(ask.suppressAlwaysAllowRule === undefined ? {} : { suppressAlwaysAllowRule: ask.suppressAlwaysAllowRule }),
          ...(ask.title === undefined ? {} : { title: ask.title }),
        })) as PermissionResult)
        yield { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] }, parent_tool_use_id: null } as SDKMessage
        yield resultLine(false)
      },
      interrupt: async () => undefined,
      supportedCommands: async () => [],
      getContextUsage: async () => ({ percentage: 62, totalTokens: 124_000, maxTokens: 200_000 }) as never,
    }
    return stream
  }
}

const allow = (decision: BridgeControl['decision']): BridgeControl => ({ type: 'permission', requestId: 'r1', decision })

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not reached')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

async function answerFakeAsk(h: Harness, decision: BridgeControl['decision']): Promise<void> {
  await waitFor(() => byType(h, 'skd_permission_request').length > 0)
  const request = byType(h, 'skd_permission_request')[0]
  h.controls.push({ type: 'permission', requestId: String(request.requestId), decision })
}

let envDir: string | undefined

beforeEach(() => { envDir = undefined })
afterEach(async () => {
  if (envDir !== undefined) {
    if (process.env.CLAUDE_CONFIG_DIR === envDir) delete process.env.CLAUDE_CONFIG_DIR
    await rm(envDir, { recursive: true, force: true })
  }
})

describe('always-allow rules', () => {
  test('an addRules suggestion becomes the persisted rule', async () => {
    const decisions: PermissionResult[] = []
    const h = harness()
    h.controls.push(allow('allow_always'))
    const suggestions: PermissionUpdate[] = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'bun test:*' }], behavior: 'allow', destination: 'localSettings' }]
    const code = await bridgeRun(baseLaunch(), h, permissionQuery('Bash', { command: 'x' }, { suggestions }, decisions))
    expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'allow_always', rules: ['Bash(bun test:*)'] })
    expect(decisions[0]).toMatchObject({ behavior: 'allow', updatedPermissions: [{ type: 'addRules', destination: 'session' }] })
    expect(code).toBe(0)
  })

  test('a Bash command without suggestions persists the exact command', async () => {
    const h = harness()
    h.controls.push(allow('allow_always'))
    await bridgeRun(baseLaunch(), h, permissionQuery('Bash', { command: 'ls -la' }, {}, []))
    expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ rules: ['Bash(ls -la)'] })
  })

  test('a Bash command with a glob character is allowed once instead of becoming a wildcard rule', async () => {
    for (const command of ['rm -rf *', 'ls file?.txt', 'cat [ab].md']) {
      const h = harness()
      h.controls.push(allow('allow_always'))
      await bridgeRun(baseLaunch(), h, permissionQuery('Bash', { command }, {}, []))
      expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'allow_always', rules: [], reason: 'no-rule' })
    }
  })

  test('file-writing and read tools persist absolute-path rules', async () => {
    const write = harness()
    write.controls.push(allow('allow_always'))
    await bridgeRun(baseLaunch(), write, permissionQuery('Write', { file_path: '/Users/a/x.ts' }, {}, []))
    expect(byType(write, 'skd_permission_resolved')[0]).toMatchObject({ rules: ['Edit(//Users/a/x.ts)'] })
    const read = harness()
    read.controls.push(allow('allow_always'))
    await bridgeRun(baseLaunch(), read, permissionQuery('Read', { file_path: '/Users/a/y.md' }, {}, []))
    expect(byType(read, 'skd_permission_resolved')[0]).toMatchObject({ rules: ['Read(//Users/a/y.md)'] })
    const bare = harness()
    bare.controls.push(allow('allow_always'))
    await bridgeRun(baseLaunch(), bare, permissionQuery('Read', { pattern: 'x' }, {}, []))
    expect(byType(bare, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'allow_always', rules: [], reason: 'no-rule' })
  })

  test('launch allowedTools reach the query options', async () => {
    const captured: { options?: Options } = {}
    const h = harness()
    await bridgeRun(baseLaunch({ allowedTools: ['Bash(x)'] }), h, recordingQuery([INIT, resultLine(false)], captured))
    expect(captured.options?.allowedTools).toEqual(['Bash(x)'])
  })
})

describe('tool guard hook', () => {
  test('a guarded launch registers a PreToolUse hook and denies Bash', async () => {
    const captured: { options?: Options } = {}
    await bridgeRun(baseLaunch({ toolGuard: guardOf({}) }), harness(), recordingQuery([INIT, resultLine(false)], captured))
    const output = await runHook(captured.options, 'Bash', { command: 'ls' })
    expect(output.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' })
    expect((output.hookSpecificOutput as { permissionDecisionReason: string }).permissionDecisionReason.startsWith('Blocked: ')).toBe(true)
  })

  test('an unguarded launch has no hooks', async () => {
    const captured: { options?: Options } = {}
    await bridgeRun(baseLaunch({ allowedTools: ['Bash(x)'] }), harness(), recordingQuery([INIT, resultLine(false)], captured))
    expect(captured.options?.hooks).toBeUndefined()
    expect(captured.options?.allowedTools).toEqual(['Bash(x)'])
  })

  test('a guarded ask returns permissionDecision ask', async () => {
    const captured: { options?: Options } = {}
    await bridgeRun(baseLaunch({ toolGuard: guardOf({ edit: 'ask' }) }), harness(), recordingQuery([INIT, resultLine(false)], captured))
    const output = await runHook(captured.options, 'Bash', { command: 'ls' })
    expect(output.hookSpecificOutput).toMatchObject({ permissionDecision: 'ask', permissionDecisionReason: 'Mali asks first for this tool.' })
  })

  test('a guarded allow says so', async () => {
    const output = await guardHookFor(guardOf({ edit: 'allow' }))(preToolUse('Bash', { command: 'ls' }), 't1', { signal: new AbortController().signal })
    expect(output).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow', permissionDecisionReason: 'Allowed for Mali.' } })
  })

  test('the hook ignores other hook events', async () => {
    const output = await guardHookFor(guardOf({}))({ hook_event_name: 'Stop' } as never, undefined, { signal: new AbortController().signal })
    expect(output).toEqual({})
  })

  test('a web-only guard blocks the web, leaves other tools to the usual permissions and keeps launch allowedTools', async () => {
    const captured: { options?: Options } = {}
    await bridgeRun(baseLaunch({ toolGuard: { ...guardOf({ read: 'allowed', edit: 'allowed' }), webOnly: true }, allowedTools: ['Bash(x)'] }), harness(), recordingQuery([INIT, resultLine(false)], captured))
    expect(captured.options?.allowedTools).toEqual(['Bash(x)'])
    expect((await runHook(captured.options, 'WebSearch', { query: 'x' })).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny' })
    expect(await runHook(captured.options, 'Bash', { command: 'ls' })).toEqual({})
    for (const permissionMode of ['settings', 'bypass'] as const) {
      const unprompted: { options?: Options } = {}
      await bridgeRun(baseLaunch({ permissionMode, toolGuard: { ...guardOf({ read: 'allowed', edit: 'allowed' }), webOnly: true } }), harness(), recordingQuery([INIT, resultLine(false)], unprompted))
      expect((await runHook(unprompted.options, 'WebSearch', { query: 'x' })).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny' })
      if (permissionMode === 'bypass') expect(unprompted.options?.permissionMode).toBe('bypassPermissions')
    }
  })

  test('a guarded launch ignores launch allowedTools', async () => {
    const captured: { options?: Options } = {}
    await bridgeRun(baseLaunch({ toolGuard: guardOf({}), allowedTools: ['Bash(x)'] }), harness(), recordingQuery([INIT, resultLine(false)], captured))
    expect(captured.options?.allowedTools).toEqual([])
  })

  test('a guarded bot that reads files names Grep and Glob, which native Claude Code hides otherwise, and the hook still decides them', async () => {
    for (const read of ['allowed', 'ask'] as const) {
      const captured: { options?: Options } = {}
      await bridgeRun(baseLaunch({ toolGuard: guardOf({ read }), allowedTools: ['Bash(x)'] }), harness(), recordingQuery([INIT, resultLine(false)], captured))
      expect(captured.options?.allowedTools).toEqual(['Grep', 'Glob'])
      expect((await runHook(captured.options, 'Grep', { pattern: 'x', path: '/etc' })).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny' })
    }
  })

  test('the fake engine reports a hook deny as a tool error without asking', async () => {
    const h = harness()
    const code = await bridgeRun(baseLaunch({ prompt: 'fixture:blocked', toolGuard: guardOf({}) }), h, fakeQuery(FIXTURES))
    const toolResult = h.lines.find((line) => line.type === 'user' && JSON.stringify(line).includes('tool_result'))
    expect(JSON.stringify(toolResult)).toContain('"is_error":true')
    expect(JSON.stringify(toolResult)).toContain('Blocked: Mali')
    expect(byType(h, 'skd_permission_request')).toHaveLength(0)
    expect(code).toBe(0)
  })
})

describe('permission round trip through the fake engine', () => {
  test('allow once answers the tool call and the turn succeeds', async () => {
    const h = harness()
    const running = bridgeRun(baseLaunch({ prompt: 'fixture:permission' }), h, fakeQuery(FIXTURES))
    await answerFakeAsk(h, 'allow_once')
    const code = await running
    expect(byType(h, 'skd_permission_request')[0]).toMatchObject({ skd: true, toolName: 'Bash', title: 'Claude wants to run a command' })
    expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'allow_once' })
    const toolResult = h.lines.find((line) => line.type === 'user' && JSON.stringify(line).includes('tool_result'))
    expect(JSON.stringify(toolResult)).toContain('"content":"ok"')
    expect(JSON.stringify(toolResult)).toContain('"is_error":false')
    expect(byType(h, 'result')[0]).toMatchObject({ is_error: false })
    expect(code).toBe(0)
  })

  test('deny marks the tool result as an error', async () => {
    const h = harness()
    const running = bridgeRun(baseLaunch({ prompt: 'fixture:permission' }), h, fakeQuery(FIXTURES))
    await answerFakeAsk(h, 'deny')
    await running
    expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'deny' })
    const toolResult = h.lines.find((line) => line.type === 'user' && JSON.stringify(line).includes('tool_result'))
    expect(JSON.stringify(toolResult)).toContain('"is_error":true')
    expect(JSON.stringify(toolResult)).toContain('declined this in Shikidan')
  })

  test('a message sent while a card waits cancels the card and tells the bot why', async () => {
    const h = harness()
    const running = bridgeRun(baseLaunch({ prompt: 'fixture:permission' }), h, fakeQuery(FIXTURES))
    await waitFor(() => byType(h, 'skd_permission_request').length > 0)
    h.controls.push({ type: 'message', id: 'm-1', text: 'skip that, read the logs' })
    await running
    expect(byType(h, 'skd_permission_resolved')).toEqual([expect.objectContaining({ decision: 'cancelled', reason: 'message' })])
    const toolResult = h.lines.find((line) => line.type === 'user' && JSON.stringify(line).includes('tool_result'))
    expect(JSON.stringify(toolResult)).toContain('sent a new message instead')
  })

  test('in a bot chat the approval title names the bot: web tools in plain words, Claude Code\'s own title with the bot for "Claude", else "wants to use"', async () => {
    const titleOf = async (toolName: string, botName: string | null, title?: string): Promise<unknown> => {
      const h = harness()
      h.controls.push(allow('allow_once'))
      await bridgeRun(baseLaunch({ botName }), h, permissionQuery(toolName, {}, { ...(title === undefined ? {} : { title }) }, []))
      return byType(h, 'skd_permission_request')[0]?.title
    }
    expect(await titleOf('WebSearch', 'Biz grill bot', 'Claude wants to use WebSearch')).toBe('Biz grill bot wants to search the web')
    expect(await titleOf('WebFetch', 'Biz grill bot')).toBe('Biz grill bot wants to open a web page')
    expect(await titleOf('WebSearch', 'Shiki', 'Claude wants to use WebSearch')).toBe('Shiki wants to search the web')
    expect(await titleOf('Bash', 'Biz grill bot', 'Claude wants to run a command')).toBe('Biz grill bot wants to run a command')
    expect(await titleOf('Bash', 'Shiki', 'Claude wants to run a command')).toBe('Shiki wants to run a command')
    expect(await titleOf('Edit', 'Shiki', 'Allow editing notes.md?')).toBe('Allow editing notes.md?')
    expect(await titleOf('Bash', 'Shiki')).toBe('Shiki wants to use Bash')
    expect(await titleOf('WebSearch', null, 'Claude wants to search the web')).toBe('Claude wants to search the web')
    expect(await titleOf('WebSearch', null)).toBe('Claude wants to use WebSearch')
  })

  test('suppressAlways treats allow_always as allow once', async () => {
    const decisions: PermissionResult[] = []
    const h = harness()
    h.controls.push(allow('allow_always'))
    await bridgeRun(baseLaunch(), h, permissionQuery('Bash', { command: 'ls' }, { suppressAlwaysAllowRule: true }, decisions))
    expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'allow_once' })
    expect(decisions[0]).not.toHaveProperty('updatedPermissions')
  })

  test('a guarded bot never offers or keeps always-allow, and a web-only guard still does', async () => {
    const decisions: PermissionResult[] = []
    const guarded = harness()
    guarded.controls.push(allow('allow_always'))
    await bridgeRun(baseLaunch({ toolGuard: guardOf({ edit: 'ask' }) }), guarded, permissionQuery('Bash', { command: 'ls' }, {}, decisions))
    expect(byType(guarded, 'skd_permission_request')[0]).toMatchObject({ suppressAlways: true })
    expect(byType(guarded, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'allow_once' })
    expect(decisions[0]).not.toHaveProperty('updatedPermissions')
    const webOnly = harness()
    webOnly.controls.push(allow('allow_always'))
    await bridgeRun(baseLaunch({ toolGuard: { ...guardOf({ read: 'allowed', edit: 'allowed' }), webOnly: true } }), webOnly, permissionQuery('Bash', { command: 'ls -la' }, {}, []))
    expect(byType(webOnly, 'skd_permission_request')[0]).toMatchObject({ suppressAlways: false })
    expect(byType(webOnly, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'allow_always', rules: ['Bash(ls -la)'] })
  })

  test('an ask turn never offers or keeps always-allow, even unguarded', async () => {
    const decisions: PermissionResult[] = []
    const h = harness()
    h.controls.push(allow('allow_always'))
    await bridgeRun(baseLaunch({ neverAlways: true }), h, permissionQuery('Bash', { command: 'ls' }, {}, decisions))
    expect(byType(h, 'skd_permission_request')[0]).toMatchObject({ suppressAlways: true })
    expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'allow_once' })
    expect(decisions[0]).not.toHaveProperty('updatedPermissions')
  })

  test('both permission lines carry the time they were written, which the ask limit counts from', async () => {
    const h = harness()
    h.controls.push(allow('allow_once'))
    const before = Date.now()
    await bridgeRun(baseLaunch(), h, permissionQuery('Bash', { command: 'ls' }, {}, []))
    const after = Date.now()
    const requested = byType(h, 'skd_permission_request')[0]!.at as number
    const resolved = byType(h, 'skd_permission_resolved')[0]!.at as number
    expect(requested).toBeWithin(before, after + 1)
    expect(resolved).toBeWithin(requested, after + 1)
  })

  test('controls ending while pending reads as a restart', async () => {
    const h = harness()
    h.controls.end()
    await bridgeRun(baseLaunch({ prompt: 'fixture:permission' }), h, fakeQuery(FIXTURES))
    expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'cancelled', reason: 'restart' })
    const toolResult = h.lines.find((line) => line.type === 'user' && JSON.stringify(line).includes('tool_result'))
    expect(JSON.stringify(toolResult)).toContain('Shikidan restarted')
  })

  test('a ten minute silence cancels with reason timeout', async () => {
    const h = harness()
    await bridgeRun(baseLaunch({ prompt: 'fixture:permission' }), h, fakeQuery(FIXTURES), { waitMs: async () => {} })
    expect(byType(h, 'skd_permission_resolved')[0]).toMatchObject({ decision: 'cancelled', reason: 'timeout' })
  })
})

describe('prompt content', () => {
  test('images travel as base64 blocks before the text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-bridge-img-'))
    envDir = undefined
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    await writeFile(join(dir, 'shot.png'), bytes)
    const captured: { options?: Options; prompt?: SDKUserMessage } = {}
    const h = harness()
    const code = await runBridge(baseLaunch({ prompt: 'what is this', images: [{ path: join(dir, 'shot.png'), mediaType: 'image/png' }] }), {
      query: recordingQuery([INIT, resultLine(false)], captured),
      write: (line) => h.lines.push(line as Line),
      controls: h.controls,
      readFile: async (path) => (path.endsWith('shot.png') ? bytes : new Uint8Array()),
      signal: h.controller.signal,
    })
    const content = (captured.prompt?.message as { content: Array<Record<string, unknown>> }).content
    expect(content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(bytes).toString('base64') } })
    expect((content[1] as { text: string }).text).toBe('what is this')
    expect(code).toBe(0)
    await rm(dir, { recursive: true, force: true })
  })
})

describe('stop and failure', () => {
  test('an abort mid-reply exits 143 without a success result', async () => {
    const h = harness()
    const running = bridgeRun(baseLaunch({ prompt: 'fixture:slow' }), h, fakeQuery(FIXTURES))
    await waitFor(() => byType(h, 'stream_event').length > 0)
    h.controller.abort()
    expect(await running).toBe(143)
    expect(byType(h, 'result').filter((line) => line.is_error !== true)).toHaveLength(0)
  })

  test('a thrown query reports the error with the collected stderr', async () => {
    const h = harness()
    const failing: BridgeQuery = ({ prompt, options }) => {
      const stream = {
        async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
          await firstPrompt(prompt)
          yield INIT
          options.spawnClaudeCodeProcess?.({ command: '/bin/sh', args: ['-c', 'echo e1 >&2'], cwd: process.cwd(), env: { ...process.env } } as never)
          await new Promise((resolve) => setTimeout(resolve, 150))
          throw new Error('boom')
        },
        interrupt: async () => undefined,
        supportedCommands: async () => [],
        getContextUsage: async () => ({ percentage: 0, totalTokens: 0, maxTokens: 0 }) as never,
      }
      return stream
    }
    const code = await bridgeRun(baseLaunch(), h, failing)
    expect(code).toBe(1)
    expect(byType(h, 'skd_child')[0]).toMatchObject({ skd: true })
    expect(byType(h, 'skd_stderr').map((line) => line.text).join('')).toContain('e1')
    expect(h.lines.at(-1)).toMatchObject({ type: 'result', is_error: true, result: 'boom\ne1' })
  })
})

describe('the stderr kept for a failure report', () => {
  test('drops a code joined to a long run of letters that its cut lands in', async () => {
    const code = 'sk-ant-oat01-TESTqzxq8k9m0123456789bcdfgh'
    const h = harness()
    const failing: BridgeQuery = ({ prompt, options }) => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
        await firstPrompt(prompt)
        yield INIT
        options.spawnClaudeCodeProcess?.({ command: '/bin/sh', args: ['-c', `printf "%s" "$0" >&2; head -c 2000 /dev/zero | tr '\\0' z >&2; printf ' ' >&2; head -c ${4096 + 21 - code.length - 2001} /dev/zero | tr '\\0' y >&2`, code], cwd: process.cwd(), env: { ...process.env } } as never)
        await new Promise((resolve) => setTimeout(resolve, 300))
        throw new Error('boom')
      },
      interrupt: async () => undefined,
      supportedCommands: async () => [],
      getContextUsage: async () => ({ percentage: 0, totalTokens: 0, maxTokens: 0 }) as never,
    })
    expect(await bridgeRun(baseLaunch(), h, failing)).toBe(1)
    const result = String(h.lines.at(-1)!.result)
    expect(result.startsWith('boom\n yyy')).toBe(true)
    expect(leakedRun(result, code)).toBeUndefined()
  })
})

describe('query options', () => {
  test('carry the preset system prompt, the blocked ask tool and the parent env', async () => {
    const captured: { options?: Options } = {}
    const h = harness()
    await bridgeRun(baseLaunch({ appendSystemPrompt: 'RULES' }), h, recordingQuery([INIT, resultLine(false)], captured))
    expect(captured.options?.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: 'RULES' })
    expect(captured.options?.disallowedTools).toContain('AskUserQuestion')
    expect((captured.options?.env as Record<string, string>).PATH).toBe(process.env.PATH)
    expect(captured.options?.pathToClaudeCodeExecutable).toBe('/usr/bin/true')
    expect(captured.options?.includePartialMessages).toBe(true)
  })

  test('a chat that may make tasks is offered schedule_task, and ask_bot only when there are bots to ask', async () => {
    const tasksOnly: { options?: Options } = {}
    await bridgeRun(baseLaunch({ ask: { url: 'http://127.0.0.1:1', token: 't', bots: [], tasks: true } }), harness(), recordingQuery([INIT, resultLine(false)], tasksOnly))
    expect(tasksOnly.options?.allowedTools).toEqual(['mcp__shiki__schedule_task'])
    const askOnly: { options?: Options } = {}
    await bridgeRun(baseLaunch({ ask: { url: 'http://127.0.0.1:1', token: 't', bots: [{ id: 'dev', name: 'Dev', description: '' }] } }), harness(), recordingQuery([INIT, resultLine(false)], askOnly))
    expect(askOnly.options?.allowedTools).toEqual(['mcp__shiki__ask_bot'])
  })

  test('map the chat permission modes onto SDK modes', async () => {
    const ask: { options?: Options } = {}
    await bridgeRun(baseLaunch({ permissionMode: 'ask' }), harness(), recordingQuery([INIT, resultLine(false)], ask))
    expect(ask.options?.permissionMode).toBe('default')
    const bypass: { options?: Options } = {}
    await bridgeRun(baseLaunch({ permissionMode: 'bypass' }), harness(), recordingQuery([INIT, resultLine(false)], bypass))
    expect(bypass.options?.permissionMode).toBe('bypassPermissions')
    expect(bypass.options?.allowDangerouslySkipPermissions).toBe(true)
  })

  test("the settings mode reads the claude config dir's defaultMode", async () => {
    envDir = await mkdtemp(join(tmpdir(), 'mc-bridge-cfg-'))
    await writeFile(join(envDir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }))
    process.env.CLAUDE_CONFIG_DIR = envDir
    const captured: { options?: Options } = {}
    await bridgeRun(baseLaunch({ permissionMode: 'settings' }), harness(), recordingQuery([INIT, resultLine(false)], captured))
    expect(captured.options?.permissionMode).toBe('acceptEdits')
    expect(captured.options?.allowDangerouslySkipPermissions).toBeUndefined()
  })

  test('the settings mode falls back to default without a settings file', async () => {
    envDir = await mkdtemp(join(tmpdir(), 'mc-bridge-cfg-'))
    process.env.CLAUDE_CONFIG_DIR = envDir
    const captured: { options?: Options } = {}
    await bridgeRun(baseLaunch({ permissionMode: 'settings' }), harness(), recordingQuery([INIT, resultLine(false)], captured))
    expect(captured.options?.permissionMode).toBe('default')
  })
})

describe('settingsPermissionMode', () => {
  test('reads known modes and falls back to default', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-bridge-settings-'))
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }))
    expect(settingsPermissionMode(dir)).toBe('auto')
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }))
    expect(settingsPermissionMode(dir)).toBe('bypassPermissions')
    expect(settingsPermissionMode(join(dir, 'missing'))).toBe('default')
    await writeFile(join(dir, 'settings.json'), '{oops')
    expect(settingsPermissionMode(dir)).toBe('default')
    await rm(dir, { recursive: true, force: true })
  })

  test('a bypassPermissions settings mode also sets the dangerous skip flag', () => {
    process.env.CLAUDE_CONFIG_DIR = '/definitely/missing/mc-bridge-test'
    expect(chatModeOptions('bypass')).toEqual({ permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true })
    delete process.env.CLAUDE_CONFIG_DIR
  })
})

describe('makeSpawner', () => {
  test('reports the child pid and drains its stderr', async () => {
    const lines: Line[] = []
    const stderr: string[] = []
    const spawner = makeSpawner((line) => lines.push(line as Line), (text) => stderr.push(text))
    const child = spawner({ command: '/bin/sh', args: ['-c', 'echo e1 >&2'], cwd: process.cwd(), env: { ...process.env } } as never)
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(lines[0]).toMatchObject({ type: 'skd_child', skd: true })
    expect(typeof lines[0].pid).toBe('number')
    expect(Math.abs(Number(lines[0].startedAt) - Date.now())).toBeLessThan(5000)
    expect(stderr.join('')).toContain('e1')
    expect(child.exitCode).toBe(0)
  })

  test.skipIf(!existsSync('/proc/sys/kernel/random/boot_id'))('logs the child boot id and start time so a reused pid is never mistaken for it', () => {
    const lines: Line[] = []
    const spawner = makeSpawner((line) => lines.push(line as Line), () => {})
    const child = spawner({ command: 'sleep', args: ['5'], cwd: process.cwd(), env: { ...process.env } } as never)
    try {
      const stat = readFileSync(`/proc/${lines[0].pid}/stat`, 'utf8')
      expect(lines[0]).toMatchObject({
        bootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
        procStart: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]),
      })
    } finally {
      child.kill('SIGKILL')
    }
  })
})

describe('bridge info lines', () => {
  test('commands and context arrive after init and result', async () => {
    const h = harness()
    const code = await bridgeRun(baseLaunch({ prompt: 'fixture:tools' }), h, fakeQuery(FIXTURES))
    const commands = byType(h, 'skd_commands')[0]
    expect((commands?.commands as Array<{ name: string }>).map((command) => command.name)).toEqual(['review', 'compact', 'init'])
    expect(byType(h, 'skd_context')[0]).toMatchObject({ percentage: 62, totalTokens: 124_000, maxTokens: 200_000 })
    expect(code).toBe(0)
    const commandsIndex = h.lines.indexOf(commands)
    const contextIndex = h.lines.findIndex((line) => line.type === 'skd_context')
    const resultIndex = h.lines.findIndex((line) => line.type === 'result')
    expect(resultIndex).toBeGreaterThan(-1)
    expect(contextIndex).toBeGreaterThan(resultIndex)
    expect(h.lines.findIndex((line) => line.type === 'system')).toBeLessThan(commandsIndex)
  })

  test('a hanging supportedCommands probe skips its line without blocking the run', async () => {
    const h = harness()
    const code = await bridgeRun(baseLaunch(), h, recordingQuery([INIT, resultLine(false)], {}), {
      waitMs: async () => {},
    })
    expect(code).toBe(0)
    expect(byType(h, 'skd_commands')).toHaveLength(0)
  })
})

describe('ask tool', () => {
  const ask = { url: 'http://127.0.0.1:7812', token: 'skt_token', bots: [{ id: 'super-dev', name: 'Super Dev', description: '' }] }
  const optionsFor = async (launch: Partial<BridgeLaunch>): Promise<Options | undefined> => {
    const captured: { options?: Options } = {}
    await bridgeRun(baseLaunch(launch), harness(), recordingQuery([INIT, resultLine(false)], captured))
    return captured.options
  }

  test('a launch that can ask registers the shiki server and allows the ask tool', async () => {
    const talk = await optionsFor({ toolGuard: guardOf({}), ask })
    expect(talk?.mcpServers?.shiki).toBeDefined()
    expect(talk?.allowedTools).toEqual(['mcp__shiki__ask_bot'])
    expect((await optionsFor({ toolGuard: guardOf({ read: 'allowed' }), ask }))?.allowedTools).toEqual(['Grep', 'Glob', 'mcp__shiki__ask_bot'])
    expect((await optionsFor({ allowedTools: ['Bash(ls)'], ask }))?.allowedTools).toEqual(['Bash(ls)', 'mcp__shiki__ask_bot'])
  })

  test("a launch that can't ask has no MCP servers", async () => {
    const options = await optionsFor({ allowedTools: ['Bash(ls)'] })
    expect(options?.mcpServers).toBeUndefined()
    expect(options?.allowedTools).toEqual(['Bash(ls)'])
  })

  test('the fake ask line calls the ask tool and returns its answer', async () => {
    const h = harness()
    const asked: Array<{ bot: string; question: string }> = []
    const code = await bridgeRun(baseLaunch({ prompt: 'fixture:ask', ask }), h, fakeQuery(FIXTURES), {
      tools: { ask_bot: async (args) => { asked.push(args); return { text: 'Mostly yes.', isError: false } } },
    })
    expect(code).toBe(0)
    expect(asked).toEqual([{ bot: 'super-dev', question: 'What files are in the project?' }])
    const results = byType(h, 'user').flatMap(line => (line.message as { content: Line[] }).content).filter(block => block.type === 'tool_result')
    expect(results).toEqual([expect.objectContaining({ content: 'Mostly yes.', is_error: false })])
    const uses = byType(h, 'assistant').flatMap(line => (line.message as { content: Line[] }).content).filter(block => block.type === 'tool_use')
    expect(uses[0]).toMatchObject({ name: 'mcp__shiki__ask_bot', input: { bot: 'super-dev', question: 'What files are in the project?' } })
  })
})

describe('app tools', () => {
  const search = { short: 'drive_search', title: 'Google Drive', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, write: false, decision: 'ask' as const }

  async function withStub(run: (url: string, hits: string[]) => Promise<void>): Promise<void> {
    const hits: string[] = []
    const stub = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async (request) => {
      hits.push(`${request.headers.get('x-skd-apps')} ${(await request.json() as { tool: string }).tool}`)
      return Response.json({ text: 'found it', isError: false })
    } })
    try { await run(`http://127.0.0.1:${stub.port}`, hits) } finally { stub.stop(true) }
  }
  const results = (h: Harness) => byType(h, 'user').flatMap(line => (line.message as { content: Line[] }).content).filter(block => block.type === 'tool_result')

  test('an ask tool waits on the bridge’s own permission card, with no Always, then runs once allowed', async () => {
    await withStub(async (url, hits) => {
      const h = harness()
      const running = bridgeRun(baseLaunch({ prompt: 'fixture:app-ask', toolGuard: { ...guardOf({}), apps: { 'mcp__shiki_apps__drive_search': 'allow' } }, apps: { url, token: 'skt_t', key: 'bridge-key', test: false, tools: [search] } }), h, fakeQuery(FIXTURES))
      await answerFakeAsk(h, 'allow_once')
      expect(await running).toBe(0)
      expect(byType(h, 'skd_permission_request')).toEqual([expect.objectContaining({ toolName: 'mcp__shiki_apps__drive_search', suppressAlways: true, input: { query: 'renewals' }, description: '{"query":"renewals"}' })])
      expect(hits).toEqual(['bridge-key drive_search'])
      expect(results(h)).toEqual([expect.objectContaining({ content: 'found it', is_error: false })])
    })
  })

  test('an ask card description drops a code joined to a long run of letters that its cut lands in', async () => {
    await withStub(async (url) => {
      const h = harness()
      const running = bridgeRun(baseLaunch({ prompt: 'fixture:app-ask-glued', toolGuard: { ...guardOf({}), apps: { 'mcp__shiki_apps__drive_search': 'allow' } }, apps: { url, token: 'skt_t', key: 'bridge-key', test: false, tools: [search] } }), h, fakeQuery(FIXTURES))
      await answerFakeAsk(h, 'allow_once')
      expect(await running).toBe(0)
      const description = String(byType(h, 'skd_permission_request')[0]!.description)
      expect(leakedRun(description, GLUED_ASK_CODE)).toBeUndefined()
      expect(description).toBe('{"query":"')
    })
  })

  test('an unguarded turn’s ask card offers no Always, and a denied ask tool never reaches Shikidan', async () => {
    await withStub(async (url, hits) => {
      const h = harness()
      const running = bridgeRun(baseLaunch({ prompt: 'fixture:app-ask', apps: { url, token: 'skt_t', key: 'bridge-key', test: false, tools: [search] } }), h, fakeQuery(FIXTURES))
      await answerFakeAsk(h, 'deny')
      await running
      expect(byType(h, 'skd_permission_request')).toEqual([expect.objectContaining({ toolName: 'mcp__shiki_apps__drive_search', suppressAlways: true })])
      expect(hits).toEqual([])
      expect(results(h)).toEqual([expect.objectContaining({ is_error: true })])
    })
  })
})

const IDLE = { type: 'system', subtype: 'session_state_changed', state: 'idle' } as SDKMessage
const RUNNING = { type: 'system', subtype: 'session_state_changed', state: 'running' } as SDKMessage
const echoOf = (message: SDKUserMessage): SDKMessage => ({ type: 'user', message: message.message, parent_tool_use_id: null, isReplay: true, uuid: message.uuid } as SDKMessage)
const said = (text: string): SDKMessage => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null } as SDKMessage)

type SdkScript = (read: () => Promise<SDKUserMessage | undefined>, captured: SDKUserMessage[]) => AsyncGenerator<SDKMessage>

function scriptedQuery(script: SdkScript, captured: SDKUserMessage[] = [], options: { options?: Options; interrupts?: number } = {}): BridgeQuery {
  return ({ prompt, options: given }) => {
    options.options = given
    const input = prompt[Symbol.asyncIterator]()
    const read = async () => {
      const next = await input.next()
      if (next.done) return undefined
      captured.push(next.value)
      return next.value
    }
    return {
      [Symbol.asyncIterator]: () => script(read, captured),
      interrupt: async () => { options.interrupts = (options.interrupts ?? 0) + 1; return undefined },
      supportedCommands: async () => [],
      getContextUsage: async () => ({ percentage: 1, totalTokens: 1, maxTokens: 2 }) as never,
    }
  }
}

describe('messages sent while a reply runs', () => {
  test('a message line reaches the running reply as a now-priority prompt, and its echo logs it where the bot read it', async () => {
    const h = harness()
    const captured: SDKUserMessage[] = []
    const run = bridgeRun(baseLaunch({ prompt: 'first' }), h, scriptedQuery(async function* (read) {
      yield echoOf((await read())!)
      yield INIT
      yield RUNNING
      yield said('working on it')
      h.controls.push({ type: 'message', id: 'm-1', text: 'also add tests' })
      const slipped = (await read())!
      yield said('still going')
      yield echoOf(slipped)
      yield said('done, with tests')
      yield resultLine(false)
      yield IDLE
      await read()
    }, captured))
    expect(await run).toBe(0)
    expect(captured[1]).toMatchObject({ type: 'user', message: { role: 'user', content: 'also add tests' }, priority: 'now', uuid: 'm-1' })
    const order = h.lines.map((line) => line.type === 'assistant' ? `said:${((line.message as { content: Array<{ text: string }> }).content[0].text)}` : String(line.type))
    expect(order.filter((entry) => entry.startsWith('said:') || entry === 'skd_user_message')).toEqual(['said:working on it', 'said:still going', 'skd_user_message', 'said:done, with tests'])
    expect(byType(h, 'skd_user_message')).toEqual([{ type: 'skd_user_message', skd: true, id: 'm-1', text: 'also add tests' }])
    expect(h.lines.some((line) => line.isReplay === true)).toBe(false)
  })

  test('a message sent while the bot works interrupts the step, and the cut-off result is not logged', async () => {
    const h = harness()
    const seen: { interrupts?: number } = {}
    let interruptsAtRead = -1
    const run = bridgeRun(baseLaunch({ prompt: 'first' }), h, scriptedQuery(async function* (read) {
      yield echoOf((await read())!)
      yield INIT
      yield RUNNING
      yield said('running the slow command')
      h.controls.push({ type: 'message', id: 'm-1', text: 'stop, say PINEAPPLE' })
      const slipped = (await read())!
      interruptsAtRead = seen.interrupts ?? 0
      yield resultLine(true)
      yield echoOf(slipped)
      yield said('PINEAPPLE')
      yield resultLine(false)
      yield IDLE
      await read()
    }, [], seen))
    expect(await run).toBe(0)
    expect(interruptsAtRead).toBe(1)
    expect(seen.interrupts).toBe(1)
    expect(byType(h, 'result')).toEqual([expect.objectContaining({ is_error: false })])
  })

  test('a message that lands between answers, when nothing is running, does not interrupt', async () => {
    const h = harness()
    const seen: { interrupts?: number } = {}
    const run = bridgeRun(baseLaunch({ prompt: 'first' }), h, scriptedQuery(async function* (read) {
      await read()
      yield INIT
      yield RUNNING
      yield said('ALPHA')
      yield resultLine(false)
      h.controls.push({ type: 'message', id: 'm-late', text: 'now say BETA' })
      const late = (await read())!
      yield echoOf(late)
      yield said('BETA')
      yield resultLine(false)
      yield IDLE
      await read()
    }, [], seen))
    expect(await run).toBe(0)
    expect(seen.interrupts ?? 0).toBe(0)
    expect(byType(h, 'result')).toHaveLength(2)
  })

  test('the input stays open past a result until the SDK goes idle, so a message landing as a reply ends gets its own answer', async () => {
    const h = harness()
    const run = bridgeRun(baseLaunch({ prompt: 'first' }), h, scriptedQuery(async function* (read) {
      await read()
      yield INIT
      yield RUNNING
      yield said('ALPHA')
      yield resultLine(false)
      h.controls.push({ type: 'message', id: 'm-late', text: 'now say BETA' })
      const late = await read()
      if (late === undefined) return
      yield echoOf(late)
      yield said('BETA')
      yield resultLine(false)
      yield IDLE
      await read()
    }))
    expect(await run).toBe(0)
    expect(byType(h, 'result')).toHaveLength(2)
    expect(byType(h, 'skd_user_message').map((line) => line.id)).toEqual(['m-late'])
  })

  test('a message after idle is never read, so it stays queued for the next turn', async () => {
    const h = harness()
    let afterIdle: SDKUserMessage | undefined | 'unread' = 'unread'
    const run = bridgeRun(baseLaunch({ prompt: 'first' }), h, scriptedQuery(async function* (read) {
      await read()
      yield INIT
      yield RUNNING
      yield resultLine(false)
      yield IDLE
      h.controls.push({ type: 'message', id: 'm-after', text: 'too late' })
      afterIdle = await read()
    }))
    expect(await run).toBe(0)
    expect(afterIdle).toBeUndefined()
    expect(byType(h, 'skd_user_message')).toEqual([])
  })

  test('an SDK that never reports its state closes the input at the result, as before', async () => {
    const h = harness()
    let afterResult: SDKUserMessage | undefined | 'unread' = 'unread'
    const run = bridgeRun(baseLaunch({ prompt: 'first' }), h, scriptedQuery(async function* (read) {
      await read()
      yield INIT
      yield resultLine(false)
      afterResult = await read()
    }))
    expect(await run).toBe(0)
    expect(afterResult).toBeUndefined()
  })

  test('an echo of a message Shikidan did not slip in, such as the first prompt, logs nothing extra', async () => {
    const h = harness()
    await bridgeRun(baseLaunch({ prompt: 'first' }), h, scriptedQuery(async function* (read) {
      yield echoOf((await read())!)
      yield INIT
      yield resultLine(false)
    }))
    expect(byType(h, 'skd_user_message')).toEqual([])
    expect(h.lines.filter((line) => line.type === 'user')).toEqual([])
  })

  test('the launch asks the SDK to echo user messages and report idle', async () => {
    const h = harness()
    const seen: { options?: Options } = {}
    await bridgeRun(baseLaunch(), h, scriptedQuery(async function* (read) {
      await read()
      yield resultLine(false)
    }, [], seen))
    expect(seen.options?.extraArgs).toEqual({ 'replay-user-messages': null })
    expect((seen.options?.env as Record<string, string>).CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS).toBe('1')
  })
})

describe('parseControl', () => {
  test('reads permission answers and messages, and drops anything else', () => {
    expect(parseControl('{"type":"permission","requestId":"r1","decision":"deny"}')).toEqual({ type: 'permission', requestId: 'r1', decision: 'deny' })
    expect(parseControl('{"type":"message","id":"m-1","text":"hi"}')).toEqual({ type: 'message', id: 'm-1', text: 'hi' })
    expect(parseControl('{"type":"message","id":"","text":"hi"}')).toBeNull()
    expect(parseControl('{"type":"message","id":"m-1","text":"  "}')).toBeNull()
    expect(parseControl('{"type":"permission","requestId":"r1","decision":"maybe"}')).toBeNull()
    expect(parseControl('not json')).toBeNull()
  })
})
