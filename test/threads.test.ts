import { describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  TEXT_PREVIEW_CHARS,
  parseActivity,
  parseSessionId,
  parseThread,
  type ActivityEvent,
} from '../server/activity'
import type { JobRecord } from '../server/jobs'
import { engineArgs, engineSupportsResume } from '../server/jobs-engine-iface'
import type { GrantedUse } from '../server/app-grant'
import {
  assembleThread,
  endedNormally,
  eventToMessage,
  heldTurnCount,
  indexable,
  jobMessages,
  messagesFrom,
  previewStrict,
  replySessionId,
  threadChain,
  threadIsRunning,
  threadRootOf,
  threadTurns,
  turnText,
} from '../server/threads'

const CLAUDE_THREAD = join(import.meta.dir, 'fixtures', 'activity', 'claude-thread.jsonl')
const CODEX_THREAD = join(import.meta.dir, 'fixtures', 'activity', 'codex-thread.jsonl')
const CLAUDE_STREAM = join(import.meta.dir, 'fixtures', 'activity', 'claude-stream.jsonl')

const SESSION = 'ffef321c-34a3-4c15-a97a-84c221b610ff'

function read(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

function job(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job-root',
    engine: 'claude',
    cwd: '/Users/x/code/repo',
    label: 'thread-work',
    prompt: 'say alpha',
    pid: 1234,
    status: 'done',
    startedAt: 1_000,
    endedAt: 2_000,
    exitCode: 0,
    diffStat: null,
    reviewedAt: null,
    sessionId: SESSION,
    parentJobId: null,
    threadRoot: 'job-root',
    model: null,
    ...overrides,
  }
}

describe('parseSessionId', () => {
  test('reads the claude session id, which is present from the very first line', async () => {
    const log = await read(CLAUDE_THREAD)
    const firstLineOnly = log.split('\n')[0] as string

    expect(parseSessionId(log)).toBe(SESSION)
    expect(parseSessionId(firstLineOnly)).toBe(SESSION)
  })

  test('reads the id from an init event and from a result event on their own', () => {
    const init = `{"type":"system","subtype":"init","session_id":"${SESSION}"}`
    const result = `{"type":"result","subtype":"success","result":"alpha","session_id":"${SESSION}"}`

    expect(parseSessionId(init)).toBe(SESSION)
    expect(parseSessionId(result)).toBe(SESSION)
  })

  test("reads codex's thread_id off its opening thread.started event", async () => {
    expect(parseSessionId(await read(CODEX_THREAD))).toBe('01a04b70-93e7-7b21-ac23-4b270688e0f0')
  })

  test('keeps the last id seen, so a mid-run fork resumes the newest session', () => {
    const log = [
      '{"type":"system","subtype":"init","session_id":"first"}',
      '{"type":"result","subtype":"success","session_id":"second"}',
    ].join('\n')

    expect(parseSessionId(log)).toBe('second')
  })

  test('returns null for a log with no id, garbage lines, and broken json', () => {
    expect(parseSessionId('')).toBeNull()
    expect(parseSessionId('not json at all\n{"broken":"json"\n{"type":"turn.started"}')).toBeNull()
  })
})

