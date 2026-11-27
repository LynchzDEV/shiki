import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { droppedPinned, keepRowlessPins, shortTime, terminalOrder, terminalPinKey, type TerminalItem } from '../client/roster'

// Own process: client/shell.ts and client/sidebar.ts bind to the shell markup when they load, so they need their own DOM and module cache.
test('bot roster (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/roster.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)

for (const failing of ['history', 'bots']) {
  test(`bot roster when ${failing} fails on first load (own process)`, () => {
    const run = Bun.spawnSync([process.execPath, 'test', './test/roster-first-load.dom.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, ROSTER_FIRST_LOAD_FAILS: failing }, stdout: 'pipe', stderr: 'pipe' })
    const output = `${run.stdout.toString()}${run.stderr.toString()}`
    if (run.exitCode !== 0) console.error(output)
    expect(output).toMatch(/\b1 pass\b/)
    expect(run.exitCode).toBe(0)
  }, 120000)
}

describe('shortTime', () => {
  const now = new Date(2026, 10, 26, 15, 0).getTime()
  test('reads like the roster mockup: now, minutes, hours, days, then the date', () => {
    expect(shortTime(now - 20_000, now)).toBe('now')
    expect(shortTime(now - 20 * 60_000, now)).toBe('20m')
    expect(shortTime(now - 3 * 3_600_000, now)).toBe('3h')
    expect(shortTime(now - 2 * 86_400_000, now)).toBe('2d')
    expect(shortTime(new Date(2026, 3, 3, 9, 0).getTime(), now)).toBe(new Date(2026, 3, 3).toLocaleDateString([], { month: 'short', day: 'numeric' }))
  })
  test('a time a little in the future still reads now', () => {
    expect(shortTime(now + 5_000, now)).toBe('now')
  })
})

describe('droppedPinned: the pinned list after a drop, or null when nothing changes', () => {
  const order = ['a', 'b', 'c', 'd']
  test('a pinned row dropped among the pinned rows reorders them', () => {
    expect(droppedPinned(order, 2, 1, 0)).toEqual(['b', 'a'])
    expect(droppedPinned(order, 2, 0, 1)).toEqual(['b', 'a'])
  })
  test('a pinned row dragged below the pinned rows is unpinned', () => {
    expect(droppedPinned(order, 2, 0, 2)).toEqual(['b'])
    expect(droppedPinned(order, 2, 1, 3)).toEqual(['a'])
  })
  test('an unpinned row dropped at or above the last pinned row is pinned at that spot', () => {
    expect(droppedPinned(order, 2, 3, 1)).toEqual(['a', 'd', 'b'])
    expect(droppedPinned(order, 2, 2, 0)).toEqual(['c', 'a', 'b'])
  })
  test('an unpinned row dropped just below the pinned rows, or among the unpinned rows, changes nothing', () => {
    expect(droppedPinned(order, 2, 3, 2)).toBeNull()
    expect(droppedPinned(order, 2, 2, 3)).toBeNull()
  })
  test('with nothing pinned, a row dropped at the top is pinned', () => {
    expect(droppedPinned(order, 0, 2, 0)).toEqual(['c'])
  })
  test('with nothing pinned a lower drop changes nothing, and a drop in place changes nothing', () => {
    expect(droppedPinned(order, 0, 2, 1)).toBeNull()
    expect(droppedPinned(order, 0, 0, 2)).toBeNull()
    expect(droppedPinned(order, 2, 1, 1)).toBeNull()
  })
})

describe('terminalPinKey: a pin follows the Claude session when the row has one', () => {
  test('a Claude history item and a terminal with a session use the session id', () => {
    expect(terminalPinKey({ kind: 'claude-history', id: 's1', title: 'x', updatedAt: 0, cwd: '/w', bytes: 1 })).toBe('session:s1')
    expect(terminalPinKey({ kind: 'terminal', id: 't1', title: 'x', updatedAt: 0, cwd: '/w', engine: 'claude', sessionId: 's1', live: false })).toBe('session:s1')
  })
  test('a terminal without a session uses its own id', () => {
    expect(terminalPinKey({ kind: 'terminal', id: 't1', title: 'x', updatedAt: 0, cwd: '/w', engine: 'codex', sessionId: null, live: true })).toBe('terminal:t1')
  })
})

describe('keepRowlessPins: a saved pin list keeps the keys that have no row', () => {
  const visible = new Set(['a', 'b', 'new'])
  test('a key with no row stays just before the visible pinned row it preceded', () => {
    expect(keepRowlessPins(['gone-1', 'a', 'gone-2', 'b'], visible, ['b', 'a'])).toEqual(['gone-2', 'b', 'gone-1', 'a'])
    expect(keepRowlessPins(['a', 'gone'], visible, ['new', 'a'])).toEqual(['new', 'a', 'gone'])
  })
  test('unpinning a row hands its rowless neighbours to the next pinned row, or the end', () => {
    expect(keepRowlessPins(['gone', 'a', 'b'], visible, ['b'])).toEqual(['gone', 'b'])
    expect(keepRowlessPins(['gone', 'a'], visible, [])).toEqual(['gone'])
  })
  test('with no rows at all, a pin to top still goes first and every stored key stays', () => {
    expect(keepRowlessPins(['session:s1', 'terminal:t1'], new Set(['terminal:new']), ['terminal:new'])).toEqual(['terminal:new', 'session:s1', 'terminal:t1'])
  })
})

describe('terminalOrder: pinned rows first in pinned order, then the recent rows', () => {
  const term = (id: string, sessionId: string | null = null): TerminalItem => ({ kind: 'terminal', id, title: id, updatedAt: 0, cwd: '/w', engine: 'claude', sessionId, live: false })
  const old = term('old', 's-old')
  const all = [term('a'), term('b', 's-b'), term('c'), old]
  const recent = all.slice(0, 3)
  test('pinned rows come first in pinned order, the others keep their order', () => {
    const order = terminalOrder(all, recent, ['terminal:c', 'session:s-b'])
    expect(order.pinned.map(item => item.id)).toEqual(['c', 'b'])
    expect(order.rest.map(item => item.id)).toEqual(['a'])
  })
  test('a pinned row outside the recent rows still shows, and a key with no row shows nothing', () => {
    const order = terminalOrder(all, recent, ['terminal:gone', 'session:s-old'])
    expect(order.pinned).toEqual([old])
    expect(order.rest.map(item => item.id)).toEqual(['a', 'b', 'c'])
  })
  test('with nothing pinned the recent rows are unchanged', () => {
    expect(terminalOrder(all, recent, [])).toEqual({ pinned: [], rest: recent })
  })
})
