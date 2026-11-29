import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { currentActivity, parseActivity } from '../server/activity'
import type { JobRecord } from '../server/jobs'
import { jobMessages } from '../server/threads'
import { turnsFrom } from '../client/chat-view'

const FIELDS = { channel: 'sales', text: 'Acme is at 38 seats (+6)…' }
const opened = (extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'skd_app_approval', skd: true, approvalId: 'ap-1', app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: FIELDS.text, editable: true, editFields: ['text'], fields: FIELDS, hasHidden: {}, approver: 'u-2', tool: 'mcp__shiki_apps__slack_post_message', input: { channel: 'sales', text: FIELDS.text }, test: false, ...extra })
const done = (extra: Record<string, unknown>) => JSON.stringify({ type: 'skd_app_approval_done', skd: true, approvalId: 'ap-1', text: FIELDS.text, fields: FIELDS, ...extra })
const turn = (status: JobRecord['status']): JobRecord => ({ id: 'job-1', engine: 'claude', cwd: '/w', label: 'chat', prompt: 'post it', pid: 1, status, startedAt: 1, endedAt: status === 'running' ? null : 2, exitCode: 0, diffStat: null, reviewedAt: null, sessionId: null, parentJobId: null, threadRoot: '', purpose: 'chat' } as unknown as JobRecord)
const approvals = (job: JobRecord, log: string[]) => jobMessages(job, `${log.join('\n')}\n`).filter(message => message.kind === 'approval')

describe('approval messages in the thread', () => {
  test('a pending approval carries every published field and who answers it', () => {
    expect(approvals(turn('running'), [opened()])).toEqual([{ role: 'assistant', kind: 'approval', jobId: 'job-1', approvalId: 'ap-1', app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: FIELDS.text, editable: true, editFields: ['text'], fields: FIELDS, hasHidden: {}, approver: 'u-2', tool: 'mcp__shiki_apps__slack_post_message', input: JSON.stringify({ channel: 'sales', text: FIELDS.text }, null, 2), test: false, state: 'pending' }])
  })

  test('a pending approval of a finished turn reads expired', () => {
    expect(approvals(turn('done'), [opened()]).map(message => 'state' in message && message.state)).toEqual(['expired'])
  })

  test('the done line sets the state, the sent text and fields, and the error', () => {
    const [failed] = approvals(turn('done'), [opened(), done({ state: 'failed', text: 'Edited', fields: { ...FIELDS, text: 'Edited' }, error: 'channel_not_found' })])
    expect(failed).toMatchObject({ state: 'failed', text: 'Edited', fields: { channel: 'sales', text: 'Edited' }, error: 'channel_not_found' })
    const [posted] = approvals(turn('done'), [opened(), done({ state: 'posted' })])
    expect(posted).toMatchObject({ state: 'posted' })
    expect(posted).not.toHaveProperty('error')
  })

  test('the activity line shows hidden characters escaped', () => {
    const line = currentActivity(parseActivity(`${opened({ title: 'Post to #sa\u200Bles in Slack', text: 'hi\u202Ethere' })}\n`))
    expect(line).toBe('Post to #sa\\u{200B}les in Slack · hi\\u{202E}there')
  })

  test('a done line for another approval leaves the card alone', () => {
    expect(approvals(turn('running'), [opened(), done({ approvalId: 'ap-2', state: 'posted' })]).map(message => 'state' in message && message.state)).toEqual(['pending'])
  })

  test('from a real log, the card hides only its own call: the refused call of the same tool keeps its row', () => {
    const POST = 'mcp__shiki_apps__slack_post_message'
    const use = (id: string, input: Record<string, unknown>) => JSON.stringify({ type: 'assistant', message: { id: `msg_${id}`, content: [{ type: 'tool_use', id, name: POST, input }] } })
    const result = (id: string, content: string, isError: boolean) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } })
    const call = { text: FIELDS.text, channel: 'sales' }
    const log = [use('tu_1', { channel: 'sales', text: '' }), result('tu_1', 'text is empty', true), use('tu_2', call), opened({ input: call })]
    const [shown] = turnsFrom(jobMessages(turn('running'), `${log.join('\n')}\n`), [turn('running')] as never)
    expect(shown?.approvals.map(approval => approval.approvalId)).toEqual(['ap-1'])
    expect(shown?.cards.map(card => [card.verb, card.status])).toEqual([[POST, 'failed']])
  })

  test('a line without an approval id is dropped', () => {
    expect(approvals(turn('running'), [opened({ approvalId: '' })])).toEqual([])
  })
})

test('the approve card (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/approval-card.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)
