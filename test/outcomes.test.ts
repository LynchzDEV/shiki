import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Actor, OutcomeDraft } from '../server/outcome-sources'
import { createOutcomeLedger, originOf, sessionFileStem, type OutcomeOrigin, type SessionSources } from '../server/outcomes'
import { createSessionResolver } from '../server/outcome-session'
import type { JobRecord } from '../server/jobs'
import { leakedRun, withAccountCode } from './support/account-code'

const line = (value: unknown) => `${JSON.stringify(value)}\n`
const MAIN: Actor = { by: 'main', label: 'Main agent', engine: 'claude' }
const bash = (id: string, command: string) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } })
const done = (id: string, content: string, isError = false, extra: Record<string, unknown> = {}) => line({ type: 'user', timestamp: '2026-09-28T10:00:00Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, ...extra })

let root: string
let transcript: string
let clock: number
let sources: SessionSources | null

const drain = async (store: ReturnType<typeof createOutcomeLedger>, key: string) => {
  for (let round = 0; round < 50; round += 1) await store.read(key, 0, 50)
  return store.read(key, 0, 50)
}
const ledger = (overrides: Record<string, unknown> = {}) => createOutcomeLedger({ base: join(root, 'outcomes'), resolve: async () => sources, secrets: async () => ['sk-secret-token-123'], now: () => clock, throttleMs: 0, ...overrides })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mc-outcomes-'))
  transcript = join(root, 'session.jsonl')
  await writeFile(transcript, '')
  clock = 1_000
  sources = { files: [{ id: 'main', parser: 'claude', path: transcript, actor: MAIN, subagents: true }], records: [] }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('outcome ledger', () => {
  test('a known token in a job label is redacted before the outcome is saved', async () => {
    sources = { files: [], records: [{ at: 5, ok: true, kind: 'job', tool: 'Job', target: 'deploy', result: 'done', detail: '', actor: { by: 'spawned', label: 'Job · sk-secret-token-123', engine: 'claude' }, key: 'job:j2' }] }
    await drain(ledger(), 'terminal:t1')
    const saved = await readFile(join(root, 'outcomes', `${sessionFileStem('terminal:t1')}.jsonl`), 'utf8')
    expect(saved).toContain('Job · [REDACTED]')
    expect(saved).not.toContain('sk-secret-token-123')
  })

  test('an outcome saved before its token was connected is served with the token redacted', async () => {
    const connected: string[] = []
    const store = ledger({ secrets: async () => connected })
    sources = { files: sources!.files, records: [{ at: 5, ok: true, kind: 'job', tool: 'Job', target: 'post with xoxp-connected-later-1', result: 'done', detail: 'used xoxp-connected-later-1', actor: { by: 'spawned', label: 'Job · xoxp-connected-later-1', engine: 'claude' }, key: 'job:j1' }] }
    await appendFile(transcript, bash('a', 'curl -H "Authorization: Bearer xoxp-connected-later-1"') + done('a', 'ok xoxp-connected-later-1'))
    expect(JSON.stringify((await drain(store, 'terminal:t1'))?.items)).toContain('xoxp-connected-later-1')
    connected.push('xoxp-connected-later-1')
    const served = JSON.stringify((await store.read('terminal:t1', 0, 50))?.items)
    expect(served).not.toContain('xoxp-connected-later-1')
    expect(served).toContain('[REDACTED]')
  })

  test('appends new outcomes with increasing seq and survives a reload', async () => {
    await appendFile(transcript, bash('a', 'bin/ci') + done('a', 'ok') + bash('b', 'git push') + done('b', 'Exit code 1\nrejected', true))
    const first = await ledger().read('terminal:t1', 0, 50)
    expect(first?.items.map((item) => [item.seq, item.ok, item.target])).toEqual([[1, true, 'bin/ci'], [2, false, 'git push']])
    expect(first?.totals).toEqual({ passed: 1, failed: 1 })
    await appendFile(transcript, bash('c', 'bin/ci') + done('c', 'ok'))
    const reloaded = await ledger().read('terminal:t1', 2, 50)
    expect(reloaded?.items.map((item) => [item.seq, item.target])).toEqual([[3, 'bin/ci']])
    expect(reloaded).toMatchObject({ last: 3, totals: { passed: 2, failed: 1 } })
  })

  test('a use and its result split across syncs, and a half-written line, still pair once', async () => {
    const store = ledger()
    const result = done('x', 'boom', true)
    await appendFile(transcript, bash('x', 'make') + result.slice(0, 20))
    expect((await store.read('terminal:t1', 0, 50))?.items).toEqual([])
    await appendFile(transcript, result.slice(20))
    expect((await store.read('terminal:t1', 0, 50))?.items.map((item) => [item.target, item.ok])).toEqual([['make', false]])
  })

  test('a crash after appending but before saving cursors does not duplicate on the next run', async () => {
    await appendFile(transcript, bash('a', 'bin/ci') + done('a', 'ok'))
    await ledger().read('terminal:t1', 0, 50)
    await rm(join(root, 'outcomes', `${sessionFileStem('terminal:t1')}.state.json`))
    const again = await ledger().read('terminal:t1', 0, 50)
    expect(again?.items.map((item) => item.seq)).toEqual([1])
    expect(again?.totals).toEqual({ passed: 1, failed: 0 })
  })

  test('a truncated source rescans from the start without duplicates', async () => {
    const store = ledger()
    await appendFile(transcript, bash('a', 'bin/ci') + done('a', 'ok') + bash('b', 'ls') + done('b', 'ok'))
    await store.read('terminal:t1', 0, 50)
    await writeFile(transcript, bash('c', 'pwd') + done('c', 'ok'))
    expect((await store.read('terminal:t1', 0, 50))?.items.map((item) => item.target)).toEqual(['bin/ci', 'ls', 'pwd'])
  })

  test('sub-agent transcripts are found and attributed to the agent the parent launched', async () => {
    await appendFile(transcript, line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'ag', name: 'Agent', input: { description: 'review the bump' } }] } }) + done('ag', 'launched', false, { toolUseResult: { agentId: 'a1', status: 'async_launched' } }))
    await mkdir(join(root, 'session', 'subagents'), { recursive: true })
    await writeFile(join(root, 'session', 'subagents', 'agent-a1.jsonl'), bash('s1', 'bin/ci spec/x') + done('s1', 'Exit code 1\nfail', true))
    const page = await ledger().read('terminal:t1', 0, 50)
    expect(page?.items.map((item) => [item.actor.by, item.actor.label, item.target, item.ok])).toEqual([['spawned', 'Sub-agent · review the bump', 'bin/ci spec/x', false]])
  })

  test('record drafts (settled jobs, checks) are added once, and a closed final source is not re-read', async () => {
    const job: OutcomeDraft = { at: 5, ok: false, kind: 'job', tool: 'Job', target: 'export', result: 'Failed · exit 1', detail: '', actor: { by: 'spawned', label: 'Job · export', engine: 'codex' }, key: 'job:j1' }
    const log = join(root, 'job.log')
    await writeFile(log, line({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'make', exit_code: 0, status: 'completed' } }))
    sources = { files: [{ id: 'job:j1', parser: 'codex-exec', path: log, actor: job.actor, final: true }], records: [job] }
    const store = ledger()
    expect((await store.read('chat:c1', 0, 50))?.items.map((item) => item.key)).toEqual(['job:j1', 'job:j1:i1'])
    await appendFile(log, line({ type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: 'late', exit_code: 0, status: 'completed' } }))
    expect((await store.read('chat:c1', 0, 50))?.items).toHaveLength(2)
  })

  test('undated log lines take the log time, so a finished job lands after its own actions', async () => {
    const log = join(root, 'job.log')
    await writeFile(log, line({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'make', exit_code: 1, status: 'failed' } }))
    const written = new Date(1_000_000)
    await utimes(log, written, written)
    const actor: Actor = { by: 'spawned', label: 'Job · build', engine: 'codex' }
    const settled: OutcomeDraft = { at: 1_000_000, ok: true, kind: 'job', tool: 'Job', target: 'build', result: 'Done', detail: '', actor, key: 'job:j1' }
    sources = { files: [{ id: 'job:j1', parser: 'codex-exec', path: log, actor, final: true }], records: [settled] }
    clock = 5_000_000
    const page = await ledger().read('chat:c1', 0, 50)
    expect(page?.items.map((item) => [item.key, item.at])).toEqual([['job:j1:i1', 1_000_000], ['job:j1', 1_000_000]])
  })

  test('a line longer than the per-sync read cap is still read whole', async () => {
    await appendFile(transcript, bash('big', 'bin/ci') + done('big', `Exit code 1\n${'x'.repeat(5_000)}`, true) + bash('next', 'ls') + done('next', 'ok'))
    const page = await drain(ledger({ readBytes: 256 }), 'terminal:t1')
    expect(page?.items.map((item) => [item.target, item.ok])).toEqual([['bin/ci', false], ['ls', true]])
  })

  test('a line beyond the hard line cap is skipped and reading continues after it', async () => {
    await appendFile(transcript, bash('huge', 'cat big') + `{"type":"user","junk":"${'y'.repeat(4_000)}"}\n` + bash('after', 'pwd') + done('after', 'ok'))
    const page = await drain(ledger({ readBytes: 256, maxLineBytes: 1_024 }), 'terminal:t1')
    expect(page?.items.map((item) => item.target)).toEqual(['pwd'])
  })

  test('concurrent first reads of a new session share one load and never duplicate seqs', async () => {
    await appendFile(transcript, bash('a', 'bin/ci') + done('a', 'ok') + bash('b', 'ls') + done('b', 'ok'))
    const store = ledger()
    const [first, second] = await Promise.all([store.read('terminal:t1', 0, 50), store.read('terminal:t1', 0, 50)])
    expect(first?.last).toBe(2)
    expect(second?.last).toBe(2)
    const stored = (await readFile(join(root, 'outcomes', `${sessionFileStem('terminal:t1')}.jsonl`), 'utf8')).trim().split('\n')
    expect(stored.map((row) => JSON.parse(row).seq)).toEqual([1, 2])
  })

  test('secrets in commands and details are redacted before they are stored', async () => {
    await appendFile(transcript, bash('a', 'curl -H "Authorization: sk-secret-token-123" x') + done('a', 'Exit code 1\ntoken sk-secret-token-123 rejected', true))
    const page = await ledger().read('terminal:t1', 0, 50)
    expect(page?.items[0]?.target).not.toContain('sk-secret-token-123')
    expect(page?.items[0]?.detail).not.toContain('sk-secret-token-123')
    const stored = await readFile(join(root, 'outcomes', `${sessionFileStem('terminal:t1')}.jsonl`), 'utf8')
    expect(stored).not.toContain('sk-secret-token-123')
  })

  test('a command and a detail line cut at their length limits keep no part of a code that straddles the cut', async () => {
    const code = 'sk-ant-oat01-TESToutcomecut0123456789abcdefg'
    await appendFile(transcript, bash('a', `curl ${'t'.repeat(175)}${code} x`) + done('a', `Exit code 1\n${'d'.repeat(140)}${code} rejected\nsecond line`, true))
    const page = await ledger({ secrets: async () => [code] }).read('terminal:t1', 0, 50)
    expect(page?.items).toHaveLength(1)
    expect(leakedRun(JSON.stringify(page), code)).toBeUndefined()
    expect(page?.items[0]?.detail).toBe(`${'d'.repeat(140)}[REDACTED] rejected\nsecond line`)
    const stored = await readFile(join(root, 'outcomes', `${sessionFileStem('terminal:t1')}.jsonl`), 'utf8')
    expect(leakedRun(stored, code)).toBeUndefined()
  })

  test('an outcome stored before its secret was known is served with the secret replaced', async () => {
    await appendFile(transcript, bash('a', 'curl -H "x-api-key: sk-later-known-456" x') + done('a', 'Exit code 1\nkey sk-later-known-456 rejected', true))
    await ledger({ secrets: async () => [] }).read('terminal:t1', 0, 50)
    const page = await ledger({ secrets: async () => ['sk-later-known-456'] }).read('terminal:t1', 0, 50)
    expect(page?.items).toHaveLength(1)
    expect(JSON.stringify(page)).not.toContain('sk-later-known-456')
    expect(page?.items[0]?.target).toContain('[REDACTED]')
  })

  test('first page returns the newest items; after pages come oldest first up to the limit', async () => {
    await appendFile(transcript, Array.from({ length: 6 }, (_, index) => bash(`c${index}`, `cmd ${index}`) + done(`c${index}`, 'ok')).join(''))
    const store = ledger()
    expect((await store.read('terminal:t1', 0, 2))?.items.map((item) => item.seq)).toEqual([5, 6])
    expect((await store.read('terminal:t1', 1, 2))?.items.map((item) => item.seq)).toEqual([2, 3])
  })

  test('an unknown session with no stored ledger is null; an ended one still serves its history', async () => {
    await appendFile(transcript, bash('a', 'ls') + done('a', 'ok'))
    await ledger().read('terminal:t1', 0, 50)
    sources = null
    expect(await ledger().read('terminal:nope', 0, 50)).toBeNull()
    expect((await ledger().read('terminal:t1', 0, 50))?.items).toHaveLength(1)
  })

  test('throttle skips re-reading within the window', async () => {
    const store = ledger({ throttleMs: 2_000 })
    await store.read('terminal:t1', 0, 50)
    await appendFile(transcript, bash('a', 'ls') + done('a', 'ok'))
    clock += 1_000
    expect((await store.read('terminal:t1', 0, 50))?.items).toHaveLength(0)
    clock += 1_500
    expect((await store.read('terminal:t1', 0, 50))?.items).toHaveLength(1)
  })

  test('prune removes ledgers untouched for longer than the window', async () => {
    await appendFile(transcript, bash('a', 'ls') + done('a', 'ok'))
    await ledger().read('terminal:old', 0, 50)
    const file = join(root, 'outcomes', `${sessionFileStem('terminal:old')}.jsonl`)
    const past = new Date(Date.now() - 40 * 86_400_000)
    await utimes(file, past, past)
    clock = Date.now()
    expect(await ledger().prune(30 * 86_400_000)).toBe(1)
    expect(await readFile(file, 'utf8').catch(() => null)).toBeNull()
  })
})

