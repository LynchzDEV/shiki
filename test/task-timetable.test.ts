import { describe, expect, test } from 'bun:test'

import { describeTimetable, nextRunAt, parseTimetable } from '../server/task-timetable'

const at = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime()

describe('nextRunAt', () => {
  test('every day runs later today, or tomorrow once the time has passed', () => {
    const daily = { repeat: 'daily' as const, time: '09:00' }
    expect(nextRunAt(daily, at(2026, 12, 15, 8))).toBe(at(2026, 12, 15, 9))
    expect(nextRunAt(daily, at(2026, 12, 15, 9))).toBe(at(2026, 12, 16, 9))
  })

  test('weekdays skip Saturday and Sunday', () => {
    expect(nextRunAt({ repeat: 'weekdays', time: '09:00' }, at(2026, 12, 18, 10))).toBe(at(2026, 12, 21, 9))
  })

  test('every week runs on the next chosen day', () => {
    const weekly = { repeat: 'weekly' as const, time: '09:00', days: [1, 3] }
    expect(nextRunAt(weekly, at(2026, 12, 21, 9))).toBe(at(2026, 12, 23, 9))
    expect(nextRunAt(weekly, at(2026, 12, 23, 9))).toBe(at(2026, 12, 28, 9))
  })

  test('every month on the 31st runs on the last day of a shorter month', () => {
    const monthly = { repeat: 'monthly' as const, time: '10:00', day: 31 }
    expect(nextRunAt(monthly, at(2027, 1, 31, 10))).toBe(at(2027, 2, 28, 10))
    expect(nextRunAt(monthly, at(2027, 2, 28, 10))).toBe(at(2027, 3, 31, 10))
  })

  test('once runs on its date, and never after it', () => {
    const once = { repeat: 'once' as const, time: '10:00', date: '2027-01-01' }
    expect(nextRunAt(once, at(2026, 12, 15))).toBe(at(2027, 1, 1, 10))
    expect(nextRunAt(once, at(2027, 1, 1, 10))).toBeNull()
  })
})

describe('parseTimetable', () => {
  test('keeps a valid timetable and drops fields its repeat does not use', () => {
    expect(parseTimetable({ repeat: 'weekly', time: '9:05', days: [3, 1, 1], day: 4 })).toEqual({ repeat: 'weekly', time: '09:05', days: [1, 3] })
    expect(parseTimetable({ repeat: 'daily', time: '23:59', days: [1] })).toEqual({ repeat: 'daily', time: '23:59' })
  })

  test('refuses a bad time, an empty week, a bad day of the month or a bad date', () => {
    expect(parseTimetable({ repeat: 'daily', time: '24:00' })).toBeNull()
    expect(parseTimetable({ repeat: 'weekly', time: '09:00', days: [] })).toBeNull()
    expect(parseTimetable({ repeat: 'weekly', time: '09:00', days: [7] })).toBeNull()
    expect(parseTimetable({ repeat: 'monthly', time: '09:00', day: 0 })).toBeNull()
    expect(parseTimetable({ repeat: 'once', time: '09:00', date: '2027-02-30' })).toBeNull()
    expect(parseTimetable({ repeat: 'hourly', time: '09:00' })).toBeNull()
    expect(parseTimetable('every monday')).toBeNull()
  })
})

describe('describeTimetable', () => {
  test('says each repeat in plain words', () => {
    expect(describeTimetable({ repeat: 'daily', time: '08:00' })).toBe('Every day 8:00')
    expect(describeTimetable({ repeat: 'weekdays', time: '09:30' })).toBe('Weekdays 9:30')
    expect(describeTimetable({ repeat: 'weekly', time: '09:00', days: [1] })).toBe('Mondays 9:00')
    expect(describeTimetable({ repeat: 'weekly', time: '09:00', days: [1, 3] })).toBe('Mon, Wed 9:00')
    expect(describeTimetable({ repeat: 'monthly', time: '10:00', day: 1 })).toBe('1st of each month 10:00')
    expect(describeTimetable({ repeat: 'monthly', time: '10:00', day: 22 })).toBe('22nd of each month 10:00')
    expect(describeTimetable({ repeat: 'once', time: '10:00', date: '2027-01-01' })).toBe('1 Jan 10:00 · once')
  })
})
