import { expect, test } from 'bun:test'

import { limitText } from '../client/chat-continue'

const now = new Date(2026, 11, 11, 9, 30)

test('a reset later today shows the time only', () => {
  const resetsAt = new Date(2026, 11, 11, 15, 0).getTime()
  const time = new Date(resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  expect(limitText({ resetsAt }, now)).toBe(`Claude hit its usage limit. Resets ${time}.`)
})

test('a reset on another day shows the weekday with the time', () => {
  const resetsAt = new Date(2026, 11, 13, 15, 0).getTime()
  const when = new Date(resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  expect(limitText({ resetsAt }, now)).toBe(`Claude hit its usage limit. Resets ${when}.`)
  expect(when).not.toBe(new Date(resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
})

test('a limit with no reset time says so without a time', () => {
  expect(limitText({}, now)).toBe('Claude hit its usage limit.')
})
