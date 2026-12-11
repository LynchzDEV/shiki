import { describe, expect, test } from 'bun:test'
import { claudeLimit } from '../server/claude-limit'

const log = (...events: unknown[]) => events.map(event => JSON.stringify(event)).join('\n')
const rejected = (overageStatus = 'rejected') => ({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1796893200, rateLimitType: 'seven_day', overageStatus } })
const failed = (result: string) => ({ type: 'result', subtype: 'error_during_execution', is_error: true, result })
const turnStart = { type: 'system', subtype: 'init' }

describe('claudeLimit', () => {
  test('a turn stopped by the weekly limit is limited, with the reset time', () => {
    expect(claudeLimit(log(rejected(), { type: 'assistant', message: { content: [] }, error: 'rate_limit' }, failed('Claude Code returned an error result: You’ve hit your weekly limit · resets 4pm (Asia/Bangkok)')))).toEqual({ limited: true, resetsAt: 1796893200000 })
  })
  test('the assistant rate_limit error alone is enough', () => {
    expect(claudeLimit(log({ type: 'assistant', message: { content: [] }, error: 'rate_limit' }))).toEqual({ limited: true })
  })
  test.each(["You've hit your limit · resets 3pm", 'You’ve hit your session limit', "You've hit your weekly limit · resets 4pm (Asia/Bangkok)", 'Claude Code returned an error result: Usage limit reached', "You've hit your monthly spend limit"])('the failed result wording alone is enough: %s', (text) => {
    expect(claudeLimit(log(failed(text))).limited).toBe(true)
  })
  test('warnings and allowed windows are not a limit', () => {
    expect(claudeLimit(log({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: 1793869200, utilization: 0.89 } }, failed('boom')))).toEqual({ limited: false })
  })
  test('a rejected window that extra usage covers is not a limit', () => {
    expect(claudeLimit(log(rejected('allowed'), failed('boom')))).toEqual({ limited: false })
  })
  test('fast mode pausing is not a limit', () => {
    expect(claudeLimit(log(failed("You've hit your fast limit")))).toEqual({ limited: false })
  })
  test.each(['No conversation found with session ID: 13997a1d', 'Operation aborted', 'Claude Code process exited with code 1'])('other failures are not a limit: %s', (text) => {
    expect(claudeLimit(log(failed(text)))).toEqual({ limited: false })
  })
  test('a limit in an earlier turn of the same log does not mark a later failure', () => {
    expect(claudeLimit(log(turnStart, rejected(), { type: 'assistant', message: { content: [] }, error: 'rate_limit' }, failed("You've hit your weekly limit · resets 4pm"), turnStart, failed('Operation aborted')))).toEqual({ limited: false })
  })
  test('a limit in the last turn counts after earlier healthy turns', () => {
    expect(claudeLimit(log(turnStart, { type: 'result', subtype: 'success', is_error: false, result: 'done' }, turnStart, rejected(), failed("You've hit your weekly limit · resets 4pm")))).toEqual({ limited: true, resetsAt: 1796893200000 })
  })
  test('the bridge’s own error after the limit message stays part of the limited turn', () => {
    expect(claudeLimit(log(turnStart, rejected(), failed("You've hit your weekly limit · resets Dec 9, 10pm (Asia/Bangkok) · out of usage credits"), failed('Claude Code process exited with code 1')))).toEqual({ limited: true, resetsAt: 1796893200000 })
  })
  test('lines that are not JSON are skipped', () => {
    expect(claudeLimit(`not json\n${log(rejected())}\n{broken`)).toEqual({ limited: true, resetsAt: 1796893200000 })
  })
})