describe('parseThread vs parseActivity', () => {
  test('thread mode keeps assistant text whole with its newlines; ticker mode truncates to one line', async () => {
    const log = await read(CLAUDE_THREAD)
    const full = parseThread(log).find((event) => event.kind === 'text') as ActivityEvent
    const ticker = parseActivity(log).find((event) => event.kind === 'text') as ActivityEvent

    expect(full.detail).toContain('\n')
    expect(full.detail).toContain('wired end to end')
    expect(ticker.detail).not.toContain('\n')
    expect(ticker.detail.length).toBe(TEXT_PREVIEW_CHARS + 1)
    expect(ticker.detail.endsWith('…')).toBe(true)
  })

  test('thread mode keeps the final result whole; ticker mode caps it', async () => {
    const log = await read(CLAUDE_THREAD)
    const full = parseThread(log).find((event) => event.kind === 'result') as ActivityEvent
    const ticker = parseActivity(log).find((event) => event.kind === 'result') as ActivityEvent

    expect(full.detail).toBe('17×23 = **391**.\nCommand ran, output `done`.')
    expect(ticker.detail).toBe('17×23 = **391**. Command ran, output `done`.')
  })

  test('ticker mode carries no thread-only fields, so the feed shape is unchanged', async () => {
    const events = parseActivity(await read(CLAUDE_THREAD))
    for (const event of events) {
      expect(event.input).toBeUndefined()
      expect(event.result).toBeUndefined()
      expect(event.toolUseId).toBeUndefined()
    }
  })
})

describe('thinking blocks', () => {
  test('renders a thinking block with text, in stream position', async () => {
    const events = parseThread(await read(CLAUDE_THREAD))
    const kinds = events.map((event) => event.kind)

    expect(kinds).toEqual(['thinking', 'text', 'tool', 'tool', 'text', 'result'])
    expect(events[0]?.detail).toContain('17*20 = 340')
  })

  // The installed claude emits thinking blocks whose text is empty (signature only) — an empty
  // block must render nothing rather than an empty row. See docs/decisions/threads.md.
  test('skips a signature-only thinking block with no text', () => {
    const line = '{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"","signature":"sig"}]}}'

    expect(parseThread(line)).toEqual([])
  })
})

describe('tool rows in thread mode', () => {
  test('carries the pretty-printed input and the tool_result that follows it', async () => {
    const events = parseThread(await read(CLAUDE_THREAD))
    const bash = events.find((event) => event.title === 'Bash') as ActivityEvent

    expect(bash.detail).toBe('Echo done')
    expect(bash.toolUseId).toBe('toolu_01QXsY4FRUv52EJDVpXBKgyE')
    expect(bash.input).toBe('{\n  "command": "echo done",\n  "description": "Echo done"\n}')
    expect(bash.result).toContain('line one')
    expect(bash.result).toContain('line seven')
    expect(bash.resultIsError).toBe(false)
  })

  test('leaves a tool with no matching result unresolved, which is how a live call renders', async () => {
    const events = parseThread(await read(CLAUDE_THREAD))
    const read2 = events.find((event) => event.title === 'Read') as ActivityEvent

    expect(read2.toolUseId).toBe('toolu_02')
    expect(read2.result).toBeUndefined()
  })

  test('marks a failed tool_result as an error', () => {
    const log = [
      '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"false"}}]}}',
      '{"type":"user","message":{"content":[{"tool_use_id":"t1","type":"tool_result","content":"exit 1","is_error":true}]}}',
    ].join('\n')

    const tool = parseThread(log)[0] as ActivityEvent
    expect(tool.result).toBe('exit 1')
    expect(tool.resultIsError).toBe(true)
  })

  test('flattens a block-array tool_result into text', () => {
    const log = [
      '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"Read","input":{"file_path":"/a"}}]}}',
      '{"type":"user","message":{"content":[{"tool_use_id":"t2","type":"tool_result","content":[{"type":"text","text":"first"},{"type":"text","text":"second"}]}]}}',
    ].join('\n')

    expect((parseThread(log)[0] as ActivityEvent).result).toBe('first\nsecond')
  })

  test('keeps an image tool_result as a marker without its base64 data', () => {
    const log = [
      '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/tmp/shot.png"}}]}}',
      '{"type":"user","message":{"content":[{"tool_use_id":"t1","type":"tool_result","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgoAAAANSUhEUg=="}}]}]}}',
    ].join('\n')

    expect((parseThread(log)[0] as ActivityEvent).result).toBe('{\n  "type": "image",\n  "source": {\n    "type": "base64",\n    "media_type": "image/png"\n  }\n}')
  })

  test('keeps the text next to an image and drops only the base64', () => {
    const log = [
      '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/tmp/shot.jpg"}}]}}',
      '{"type":"user","message":{"content":[{"tool_use_id":"t1","type":"tool_result","content":[{"type":"text","text":"Screenshot taken"},{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"/9j/4AAQ"}}]}]}}',
    ].join('\n')

    expect((parseThread(log)[0] as ActivityEvent).result).toBe('Screenshot taken\n{\n  "type": "image",\n  "source": {\n    "type": "base64",\n    "media_type": "image/jpeg"\n  }\n}')
  })
})

