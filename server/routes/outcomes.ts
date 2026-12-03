import { Elysia } from 'elysia'

import { gate, staleOpen } from '../gate'
import { requestReader, sourceLink, terminalLinkOf, type Reader } from '../ownership'
import type { OutcomeFilter, OutcomeLedger } from '../outcomes'

export const DEFAULT_OUTCOME_LIMIT = 200
export const MAX_OUTCOME_LIMIT = 500
const SESSION_ID = /^[A-Za-z0-9-]{1,80}$/
const COUNT = /^\d{1,9}$/

export type OutcomeQuery = { key: string; after: number; limit: number }

export function outcomeQuery(query: Record<string, string | undefined>): OutcomeQuery | { error: string } {
  const { terminal, chat, after = '0', limit = String(DEFAULT_OUTCOME_LIMIT) } = query
  if ((terminal === undefined) === (chat === undefined)) return { error: 'pass exactly one of terminal or chat' }
  const id = (terminal ?? chat)!
  if (!SESSION_ID.test(id)) return { error: 'invalid session id' }
  if (!COUNT.test(after) || !COUNT.test(limit) || Number(limit) < 1) return { error: 'after and limit must be whole numbers' }
  return { key: `${terminal ? 'terminal' : 'chat'}:${id}`, after: Number(after), limit: Math.min(Number(limit), MAX_OUTCOME_LIMIT) }
}

function sessionReadable(reader: Reader, key: string): boolean {
  const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]
  if (kind === 'terminal') {
    const terminal = terminalLinkOf(id)
    return terminal !== undefined && reader.terminal(terminal)
  }
  const root = sourceLink.job(id)
  return root !== undefined && reader.job(root)
}

function originFilter(reader: Reader): OutcomeFilter {
  return origin => {
    if ('main' in origin) return true
    if ('job' in origin) {
      const job = sourceLink.job(origin.job)
      return job !== undefined && reader.job(job)
    }
    const run = sourceLink.run(origin.run)
    return run !== undefined && reader.run(run)
  }
}

async function teamFilter(request: Request, key: string): Promise<OutcomeFilter | 'hidden' | undefined> {
  const reader = await requestReader(request)
  if (reader === null) return undefined
  return sessionReadable(reader, key) ? originFilter(reader) : 'hidden'
}

export function outcomesRoutes(ledger: OutcomeLedger) {
  return new Elysia().onBeforeHandle(gate).get('/api/outcomes', async ({ query, set, request }) => {
    const parsed = outcomeQuery(query as Record<string, string | undefined>)
    if ('error' in parsed) {
      set.status = 400
      return { error: parsed.error }
    }
    const filter = await teamFilter(request, parsed.key)
    const page = filter === 'hidden' ? null : await ledger.read(parsed.key, parsed.after, parsed.limit, filter)
    if (page === null || staleOpen(request)) {
      set.status = 404
      return { error: 'session not found' }
    }
    return filter === undefined ? page : { ...page, window: true }
  })
}
