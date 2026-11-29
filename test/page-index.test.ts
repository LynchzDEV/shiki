import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createPageIndex, PAGES_INDEX_FILE, type PageIndex } from '../server/page-index'
import { PageReadFailed, pageReader, PageReadTimeout, type PageReader } from '../server/page-reader'
import type { JobRecord } from '../server/jobs'

const TEXT = '```html\n<title>Sales board</title>\n```\n\n```html\n<p>x</p>\n```'
const BOTH_PAGES = [expect.objectContaining({ n: 1, title: 'Sales board' }), expect.objectContaining({ n: 2, title: null })]
const UNCLOSED = '```html\n<p>1</p>\n```\n\n```html\n<p>2'
const UNPLACED = '- x\n\n  ```html\n\t<p>tab</p>\n  ```'
const UNPLACED_HTML = '  <p>tab</p>\n'

function said(text: string): string {
  return JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
}

function delta(text: string): string {
  return JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })
}

function job(id: string, overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id, engine: 'claude', cwd: '/tmp', worktree: null, baseRepo: null, baseBranch: null, label: '', prompt: 'make a page', pid: 1,
    status: 'done', startedAt: 1000, turns: 1, slowAt: null, lastTool: null, endedAt: 1500, exitCode: 0, diffStat: null, reviewedAt: null,
    sessionId: null, parentJobId: null, threadRoot: 'c1', terminalId: null, reviewOf: null, model: null, purpose: 'chat',
    ...overrides,
  }
}

let dir: string
let jobs: JobRecord[]
let logs: Map<string, string>
let reads: string[]
let inFlight: number
let maxInFlight: number
let errors: Mock<typeof console.error>
let readerCalls: number

const countingReader: PageReader = { read: (text, complete) => { readerCalls += 1; return pageReader.read(text, complete) } }
const rejecting = (error: Error): PageReader => ({ read: async () => { readerCalls += 1; throw error } })

const manager = {
  listJobs: () => jobs,
  getJob: (id: string) => jobs.find((candidate) => candidate.id === id),
}

async function readLog(id: string): Promise<string> {
  reads.push(id)
  inFlight += 1
  maxInFlight = Math.max(maxInFlight, inFlight)
  await Bun.sleep(1)
  inFlight -= 1
  return logs.get(id) ?? ''
}

function index(overrides: Partial<Parameters<typeof createPageIndex>[0]> = {}): PageIndex {
  return createPageIndex({ manager, readLog, dir, reader: countingReader, ...overrides })
}

function setJob(id: string, overrides: Partial<JobRecord>): void {
  jobs = jobs.map((candidate) => candidate.id === id ? { ...candidate, ...overrides } : candidate)
}

async function indexFile(): Promise<{ version: number; turns: Record<string, unknown> }> {
  return JSON.parse(await readFile(join(dir, PAGES_INDEX_FILE), 'utf8'))
}

const errorLines = () => errors.mock.calls.map((call) => String(call[0]))

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mc-page-index-'))
  jobs = [
    job('c1', { label: 'Q3 planning', startedAt: 1000 }),
    job('t2', { startedAt: 2000 }),
    job('t3', { startedAt: 3000 }),
  ]
  logs = new Map(jobs.map((entry) => [entry.id, said(TEXT)]))
  reads = []
  inFlight = 0
  maxInFlight = 0
  errors = spyOn(console, 'error').mockImplementation(() => {})
  readerCalls = 0
})

afterEach(async () => {
  errors.mockRestore()
  await rm(dir, { recursive: true, force: true })
})