describe('codex stream shapes', () => {
  test('parses the item.completed envelope the installed codex actually emits', async () => {
    const events = parseThread(await read(CODEX_THREAD))

    expect(events.map((event) => `${event.kind}:${event.detail}`)).toEqual([
      'error:Skill descriptions were shortened to fit the skills context budget.',
      'text:bravo',
    ])
  })

  test('still parses the legacy msg envelope', async () => {
    const events = parseActivity(await read(CLAUDE_STREAM))
    expect(events.some((event) => event.detail.startsWith('codex-style line'))).toBe(true)
  })
})

describe('threadChain', () => {
  const root = job({ id: 'a', startedAt: 100, threadRoot: 'a', prompt: 'first' })
  const second = job({ id: 'b', startedAt: 200, threadRoot: 'a', parentJobId: 'a', prompt: 'second' })
  const third = job({ id: 'c', startedAt: 300, threadRoot: 'a', parentJobId: 'b', prompt: 'third' })
  const other = job({ id: 'z', startedAt: 150, threadRoot: 'z', prompt: 'unrelated' })

  test('collects the whole chain in startedAt order, ignoring other threads', () => {
    const chain = threadChain([third, other, root, second], 'a')
    expect(chain.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
  })

  test('a reply whose parent record is missing still renders in the chain', () => {
    const chain = threadChain([root, third], 'a')
    expect(chain.map((entry) => entry.id)).toEqual(['a', 'c'])
  })

  test('treats a record with a blank threadRoot as its own root', () => {
    expect(threadRootOf(job({ id: 'legacy', threadRoot: '' }))).toBe('legacy')
  })

  test('reports the thread as running while any job in it runs', () => {
    expect(threadIsRunning([root, second])).toBe(false)
    expect(threadIsRunning([root, job({ id: 'd', status: 'running' })])).toBe(true)
  })

  test('resolves the reply session id from the newest job that has one', () => {
    expect(replySessionId([job({ sessionId: 'old' }), job({ id: 'b', sessionId: 'new' })])).toBe('new')
    expect(replySessionId([job({ sessionId: 'old' }), job({ id: 'b', sessionId: null })])).toBe('old')
    expect(replySessionId([job({ sessionId: null })])).toBeNull()
    expect(replySessionId([job({ sessionId: 'old', turns: 2 }), job({ id: 'b', sessionId: 'never-started', status: 'failed', turns: 0 })])).toBe('old')
  })
})

describe('assembleThread', () => {
  test('emits each turn as prompt then that job log in stream order', async () => {
    const log = await read(CLAUDE_THREAD)
    const chain = [
      job({ id: 'a', startedAt: 100, prompt: 'say alpha' }),
      job({ id: 'b', startedAt: 200, parentJobId: 'a', prompt: 'what word did you say?' }),
    ]

    const messages = await assembleThread(chain, async () => log)
    const shape = messages.map((message) => `${message.jobId}:${message.role}/${message.kind}`)

    expect(shape).toEqual([
      'a:user/prompt',
      'a:assistant/thinking',
      'a:assistant/text',
      'a:assistant/tool',
      'a:assistant/tool',
      'a:assistant/text',
      'a:result/result',
      'b:user/prompt',
      'b:assistant/thinking',
      'b:assistant/text',
      'b:assistant/tool',
      'b:assistant/tool',
      'b:assistant/text',
      'b:result/result',
    ])
    expect(messages[0]).toEqual({
      role: 'user',
      kind: 'prompt',
      jobId: 'a',
      ts: 100,
      text: 'say alpha',
      web: false,
    })
    expect(messages[7]?.text).toBe('what word did you say?')
  })

  test('a prompt says whether its turn had web access, and an old job without the flag had none', async () => {
    const [withWeb] = jobMessages(job({ id: 'a', web: true }), '')
    const [old] = jobMessages(job({ id: 'b' }), '')
    expect(withWeb).toMatchObject({ kind: 'prompt', web: true })
    expect(old).toMatchObject({ kind: 'prompt', web: false })
  })

  test('a job with an empty log contributes only its user turn', async () => {
    const messages = await assembleThread([job({ id: 'a', prompt: 'hi' })], async () => '')
    expect(messages).toEqual([{ role: 'user', kind: 'prompt', jobId: 'a', ts: 1_000, text: 'hi', web: false }])
  })

  test('a tool message carries its input and result through to the client', async () => {
    const messages = jobMessages(job({ id: 'a' }), await read(CLAUDE_THREAD))
    const tool = messages.find((message) => message.kind === 'tool')

    expect(tool).toMatchObject({
      role: 'assistant',
      kind: 'tool',
      title: 'Bash',
      detail: 'Echo done',
      resultIsError: false,
    })
  })

  test('maps an error event to a failed result message', () => {
    const message = eventToMessage({ kind: 'error', title: 'ERROR', detail: 'boom' }, 'a')
    expect(message).toEqual({ role: 'result', kind: 'result', jobId: 'a', text: 'boom', isError: true })
  })
})

describe('engineArgs', () => {
  test('claude and glm take --resume ahead of -p, leaving the stream flags intact', () => {
    expect(engineArgs('claude', 'hello')).toEqual([
      '-p',
      'hello',
      '--output-format',
      'stream-json',
      '--verbose',
    ])
    expect(engineArgs('glm', 'hello', 'sess-1')).toEqual([
      '--resume',
      'sess-1',
      '-p',
      'hello',
      '--output-format',
      'stream-json',
      '--verbose',
    ])
  })

  test('codex uses its resume subcommand with the flag before the positionals', () => {
    expect(engineArgs('codex', 'hello')).toEqual(['exec', '--dangerously-bypass-approvals-and-sandbox', '--json', 'hello'])
    expect(engineArgs('codex', 'hello', 'thread-1')).toEqual([
      'exec',
      '--dangerously-bypass-approvals-and-sandbox',
      'resume',
      '--json',
      'thread-1',
      'hello',
    ])
  })

  test('an optional model lands as --model on claude/glm and -m right after --json on codex', () => {
    expect(engineArgs('claude', 'hello', undefined, 'opus')).toEqual([
      '-p',
      'hello',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'opus',
    ])
    expect(engineArgs('glm', 'hello', 'sess-1', 'glm-5.3-flash')).toEqual([
      '--resume',
      'sess-1',
      '-p',
      'hello',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'glm-5.3-flash',
    ])
    expect(engineArgs('codex', 'hello', undefined, 'X')).toEqual(['exec', '--dangerously-bypass-approvals-and-sandbox', '--json', '-m', 'X', 'hello'])
    expect(engineArgs('codex', 'hello', 'thread-1', 'X')).toEqual([
      'exec',
      '--dangerously-bypass-approvals-and-sandbox',
      'resume',
      '--json',
      '-m',
      'X',
      'thread-1',
      'hello',
    ])
    expect(engineArgs('claude', 'hello', undefined, '')).toEqual(engineArgs('claude', 'hello'))
  })

  test('every known engine resumes; an unknown one does not', () => {
    expect(engineSupportsResume('claude')).toBe(true)
    expect(engineSupportsResume('glm')).toBe(true)
    expect(engineSupportsResume('codex')).toBe(true)
    expect(engineSupportsResume('mystery')).toBe(false)
  })
})

describe('permission messages', () => {
  const request = (requestId: string, input: Record<string, unknown> = { command: 'bun test' }, toolName = 'Bash'): string =>
    JSON.stringify({ type: 'skd_permission_request', skd: true, requestId, toolUseID: 't1', toolName, title: 'Claude wants to run a command', description: 'To check the bridge', decisionReason: '', suppressAlways: false, input })
  const resolved = (requestId: string, decision: string): string =>
    JSON.stringify({ type: 'skd_permission_resolved', skd: true, requestId, decision })

  test('a request and resolution logged under the legacy mc_ names still pair up', () => {
    const legacy = (line: string) => line.replace('"skd_', '"mc_')
    const events = parseThread([legacy(request('r1')), legacy(resolved('r1', 'deny'))].join('\n'))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'permission', state: 'deny' })
  })

  test('a request plus its resolution is one message carrying the decision', () => {
    const events = parseThread([request('r1'), resolved('r1', 'allow_once')].join('\n'))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'permission', state: 'allow_once', command: 'bun test', title: 'Claude wants to run a command', suppressAlways: false })
    expect(eventToMessage(events[0] as ActivityEvent, 'a')).toMatchObject({ role: 'assistant', kind: 'permission', jobId: 'a', requestId: 'r1', state: 'allow_once', command: 'bun test' })
  })

  test('mc lines never become text', () => {
    const events = parseThread([request('r1'), resolved('r1', 'deny')].join('\n'))
    expect(events.filter((event) => event.kind === 'text')).toHaveLength(0)
  })

  test('a pending request reads cancelled once the turn is not running', () => {
    const messages = jobMessages(job({ id: 'a', status: 'done' }), request('r1'))
    expect(messages.filter((message) => message.kind === 'permission')).toHaveLength(1)
    expect(messages.find((message) => message.kind === 'permission')).toMatchObject({ state: 'cancelled' })
    const running = jobMessages(job({ id: 'a', status: 'running' }), request('r1'))
    expect(running.find((message) => message.kind === 'permission')).toMatchObject({ state: 'pending' })
  })

  test('extracts the file target and the plan text', () => {
    const edit = request('r2', { file_path: '/Users/a/x.ts' }, 'Edit')
    expect(parseThread(edit)[0]).toMatchObject({ kind: 'permission', target: '/Users/a/x.ts', command: null })
    const plan = request('r3', { plan: 'step one' }, 'ExitPlanMode')
    expect(parseThread(plan)[0]).toMatchObject({ kind: 'permission', plan: 'step one' })
  })
})

