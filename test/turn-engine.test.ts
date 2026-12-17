import { describe, expect, test } from 'bun:test'
import { SHIKIDAN_BOT, type ResolvedBot } from '../server/bots'
import type { JobRecord } from '../server/jobs'
import { chatEngines, familyOf, sessionFor, turnEngine } from '../server/turn-engine'

const REFUSED = { status: 409 as const, error: 'That AI isn’t on this bot’s list.' }
const SIGNED_IN = ['claude', 'claude:personal', 'glm', 'codex', 'my-agent']

const bot = (overrides: Partial<ResolvedBot>): ResolvedBot => ({ ...SHIKIDAN_BOT, id: 'helper', name: 'Helper', kind: 'general', ownerId: 'o', preset: null, projectDetails: [], ...overrides })
const turn = (id: string, fields: Partial<JobRecord>): JobRecord => ({ id, engine: 'claude', sessionId: null, status: 'done', turns: 1, ...fields } as JobRecord)

describe('turnEngine', () => {
  const allowed = ['claude', 'claude:personal', 'glm']
  test('an AI on the list runs', () => {
    expect(turnEngine({ allowed, asked: 'glm', parent: 'claude' })).toEqual({ engine: 'glm' })
  })
  test('an AI off the list is refused', () => {
    expect(turnEngine({ allowed, asked: 'codex', parent: 'claude' })).toEqual(REFUSED)
  })
  test('with nothing asked the chat stays on the AI of the turn it continues', () => {
    expect(turnEngine({ allowed, parent: 'claude:personal' })).toEqual({ engine: 'claude:personal' })
  })
  test('when that AI left the list the chat falls back to the default, without a refusal', () => {
    expect(turnEngine({ allowed, parent: 'codex' })).toEqual({ engine: 'claude' })
    expect(turnEngine({ allowed })).toEqual({ engine: 'claude' })
  })
  test('an empty list refuses', () => {
    expect(turnEngine({ allowed: [] })).toEqual(REFUSED)
  })
  describe('with an AI at its usage limit', () => {
    test('the chat leaves the AI of its last turn for the first one that is free', () => {
      expect(turnEngine({ allowed, parent: 'claude', limited: new Set(['claude']) })).toEqual({ engine: 'claude:personal' })
      expect(turnEngine({ allowed, parent: 'claude:personal', limited: new Set(['claude', 'claude:personal']) })).toEqual({ engine: 'glm' })
    })
    test('an AI that is not limited stays where it is', () => {
      expect(turnEngine({ allowed, parent: 'claude:personal', limited: new Set(['claude']) })).toEqual({ engine: 'claude:personal' })
    })
    test('the fallback default skips a limited AI too', () => {
      expect(turnEngine({ allowed, parent: 'codex', limited: new Set(['claude']) })).toEqual({ engine: 'claude:personal' })
    })
    test('an AI asked for by name is never overridden', () => {
      expect(turnEngine({ allowed, asked: 'claude', parent: 'glm', limited: new Set(['claude']) })).toEqual({ engine: 'claude' })
    })
    test('with every AI limited it behaves as if none were', () => {
      const limited = new Set(allowed)
      expect(turnEngine({ allowed, parent: 'claude:personal', limited })).toEqual({ engine: 'claude:personal' })
      expect(turnEngine({ allowed, parent: 'codex', limited })).toEqual({ engine: 'claude' })
    })
  })
})

describe('chatEngines', () => {
  test('a bot offers its own list as it is', () => {
    expect(chatEngines(bot({ engine: 'glm', engines: ['glm', 'claude'] }), 'admin', SIGNED_IN)).toEqual(['glm', 'claude'])
  })
  test('members see the named accounts a shared bot lists', () => {
    expect(chatEngines(bot({ engine: 'claude:personal', engines: ['claude:personal', 'glm'], roles: ['admin', 'biz'] }), 'biz', SIGNED_IN)).toEqual(['claude:personal', 'glm'])
  })
  test('a member’s Blank bot never offers a named account or an always-edit AI', () => {
    expect(chatEngines(bot({ kind: 'personal', presetId: null, engine: 'claude', engines: ['claude', 'claude:x', 'codex', 'glm'] }), 'dev', SIGNED_IN)).toEqual(['claude', 'glm'])
  })
  test('Shiki offers admins every signed-in AI, named accounts included', () => {
    expect(chatEngines(SHIKIDAN_BOT as ResolvedBot, 'admin', SIGNED_IN)).toEqual(SIGNED_IN)
  })
  test('Shiki offers other roles neither named accounts nor always-edit AIs', () => {
    expect(chatEngines(SHIKIDAN_BOT as ResolvedBot, 'dev', SIGNED_IN)).toEqual(['claude', 'glm'])
  })
})

describe('sessionFor', () => {
  test('an account switch keeps the family, so the newest Claude session resumes', () => {
    expect(familyOf('claude:personal')).toBe('claude')
    const path = [turn('a', { sessionId: 's1', ranOn: 'claude' }), turn('b', { sessionId: 's1', ranOn: 'claude:personal' })]
    expect(sessionFor(path, 'claude')).toEqual({ sessionId: 's1', missed: [] })
  })
  test('another family resumes its own last session and misses what came after', () => {
    const path = [turn('a', { sessionId: 'g1', engine: 'glm', ranOn: 'glm' }), turn('b', { sessionId: 's1', ranOn: 'claude' }), turn('c', { sessionId: 's1', ranOn: 'claude' })]
    expect(sessionFor(path, 'glm')).toEqual({ sessionId: 'g1', missed: path.slice(1) })
  })
  test('with no turn of that family it misses the whole path', () => {
    const path = [turn('a', { sessionId: 's1' }), turn('b', { sessionId: 's1' })]
    expect(sessionFor(path, 'codex')).toEqual({ sessionId: null, missed: path })
  })
  test('a turn that failed before any output is skipped, as a plain resume skips it', () => {
    const path = [turn('a', { sessionId: 's1' }), turn('b', { sessionId: 's2', status: 'failed', turns: 0 })]
    expect(sessionFor(path, 'claude')).toEqual({ sessionId: 's1', missed: [] })
  })
})
