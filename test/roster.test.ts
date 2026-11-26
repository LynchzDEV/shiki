import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { shortTime } from '../client/roster'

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
