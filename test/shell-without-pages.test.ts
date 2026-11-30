import { expect, test } from 'bun:test'
import { join } from 'node:path'

const runWith = (probe: string): void => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/shell-without-pages.dom.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, PAGES_PROBE: probe }, stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(output).not.toMatch(/\b0 pass\b/)
  expect(run.exitCode).toBe(0)
}

test('shell when /api/pages answers 404 (own process)', () => runWith('404'), 120000)
test('shell when /api/pages answers an empty object (own process)', () => runWith('empty'), 120000)
test('shell when /api/pages is an older build that cannot list one bot (own process)', () => runWith('unscoped'), 120000)
test('shell when /api/pages answers 200 with HTML (own process)', () => runWith('html'), 120000)
test('shell when /api/pages answers 503 once, then works (own process)', () => runWith('503'), 120000)
test('shell when /api/pages is unreachable once, then works (own process)', () => runWith('unreachable'), 120000)
