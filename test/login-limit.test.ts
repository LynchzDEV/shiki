import { describe, expect, test } from 'bun:test'
import { Busy, LIMITER_MAX_KEYS, LOGIN_FAILS, LOGIN_LOCK_MS, VERIFY_QUEUE, VERIFY_SLOTS, createLoginLimiter, createVerifySlots, type LoginLimiter } from '../server/login-limit'

const START = 1_700_000_000_000
const limiterAt = () => {
  const time = { now: START }
  return { time, limiter: createLoginLimiter(() => time.now) }
}
const waitOf = (limiter: LoginLimiter, email = 'mai@kumo.co', login: string | null = null): number => {
  const attempt = limiter.reserve(email, login)
  if (!attempt.ok) return attempt.waitMs
  attempt.cancel()
  return 0
}
const failOnce = (limiter: LoginLimiter, email = 'mai@kumo.co', login: string | null = null): { locked: boolean } | 'refused' => {
  const attempt = limiter.reserve(email, login)
  return attempt.ok ? attempt.failed() : 'refused'
}
const failTimes = (limiter: LoginLimiter, times: number, email = 'mai@kumo.co', login: string | null = null) => {
  let last: { locked: boolean } | 'refused' = { locked: false }
  for (let n = 0; n < times; n += 1) last = failOnce(limiter, email, login)
  return last
}
const reserved = (limiter: LoginLimiter, email = 'mai@kumo.co', login: string | null = null) => {
  const attempt = limiter.reserve(email, login)
  if (!attempt.ok) throw new Error(`refused for ${attempt.waitMs} ms`)
  return attempt
}

