import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

import { readEnv } from './env'
import { markAccessVerified, requestHostname } from './local-access'

export type AccessConfig = { host: string; issuer: string; audience: string }

export const ACCESS_TOKEN_HEADER = 'cf-access-jwt-assertion'
export const DOMAIN_NEEDS_TEAM_MODE = 'Turn team mode on before using this address.'
const ACCESS_REFUSED = 'local access only'
const HOST_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
const TEAM_PATTERN = /^[a-z0-9-]+\.cloudflareaccess\.com$/

let warnedProblem: string | null = null
let injectedKeys: JWTVerifyGetKey | null = null
const remoteKeys = new Map<string, JWTVerifyGetKey>()

export function useAccessKeys(keys: JWTVerifyGetKey | null): void {
  injectedKeys = keys
}

function configProblem(host: string | undefined, team: string | undefined, audience: string | undefined): string | null {
  if (host === undefined || !HOST_PATTERN.test(host) || host.endsWith('.ts.net')) return 'SKD_PUBLIC_HOST must be a domain name such as kbot.example.com'
  if (team === undefined || !TEAM_PATTERN.test(team)) return 'SKD_ACCESS_TEAM must be <team>.cloudflareaccess.com'
  if (audience === undefined) return 'SKD_ACCESS_AUD must be the Access application audience tag'
  return null
}

export function accessConfig(): AccessConfig | null {
  const host = readEnv('PUBLIC_HOST')?.trim().toLowerCase() || undefined
  const team = readEnv('ACCESS_TEAM')?.trim().toLowerCase() || undefined
  const audience = readEnv('ACCESS_AUD')?.trim() || undefined
  if (host === undefined && team === undefined && audience === undefined) return null
  const problem = configProblem(host, team, audience)
  if (problem !== null) {
    if (problem !== warnedProblem) console.warn(`The public address is off: ${problem}`)
    warnedProblem = problem
    return null
  }
  return { host: host!, issuer: `https://${team}`, audience: audience! }
}

function keysFor(issuer: string): JWTVerifyGetKey {
  if (injectedKeys !== null) return injectedKeys
  let keys = remoteKeys.get(issuer)
  if (keys === undefined) {
    keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))
    remoteKeys.set(issuer, keys)
  }
  return keys
}

export async function verifiedAccessEmail(token: string | null, config: AccessConfig): Promise<string | null> {
  if (token === null || token === '') return null
  try {
    const { payload } = await jwtVerify(token, keysFor(config.issuer), { issuer: config.issuer, audience: config.audience, algorithms: ['RS256'] })
    return typeof payload.email === 'string' && payload.email.trim() !== '' ? payload.email.trim().toLowerCase() : null
  } catch (error) {
    warnRefused(error instanceof Error ? error.message : String(error))
    return null
  }
}

let lastRefusal = { reason: '', at: 0 }

function warnRefused(reason: string): void {
  const now = Date.now()
  if (reason === lastRefusal.reason && now - lastRefusal.at < 60_000) return
  lastRefusal = { reason, at: now }
  console.warn(`Refused a Cloudflare Access token: ${reason}`)
}

const refusal = (error: string): Response => Response.json({ error }, { status: 403 })

export async function admitPublicHost(request: Request, teamModeOn: () => boolean): Promise<Response | undefined> {
  const config = accessConfig()
  if (config === null || requestHostname(request) !== config.host) return undefined
  if (!teamModeOn()) return refusal(DOMAIN_NEEDS_TEAM_MODE)
  const email = await verifiedAccessEmail(request.headers.get(ACCESS_TOKEN_HEADER), config)
  if (email === null) return refusal(ACCESS_REFUSED)
  markAccessVerified(request, config.host, email)
  return undefined
}
