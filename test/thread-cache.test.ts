import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { appendFile, chmod, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { JobRecord } from '../server/jobs'
import { readRedactedLog } from '../server/log-redaction'
import { assembleCachedThread, createTurnCache, type TurnCache } from '../server/thread-cache'
import { assembleThread, type ThreadMessage } from '../server/threads'

const PINNED_SECONDS = 1_700_000_000
const CLAUDE_THREAD = join(import.meta.dir, 'fixtures', 'activity', 'claude-thread.jsonl')

function job(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'turn-a',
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
    sessionId: null,
    parentJobId: null,
    threadRoot: 'turn-a',
    model: null,
    ...overrides,
  }
}

const answer = (text: string): string => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }) + '\n'
const toolCall = (id: string): string => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'false' } }] } }) + '\n'
const permissionRequest = (requestId: string): string =>
  JSON.stringify({ type: 'skd_permission_request', skd: true, requestId, toolUseID: 't1', toolName: 'Bash', title: 'Claude wants to run a command', description: 'To check the bridge', decisionReason: '', suppressAlways: false, input: { command: 'bun test' } }) + '\n'
const texts = (messages: ThreadMessage[]): string[] => messages.flatMap((message) => message.kind === 'text' ? [message.text] : [])

let dir: string
let cache: TurnCache
const logPath = (id: string): string => join(dir, `${id}.log`)
const load = (chain: JobRecord[], liveLog: ReadonlyMap<string, string> = new Map()): Promise<ThreadMessage[]> => cache.assemble(chain, { logPath, liveLog })

async function writePinned(id: string, content: string): Promise<void> {
  await writeFile(logPath(id), content)
  await utimes(logPath(id), PINNED_SECONDS, PINNED_SECONDS)
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-thread-cache-'))
  process.env.SKD_CONFIG_DIR = dir
  cache = createTurnCache()
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(dir, { recursive: true, force: true })
})