describe('add', () => {
  test('indexes the titles of a settled turn and saves them at once', async () => {
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    expect((await pages.entries()).get('t2')).toEqual(BOTH_PAGES)
    expect((await indexFile()).turns.t2).toEqual(BOTH_PAGES)
  })

  test('ignores running, agent and deleted turns, and turns of test chats, ask threads and deleted chats', async () => {
    jobs.push(
      job('running', { status: 'running' }),
      job('agent', { purpose: undefined }),
      job('gone', { deletedAt: 5 }),
      job('test-root', { threadRoot: 'test-root', ephemeral: true }),
      job('test-turn', { threadRoot: 'test-root' }),
      job('ask-root', { threadRoot: 'ask-root', askChat: 'c1' }),
      job('ask-turn', { threadRoot: 'ask-root' }),
      job('deleted-root', { threadRoot: 'deleted-root', deletedAt: 5 }),
      job('deleted-turn', { threadRoot: 'deleted-root' }),
    )
    const ignored = ['running', 'agent', 'gone', 'test-turn', 'ask-turn', 'deleted-turn']
    for (const id of ignored) logs.set(id, said(TEXT))
    const pages = index()
    for (const id of ignored) await pages.add(manager.getJob(id)!)
    const keys = [...(await pages.entries()).keys()]
    for (const id of ignored) expect(keys).not.toContain(id)
  })

  test('a turn that ended normally keeps its unclosed last block; stopped and failed turns do not', async () => {
    jobs.push(job('done'), job('failed', { status: 'failed' }), job('stopped', { status: 'failed', stoppedAt: 5 }))
    for (const id of ['done', 'failed', 'stopped']) logs.set(id, said(UNCLOSED))
    const pages = index()
    for (const id of ['done', 'failed', 'stopped']) await pages.add(manager.getJob(id)!)
    const entries = await pages.entries()
    expect(entries.get('done')).toHaveLength(2)
    expect(entries.get('failed')).toHaveLength(1)
    expect(entries.get('stopped')).toHaveLength(1)
  })

  test('a turn with text but no html is stored as having no pages', async () => {
    logs.set('t2', said('Just words.'))
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    expect((await pages.entries()).get('t2')).toEqual([])
  })

  test('finds a closed page written only in stream deltas', async () => {
    setJob('t2', { status: 'failed', stoppedAt: 5 })
    logs.set('t2', [delta('Here:\n\n```'), delta('html\n<title>Sales board</title>\n'), delta('```\n')].join('\n'))
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    expect((await pages.entries()).get('t2')).toEqual([expect.objectContaining({ n: 1, title: 'Sales board' })])
  })

  test('adding the same turn twice keeps one entry', async () => {
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    await pages.add(manager.getJob('t2')!)
    expect([...(await pages.entries()).entries()]).toEqual([['t2', BOTH_PAGES]])
  })
})

describe('backfill', () => {
  test('reads every missing turn once, newest first, one at a time', async () => {
    const pages = index()
    expect(await pages.backfill()).toBe(3)
    expect(reads).toEqual(['t3', 't2', 'c1'])
    expect(maxInFlight).toBe(1)
    reads = []
    expect(await pages.backfill()).toBe(0)
    expect(reads).toEqual([])
  })

  test('a turn that fails to read is logged, skipped and read again next start', async () => {
    const failing = async (id: string) => id === 't2' ? Promise.reject(new Error('disk said no')) : readLog(id)
    const pages = index({ readLog: failing })
    expect(await pages.backfill()).toBe(2)
    expect(errorLines()).toContain('pages: could not index t2: disk said no')
    expect((await pages.entries()).has('t2')).toBe(false)
    expect(pages.indexing()).toBe(false)
    reads = []
    await index().backfill()
    expect(reads).toEqual(['t2'])
  })

  test('a turn whose pages cannot be read is stored with none, logged once and never read again', async () => {
    const pages = index({ reader: rejecting(new PageReadFailed('Maximum call stack size exceeded')) })
    await pages.add(manager.getJob('t2')!)
    expect(await pages.backfill()).toBe(2)
    const entries = await pages.entries()
    for (const id of ['c1', 't2', 't3']) expect(entries.get(id)).toEqual([])
    expect(errorLines().filter((line) => line.startsWith('pages: could not read the pages of t2'))).toEqual(['pages: could not read the pages of t2: Maximum call stack size exceeded'])
    reads = []
    expect(await index().backfill()).toBe(0)
    expect(reads).toEqual([])
  })

  test('a turn too slow to read is stored with none, logged once and never read again', async () => {
    const pages = index({ reader: rejecting(new PageReadTimeout('slow')) })
    await pages.add(manager.getJob('t2')!)
    expect((await pages.entries()).get('t2')).toEqual([])
    expect(errorLines()).toEqual(['pages: t2 too slow to read for pages'])
    readerCalls = 0
    expect(await index().backfill()).toBe(2)
    expect(readerCalls).toBe(2)
    expect((await index().entries()).get('t2')).toEqual([])
  })

  test('a reader that stopped leaves the turn out, so the next start reads it again', async () => {
    const pages = index({ reader: rejecting(new Error('the page reader stopped')) })
    expect(await pages.backfill()).toBe(0)
    expect(errorLines()).toContain('pages: could not index t2: the page reader stopped')
    expect((await pages.entries()).size).toBe(0)
    expect(await index().backfill()).toBe(3)
  })

  test('a turn whose log reads empty is not stored and is read again next start', async () => {
    logs.set('t3', '')
    const pages = index()
    await pages.backfill()
    expect((await pages.entries()).has('t3')).toBe(false)
    reads = []
    await index().backfill()
    expect(reads).toEqual(['t3'])
  })

  test('indexing is true while it runs and false after, even when listing jobs throws', async () => {
    let open = () => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    const pages = index({ readLog: async (id) => { await gate; return readLog(id) } })
    const running = pages.backfill()
    expect(pages.indexing()).toBe(true)
    open()
    await running
    expect(pages.indexing()).toBe(false)
    const broken = index({ manager: { ...manager, listJobs: () => { throw new Error('no jobs') } } })
    await expect(broken.backfill()).rejects.toThrow('no jobs')
    expect(broken.indexing()).toBe(false)
  })

  test('a new index on the same folder starts from the saved titles', async () => {
    const pages = index()
    await pages.backfill()
    const reloaded = index()
    expect(await reloaded.entries()).toEqual(await pages.entries())
    reads = []
    expect(await reloaded.backfill()).toBe(0)
    expect(reads).toEqual([])
    expect(await readFile(join(dir, PAGES_INDEX_FILE), 'utf8')).not.toContain('<p>')
  })

  test('a manager with no chat jobs writes no file', async () => {
    jobs = []
    expect(await index().backfill()).toBe(0)
    expect(await Bun.file(join(dir, PAGES_INDEX_FILE)).exists()).toBe(false)
  })
})

