import { describe, expect, test } from 'bun:test'

import type { GrantedUse } from '../server/app-grant'
import type { IndexedPage } from '../server/html-pages'
import type { JobRecord } from '../server/jobs'
import { findPage, pageId, pageRows, parsePageId, searchRows, type PageRow } from '../server/pages'

const GRANT: GrantedUse = { name: 'mcp__shiki_apps__slack_read_channel', app: 'slack', action: 'read_channel', kind: 'read', decision: 'allow' }

function job(id: string, overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id, engine: 'claude', cwd: '/tmp', worktree: null, baseRepo: null, baseBranch: null, label: '', prompt: 'make a page', pid: 1,
    status: 'done', startedAt: 1000, turns: 1, slowAt: null, lastTool: null, endedAt: 2000, exitCode: 0, diffStat: null, reviewedAt: null,
    sessionId: null, parentJobId: null, threadRoot: 'c1', terminalId: null, reviewOf: null, model: null, purpose: 'chat',
    ...overrides,
  }
}

type Fixture = { jobs: Map<string, JobRecord>; entries: Map<string, IndexedPage[]> }

function fixture(changes: Record<string, Partial<JobRecord>> = {}): Fixture {
  const jobs = [
    job('c1', { label: 'Q3 planning', startedAt: 1000, endedAt: 2000 }),
    job('t2', { startedAt: 3000, endedAt: 4000, web: true }),
    job('t3', { startedAt: 4500, endedAt: 5000 }),
  ].map((record) => ({ ...record, ...changes[record.id] }))
  return {
    jobs: new Map(jobs.map((record) => [record.id, record])),
    entries: new Map([
      ['c1', [{ n: 1, title: 'Sales board' }]],
      ['t2', [{ n: 1, title: 'sales BOARD' }, { n: 2, title: null }]],
      ['t3', [{ n: 1, title: 'Sales board' }]],
    ]),
  }
}

function rowsOf(setup: Fixture, reads: (root: JobRecord) => boolean = () => true): PageRow[] {
  return pageRows(setup.entries, (id) => setup.jobs.get(id), reads)
}

const ids = (rows: readonly PageRow[]) => rows.map((row) => row.id)

describe('pageRows', () => {
  test('versions of one title in one chat make one row, oldest first', () => {
    expect(rowsOf(fixture())[0]).toEqual({
      id: 'c1.1', title: 'Sales board', chat: { id: 'c1', title: 'Q3 planning' }, updatedAt: 5000, versions: [
        { id: 'c1.1', v: 1, turn: 'c1', at: 2000, title: 'Sales board', mode: 'click', strict: false },
        { id: 't2.1', v: 2, turn: 't2', at: 4000, title: 'sales BOARD', mode: 'auto', strict: false },
        { id: 't3.1', v: 3, turn: 't3', at: 5000, title: 'Sales board', mode: 'click', strict: false },
      ],
    })
  })

  test('an untitled page is its own row, titled after its chat', () => {
    const rows = rowsOf(fixture())
    expect(rows).toHaveLength(2)
    expect(rows[1]).toMatchObject({ id: 't2.2', title: 'Q3 planning', updatedAt: 4000, versions: [{ id: 't2.2', v: 1, turn: 't2', title: null }] })
    const second = fixture()
    second.entries.set('t3', [{ n: 1, title: 'Sales board' }, { n: 2, title: null }])
    expect(ids(rowsOf(second))).toEqual(['c1.1', 't3.2', 't2.2'])
  })

  test('strict follows the chat and the turn', () => {
    expect(rowsOf(fixture({ c1: { strictPreview: true } })).flatMap((row) => row.versions).every((version) => version.strict)).toBe(true)
    const strict = rowsOf(fixture({ t2: { appGrant: [GRANT] } })).flatMap((row) => row.versions).filter((version) => version.strict)
    expect(strict.map((version) => version.id).sort()).toEqual(['t2.1', 't2.2'])
  })

  test('running turns, deleted and test chats, and unreadable chats drop out', () => {
    expect(rowsOf(fixture({ t3: { status: 'running' } }))[0]!.versions.map((version) => version.id)).toEqual(['c1.1', 't2.1'])
    expect(rowsOf(fixture({ c1: { deletedAt: 5 } }))).toEqual([])
    expect(rowsOf(fixture({ c1: { ephemeral: true } }))).toEqual([])
    expect(rowsOf(fixture(), () => false)).toEqual([])
  })

  test('an untitled page in an untitled chat reads Untitled page', () => {
    const rows = rowsOf(fixture({ c1: { label: '' } }))
    expect(rows.find((row) => row.id === 't2.2')!.title).toBe('Untitled page')
  })

  test('the same title in another chat is another row', () => {
    const setup = fixture()
    setup.jobs.set('c4', job('c4', { threadRoot: 'c4', label: 'Other chat', startedAt: 6000, endedAt: 7000 }))
    setup.entries.set('c4', [{ n: 1, title: 'Sales board' }])
    expect(ids(rowsOf(setup))).toEqual(['c4.1', 'c1.1', 't2.2'])
  })

  test('10,000 turns across 5,000 chats group in under a second', () => {
    const jobs = new Map<string, JobRecord>()
    const entries = new Map<string, IndexedPage[]>()
    for (let chat = 0; chat < 5000; chat += 1) {
      const root = `chat-${chat}`
      jobs.set(root, job(root, { threadRoot: root, label: `Chat ${chat}`, startedAt: chat * 10 }))
      jobs.set(`${root}-reply`, job(`${root}-reply`, { threadRoot: root, startedAt: chat * 10 + 5 }))
      entries.set(root, [{ n: 1, title: `Board ${chat % 7}` }])
      entries.set(`${root}-reply`, [{ n: 1, title: `Board ${chat % 7}` }, { n: 2, title: null }])
    }
    const start = performance.now()
    const rows = pageRows(entries, (id) => jobs.get(id), () => true)
    expect(performance.now() - start).toBeLessThan(1000)
    expect(rows).toHaveLength(10000)
  })
})

describe('searchRows', () => {
  test('matches the title or the chat title, ignoring case', () => {
    const rows = rowsOf(fixture())
    expect(ids(searchRows(rows, 'sales'))).toEqual(['c1.1'])
    expect(ids(searchRows(rows, 'q3 plan'))).toEqual(['c1.1', 't2.2'])
    expect(searchRows(rows, 'zzz')).toEqual([])
  })
})

describe('findPage', () => {
  test('a row id shows the newest version, a version id shows itself, and v picks one', () => {
    const rows = rowsOf(fixture())
    expect(findPage(rows, 'c1.1')!.version.v).toBe(3)
    expect(findPage(rows, 'c1.1', 1)!.version.v).toBe(1)
    expect(findPage(rows, 't2.1')).toMatchObject({ row: { id: 'c1.1' }, version: { v: 2 } })
  })

  test('a version past the last and an unknown id find nothing', () => {
    const rows = rowsOf(fixture())
    expect(findPage(rows, 'c1.1', 9)).toBeNull()
    expect(findPage(rows, 'nope')).toBeNull()
  })
})

describe('page ids', () => {
  test('a version id is the turn id and the block number', () => {
    expect(pageId('3f2c-e1', 2)).toBe('3f2c-e1.2')
    expect(parsePageId('3f2c-9a1b-e1.2')).toEqual({ turn: '3f2c-9a1b-e1', n: 2 })
  })

  test('anything else is not an id', () => {
    for (const bad of ['x.0', 'x.-1', 'x', 'x.1a', '.1']) expect(parsePageId(bad)).toBeNull()
  })
})