describe('assembleCachedThread', () => {
  test('gives the same messages as assembling from freshly read logs', async () => {
    await writeFile(join(dir, 'secrets.json'), JSON.stringify({ zaiAuthToken: 'zai-secret-value-1' }))
    await writeFile(logPath('turn-a'), await readFile(CLAUDE_THREAD, 'utf8'))
    await writeFile(logPath('turn-b'), answer('the key is zai-secret-value-1') + permissionRequest('r1'))
    await writeFile(logPath('turn-c'), toolCall('t9') + answer('still going'))
    const chain = [
      job({ id: 'turn-a' }),
      job({ id: 'turn-b', prompt: 'say beta', undone: ['t9'] }),
      job({ id: 'turn-c', status: 'running', images: [{ path: '/drops/chat/shot.png', mediaType: 'image/png' }] }),
      job({ id: 'turn-d', speaker: 'bot-1', said: { text: 'hello group', by: 'person-1' } }),
    ]
    const expected = await assembleThread(chain, (id) => readRedactedLog(logPath(id), { ended: chain.find(turn => turn.id === id)?.status !== 'running' }))

    expect(await assembleCachedThread(chain, { logPath, liveLog: new Map() })).toEqual(expected)
    expect(await assembleCachedThread(chain, { logPath, liveLog: new Map() })).toEqual(expected)
    expect(texts(expected)).toContain('the key is [REDACTED]')
  })

  test('serves a turn from memory while its log file is unchanged', async () => {
    await writePinned('turn-a', answer('first answer'))
    expect(texts(await load([job()]))).toEqual(['first answer'])

    await writePinned('turn-a', answer('other answer'))
    expect(texts(await load([job()]))).toEqual(['first answer'])
  })

  test('reads a turn again once its log grows', async () => {
    await writePinned('turn-a', answer('first answer'))
    expect(texts(await load([job()]))).toEqual(['first answer'])

    await appendFile(logPath('turn-a'), answer('second answer'))
    expect(texts(await load([job()]))).toEqual(['first answer', 'second answer'])
  })

  test('a changed job record shows on a warm cache', async () => {
    await writePinned('turn-a', permissionRequest('r1') + toolCall('t9'))
    const running = await load([job({ status: 'running', prompt: 'say alpha' })])
    expect(running.find((message) => message.kind === 'permission')).toMatchObject({ state: 'pending' })

    const finished = await load([job({ status: 'done', prompt: 'say beta', undone: ['t9'] })])
    expect(finished.find((message) => message.kind === 'permission')).toMatchObject({ state: 'cancelled' })
    expect(finished.find((message) => message.kind === 'tool')).toMatchObject({ toolUseId: 't9', undone: true })
    expect(finished.find((message) => message.kind === 'prompt')).toMatchObject({ text: 'say beta' })
  })

  test('a newly added secret is hidden in a turn already in memory', async () => {
    await writePinned('turn-a', answer('token ghp-cache-secret-123456 here'))
    expect(texts(await load([job()]))).toEqual(['token ghp-cache-secret-123456 here'])

    await writeFile(join(dir, 'secrets.json'), JSON.stringify({ zaiAuthToken: 'ghp-cache-secret-123456' }))
    expect(texts(await load([job()]))).toEqual(['token [REDACTED] here'])
  })

  test('a live snapshot log is used as given and not kept for later loads', async () => {
    await writePinned('turn-a', answer('disk answer'))
    expect(texts(await load([job({ status: 'running' })], new Map([['turn-a', answer('live answer')]])))).toEqual(['live answer'])
    expect(texts(await load([job()]))).toEqual(['disk answer'])
  })

  test('a turn whose log is missing shows only its prompt', async () => {
    expect(await load([job()])).toEqual([{ role: 'user', kind: 'prompt', jobId: 'turn-a', ts: 1_000, text: 'say alpha', web: false }])
  })

  test('a rotated secret hides the new value and keeps hiding the old one', async () => {
    await writeFile(join(dir, 'secrets.json'), JSON.stringify({ zaiAuthToken: 'ghp-rotate-old-11' }))
    await writePinned('turn-a', answer('old ghp-rotate-old-11 new ghp-rotate-new-22'))
    expect(texts(await load([job()]))).toEqual(['old [REDACTED] new ghp-rotate-new-22'])

    await writeFile(join(dir, 'secrets.json'), JSON.stringify({ zaiAuthToken: 'ghp-rotate-new-22' }))
    expect(texts(await load([job()]))).toEqual(['old [REDACTED] new [REDACTED]'])
  })

  test('a log that cannot be read is tried again on the next load', async () => {
    await writePinned('turn-a', answer('first answer'))
    await chmod(logPath('turn-a'), 0o000)
    expect(texts(await load([job()]))).toEqual([])

    await chmod(logPath('turn-a'), 0o644)
    expect(texts(await load([job()]))).toEqual(['first answer'])
  })

  test('forgets the least recently loaded turn once the size budget is spent', async () => {
    cache = createTurnCache(160)
    const chain = ['turn-0', 'turn-1', 'turn-2'].map((id) => job({ id }))
    for (const turn of chain) await writePinned(turn.id, answer(`answer ${turn.id}`))
    await load(chain)

    await writePinned('turn-0', answer('xnswer turn-0'))
    await writePinned('turn-2', answer('xnswer turn-2'))
    expect(texts(await load([job({ id: 'turn-2' })]))).toEqual(['answer turn-2'])
    expect(texts(await load([job({ id: 'turn-0' })]))).toEqual(['xnswer turn-0'])
  })

  test('a turn larger than the whole budget is never kept', async () => {
    cache = createTurnCache(50)
    await writePinned('turn-a', answer('first answer'))
    expect(texts(await load([job()]))).toEqual(['first answer'])

    await writePinned('turn-a', answer('other answer'))
    expect(texts(await load([job()]))).toEqual(['other answer'])
  })
})
