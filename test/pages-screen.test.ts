import { expect, test } from 'bun:test'
import { join } from 'node:path'

const runAs = (as: string): void => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/pages-screen.dom.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, PAGES_AS: as }, stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(output).not.toMatch(/\b0 pass\b/)
  expect(run.exitCode).toBe(0)
}

test('Pages screen as admin (own process)', () => runAs('admin'), 120000)
test('Pages screen as biz (own process)', () => runAs('biz'), 120000)
