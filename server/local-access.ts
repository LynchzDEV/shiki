import { readEnv } from './env'

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const DATA_PATH_PREFIXES = ['/api/', '/ws/']
const TAILSCALE_HOST_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/
const FORWARDING_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'cf-connecting-ip', 'cf-access-jwt-assertion', 'x-google-id-token']
const TAILSCALE_HEADER_PREFIX = 'tailscale-'
const LOOPBACK_PEER_PATTERN = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/

export type PeerServer = { requestIP(request: Request): { address: string } | null }

const accessVerified = new WeakMap<Request, { host: string; email: string }>()

export function markAccessVerified(request: Request, host: string, email: string): void {
  accessVerified.set(request, { host, email })
}

export const accessEmailOf = (request: Request): string | null => accessVerified.get(request)?.email ?? null

export const loopbackPeer = (peer: string | null | undefined): boolean => peer !== null && peer !== undefined && LOOPBACK_PEER_PATTERN.test(peer)

export function peerAddress(server: PeerServer | null | undefined, request: Request): string | null {
  return server?.requestIP(request)?.address ?? null
}

let warnedHostsValue: string | null = null

function listFromEnv(value: string | undefined): string[] {
  return (value ?? '').split(',').map(entry => entry.trim().toLowerCase()).filter(entry => entry !== '')
}

export function allowedRemoteHosts(): string[] {
  const raw = readEnv('ALLOWED_HOSTS')
  const entries = listFromEnv(raw)
  const ignored = entries.filter(entry => !TAILSCALE_HOST_PATTERN.test(entry))
  if (ignored.length > 0 && raw !== warnedHostsValue) {
    warnedHostsValue = raw ?? null
    console.warn(`SKD_ALLOWED_HOSTS ignores entries that are not Tailscale names (*.ts.net): ${ignored.join(', ')}`)
  }
  return entries.filter(entry => TAILSCALE_HOST_PATTERN.test(entry))
}

export function remoteAccessEnabled(): boolean {
  return allowedRemoteHosts().length > 0
}

function allowedRemoteUser(request: Request): boolean {
  const login = request.headers.get('tailscale-user-login')?.trim().toLowerCase()
  if (login === undefined || login === '') return false
  return listFromEnv(readEnv('ALLOWED_USERS')).includes(login)
}

export function proxied(request: Request): boolean {
  if (FORWARDING_HEADERS.some(name => request.headers.has(name))) return true
  return [...request.headers.keys()].some(name => name.startsWith(TAILSCALE_HEADER_PREFIX))
}

function remoteRequestAllowed(request: Request, name: string, peer: string | null | undefined): boolean {
  if (!loopbackPeer(peer)) return false
  const access = accessVerified.get(request)
  if (access !== undefined) return access.host === name.toLowerCase()
  return allowedRemoteHosts().includes(name.toLowerCase()) && allowedRemoteUser(request)
}

function hostname(host: string | null): string | null {
  if (host === null || host === '') return null
  const bracketed = /^(\[[^\]]+\])(?::\d+)?$/.exec(host)
  if (bracketed) return bracketed[1]!
  return host.split(':')[0]!
}

function requestHost(request: Request): string {
  return request.headers.get('host') ?? new URL(request.url).host
}

export const requestHostname = (request: Request): string | null => hostname(requestHost(request))?.toLowerCase() ?? null

function originHost(origin: string): string | null {
  try { return new URL(origin).host } catch { return null }
}

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (origin === null) return false
  return originHost(origin) === requestHost(request)
}

function isTopLevelPageNavigation(request: Request): boolean {
  const path = new URL(request.url).pathname
  return request.method === 'GET'
    && request.headers.get('sec-fetch-mode') === 'navigate'
    && request.headers.get('sec-fetch-dest') === 'document'
    && !DATA_PATH_PREFIXES.some(prefix => path.startsWith(prefix))
}

export function fromBrowser(request: Request): boolean {
  return request.headers.get('sec-fetch-site') === 'same-origin' && !request.headers.has('authorization')
}

export function localRequestAllowed(request: Request, peer?: string | null): boolean {
  const host = requestHost(request)
  const name = hostname(host)
  if (name === null) return false
  const hostAllowed = proxied(request) ? remoteRequestAllowed(request, name, peer) : LOCAL_HOSTS.has(name)
  if (!hostAllowed) return false
  const origin = request.headers.get('origin')
  if (origin !== null && origin !== 'null' && originHost(origin) !== host) return false
  const site = request.headers.get('sec-fetch-site')
  if (site === null || site === 'same-origin' || site === 'none') return true
  return isTopLevelPageNavigation(request)
}

export function trustedHostRequest(request: Request, peer: string | null | undefined): boolean {
  const name = hostname(requestHost(request))
  if (name === null) return false
  return proxied(request) ? remoteRequestAllowed(request, name, peer) : LOCAL_HOSTS.has(name)
}
