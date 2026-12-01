import { expect, test } from 'bun:test'
import { join } from 'node:path'

import { withSettingsCards } from '../client/settings-card'
import type { Turn } from '../client/chat-view'

const turn = (id: string): Turn => ({ id, source: 'user', prompt: '', text: '', tools: 0, edits: [], steps: [], cards: [], permissions: [], approvals: [], images: [], thinking: false, started: 0, ended: null, running: false, failed: false, stopped: false, error: '', errorDetail: '', versionOf: null, branchFrom: null, web: false })
const card = (approvalId: string, jobId: string) => ({ approvalId, jobId, title: 'Change Overview', lines: [], affected: [], state: 'pending' as const })

test('a card sits under the turn that asked, or under the last turn when that turn is on another branch', () => {
  const turns = withSettingsCards([turn('t-1'), turn('t-2')], [card('sa-1', 't-1'), card('sa-2', 't-gone')])
  expect(turns.map(entry => (entry.settings ?? []).map(shown => shown.approvalId))).toEqual([['sa-1'], ['sa-2']])
})

test('the settings card (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/settings-card.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)
