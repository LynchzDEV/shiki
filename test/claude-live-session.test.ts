import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { liveClaudeSession } from '../server/claude-live-session'

let dir: string

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skd-live-session-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const write = async (id: string, at: number): Promise<void> => {
  const file = join(dir, `${id}.jsonl`)
  await writeFile(file, '{}\n')
  await utimes(file, at / 1000, at / 1000)
}

test('picks the newest transcript written since the terminal started', async () => {
  await write('old', 1_000)
  await write('first', 5_000)
  await write('second', 6_000)
  expect(await liveClaudeSession(dir, 4_000, new Set())).toBe('second')
})

test('ignores transcripts older than the start', async () => {
  await write('old', 1_000)
  expect(await liveClaudeSession(dir, 4_000, new Set())).toBeNull()
})

test('skips sessions another terminal holds', async () => {
  await write('mine', 5_000)
  await write('theirs', 6_000)
  expect(await liveClaudeSession(dir, 4_000, new Set(['theirs']))).toBe('mine')
})

test('answers null for a missing folder', async () => {
  expect(await liveClaudeSession(join(dir, 'nope'), 0, new Set())).toBeNull()
})
