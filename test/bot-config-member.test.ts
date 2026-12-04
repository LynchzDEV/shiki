import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('Bot settings page as a member (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/bot-config-member.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(output).not.toMatch(/\b0 pass\b/)
  expect(run.exitCode).toBe(0)
}, 120000)
