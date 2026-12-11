import { expect, test } from 'bun:test'

import { nextEngine } from '../server/next-engine'

const LIST = ['claude', 'claude:personal', 'glm']

test('the next AI is the entry after the current one', () => {
  expect(nextEngine(LIST, 'claude')).toBe('claude:personal')
})

test('the last AI wraps to the first', () => {
  expect(nextEngine(LIST, 'glm')).toBe('claude')
})

test('a list with only the current AI has no next one', () => {
  expect(nextEngine(['claude'], 'claude')).toBeNull()
})

test('an AI missing from the list goes to the first entry', () => {
  expect(nextEngine(LIST, 'codex')).toBe('claude')
  expect(nextEngine([], 'codex')).toBeNull()
})
