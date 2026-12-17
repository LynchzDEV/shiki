import { describe, expect, test } from 'bun:test'
import type { JobRecord } from '../server/jobs'
import { limitedAis, nextUntriedAi } from '../server/limit-switch'

const allowed = ['claude', 'codex', 'claude:ai-god']

test('the next AI on the list after the one that hit its limit', () => {
  expect(nextUntriedAi(allowed, ['claude'], 'claude')).toBe('codex')
})

test('an AI already tried in the chain is skipped', () => {
  expect(nextUntriedAi(allowed, ['claude', 'codex'], 'codex')).toBe('claude:ai-god')
  expect(nextUntriedAi(allowed, ['claude', 'codex'], 'claude')).toBe('claude:ai-god')
})

test('the list wraps round to an untried AI before it', () => {
  expect(nextUntriedAi(allowed, ['claude:ai-god'], 'claude:ai-god')).toBe('claude')
})

test('every AI tried leaves nothing to switch to', () => {
  expect(nextUntriedAi(allowed, allowed, 'claude:ai-god')).toBeNull()
  expect(nextUntriedAi(['claude'], ['claude'], 'claude')).toBeNull()
  expect(nextUntriedAi([], [], 'claude')).toBeNull()
})

test('an AI no longer on the list starts from the first untried one', () => {
  expect(nextUntriedAi(allowed, ['glm'], 'glm')).toBe('claude')
  expect(nextUntriedAi(allowed, ['glm', 'claude'], 'glm')).toBe('codex')
})

const NOW = 1_800_000_000_000
const chatTurn = (ranOn: string, fields: Partial<JobRecord>): JobRecord => ({ id: `${ranOn}-${fields.endedAt}`, engine: 'claude', ranOn, purpose: 'chat', status: 'failed', ...fields } as JobRecord)

describe('limitedAis', () => {
  test('an AI whose latest turn hit a limit that resets later is limited', () => {
    expect([...limitedAis([chatTurn('claude', { endedAt: NOW - 1000, limit: { resetsAt: NOW + 5000 } })], NOW)]).toEqual(['claude'])
  })
  test('a reset time already passed frees the AI', () => {
    expect(limitedAis([chatTurn('claude', { endedAt: NOW - 1000, limit: { resetsAt: NOW - 1 } })], NOW).size).toBe(0)
  })
  test('a limit with no reset time holds for the next hour only', () => {
    expect(limitedAis([chatTurn('claude', { endedAt: NOW - 59 * 60_000, limit: {} })], NOW).has('claude')).toBe(true)
    expect(limitedAis([chatTurn('claude', { endedAt: NOW - 61 * 60_000, limit: {} })], NOW).size).toBe(0)
  })
  test('a later turn that ran fine on that AI frees it', () => {
    const jobs = [chatTurn('claude', { endedAt: NOW - 2000, limit: { resetsAt: NOW + 5000 } }), chatTurn('claude', { endedAt: NOW - 1000, status: 'done' })]
    expect(limitedAis(jobs, NOW).size).toBe(0)
  })
  test('accounts are limited one by one, and running or non-chat turns are ignored', () => {
    const jobs = [
      chatTurn('claude:palm', { endedAt: NOW - 1000, limit: { resetsAt: NOW + 5000 } }),
      chatTurn('claude', { endedAt: NOW - 1000, status: 'done' }),
      chatTurn('glm', { endedAt: null, status: 'running', limit: {} }),
      chatTurn('codex', { endedAt: NOW - 1000, limit: {}, purpose: undefined }),
    ]
    expect([...limitedAis(jobs, NOW)]).toEqual(['claude:palm'])
  })
})
