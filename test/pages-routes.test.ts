import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'
import { Lexer } from 'marked'

import { createJobManager, JOBS_FILE, LOGS_DIR, type JobManager, type JobRecord } from '../server/jobs'
import { readRedactedLog } from '../server/log-redaction'
import { createPageIndex, PAGES_INDEX_FILE, type PageIndex } from '../server/page-index'
import { pageReader, type PageReader } from '../server/page-reader'
import { pageRows, type PageRow } from '../server/pages'
import { pagesRoutes } from '../server/routes/pages'

function said(text: string): string {
  return JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
}

function job(id: string, overrides: Partial<JobRecord>): JobRecord {
  return {
    id, engine: 'claude', cwd: '/tmp', worktree: null, baseRepo: null, baseBranch: null, label: '', prompt: 'make a page', pid: 1,
    status: 'done', startedAt: 1000, turns: 1, slowAt: null, lastTool: null, endedAt: 2000, exitCode: 0, diffStat: null, reviewedAt: null,
    sessionId: null, parentJobId: null, threadRoot: 'c1', terminalId: null, reviewOf: null, model: null, purpose: 'chat',
    ...overrides,
  }
}

const JOBS = [
  job('c1', { label: 'Q3 planning', startedAt: 1000, endedAt: 2000 }),
  job('t2', { startedAt: 3000, endedAt: 4000, web: true }),
  job('t3', { startedAt: 4500, endedAt: 5000 }),
]
const LOGS: Record<string, string> = {
  c1: said('```html\n<title>Sales board</title>\n```'),
  t2: said('```html\n<title>sales BOARD</title>\n```\n\n```html\n<p>x</p>\n```'),
  t3: said('Again:\n\n```html\n<title>Sales board</title>\n```'),
}

type Listed = { pages: PageRow[]; total: number; indexing: boolean }

let configDir: string
let previousConfigDir: string | undefined
let manager: JobManager
let index: PageIndex
let reads: string[]
let readerCalls: number

const readLog = (id: string) => readRedactedLog(manager.logPath(id), { ended: manager.getJob(id)?.status !== 'running' })
const countingReader: PageReader = { read: (text, complete) => { readerCalls += 1; return pageReader.read(text, complete) } }
const app = (pages = index, jobs = manager) => new Elysia().use(pagesRoutes({ manager: jobs, index: pages, groups: { listAny: async () => [] } }))

async function get(path: string, instance = app()): Promise<Response> {
  return instance.handle(new Request(`http://127.0.0.1:7777${path}`, { headers: { host: '127.0.0.1:7777' } }))
}

async function list(path = '/api/pages', instance = app()): Promise<Listed> {
  return await (await get(path, instance)).json() as Listed
}

beforeEach(async () => {
  previousConfigDir = process.env.SKD_CONFIG_DIR
  configDir = await mkdtemp(join(tmpdir(), 'mc-pages-routes-'))
  process.env.SKD_CONFIG_DIR = configDir
  await mkdir(join(configDir, LOGS_DIR), { recursive: true })
  await writeFile(join(configDir, JOBS_FILE), JOBS.map((record) => JSON.stringify(record)).join('\n') + '\n')
  for (const [id, log] of Object.entries(LOGS)) await writeFile(join(configDir, LOGS_DIR, `${id}.log`), `${log}\n`)
  manager = createJobManager({ home: configDir })
  reads = []
  readerCalls = 0
  index = createPageIndex({ manager, readLog: async (id) => { reads.push(id); return readLog(id) }, reader: countingReader })
  await index.backfill()
  reads = []
  readerCalls = 0
})

afterEach(async () => {
  await index.flush()
  if (previousConfigDir === undefined) delete process.env.SKD_CONFIG_DIR
  else process.env.SKD_CONFIG_DIR = previousConfigDir
  await rm(configDir, { recursive: true, force: true })
})

describe('GET /api/pages', () => {
  test('lists the rows from the index and live jobs without reading a log', async () => {
    const listed = await list()
    expect(listed.pages.map((row) => row.id)).toEqual(['c1.1', 't2.2'])
    expect(listed).toEqual({ pages: pageRows(await index.entries(), manager.getJob, () => true), total: 2, indexing: false, scoped: true })
    expect(listed.pages[0]!.versions.map((version) => version.id)).toEqual(['c1.1', 't2.1', 't3.1'])
    expect(reads).toEqual([])
  })

  test('pages through and searches every row', async () => {
    const paged = await list('/api/pages?limit=1&offset=1')
    expect(paged.pages.map((row) => row.id)).toEqual(['t2.2'])
    expect(paged.total).toBe(2)
    expect((await list('/api/pages?q=sales')).pages.map((row) => row.id)).toEqual(['c1.1'])
  })

  test('refuses a bad limit or offset', async () => {
    for (const limit of ['0', '201', 'x']) {
      const response = await get(`/api/pages?limit=${limit}`)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'limit must be a whole number from 1 to 200' })
    }
    const response = await get('/api/pages?offset=-1')
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'offset must be a whole number' })
  })

  test('a restart keeps every row', async () => {
    const before = await list()
    const restarted = createJobManager({ home: configDir })
    const reloaded = createPageIndex({ manager: restarted, readLog })
    expect(await reloaded.backfill()).toBe(0)
    await reloaded.add(restarted.getJob('t3')!)
    expect(await list('/api/pages', app(reloaded, restarted))).toEqual(before)
    const saved = JSON.parse(await readFile(join(configDir, PAGES_INDEX_FILE), 'utf8')) as { turns: Record<string, unknown> }
    expect(Object.keys(saved.turns).sort()).toEqual(['c1', 't2', 't3'])
  })
})

