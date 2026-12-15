import { describe, expect, test } from 'bun:test'

import { slipsIn, type SlipInput } from '../server/chat-slip'

const running: NonNullable<SlipInput['running']> = { purpose: 'chat', engine: 'claude', permissionMode: 'acceptEdits', actor: { kind: 'person', id: 'u-ann' } }
const base: SlipInput = { running, sender: 'u-ann', mode: undefined, ai: undefined }

describe('slipsIn', () => {
  test('the person whose reply is running can slip a message into it', () => {
    expect(slipsIn(base)).toBe(true)
    expect(slipsIn({ ...base, mode: 'acceptEdits' })).toBe(true)
    expect(slipsIn({ ...base, running: { ...running, engine: 'glm' } })).toBe(true)
  })

  test('with team mode off, the open chat slips in', () => {
    expect(slipsIn({ ...base, running: { ...running, actor: { kind: 'open' } }, sender: null })).toBe(true)
  })

  test('someone else, an unknown actor or a mixed actor waits in the queue', () => {
    expect(slipsIn({ ...base, sender: 'u-bob' })).toBe(false)
    expect(slipsIn({ ...base, sender: null })).toBe(false)
    expect(slipsIn({ ...base, running: { ...running, actor: undefined } })).toBe(false)
    expect(slipsIn({ ...base, running: { ...running, actor: { kind: 'none' } } })).toBe(false)
    expect(slipsIn({ ...base, running: { ...running, actor: { kind: 'open' } } })).toBe(false)
  })

  test('a different mode or AI than the running reply waits in the queue', () => {
    expect(slipsIn({ ...base, mode: 'plan' })).toBe(false)
    expect(slipsIn({ ...base, mode: 'ask' })).toBe(false)
    expect(slipsIn({ ...base, ai: 'glm' })).toBe(false)
  })

  test('an engine without the live bridge, a non-chat job or no running reply waits in the queue', () => {
    expect(slipsIn({ ...base, running: { ...running, engine: 'codex' } })).toBe(false)
    expect(slipsIn({ ...base, running: { ...running, engine: 'grok' } })).toBe(false)
    expect(slipsIn({ ...base, running: { ...running, purpose: 'review' } })).toBe(false)
    expect(slipsIn({ ...base, running: undefined })).toBe(false)
  })
})
