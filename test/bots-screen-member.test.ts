import { expect, test } from 'bun:test'
import { join } from 'node:path'

const runAs = (role: string): void => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/bots-screen-member.dom.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, BOTS_SCREEN_AS: role }, stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(output).not.toMatch(/\b0 pass\b/)
  expect(run.exitCode).toBe(0)
}

test('Bots screen as biz (own process)', () => runAs('biz'), 120000)
test('Bots screen as po (own process)', () => runAs('po'), 120000)
test('Bots screen as dev (own process)', () => runAs('dev'), 120000)