describe('outcomes a caller may not see', () => {
  const record = (key: string, at: number, ok = true): OutcomeDraft => ({ at, ok, kind: 'job', tool: 'Job', target: key, result: ok ? 'Done' : 'Failed', detail: '', actor: MAIN, key })
  const hidesH = (origin: OutcomeOrigin) => !('job' in origin && origin.job === 'h')

  test('each stored outcome knows where it came from', () => {
    expect([originOf('main:t1'), originOf('main/agent-a:t2'), originOf('job:j1'), originOf('job:j1:tool'), originOf('run:r1#2#0'), originOf('odd:x')]).toEqual([{ main: true }, { main: true }, { job: 'j1' }, { job: 'j1' }, { run: 'r1' }, null])
  })

  test('hidden outcomes leave no gap in numbering, paging or totals', async () => {
    sources = { files: [], records: [record('job:a', 1), record('job:h', 2, false), record('job:b', 3)] }
    const withHidden = await ledger().read('terminal:t1', 0, 50, hidesH)
    sources = { files: [], records: [record('job:a', 1), record('job:b', 3)] }
    const without = await createOutcomeLedger({ base: join(root, 'other'), resolve: async () => sources, secrets: async () => [], now: () => clock, throttleMs: 0 }).read('terminal:t1', 0, 50, () => true)
    const shape = (page: typeof withHidden) => ({ items: page?.items.map(item => [item.seq, item.target]), totals: page?.totals, last: page?.last })
    expect(shape(withHidden)).toEqual(shape(without))
    expect(shape(withHidden)).toEqual({ items: [[1, 'job:a'], [2, 'job:b']], totals: { passed: 2, failed: 0 }, last: 2 })
    expect((await ledger().read('terminal:t1', 1, 50, hidesH))?.items.map(item => item.target)).toEqual(['job:b'])
  })

  test('a ledger whose every outcome is hidden reads like an empty one, and unknown origins never show', async () => {
    sources = { files: [], records: [record('job:h', 1), record('odd:legacy', 2)] }
    expect(await ledger().read('terminal:t1', 0, 50, hidesH)).toEqual({ items: [], totals: { passed: 0, failed: 0 }, last: 0 })
  })
})