describe('previewStrict', () => {
  const GRANT: GrantedUse = { name: 'mcp__shiki_apps__slack_read_channel', app: 'slack', action: 'read_channel', kind: 'read', decision: 'allow' }

  test('a strict root, a group root or a turn holding app tools is strict', () => {
    expect(previewStrict({ strictPreview: true }, {})).toBe(true)
    expect(previewStrict({ group: 'g-1' }, {})).toBe(true)
    expect(previewStrict({}, { appGrant: [GRANT] })).toBe(true)
  })

  test('anything else is not', () => {
    expect(previewStrict({}, { appGrant: [] })).toBe(false)
    expect(previewStrict(undefined, undefined)).toBe(false)
  })
})

describe('turnText', () => {
  const said = (text: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  const tool = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'ls' } }] } })

  test('joins the text messages of a turn the way chat does', () => {
    expect(turnText(job({ purpose: 'chat' }), [said('First'), tool, said('Second')].join('\n'))).toBe('First\n\nSecond')
  })

  test('a log with no text is empty', () => {
    expect(turnText(job({ purpose: 'chat' }), tool)).toBe('')
  })
})

describe('indexable', () => {
  const root = (overrides: Partial<JobRecord> = {}) => job({ id: 'c1', threadRoot: 'c1', purpose: 'chat', ...overrides })
  const turn = (overrides: Partial<JobRecord> = {}) => job({ id: 't2', threadRoot: 'c1', purpose: 'chat', status: 'done', ...overrides })
  const lookup = (...jobs: JobRecord[]) => (id: string) => jobs.find((candidate) => candidate.id === id)

  test('a finished turn of a visible chat can hold pages', () => {
    expect(indexable(turn(), lookup(root()))).toBe(true)
  })

  test('running, non-chat and deleted turns cannot', () => {
    expect(indexable(turn({ status: 'running' }), lookup(root()))).toBe(false)
    expect(indexable(turn({ purpose: undefined }), lookup(root()))).toBe(false)
    expect(indexable(turn({ deletedAt: 5 }), lookup(root()))).toBe(false)
  })

  test('turns of test chats, ask threads, deleted chats and missing roots cannot', () => {
    expect(indexable(turn(), lookup(root({ ephemeral: true })))).toBe(false)
    expect(indexable(turn(), lookup(root({ askChat: 'c0' })))).toBe(false)
    expect(indexable(turn(), lookup(root({ deletedAt: 5 })))).toBe(false)
    expect(indexable(turn(), lookup())).toBe(false)
  })
})

