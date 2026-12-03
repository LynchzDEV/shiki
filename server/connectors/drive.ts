import { fenceAttr } from '../fence'
import { redactProviderText } from '../log-redaction'
import { ConnectorSignedOut, INPUTS, externalText, throwIfRateLimited } from './catalog'
import type { PendingSignIn } from './oauth'
import { retireSecrets } from './people-store'
import type { DriveRecord } from './token-store'

type FreshToken = { accessToken: string; expiresAt: number }
type Deps = { fetch: typeof fetch; now?: () => number; save?: (fresh: FreshToken) => Promise<void> }
type DriveFile = { id?: string; name?: string; mimeType?: string; driveId?: string; modifiedTime?: string; webViewLink?: string }

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const DRIVE_API = 'https://www.googleapis.com/drive/v3'
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly openid email'
const REFRESH_EARLY_MS = 60_000
const DEFAULT_EXPIRES_S = 3600
const MAX_READ_BYTES = 1_048_576
const SIGNED_OUT = 'Drive stopped accepting Shikidan’s sign-in'
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }
const EXPORTS: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
}

const refreshing = new Map<string, Promise<string>>()

class DriveRefused extends Error {
  constructor(readonly status: number) { super(`Google Drive answered ${status}.`) }
}

type Redirect = { port: number } | { redirectUri: string }
export type DriveSignIn = Pick<PendingSignIn, 'clientId' | 'clientSecret' | 'verifier' | 'by'>
export type DriveSignInFailure = { error: string; tokens?: { accessToken: string; refreshToken: string } }

const redirectOf = (input: Redirect) => 'redirectUri' in input ? input.redirectUri : `http://127.0.0.1:${input.port}/connect/drive/callback`

export function driveSignInUrl(input: { clientId: string; state: string; challenge: string } & Redirect): string {
  const params = new URLSearchParams({
    client_id: input.clientId, redirect_uri: redirectOf(input), response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', code_challenge: input.challenge, code_challenge_method: 'S256', state: input.state,
  })
  return `${AUTH_URL}?${params}`
}

async function bearerJson(url: string, token: string, deps: Deps): Promise<unknown> {
  const response = await deps.fetch(url, { headers: { authorization: `Bearer ${token}` } })
  throwIfRateLimited('Google Drive', response)
  if (!response.ok) throw new DriveRefused(response.status)
  return response.json()
}

export async function finishDriveSignIn(input: { code: string; pending: DriveSignIn } & Redirect, deps: Deps): Promise<DriveRecord | DriveSignInFailure> {
  const now = deps.now?.() ?? Date.now()
  const { pending } = input
  let tokens: DriveSignInFailure['tokens']
  try {
    const response = await deps.fetch(TOKEN_URL, {
      method: 'POST', headers: FORM,
      body: new URLSearchParams({ code: input.code, client_id: pending.clientId, client_secret: pending.clientSecret, redirect_uri: redirectOf(input), grant_type: 'authorization_code', code_verifier: pending.verifier }).toString(),
    })
    const token = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number }
    await retireSecrets([token.access_token ?? '', token.refresh_token ?? ''])
    if (!response.ok || !token.access_token || !token.refresh_token) return { error: 'Google refused the sign-in.' }
    tokens = { accessToken: token.access_token, refreshToken: token.refresh_token }
    const user = await bearerJson(USERINFO_URL, token.access_token, deps) as { email?: string }
    const listed = await bearerJson(`${DRIVE_API}/drives?pageSize=100`, token.access_token, deps) as { drives?: { id: string; name: string }[] }
    return {
      clientId: pending.clientId, clientSecret: pending.clientSecret, refreshToken: token.refresh_token, accessToken: token.access_token,
      expiresAt: now + (token.expires_in ?? DEFAULT_EXPIRES_S) * 1000, as: user.email ?? '', drives: (listed.drives ?? []).map(({ id, name }) => ({ id, name })),
      by: pending.by, connectedAt: now,
    }
  } catch {
    return { error: 'Google refused the sign-in.', ...(tokens === undefined ? {} : { tokens }) }
  }
}

async function refresh(record: DriveRecord, deps: Deps, now: number): Promise<string> {
  const response = await deps.fetch(TOKEN_URL, {
    method: 'POST', headers: FORM,
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: record.refreshToken, client_id: record.clientId, client_secret: record.clientSecret }).toString(),
  })
  const body = await response.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string }
  if (body.error === 'invalid_grant') throw new ConnectorSignedOut(SIGNED_OUT)
  if (!response.ok || !body.access_token) throw new Error(`Google answered ${response.status} to a token refresh.`)
  const fresh = { accessToken: body.access_token, expiresAt: now + (body.expires_in ?? DEFAULT_EXPIRES_S) * 1000 }
  await retireSecrets([fresh.accessToken])
  await deps.save?.(fresh)
  return fresh.accessToken
}