describe('html', () => {
  test('cuts a stored page out of its turn without reading it again', async () => {
    const pages = index()
    await pages.backfill()
    readerCalls = 0
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe('<title>Sales board</title>\n')
    expect(await pages.html(manager.getJob('t2')!, 2)).toBe('<p>x</p>\n')
    expect(readerCalls).toBe(0)
    expect(await readFile(join(dir, PAGES_INDEX_FILE), 'utf8')).not.toContain('<p>')
  })

  test('saves only the title, spans and text length of each page', async () => {
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    expect((await indexFile()).turns.t2).toEqual([{ n: 1, title: 'Sales board', spans: [8, 34], textLength: 60 }, { n: 2, title: null, spans: [48, 56], textLength: 60 }])
  })

  test('an entry that still carries the old closed and complete flags is read and cut as before', async () => {
    await writeFile(join(dir, PAGES_INDEX_FILE), JSON.stringify({ version: 1, turns: { t2: [{ n: 1, title: 'Sales board', closed: true, complete: true, spans: [8, 34], textLength: 60 }] } }))
    const pages = index()
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe('<title>Sales board</title>\n')
    expect(readerCalls).toBe(0)
    expect(errorLines()).toEqual([])
  })

  test('an entry saved before positions reads its turn once, then saves them', async () => {
    await writeFile(join(dir, PAGES_INDEX_FILE), JSON.stringify({ version: 1, turns: { t2: [{ n: 1, title: 'Sales board' }, { n: 2, title: null }] } }))
    const pages = index()
    expect(await pages.html(manager.getJob('t2')!, 2)).toBe('<p>x</p>\n')
    expect(readerCalls).toBe(1)
    expect((await indexFile()).turns.t2).toEqual([expect.objectContaining({ n: 1, spans: [8, 34] }), expect.objectContaining({ n: 2, spans: [48, 56] })])
    expect(await index().html(manager.getJob('t2')!, 1)).toBe('<title>Sales board</title>\n')
    expect(readerCalls).toBe(1)
  })

  test('a turn whose text changed length since it was read is read again', async () => {
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    logs.set('t2', said(`Note first.\n\n${TEXT}`))
    readerCalls = 0
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe('<title>Sales board</title>\n')
    expect(readerCalls).toBe(1)
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe('<title>Sales board</title>\n')
    expect(readerCalls).toBe(1)
  })

  test('an unknown page, a turn with no log and a page its turn no longer holds have no html', async () => {
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    expect(await pages.html(manager.getJob('t2')!, 3)).toBeNull()
    expect(await pages.html(manager.getJob('t3')!, 1)).toBeNull()
    logs.set('t2', said('```html\n<p>only one</p>\n```'))
    expect(await pages.html(manager.getJob('t2')!, 2)).toBeNull()
    logs.set('t2', '')
    expect(await pages.html(manager.getJob('t2')!, 1)).toBeNull()
  })

  test('shows of a page without positions share one read, at once or one after another', async () => {
    logs.set('t2', said(UNPLACED))
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    expect((await pages.entries()).get('t2')).toEqual([expect.objectContaining({ spans: null })])
    readerCalls = 0
    const shown = await Promise.all(Array.from({ length: 20 }, () => pages.html(manager.getJob('t2')!, 1)))
    expect(shown).toEqual(Array.from({ length: 20 }, () => UNPLACED_HTML))
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe(UNPLACED_HTML)
    expect(readerCalls).toBe(1)
    logs.set('t2', said(`Note.\n\n${UNPLACED}`))
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe(UNPLACED_HTML)
    expect(readerCalls).toBe(2)
  })

  test('a value redacted to the same length after a show is never served from the kept read', async () => {
    const secretPage = '- x\n\n  ```html\n\t<p>key abcd123456</p>\n  ```'
    logs.set('t2', said(secretPage))
    const pages = index()
    await pages.add(manager.getJob('t2')!)
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe('  <p>key abcd123456</p>\n')
    logs.set('t2', said(secretPage.replace('abcd123456', '[REDACTED]')))
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe('  <p>key [REDACTED]</p>\n')
  })

  test('keeps the reads of the last 50 turns shown, dropping the least recently shown', async () => {
    const ids = Array.from({ length: 51 }, (_, at) => `u${at}`)
    for (const id of ids) {
      jobs.push(job(id))
      logs.set(id, said(UNPLACED))
    }
    const pages = index()
    for (const id of ids) await pages.add(manager.getJob(id)!)
    readerCalls = 0
    const show = (id: string) => pages.html(manager.getJob(id)!, 1)
    for (const id of ids.slice(0, 50)) await show(id)
    expect(readerCalls).toBe(50)
    await show('u0')
    await show('u50')
    expect(readerCalls).toBe(51)
    await show('u0')
    expect(readerCalls).toBe(51)
    await show('u1')
    expect(readerCalls).toBe(52)
  })

  test('a read the worker never finished is not kept', async () => {
    logs.set('t2', said(UNPLACED))
    await index().add(manager.getJob('t2')!)
    let stopped = false
    const pages = index({ reader: { read: (text, complete) => { readerCalls += 1; if (stopped) return pageReader.read(text, complete); stopped = true; return Promise.reject(new Error('the page reader stopped')) } } })
    readerCalls = 0
    expect(await pages.html(manager.getJob('t2')!, 1)).toBeNull()
    expect(await pages.html(manager.getJob('t2')!, 1)).toBe(UNPLACED_HTML)
    expect(readerCalls).toBe(2)
  })

  test('a turn too slow to read on show has no html and is stored with none', async () => {
    await writeFile(join(dir, PAGES_INDEX_FILE), JSON.stringify({ version: 1, turns: { t2: [{ n: 1, title: 'Sales board' }] } }))
    const pages = index({ reader: rejecting(new PageReadTimeout('slow')) })
    expect(await pages.html(manager.getJob('t2')!, 1)).toBeNull()
    expect((await pages.entries()).get('t2')).toEqual([])
    expect(errorLines()).toEqual(['pages: t2 too slow to read for pages'])
  })

  test('a reader that stopped on show answers no html and keeps the entry', async () => {
    await writeFile(join(dir, PAGES_INDEX_FILE), JSON.stringify({ version: 1, turns: { t2: [{ n: 1, title: 'Sales board' }] } }))
    const pages = index({ reader: rejecting(new Error('the page reader stopped')) })
    expect(await pages.html(manager.getJob('t2')!, 1)).toBeNull()
    expect((await pages.entries()).get('t2')).toEqual([{ n: 1, title: 'Sales board' }])
  })
})