describe('login limiter', () => {
  test('the limits are the decided ones', () => {
    expect([LOGIN_FAILS, LOGIN_LOCK_MS, LIMITER_MAX_KEYS, VERIFY_SLOTS, VERIFY_QUEUE]).toEqual([5, 60_000, 1000, 2, 8])
  })

  test('four failures do not lock', () => {
    const { limiter } = limiterAt()
    expect(failTimes(limiter, 4)).toEqual({ locked: false })
    expect(waitOf(limiter)).toBe(0)
  })

  test('the fifth failure locks for 60 seconds', () => {
    const { time, limiter } = limiterAt()
    failTimes(limiter, 4)
    expect(failOnce(limiter)).toEqual({ locked: true })
    expect(waitOf(limiter)).toBe(60_000)
    time.now = START + 12_000
    expect(waitOf(limiter)).toBe(48_000)
  })

  test('the lock ends and the count starts again', () => {
    const { time, limiter } = limiterAt()
    failTimes(limiter, 5)
    time.now = START + 59_999
    expect(waitOf(limiter)).toBe(1)
    time.now = START + 60_000
    expect(waitOf(limiter)).toBe(0)
    expect(failOnce(limiter)).toEqual({ locked: false })
    expect(failTimes(limiter, 3)).toEqual({ locked: false })
    expect(failOnce(limiter)).toEqual({ locked: true })
  })

  test('a try during the lock is refused with the time left and does not make the lock longer', () => {
    const { time, limiter } = limiterAt()
    failTimes(limiter, 5)
    time.now = START + 30_000
    expect(failOnce(limiter)).toBe('refused')
    expect(waitOf(limiter)).toBe(30_000)
  })

  test('a right password refunds its try and clears the count', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 4)
    reserved(limiter).matched()
    expect(failTimes(limiter, 4)).toEqual({ locked: false })
    expect(waitOf(limiter)).toBe(0)
  })

  test('a try that got no answer is refunded without counting', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 4)
    reserved(limiter).cancel()
    expect(failOnce(limiter)).toEqual({ locked: true })
  })

  test('tries still waiting for an answer count against the five', () => {
    const { limiter } = limiterAt()
    const waiting = [reserved(limiter), reserved(limiter), reserved(limiter), reserved(limiter), reserved(limiter)]
    expect(limiter.reserve('mai@kumo.co', null)).toEqual({ ok: false, waitMs: 60_000 })
    waiting[0]!.cancel()
    const sixth = reserved(limiter)
    expect(waiting.slice(1).map(attempt => attempt.failed())).toEqual([{ locked: false }, { locked: false }, { locked: false }, { locked: false }])
    expect(sixth.failed()).toEqual({ locked: true })
  })

  test('a try settles once', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 3)
    const attempt = reserved(limiter)
    expect(attempt.failed()).toEqual({ locked: false })
    expect(attempt.failed()).toEqual({ locked: false })
    attempt.matched()
    expect(failOnce(limiter)).toEqual({ locked: true })
  })

  test('emails are counted separately', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5, 'mai@kumo.co')
    expect(waitOf(limiter, 'mai@kumo.co')).toBe(60_000)
    expect(waitOf(limiter, 'aiko@kumo.co')).toBe(0)
  })

  test('emails are compared after trim and lowercase', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5, ' Mai@Kumo.co ')
    expect(waitOf(limiter, 'mai@kumo.co')).toBe(60_000)
  })

  test('one tailnet user cannot lock another out', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5, 'aiko@kumo.co', 'mallory@example.com')
    expect(waitOf(limiter, 'aiko@kumo.co', 'mallory@example.com')).toBe(60_000)
    expect(waitOf(limiter, 'aiko@kumo.co', null)).toBe(0)
    expect(waitOf(limiter, 'aiko@kumo.co', 'aiko@example.com')).toBe(0)
  })

  test('a tailnet login named local is not the local machine', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5, 'aiko@kumo.co', 'local')
    expect(waitOf(limiter, 'aiko@kumo.co', null)).toBe(0)
  })

  test('a locked email stays locked when 1,000 other emails fail', () => {
    const { limiter } = limiterAt()
    failTimes(limiter, 5)
    for (let n = 0; n < 1000; n += 1) failOnce(limiter, `other-${n}@kumo.co`)
    expect(waitOf(limiter, 'mai@kumo.co')).toBe(60_000)
    expect(waitOf(limiter, 'new@kumo.co')).toBe(60_000)
  })

  test('a full table of recent failures refuses a new email and does not grow', () => {
    const { time, limiter } = limiterAt()
    for (let n = 0; n < 1000; n += 1) failOnce(limiter, `other-${n}@kumo.co`)
    expect(limiter.reserve('new@kumo.co', null)).toEqual({ ok: false, waitMs: 60_000 })
    expect(waitOf(limiter, 'other-0@kumo.co')).toBe(0)
    expect(failTimes(limiter, 3, 'other-0@kumo.co')).toEqual({ locked: false })
    expect(failOnce(limiter, 'other-0@kumo.co')).toEqual({ locked: true })
    time.now = START + 59_999
    expect(waitOf(limiter, 'new@kumo.co')).toBe(60_000)
  })

  test('failures older than a minute make room for a new email', () => {
    const { time, limiter } = limiterAt()
    for (let n = 0; n < 1000; n += 1) failOnce(limiter, `other-${n}@kumo.co`)
    time.now = START + 60_000
    expect(waitOf(limiter, 'new@kumo.co')).toBe(0)
    failTimes(limiter, 5, 'new@kumo.co')
    expect(waitOf(limiter, 'new@kumo.co')).toBe(60_000)
  })

  test('1,000 failed sign-ins with 200 KB emails keep 1,000 keys of 64 characters', () => {
    const { limiter } = limiterAt()
    const padding = 'a'.repeat(200_000)
    for (let n = 0; n < 1000; n += 1) failOnce(limiter, `${padding}${n}@kumo.co`, `${padding}@example.com`)
    const keys = limiter.keys()
    expect(keys).toHaveLength(1000)
    expect(keys.every(key => /^[0-9a-f]{64}$/.test(key))).toBe(true)
    expect(failOnce(limiter, `${padding}1000@kumo.co`)).toBe('refused')
    expect(limiter.keys()).toHaveLength(1000)
  })

  test('a settled try with nothing left to count keeps no key', () => {
    const { limiter } = limiterAt()
    reserved(limiter).cancel()
    reserved(limiter).matched()
    expect(limiter.keys()).toEqual([])
    failOnce(limiter)
    expect(limiter.keys()).toHaveLength(1)
  })

  test('an email with a try waiting for its answer is never dropped to make room', () => {
    const { time, limiter } = limiterAt()
    const waiting = reserved(limiter)
    for (let n = 0; n < 999; n += 1) failOnce(limiter, `other-${n}@kumo.co`)
    time.now = START + 60_000
    expect(waitOf(limiter, 'new@kumo.co')).toBe(0)
    expect(waiting.failed()).toEqual({ locked: false })
    expect(failTimes(limiter, 3)).toEqual({ locked: false })
    expect(failOnce(limiter)).toEqual({ locked: true })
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

  test('callers that arrive while a slot is being handed on never make three run at once', async () => {
    const slots = createVerifySlots()
    let running = 0
    let most = 0
    const runs: Array<Promise<void>> = []
    for (let n = 0; n < 10; n += 1) {
      runs.push(slots.run(async () => {
        running += 1
        most = Math.max(most, running)
        await pause(20)
        running -= 1
      }))
      await pause(7)
    }
    await Promise.all(runs)
    expect(most).toBe(2)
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
