import { SHIKIDAN_BOT_ID, madeFromBlank, memberMayRun, type ResolvedBot, type Role } from './bots'
import { baseEngine } from './claude-account-name'
import type { JobRecord } from './jobs'
import { failedBeforeOutput } from './thread-tree'

export const NOT_ON_LIST = 'That AI isn’t on this bot’s list.'

export const familyOf = (engine: string): string => baseEngine(engine)

export const ranOnOf = (turn: Pick<JobRecord, 'engine' | 'ranOn'>): string => turn.ranOn ?? turn.engine

export function chatEngines(bot: ResolvedBot, role: Role, signedIn: string[]): string[] {
  const listed = bot.id === SHIKIDAN_BOT_ID ? signedIn : bot.engines
  const limited = role !== 'admin' && (bot.id === SHIKIDAN_BOT_ID || madeFromBlank(bot))
  return limited ? listed.filter(memberMayRun) : listed
}

export function turnEngine(input: { allowed: string[]; asked?: string; parent?: string; limited?: ReadonlySet<string> }): { engine: string } | { status: 409; error: string } {
  const { allowed, asked, parent, limited } = input
  if (asked !== undefined) return allowed.includes(asked) ? { engine: asked } : { status: 409, error: NOT_ON_LIST }
  const free = allowed.find(engine => limited?.has(engine) !== true)
  if (parent !== undefined && allowed.includes(parent) && (free === undefined || limited?.has(parent) !== true)) return { engine: parent }
  const fallback = free ?? allowed[0]
  return fallback === undefined ? { status: 409, error: NOT_ON_LIST } : { engine: fallback }
}

export function sessionFor(path: JobRecord[], engine: string): { sessionId: string | null; missed: JobRecord[] } {
  const family = familyOf(engine)
  const ownFamily = (turn: JobRecord) => familyOf(ranOnOf(turn)) === family
  const at = path.findLastIndex(turn => ownFamily(turn) && turn.sessionId !== null && turn.sessionId !== '' && !failedBeforeOutput(turn))
  if (at === -1) return { sessionId: null, missed: path }
  return { sessionId: path[at]!.sessionId, missed: path.slice(at + 1).filter(turn => !ownFamily(turn)) }
}
