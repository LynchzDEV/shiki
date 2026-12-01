import { describe, expect, test } from 'bun:test'
import { cycleMs, scrollPlan, usageItems } from '../client/usage-card'
import { normalizeUsage, usageValues } from '../client/provider-usage'

describe('usageItems', () => {
  test('one item per provider with logo path, primary percent and weekly percent', () => {
    const items = usageItems([normalizeUsage('claude', { available: true, fiveHourPct: 42, weeklyPct: 61 }), normalizeUsage('codex', { available: true, weeklyPct: 73 })])
    expect(items).toEqual([
      { provider: 'claude', name: 'Claude', logo: '/providers/claude.svg', period: '5h', primary: '42%', primaryPercent: 42, weekly: '61%', weeklyPercent: 61, unavailable: false },
      { provider: 'codex', name: 'Codex', logo: '/providers/codex.svg', period: 'Week', primary: '73%', primaryPercent: 73, weekly: null, weeklyPercent: null, unavailable: false },
    ])
  })
  test('Grok is a weekly-only tile like Codex', () => {
    expect(usageItems([normalizeUsage('grok', { available: true, weeklyPct: 1 })])).toEqual([
      { provider: 'grok', name: 'Grok', logo: '/providers/grok.svg', period: 'Week', primary: '1%', primaryPercent: 1, weekly: null, weeklyPercent: null, unavailable: false },
    ])
  })
  test('renders unavailable providers as dashes', () => {
    const [item] = usageItems([normalizeUsage('glm', { available: false, reason: 'no token' })])
    expect(item).toMatchObject({ name: 'GLM', primary: '—', weekly: '—', unavailable: true })
  })
})

describe('cycleMs', () => {
  test('is two legs at the scroll speed plus two 5s pauses', () => {
    expect(cycleMs(140, 14)).toBe(30000)
  })
})

describe('scrollPlan', () => {
  test('goes out, pauses 5s, comes back, pauses 5s', () => {
    const frames = scrollPlan(140, 14)
    expect(frames.map(f => f.transform)).toEqual(['translateX(0)', 'translateX(-140px)', 'translateX(-140px)', 'translateX(0)', 'translateX(0)'])
    const total = (140 / 14) * 1000 * 2 + 10000
    expect(frames[1]!.offset).toBeCloseTo(10000 / total)
    expect(frames[2]!.offset).toBeCloseTo(15000 / total)
    expect(frames[3]!.offset).toBeCloseTo(25000 / total)
    expect(frames[4]!.offset).toBe(1)
  })
})

describe('strip providers', () => {
  const ids = (providers: unknown) => usageItems(usageValues(providers, null)).map(item => item.provider)

  test('only signed-in AIs get a card, in /api/providers order', () => {
    const providers = [{ id: 'claude', signedIn: true }, { id: 'glm', signedIn: false }, { id: 'codex', signedIn: true }, { id: 'grok', signedIn: true }]
    expect(ids({ providers })).toEqual(['claude', 'codex', 'grok'])
  })

  test('falls back to the built-in three when the provider list fails to load', () => {
    expect(ids(null)).toEqual(['claude', 'glm', 'codex'])
  })
})