describe('GET /api/pages for one bot or group', () => {
  beforeEach(async () => {
    const extra = [
      job('c4', { label: 'Ana chat', threadRoot: 'c4', bot: 'ana', startedAt: 6000, endedAt: 6500 }),
      job('c5', { label: 'Team room', threadRoot: 'c5', bot: 'ana', group: 'g1', startedAt: 7000, endedAt: 7500 }),
    ]
    await writeFile(join(configDir, JOBS_FILE), [...JOBS, ...extra].map((record) => JSON.stringify(record)).join('\n') + '\n')
    await writeFile(join(configDir, LOGS_DIR, 'c4.log'), `${said('```html\n<title>Ana board</title>\n```')}\n`)
    await writeFile(join(configDir, LOGS_DIR, 'c5.log'), `${said('```html\n<title>Team board</title>\n```')}\n`)
    await index.flush()
    manager = createJobManager({ home: configDir })
    index = createPageIndex({ manager, readLog })
    await index.backfill()
  })

  test('bot keeps that bot\'s own chats, and chats with no bot belong to Shiki', async () => {
    expect((await list()).pages.map((row) => row.id)).toEqual(['c5.1', 'c4.1', 'c1.1', 't2.2'])
    const ana = await list('/api/pages?bot=ana')
    expect(ana.pages.map((row) => row.id)).toEqual(['c4.1'])
    expect(ana.total).toBe(1)
    expect((await list('/api/pages?bot=shikidan')).pages.map((row) => row.id)).toEqual(['c1.1', 't2.2'])
    expect((await list('/api/pages?bot=nobody')).pages).toEqual([])
  })

  test('group keeps that group\'s chats only', async () => {
    expect((await list('/api/pages?group=g1')).pages.map((row) => row.id)).toEqual(['c5.1'])
    expect((await list('/api/pages?group=g2')).total).toBe(0)
  })

  test('first puts that chat\'s pages on top, before paging', async () => {
    expect((await list('/api/pages?first=c1')).pages.map((row) => row.id)).toEqual(['c1.1', 't2.2', 'c5.1', 'c4.1'])
    expect((await list('/api/pages?first=c1&limit=1&offset=1')).pages.map((row) => row.id)).toEqual(['t2.2'])
    expect((await list('/api/pages?bot=shikidan&first=c4')).pages.map((row) => row.id)).toEqual(['c1.1', 't2.2'])
  })
})

describe('GET /api/pages/:id', () => {
  test('a row id shows its newest version, reading only that turn', async () => {
    const response = await get('/api/pages/c1.1')
    expect(response.headers.get('content-type')).toStartWith('application/json')
    const body = await response.json() as { page: PageRow; version: { id: string; v: number }; html: string }
    expect(body.page.id).toBe('c1.1')
    expect(body.version).toMatchObject({ id: 't3.1', v: 3 })
    expect(body.html).toBe('<title>Sales board</title>\n')
    expect(reads).toEqual(['t3'])
  })

  test('v picks a version', async () => {
    const body = await (await get('/api/pages/c1.1?v=1')).json() as { version: { v: number } }
    expect(body.version.v).toBe(1)
    expect(reads).toEqual(['c1'])
    const bad = await get('/api/pages/c1.1?v=x')
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: 'v must be a version number' })
    const past = await get('/api/pages/c1.1?v=9')
    expect(past.status).toBe(404)
    expect(await past.json()).toEqual({ error: 'page not found' })
  })

  test('unknown and forged ids read no log', async () => {
    for (const id of ['nope.1', '..%2F..%2Fsecrets.1']) {
      const response = await get(`/api/pages/${id}`)
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'page not found' })
    }
    expect(reads).toEqual([])
  })

  test('showing a stored page reads its log but never lexes it', async () => {
    const lexing = spyOn(Lexer.prototype, 'blockTokens')
    try {
      const body = await (await get('/api/pages/t2.2')).json() as { html: string }
      expect(body.html).toBe('<p>x</p>\n')
      expect(lexing).not.toHaveBeenCalled()
    } finally {
      lexing.mockRestore()
    }
    expect(readerCalls).toBe(0)
    expect(reads).toEqual(['t2'])
  })

  test('a page no longer in its log is gone', async () => {
    await writeFile(join(configDir, LOGS_DIR, 't3.log'), `${said('No page any more.')}\n`)
    const response = await get('/api/pages/c1.1')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'This page is no longer in its chat.' })
  })
})
