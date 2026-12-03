import { afterEach, expect, test } from 'bun:test'
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { LogChunk } from '../server/jobs'
import { streamRedactor } from '../server/log-redaction'
import { createLiveStreamResponse, createLogStreamResponse, type LogReads, type StreamAccess } from '../server/routes/jobs'

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })

async function logFile(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'skd-stream-access-'))
  dirs.push(dir)
  const path = join(dir, 'job.log')
  await writeFile(path, content)
  return path
}

async function untilClosed(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + 3000
  for (;;) {
    const next = await Promise.race([reader.read(), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)])
    if (next === null) throw new Error(`stream stayed open after access ended; got ${JSON.stringify(text)}`)
    if (next.done) return text
    text += decoder.decode(next.value)
  }
}

const firstChunk = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> => new TextDecoder().decode((await reader.read()).value)

test('a log stream closes and sends nothing more once the reader loses access', async () => {
  const path = await logFile('{"line":"before"}\n')
  let allowed = true
  const reader = createLogStreamResponse(path, new AbortController().signal, undefined, undefined, undefined, async () => allowed).body!.getReader()
  expect(await firstChunk(reader)).toContain('before')
  allowed = false
  await appendFile(path, '{"line":"AFTER-REVOKE"}\n')
  expect(await untilClosed(reader)).not.toContain('AFTER-REVOKE')
})

test('a log stream that starts without access sends nothing at all', async () => {
  const path = await logFile('{"line":"NEVER-SENT"}\n')
  const reader = createLogStreamResponse(path, new AbortController().signal, undefined, 0, undefined, async () => false).body!.getReader()
  expect(await untilClosed(reader)).toBe('')
})

test('a stream handed a signal that is already aborted sends nothing at all, its first tail included', async () => {
  const path = await logFile('{"line":"NEVER-SENT"}\n')
  const streams = [
    createLogStreamResponse(path, AbortSignal.abort(), undefined, undefined, undefined, async () => true),
    createLogStreamResponse(path, AbortSignal.abort(), undefined, 0, undefined, async () => true),
    createLiveStreamResponse([{ id: 't-1', path, offset: 0, isRunning: () => true }], AbortSignal.abort(), () => streamRedactor([]), async () => true),
  ]
  expect(await Promise.all(streams.map(response => untilClosed(response.body!.getReader())))).toEqual(['', '', ''])
})

test('a live stream of a chat’s replies closes once the reader loses access', async () => {
  const path = await logFile('{"line":"before"}\n')
  let allowed = true
  const reader = createLiveStreamResponse([{ id: 't-1', path, offset: 0, isRunning: () => true }], new AbortController().signal, () => streamRedactor([]), async () => allowed).body!.getReader()
  expect(await firstChunk(reader)).toContain('before')
  allowed = false
  await appendFile(path, '{"line":"AFTER-REVOKE"}\n')
  expect(await untilClosed(reader)).not.toContain('AFTER-REVOKE')
})

const HELD_LINE: LogChunk = { content: '{"line":"READ-WHILE-REVOKED"}\n', offset: 31 }
const nothingNew = async (_path: string, offset = 0): Promise<LogChunk> => ({ content: '', offset })
const quiet: LogReads = { tail: nothingNew, since: nothingNew, lines: nothingNew }

function heldRead() {
  let requested = () => {}
  const asked = new Promise<void>(resolve => { requested = resolve })
  let release: (chunk: LogChunk) => void = () => {}
  const released = new Promise<LogChunk>(resolve => { release = resolve })
  return { asked, release, read: async (): Promise<LogChunk> => { requested(); return released } }
}

type Open = (path: string, allowed: StreamAccess, read: () => Promise<LogChunk>) => Response
const streams: Array<[string, Open]> = [
  ['the first tail of a log stream', (path, allowed, read) => createLogStreamResponse(path, new AbortController().signal, undefined, undefined, undefined, allowed, { ...quiet, tail: read })],
  ['a log stream following new bytes', (path, allowed, read) => createLogStreamResponse(path, new AbortController().signal, undefined, undefined, () => false, allowed, { ...quiet, since: read })],
  ['a log stream following whole lines', (path, allowed, read) => createLogStreamResponse(path, new AbortController().signal, undefined, 0, undefined, allowed, { ...quiet, lines: read })],
  ['a live stream of a chat’s replies', (path, allowed, read) => createLiveStreamResponse([{ id: 't-1', path, offset: 0, isRunning: () => true }], new AbortController().signal, () => streamRedactor([]), allowed, { ...quiet, lines: read })],
]

test('a log stream whose request ends while its first tail is re-checked sends nothing', async () => {
  const path = await logFile('')
  const request = new AbortController()
  let read = false
  const tail = async (): Promise<LogChunk> => { read = true; return HELD_LINE }
  const allowed: StreamAccess = async () => { if (read) request.abort(); return true }
  const reader = createLogStreamResponse(path, request.signal, undefined, undefined, undefined, allowed, { ...quiet, tail }).body!.getReader()
  expect(await untilClosed(reader)).toBe('')
})

for (const [name, open] of streams) {
  test(`${name} sends nothing it read while the reader lost access, and closes`, async () => {
    const path = await logFile('')
    const held = heldRead()
    let allowed = true
    const reader = open(path, async () => allowed, held.read).body!.getReader()
    await held.asked
    allowed = false
    held.release(HELD_LINE)
    expect(await untilClosed(reader)).toBe('')
  })
}
