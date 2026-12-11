export type ClaudeLimit = { limited: false } | { limited: true; resetsAt?: number }

const LIMIT_WORDING = /You[’']ve hit your (?!fast\b)(?:[a-z]+ ){0,2}limit|usage limit reached/i
const COVERED_BY_OVERAGE = new Set(['allowed', 'allowed_warning'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function claudeLimit(logText: string): ClaudeLimit {
  let limited = false
  let resetsAt: number | undefined
  for (const line of logText.split('\n')) {
    let event: unknown
    try { event = JSON.parse(line) } catch { continue }
    if (!isRecord(event)) continue
    if (event.type === 'system' && event.subtype === 'init') {
      limited = false
      resetsAt = undefined
    }
    if (event.type === 'assistant' && event.error === 'rate_limit') limited = true
    if (event.type === 'result' && event.is_error === true && typeof event.result === 'string' && LIMIT_WORDING.test(event.result)) limited = true
    if (event.type === 'rate_limit_event' && isRecord(event.rate_limit_info)) {
      const info = event.rate_limit_info
      if (info.status !== 'rejected' || (typeof info.overageStatus === 'string' && COVERED_BY_OVERAGE.has(info.overageStatus))) continue
      limited = true
      if (typeof info.resetsAt === 'number') resetsAt = info.resetsAt * 1000
    }
  }
  if (!limited) return { limited: false }
  return resetsAt === undefined ? { limited: true } : { limited: true, resetsAt }
}
