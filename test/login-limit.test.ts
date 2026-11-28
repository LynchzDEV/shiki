import { describe, expect, test } from 'bun:test'
import { Busy, LIMITER_MAX_KEYS, LOGIN_FAILS, LOGIN_LOCK_MS, VERIFY_QUEUE, VERIFY_SLOTS, createLoginLimiter, createVerifySlots } from '../server/login-limit'

const START = 1_700_000_000_000
const limiterAt = () => {
  const time = { now: START }
  return { time, limiter: createLoginLimiter(() => time.now) }
}
const failTimes = (limiter: ReturnType<typeof createLoginLimiter>, times: number, email = 'mai@kumo.co', login: string | null = null) => {
  let last = { locked: false }
  for (let n = 0; n < times; n += 1) last = limiter.fail(email, login)
  return last
}

describe('login limiter', () => {
  test('the limits are the decided ones', () => {
    expect([LOGIN_FAILS, LOGIN_LOCK_MS, LIMITER_MAX_KEYS, VERIFY_SLOTS, VERIFY_QUEUE]).toEqual([5, 60_000, 1000, 2, 8])
  })

  test('four failures do not lock', () => {
    const { limiter } = limiterAt()
    expect(failTimes(limiter, 4)).toEqual({ locked: false })
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(0)
  })

  test('the fifth failure locks for 60 seconds', () => {
    const { time, limiter } = limiterAt()
    failTimes(limiter, 4)
    expect(limiter.fail('mai@kumo.co', null)).toEqual({ locked: true })
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(60_000)
    time.now = START + 12_000
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(48_000)
  })

  test('the lock ends and the count starts again', () => {
    const { time, limiter } = limiterAt()
    failTimes(limiter, 5)
    time.now = START + 59_999
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(1)
    time.now = START + 60_000
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(0)
    expect(limiter.fail('mai@kumo.co', null)).toEqual({ locked: false })
    expect(failTimes(limiter, 3)).toEqual({ locked: false })
    expect(limiter.fail('mai@kumo.co', null)).toEqual({ locked: true })
  })

  test('a failure while locked does not make the lock longer', () => {
    const { time, limiter } = limiterAt()
    failTimes(limiter, 5)
    time.now = START + 30_000
    expect(limiter.fail('mai@kumo.co', null)).toEqual({ locked: true })
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(30_000)
  })

  test('a success clears the count', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 4)
    limiter.succeed('mai@kumo.co', null)
    expect(failTimes(limiter, 4)).toEqual({ locked: false })
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(0)
  })

  test('emails are counted separately', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5, 'mai@kumo.co')
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(60_000)
    expect(limiter.waitMs('aiko@kumo.co', null)).toBe(0)
  })

  test('emails are compared after trim and lowercase', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5, ' Mai@Kumo.co ')
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(60_000)
  })

  test('one tailnet user cannot lock another out', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5, 'aiko@kumo.co', 'mallory@example.com')
    expect(limiter.waitMs('aiko@kumo.co', 'mallory@example.com')).toBe(60_000)
    expect(limiter.waitMs('aiko@kumo.co', null)).toBe(0)
    expect(limiter.waitMs('aiko@kumo.co', 'aiko@example.com')).toBe(0)
  })

  test('a tailnet login named local is not the local machine', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5, 'aiko@kumo.co', 'local')
    expect(limiter.waitMs('aiko@kumo.co', null)).toBe(0)
  })

  test('a locked email stays locked when 1,000 other emails fail', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5)
    for (let n = 0; n < 1000; n += 1) limiter.fail(`other-${n}@kumo.co`, null)
    expect(limiter.waitMs('mai@kumo.co', null)).toBe(60_000)
    expect(limiter.waitMs('new@kumo.co', null)).toBe(60_000)
  })

  test('a full table of recent failures refuses a new email and does not grow', () => {
    const { time, limiter } = limiterAt()
    for (let n = 0; n < 1000; n += 1) limiter.fail(`other-${n}@kumo.co`, null)
    expect(limiter.fail('new@kumo.co', null)).toEqual({ locked: true })
    expect(limiter.waitMs('new@kumo.co', null)).toBe(60_000)
    expect(limiter.waitMs('other-0@kumo.co', null)).toBe(0)
    expect(failTimes(limiter, 3, 'other-0@kumo.co')).toEqual({ locked: false })
    expect(limiter.fail('other-0@kumo.co', null)).toEqual({ locked: true })
    time.now = START + 59_999
    expect(limiter.waitMs('new@kumo.co', null)).toBe(60_000)
  })

  test('failures older than a minute make room for a new email', () => {
    const { time, limiter } = limiterAt()
    for (let n = 0; n < 1000; n += 1) limiter.fail(`other-${n}@kumo.co`, null)
    time.now = START + 60_000
    expect(limiter.waitMs('new@kumo.co', null)).toBe(0)
    failTimes(limiter, 5, 'new@kumo.co')
    expect(limiter.waitMs('new@kumo.co', null)).toBe(60_000)
  })
})

describe('verify slots', () => {
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  test('verify slots run two at a time and refuse a long queue', async () => {
    const slots = createVerifySlots()
    let running = 0
    let most = 0
    const work = async (n: number) => {
      running += 1
      most = Math.max(most, running)
      await pause(50)
      running -= 1
      return n
    }
    const outcomes = await Promise.allSettled(Array.from({ length: 12 }, (_, n) => slots.run(() => work(n))))
    expect(most).toBe(2)
    expect(outcomes.slice(0, 10).map(outcome => outcome.status === 'fulfilled' ? outcome.value : null)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(outcomes.slice(10).map(outcome => outcome.status === 'rejected' && outcome.reason instanceof Busy)).toEqual([true, true])
  })

  test('a task that throws gives its slot back', async () => {
    const slots = createVerifySlots(1, 1)
    await expect(slots.run(async () => { throw new Error('nope') })).rejects.toThrow('nope')
    await expect(slots.run(() => { throw new Error('sync nope') })).rejects.toThrow('sync nope')
    expect(await slots.run(async () => 'next')).toBe('next')
  })

  test('a freed slot goes to the caller that waited longest', async () => {
    const slots = createVerifySlots(1, 8)
    const order: number[] = []
    await Promise.all([1, 2, 3].map(n => slots.run(async () => { order.push(n); await pause(5) })))
    expect(order).toEqual([1, 2, 3])
  })
})
