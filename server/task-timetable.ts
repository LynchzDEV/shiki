export type Timetable =
  | { repeat: 'daily' | 'weekdays'; time: string }
  | { repeat: 'weekly'; time: string; days: number[] }
  | { repeat: 'monthly'; time: string; day: number }
  | { repeat: 'once'; time: string; date: string }

export const REPEATS = ['once', 'daily', 'weekdays', 'weekly', 'monthly'] as const
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DAY_PLURALS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LOOKAHEAD_DAYS = 400

function clock(value: unknown): string | null {
  const match = typeof value === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(value.trim()) : null
  if (match === null) return null
  const [hours, minutes] = [Number(match[1]), Number(match[2])]
  return hours < 24 && minutes < 60 ? `${String(hours).padStart(2, '0')}:${match[2]}` : null
}

function calendarDate(value: unknown): string | null {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  if (match === null) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(year, month - 1, day)
  return date.getMonth() === month - 1 && date.getDate() === day ? value as string : null
}

export function parseTimetable(value: unknown): Timetable | null {
  if (typeof value !== 'object' || value === null) return null
  const input = value as Record<string, unknown>
  const time = clock(input.time)
  if (time === null) return null
  switch (input.repeat) {
    case 'daily':
    case 'weekdays':
      return { repeat: input.repeat, time }
    case 'weekly': {
      const days = Array.isArray(input.days) ? [...new Set(input.days)] : []
      if (days.length === 0 || !days.every(day => Number.isInteger(day) && day >= 0 && day <= 6)) return null
      return { repeat: 'weekly', time, days: (days as number[]).sort((a, b) => a - b) }
    }
    case 'monthly':
      return Number.isInteger(input.day) && (input.day as number) >= 1 && (input.day as number) <= 31 ? { repeat: 'monthly', time, day: input.day as number } : null
    case 'once': {
      const date = calendarDate(input.date)
      return date === null ? null : { repeat: 'once', time, date }
    }
    default:
      return null
  }
}

function runsOn(timetable: Timetable, day: Date): boolean {
  switch (timetable.repeat) {
    case 'daily': return true
    case 'weekdays': return day.getDay() >= 1 && day.getDay() <= 5
    case 'weekly': return timetable.days.includes(day.getDay())
    case 'monthly': {
      const lastDay = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate()
      return day.getDate() === Math.min(timetable.day, lastDay)
    }
    case 'once': {
      const [year, month, date] = timetable.date.split('-').map(Number)
      return day.getFullYear() === year && day.getMonth() === month! - 1 && day.getDate() === date
    }
  }
}

export function nextRunAt(timetable: Timetable, after: number): number | null {
  const [hours, minutes] = timetable.time.split(':').map(Number)
  const start = new Date(after)
  for (let offset = 0; offset <= LOOKAHEAD_DAYS; offset++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, hours, minutes)
    if (day.getTime() > after && runsOn(timetable, day)) return day.getTime()
  }
  return null
}

const ordinal = (day: number): string => `${day}${day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'}`
const shortTime = (time: string): string => time.replace(/^0(\d)/, '$1')

export function describeTimetable(timetable: Timetable): string {
  const time = shortTime(timetable.time)
  switch (timetable.repeat) {
    case 'daily': return `Every day ${time}`
    case 'weekdays': return `Weekdays ${time}`
    case 'weekly': return timetable.days.length === 1 ? `${DAY_PLURALS[timetable.days[0]!]} ${time}` : `${timetable.days.map(day => DAY_NAMES[day]).join(', ')} ${time}`
    case 'monthly': return `${ordinal(timetable.day)} of each month ${time}`
    case 'once': {
      const [, month, day] = timetable.date.split('-').map(Number)
      return `${day} ${MONTHS[month! - 1]} ${time} · once`
    }
  }
}
