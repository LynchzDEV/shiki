import { describe, expect, test } from 'bun:test'

import { probeWanted } from '../client/viewport-probe'

describe('viewport probe switch', () => {
  test('stays off unless the address or this browser asked for it', () => {
    expect(probeWanted('', null)).toBe(false)
    expect(probeWanted('?chat=abc', null)).toBe(false)
  })

  test('turns on with ?probe=1 and stays on in this browser after', () => {
    expect(probeWanted('?probe=1', null)).toBe(true)
    expect(probeWanted('', '1')).toBe(true)
  })

  test('?probe=0 turns it off even when this browser had it on', () => {
    expect(probeWanted('?probe=0', '1')).toBe(false)
  })
})
