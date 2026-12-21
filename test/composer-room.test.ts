import { describe, expect, test } from 'bun:test'

import { composerRoom, MOBILE_LIMITS } from '../client/composer-grow'

describe('how tall the message box may grow', () => {
  test('with messages above it, it may grow into their space up to 138px', () => {
    expect(composerRoom({ current: 40, spare: 300, overflow: 0 })).toBe(138)
    expect(composerRoom({ current: 40, spare: 50, overflow: 0 })).toBe(90)
  })

  test('when the composer already runs past the visible bottom, the box gives that back', () => {
    expect(composerRoom({ current: 138, spare: 0, overflow: 42 })).toBe(96)
  })

  test('it never drops below one line', () => {
    expect(composerRoom({ current: 64, spare: 0, overflow: 200 })).toBe(40)
  })

  test('on the mobile layout it rests at one 44px line and grows to 140px', () => {
    expect(composerRoom({ current: 44, spare: 300, overflow: 0 }, MOBILE_LIMITS)).toBe(140)
    expect(composerRoom({ current: 64, spare: 0, overflow: 200 }, MOBILE_LIMITS)).toBe(44)
  })
})