test('a settled job diff stat and a check output are redacted before their length cut, so an outcome detail keeps no part of a code', async () => {
  const code = 'sk-ant-oat01-TESToutcomesource0123456789abc'
  const turn = { id: 'root', engine: 'claude', label: 'Chat', status: 'done', purpose: 'chat', threadRoot: 'root', exitCode: 0, endedAt: 4, diffStat: null } as unknown as JobRecord
  const agent = { id: 'a1', engine: 'codex', label: 'Build', status: 'done', chatId: 'root', threadRoot: 'a1', exitCode: 0, endedAt: 5, diffStat: ` ${'d'.repeat(280)}${code}.ts | 2 +-` } as unknown as JobRecord
  const check = { command: 'bin/ci', args: [], exitCode: 1, output: `${'e'.repeat(140)}${code} failed`, timedOut: false }
  const resolve = createSessionResolver({
    terminals: { get: () => undefined, transcriptPath: async () => null },
    jobs: { listJobs: () => [turn, agent], logPath: id => join(root, `${id}.log`) },
    runs: { matching: match => [{ id: 'r1', label: 'Flow', chatId: 'root', attempts: [{ number: 1, endedAt: 6, checks: [check] }] }].filter(match) },
    reported: async () => null,
  })
  const found = await withAccountCode(code, () => resolve('chat:root'))
  const details = found?.records.map(record => record.detail) ?? []
  expect(details).toHaveLength(2)
  for (const detail of details) expect(leakedRun(detail, code)).toBeUndefined()
})