function accessToken(record: DriveRecord, deps: Deps): Promise<string> {
  const now = deps.now?.() ?? Date.now()
  if (record.expiresAt - REFRESH_EARLY_MS > now) return Promise.resolve(record.accessToken)
  const running = refreshing.get(record.refreshToken)
  if (running !== undefined) return running
  const started = refresh(record, deps, now).finally(() => refreshing.delete(record.refreshToken))
  refreshing.set(record.refreshToken, started)
  return started
}

function searchQuery(query: string): string {
  return `fullText contains '${query.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and trashed = false`
}

async function readText(url: string, token: string, deps: Deps, headers: Record<string, string> = {}): Promise<string> {
  const response = await deps.fetch(url, { headers: { authorization: `Bearer ${token}`, ...headers } })
  throwIfRateLimited('Google Drive', response)
  if (!response.ok) throw new DriveRefused(response.status)
  return response.text()
}

export async function driveAction(action: string, input: Record<string, unknown>, record: DriveRecord, deps: Deps): Promise<string> {
  try {
    return await runDriveAction(action, input, record, deps)
  } catch (error) {
    if (!(error instanceof DriveRefused && error.status === 401)) throw error
    return runDriveAction(action, input, { ...record, expiresAt: 0 }, deps)
  }
}

async function runDriveAction(action: string, input: Record<string, unknown>, record: DriveRecord, deps: Deps): Promise<string> {
  switch (action) {
    case 'drive_search': {
      const { query, limit } = INPUTS.drive_search.parse(input)
      const token = await accessToken(record, deps)
      const lists = await Promise.all(record.drives.map(async drive => {
        const params = new URLSearchParams({
          corpora: 'drive', driveId: drive.id, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true', q: searchQuery(query),
          pageSize: String(limit), orderBy: 'modifiedTime desc', fields: 'files(id,name,modifiedTime,webViewLink)',
        })
        return ((await bearerJson(`${DRIVE_API}/files?${params}`, token, deps)) as { files?: DriveFile[] }).files ?? []
      }))
      const newest = lists.flat().sort((a, b) => (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? '')).slice(0, limit)
      return externalText('drive', 'search', newest.map(file => `${file.name} · ${(file.modifiedTime ?? '').slice(0, 10)} · ${file.webViewLink}`).join('\n'))
    }
    case 'drive_read_file': {
      const { fileId } = INPUTS.drive_read_file.parse(input)
      const token = await accessToken(record, deps)
      const file = await bearerJson(`${DRIVE_API}/files/${fileId}?supportsAllDrives=true&fields=id,name,mimeType,driveId`, token, deps) as DriveFile
      if (!record.drives.some(drive => drive.id === file.driveId)) throw new Error('That file isn’t in a shared drive Shikidan may read.')
      const mimeType = file.mimeType ?? 'unknown'
      const exportAs = EXPORTS[mimeType]
      let text: string
      if (exportAs !== undefined) text = await readText(`${DRIVE_API}/files/${fileId}/export?${new URLSearchParams({ mimeType: exportAs })}`, token, deps)
      else if (mimeType.startsWith('text/') || mimeType === 'application/json') text = await readText(`${DRIVE_API}/files/${fileId}?alt=media&supportsAllDrives=true`, token, deps, { range: `bytes=0-${MAX_READ_BYTES - 1}` })
      else throw new Error(`Shikidan can’t read ${fenceAttr(redactProviderText(mimeType, [token]))} files yet.`)
      return externalText('drive', redactProviderText(file.name ?? fileId, [token]), text)
    }
    default: throw new Error(`Google Drive has no action ${action}.`)
  }
}

export async function revokeDrive(record: DriveRecord, deps: Pick<Deps, 'fetch'>): Promise<void> {
  try {
    const response = await deps.fetch(REVOKE_URL, { method: 'POST', headers: FORM, body: new URLSearchParams({ token: record.refreshToken }).toString() })
    if (!response.ok) console.error(`Google revoke answered ${response.status}`)
  } catch (error) {
    console.error(`Google revoke failed: ${error instanceof Error ? error.name : 'unknown error'}`)
  }
}