describe('endedNormally', () => {
  test('only a done turn nobody stopped ended normally', () => {
    expect(endedNormally({ status: 'done' })).toBe(true)
    expect(endedNormally({ status: 'done', stoppedAt: 5 })).toBe(false)
    expect(endedNormally({ status: 'failed' })).toBe(false)
    expect(endedNormally({ status: 'running' })).toBe(false)
  })
})

describe('thread turns', () => {
  const said = (text: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
  const chain = [
    job({ id: 'a', startedAt: 100, prompt: 'first' }),
    job({ id: 'b', startedAt: 200, parentJobId: 'a', prompt: 'second' }),
    job({ id: 'c', startedAt: 300, parentJobId: 'b', prompt: 'third' }),
  ]
  const messages = chain.flatMap((turn) => jobMessages(turn, said(`answer ${turn.id}`)))

  test("a turn's rev changes when it or an earlier turn changes, not a later one", () => {
    const changed = messages.map((message) => message.jobId === 'b' && message.kind === 'text' ? { ...message, text: 'edited' } : message)
    const before = threadTurns(chain, messages)
    const after = threadTurns(chain, changed)
    expect(after.map((turn) => turn.id)).toEqual(['a', 'b', 'c'])
    expect(after[0]?.rev).toBe(before[0]!.rev)
    expect(after[1]?.rev).not.toBe(before[1]!.rev)
    expect(after[2]?.rev).not.toBe(before[2]!.rev)
  })

  test('a running turn is unsettled', () => {
    const turns = threadTurns([chain[0]!, { ...chain[1]!, status: 'running' }], messages)
    expect(turns.map((turn) => turn.settled)).toEqual([true, false])
  })

  test('heldTurnCount takes a matching prefix', () => {
    const turns = threadTurns(chain, messages)
    expect(heldTurnCount('2.' + turns[1]!.rev, turns)).toBe(2)
  })

  test('heldTurnCount refuses a stale rev, a count past the chain, a malformed value and none', () => {
    const turns = threadTurns(chain, messages)
    expect(heldTurnCount('2.zz', turns)).toBe(0)
    expect(heldTurnCount('9.' + turns[1]!.rev, turns)).toBe(0)
    expect(heldTurnCount('x', turns)).toBe(0)
    expect(heldTurnCount(undefined, turns)).toBe(0)
  })

  test('messagesFrom keeps only the turns after from', () => {
    const turns = threadTurns(chain, messages)
    expect(messagesFrom(messages, turns, 2)).toEqual(messages.filter((message) => message.jobId === 'c'))
    expect(messagesFrom(messages, turns, 0)).toEqual(messages)
  })
})
