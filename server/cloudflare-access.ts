import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

import { readEnv } from './env'
import { markAccessVerified, requestHostname } from './local-access'

export type AccessGate = 'Cloudflare Access' | 'Google sign-in'
export type AccessConfig = { host: string; gate: AccessGate; issuer: string; audience: string; domain?: string }

export const ACCESS_TOKEN_HEADER = 'cf-access-jwt-assertion'
export const GOOGLE_TOKEN_HEADER = 'x-google-id-token'
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const GOOGLE_KEYS = 'https://www.googleapis.com/oauth2/v3/certs'
const GOOGLE_CLIENT_PATTERN = /^[a-z0-9-]+\.apps\.googleusercontent\.com$/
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

type Settings = { host?: string; team?: string; audience?: string; client?: string; domain?: string }

function configProblem({ host, team, audience, client, domain }: Settings): string | null {
  if (host === undefined || !HOST_PATTERN.test(host) || host.endsWith('.ts.net')) return 'SKD_PUBLIC_HOST must be a domain name such as kbot.example.com'
  if (client !== undefined || domain !== undefined) {
    if (team !== undefined || audience !== undefined) return 'set either SKD_ACCESS_TEAM and SKD_ACCESS_AUD, or SKD_GOOGLE_CLIENT_ID and SKD_GOOGLE_DOMAIN, not both'
    if (client === undefined || !GOOGLE_CLIENT_PATTERN.test(client)) return 'SKD_GOOGLE_CLIENT_ID must be the OAuth client ID (<id>.apps.googleusercontent.com)'
    if (domain === undefined || !HOST_PATTERN.test(domain)) return 'SKD_GOOGLE_DOMAIN must be your Google Workspace domain such as example.com'
    return null
  }
  if (team === undefined || !TEAM_PATTERN.test(team)) return 'SKD_ACCESS_TEAM must be <team>.cloudflareaccess.com'
  if (audience === undefined) return 'SKD_ACCESS_AUD must be the Access application audience tag'
  return null
}

const setting = (name: string, lower = true): string | undefined => {
  const value = readEnv(name)?.trim()
  return (lower ? value?.toLowerCase() : value) || undefined
}

export function accessConfig(): AccessConfig | null {
  const settings: Settings = { host: setting('PUBLIC_HOST'), team: setting('ACCESS_TEAM'), audience: setting('ACCESS_AUD', false), client: setting('GOOGLE_CLIENT_ID'), domain: setting('GOOGLE_DOMAIN') }
  if (Object.values(settings).every(value => value === undefined)) return null
  const problem = configProblem(settings)
  if (problem !== null) {
    if (problem !== warnedProblem) console.warn(`The public address is off: ${problem}`)
    warnedProblem = problem
    return null
  }
  const { host, team, audience, client, domain } = settings
  if (client !== undefined) return { host: host!, gate: 'Google sign-in', issuer: GOOGLE_ISSUERS[0]!, audience: client, domain: domain! }
  return { host: host!, gate: 'Cloudflare Access', issuer: `https://${team}`, audience: audience! }
}

const googleGate = (config: AccessConfig): boolean => config.gate === 'Google sign-in'

function keysFor(config: AccessConfig): JWTVerifyGetKey {
  if (injectedKeys !== null) return injectedKeys
  const url = googleGate(config) ? GOOGLE_KEYS : `${config.issuer}/cdn-cgi/access/certs`
  let keys = remoteKeys.get(url)
  if (keys === undefined) {
    keys = createRemoteJWKSet(new URL(url))
    remoteKeys.set(url, keys)
  }
  return keys
}

function inWorkspace(payload: Record<string, unknown>, email: string, domain: string | undefined): boolean {
  return domain === undefined || (payload.hd === domain && payload.email_verified === true && email.endsWith(`@${domain}`))
}

export async function verifiedAccessEmail(token: string | null, config: AccessConfig): Promise<string | null> {
  if (token === null || token === '') return null
  try {
    const issuer = googleGate(config) ? GOOGLE_ISSUERS : config.issuer
    const { payload } = await jwtVerify(token, keysFor(config), { issuer, audience: config.audience, algorithms: ['RS256'] })
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
    if (email === '') return null
    if (inWorkspace(payload, email, config.domain)) return email
    warnRefused(config, `${email} is not a verified ${config.domain} account`)
    return null
  } catch (error) {
    warnRefused(config, error instanceof Error ? error.message : String(error))
    return null
  }
}

let lastRefusal = { reason: '', at: 0 }

function warnRefused(config: AccessConfig, reason: string): void {
  const now = Date.now()
  if (reason === lastRefusal.reason && now - lastRefusal.at < 60_000) return
  lastRefusal = { reason, at: now }
  console.warn(`Refused a ${config.gate} token: ${reason}`)
}

const refusal = (error: string): Response => Response.json({ error }, { status: 403 })

export const GOOGLE_SIGN_IN_FILES: ReadonlySet<string> = new Set(['/sign-in', '/quiet.css', '/vendor/neumo-ui.css', '/fonts/JetBrainsMono-Regular.woff2', '/logo-wide.png', '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/js/sign-in.js'])

const signInFile = (request: Request): boolean => request.method === 'GET' && GOOGLE_SIGN_IN_FILES.has(new URL(request.url).pathname)

export function googleSignInDomain(request: Request): string | null {
  const config = accessConfig()
  return config !== null && googleGate(config) && requestHostname(request) === config.host ? config.domain ?? null : null
}

export async function admitPublicHost(request: Request, teamModeOn: () => boolean): Promise<Response | undefined> {
  const config = accessConfig()
  if (config === null || requestHostname(request) !== config.host) return undefined
  if (!teamModeOn()) return refusal(DOMAIN_NEEDS_TEAM_MODE)
  const token = googleGate(config) ? request.headers.get(GOOGLE_TOKEN_HEADER)?.replace(/^Bearer\s+/i, '') ?? null : request.headers.get(ACCESS_TOKEN_HEADER)
  const email = await verifiedAccessEmail(token, config)
  if (email === null) return googleGate(config) && signInFile(request) ? undefined : refusal(ACCESS_REFUSED)
  markAccessVerified(request, config.host, email)
  return undefined
}
