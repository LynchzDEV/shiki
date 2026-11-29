import { createHmac, timingSafeEqual } from 'node:crypto'

import type { JobRecord } from './jobs'
import type { Role } from './bots'
import { readApiToken } from './secrets'

export const TURN_TOKEN_PATTERN = /skt_[0-9a-f-]{36}_[0-9a-f]{64}/g
const TURN_HEADER = /^Bearer skt_([0-9a-f-]{36})_([0-9a-f]{64})$/

export const BOTS_ASK_ONLY = 'Bots reach other bots only through the ask_bot tool.'
export const PEOPLE_ONLY = 'Only a person can answer a permission request.'
export const SECRETS_PEOPLE_ONLY = "Bots can't read or change the cockpit's secrets."
export const OWN_CHAT_ONLY = 'A bot can change only its own chat.'
export const BOT_ACCESS_LOCKED = "Bots can't change who a bot shares with or what it can do. Ask the owner to change it in bot settings."
export const BOTS_REMOVE_LOCKED = "Bots can't remove bots. Ask the owner to remove it in bot settings."
export const PEOPLE_LOCKED = "Bots can't add, change or remove people, or turn team mode on or off. Ask an admin to do it in Users or with shiki users."
export const PROJECT_REPOS_LOCKED = "Bots can't change which repos a project covers or remove a project. Ask the owner to change it in Projects."
export const ASKED_NO_JOBS = "A bot answering another bot can't start jobs."
export const TERMINALS_PEOPLE_ONLY = 'Only a person can use terminals.'
export const APPS_PEOPLE_ONLY = "Bots can't connect apps or change MCP servers. Ask an admin to do it in Tools and access."


export const sentTurnToken = (request: Request): boolean => (request.headers.get('authorization') ?? '').startsWith('Bearer skt_')

export type TurnPrincipal = { via: 'turn'; turn: string; chatId: string; userId: string | null; role: Role }

const mac = (jobId: string, apiToken: string): string => createHmac('sha256', apiToken).update(`shikidan-turn:${jobId}`).digest('hex')

export function turnToken(jobId: string, apiToken: string): string {
  return `skt_${jobId}_${mac(jobId, apiToken)}`
}

const appsMac = (jobId: string, apiToken: string): string => createHmac('sha256', apiToken).update(`shikidan-apps:${jobId}`).digest('hex')

export const appsKey = (jobId: string, apiToken: string): string => appsMac(jobId, apiToken)

export function appsKeyMatches(jobId: string, sent: string | null, apiToken: string): boolean {
  const expected = Buffer.from(appsMac(jobId, apiToken))
  const given = Buffer.from(sent ?? '')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export function turnOf(authorization: string | null, apiToken: string): string | 'invalid' | null {
  if (authorization === null || !authorization.startsWith('Bearer skt_')) return null
  const match = TURN_HEADER.exec(authorization)
  if (match === null) return 'invalid'
  const [, jobId, sent] = match as unknown as [string, string, string]
  return timingSafeEqual(Buffer.from(sent), Buffer.from(mac(jobId, apiToken))) ? jobId : 'invalid'
}

export async function turnPrincipal(request: Request, getJob: (id: string) => JobRecord | undefined): Promise<TurnPrincipal | 'invalid' | null> {
  if (!sentTurnToken(request)) return null
  const turn = turnOf(request.headers.get('authorization'), await readApiToken())
  if (turn === null || turn === 'invalid') return 'invalid'
  const job = getJob(turn)
  if (job === undefined || job.status !== 'running' || job.chatRole === undefined) return 'invalid'
  return { via: 'turn', turn, chatId: job.threadRoot, userId: job.owner ?? null, role: job.chatRole }
}
