import { expect, test } from 'bun:test'
import { join } from 'node:path'

for (const viewer of ['admin', 'off', 'member']) {
  test(`own roster, ${viewer} (own process)`, () => {
    const run = Bun.spawnSync([process.execPath, 'test', './test/roster-own.dom.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, ROSTER_VIEWER: viewer }, stdout: 'pipe', stderr: 'pipe' })
    const output = `${run.stdout.toString()}${run.stderr.toString()}`
    if (run.exitCode !== 0) console.error(output)
    expect(output).toMatch(/\b0 fail\b/)
    expect(run.exitCode).toBe(0)
  }, 120000)
}
