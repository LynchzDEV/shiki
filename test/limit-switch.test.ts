import { expect, test } from 'bun:test'
import { nextUntriedAi } from '../server/limit-switch'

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
