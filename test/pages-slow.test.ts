import { expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { JOBS_FILE, LOGS_DIR, type JobRecord } from '../server/jobs'
import { PAGES_INDEX_FILE } from '../server/page-index'

const FIXTURE = join(import.meta.dir, 'fixtures', 'chat-bridge', 'page-list-lazy.jsonl')
const POLL_MS = 20

const turn: JobRecord = {
  id: 'lazy', engine: 'claude', cwd: '/tmp', worktree: null, baseRepo: null, baseBranch: null, label: 'Results', prompt: 'list the rows', pid: 1,
  status: 'done', startedAt: 1000, turns: 1, slowAt: null, lastTool: null, endedAt: 2000, exitCode: 0, diffStat: null, reviewedAt: null,
  sessionId: null, parentJobId: null, threadRoot: 'lazy', terminalId: null, reviewOf: null, model: null, purpose: 'chat',
}

const get = (path: string) => new Request(`http://127.0.0.1:7777${path}`, { headers: { host: '127.0.0.1:7777' } })

test('the server keeps answering health for the 5 s a turn too slow to read gets, then stores it with no pages', async () => {
  const errors = spyOn(console, 'error').mockImplementation(() => {})
  const dir = await mkdtemp(join(tmpdir(), 'mc-pages-slow-'))
  const previous = process.env.SKD_CONFIG_DIR
  process.env.SKD_CONFIG_DIR = dir
  try {
    await mkdir(join(dir, LOGS_DIR), { recursive: true })
    await writeFile(join(dir, JOBS_FILE), `${JSON.stringify(turn)}\n`)
    const assistant = (await readFile(FIXTURE, 'utf8')).split('\n')[1]!
    await writeFile(join(dir, LOGS_DIR, 'lazy.log'), `${assistant}\n`)
    const { createApp } = await import('../server/index')
    const started = performance.now()
    const app = await createApp()
    const lags: number[] = []
    let indexing = true
    const deadline = performance.now() + 12000
    while (indexing && performance.now() < deadline) {
      const asked = performance.now()
      await Bun.sleep(POLL_MS)
      const health = await app.handle(get('/api/health'))
      lags.push(performance.now() - asked - POLL_MS)
      expect(health.status).toBe(200)
      indexing = ((await (await app.handle(get('/api/pages'))).json()) as { indexing: boolean }).indexing
    }
    expect(indexing).toBe(false)
    expect(performance.now() - started).toBeGreaterThanOrEqual(5000)
    expect(lags.length).toBeGreaterThan(40)
    expect(Math.max(...lags)).toBeLessThan(100)
    const saved = JSON.parse(await readFile(join(dir, PAGES_INDEX_FILE), 'utf8')) as { turns: Record<string, unknown> }
    expect(saved.turns.lazy).toEqual([])
    expect(errors.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('too slow'))).toEqual(['pages: lazy too slow to read for pages'])
  } finally {
    errors.mockRestore()
    if (previous === undefined) delete process.env.SKD_CONFIG_DIR
    else process.env.SKD_CONFIG_DIR = previous
    await rm(dir, { recursive: true, force: true })
  }
}, 20000)