describe('the index file', () => {
  for (const damaged of ['{oops', '{"version":2,"turns":{}}', '{"version":1,"turns":{"t2":[{"n":0,"title":"x"}]}}']) {
    test(`a damaged file (${damaged}) starts empty and is rebuilt`, async () => {
      await writeFile(join(dir, PAGES_INDEX_FILE), damaged)
      const pages = index()
      expect((await pages.entries()).size).toBe(0)
      expect(errorLines().filter((line) => line === 'pages: index unreadable, rebuilding')).toHaveLength(1)
      expect(await pages.backfill()).toBe(3)
      expect((await indexFile()).version).toBe(1)
    })
  }

  test('a missing file is a fresh start, not damage', async () => {
    expect((await index().entries()).size).toBe(0)
    expect(errorLines()).toEqual([])
  })

  test('a failed save is logged and never throws', async () => {
    const pages = index()
    await pages.entries()
    await rm(dir, { recursive: true, force: true })
    await pages.add(manager.getJob('t2')!)
    const saveErrors = errorLines().filter((line) => line.startsWith('pages: could not save the index:'))
    expect(saveErrors).toHaveLength(1)
  })

  test('each save drops turns that can no longer hold pages', async () => {
    const pages = index()
    await pages.backfill()
    setJob('c1', { deletedAt: 5 })
    jobs.push(job('t9', { threadRoot: 't9' }))
    logs.set('t9', said(TEXT))
    await pages.add(manager.getJob('t9')!)
    await pages.flush()
    expect(Object.keys((await indexFile()).turns)).toEqual(['t9'])
  })
})
