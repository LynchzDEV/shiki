import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z, ZodError } from 'zod'
import { configDir } from '../secrets'
import { rememberSecrets } from '../remembered-secrets'
import { atomicJson } from '../workflows'
import { CATALOG, type ConnectorId } from './catalog'

const TOKEN_FILE = 'connector-tokens.json'

const failure = z.object({ at: z.number(), message: z.string() })
const version = z.string().optional()
export const slackRecord = z.object({ token: z.string(), team: z.string(), url: z.string(), as: z.string(), by: z.string().nullable(), connectedAt: z.number(), failure: failure.optional(), credentialVersion: version })
export const githubRecord = z.object({ token: z.string(), as: z.string(), what: z.string(), by: z.string().nullable(), connectedAt: z.number(), failure: failure.optional(), credentialVersion: version })
export const driveRecord = z.object({
  clientId: z.string(), clientSecret: z.string(), refreshToken: z.string(), accessToken: z.string(), expiresAt: z.number(), as: z.string(),
  drives: z.array(z.object({ id: z.string(), name: z.string() })), by: z.string().nullable(), connectedAt: z.number(), failure: failure.optional(), credentialVersion: version,
})
export const clickupRecord = z.object({ token: z.string(), as: z.string(), what: z.string(), by: z.string().nullable(), connectedAt: z.number(), failure: failure.optional(), credentialVersion: version })
const slackApp = z.object({ clientId: z.string(), clientSecret: z.string() })
const tokensSchema = z.object({ slack: slackRecord.optional(), github: githubRecord.optional(), drive: driveRecord.optional(), clickup: z.object({ failure: failure.optional(), tokenTag: z.string().optional() }).optional(), slackApp: slackApp.optional() })

export type SlackRecord = z.infer<typeof slackRecord>
export type GitHubRecord = z.infer<typeof githubRecord>
export type DriveRecord = z.infer<typeof driveRecord>
export type ClickUpRecord = z.infer<typeof clickupRecord>
export type ConnectorTokens = z.infer<typeof tokensSchema>
export type ClickUpStatus = { status: 'connected'; as: string | null; what: string } | { status: 'signed-out' } | { status: 'not-connected'; reason: 'plugin' | 'settings' }
export type ConnectorView = {
  id: ConnectorId; name: string; mono: string; tone: string
  status: 'connected' | 'signed-out' | 'not-connected'; as: string | null; what: string; failedAt: number | null; failure: string | null
  personal?: true; source?: 'personal' | 'shared-fallback' | 'none'; connectedAt?: string
}

let writes: Promise<unknown> = Promise.resolve()

export function withCredentialLock<T>(work: () => Promise<T>): Promise<T> {
  const run = writes.then(work)
  writes = run.catch(() => undefined)
  return run
}

export async function readConnectorTokens(dir = configDir()): Promise<ConnectorTokens> {
  const file = join(dir, TOKEN_FILE)
  let raw: string
  try { raw = await readFile(file, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  let tokens: ConnectorTokens
  try { tokens = tokensSchema.parse(JSON.parse(raw)) } catch (error) {
    throw new Error(`${TOKEN_FILE} is unreadable: ${error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error)}`)
  }
  rememberSecrets(dir, tokenValues(tokens))
  return tokens
}

export async function changeSharedUnlocked(dir: string, edit: (tokens: ConnectorTokens) => ConnectorTokens): Promise<void> {
  const current = await readConnectorTokens(dir)
  rememberSecrets(dir, tokenValues(current))
  const next = edit(current)
  rememberSecrets(dir, tokenValues(next))
  const kept = new Set(tokenValues(next))
  const dropped = tokenValues(current).filter(value => !kept.has(value))
  // dynamic import: people-store needs this module's schemas at load
  if (dropped.length > 0) await (await import('./people-store')).retireSecretsUnlocked(dropped, dir)
  await mkdir(dir, { recursive: true })
  await atomicJson(join(dir, TOKEN_FILE), next)
}

function change(dir: string, edit: (tokens: ConnectorTokens) => ConnectorTokens): Promise<void> {
  return withCredentialLock(() => changeSharedUnlocked(dir, edit))
}

export function writeConnectorUnlocked<K extends keyof ConnectorTokens>(id: K, value: NonNullable<ConnectorTokens[K]>, dir = configDir()): Promise<void> {
  return changeSharedUnlocked(dir, tokens => ({ ...tokens, [id]: { credentialVersion: randomUUID(), ...value } }))
}

export function writeConnector<K extends keyof ConnectorTokens>(id: K, value: NonNullable<ConnectorTokens[K]>, dir = configDir()): Promise<void> {
  return withCredentialLock(() => writeConnectorUnlocked(id, value, dir))
}

export type SlackApp = z.infer<typeof slackApp>

export function clearConnector(id: keyof ConnectorTokens, dir = configDir()): Promise<void> {
  return change(dir, ({ [id]: _cleared, ...rest }) => rest)
}

export function updateConnector<K extends keyof ConnectorTokens>(id: K, edit: (record: NonNullable<ConnectorTokens[K]>) => NonNullable<ConnectorTokens[K]>, dir = configDir()): Promise<void> {
  return change(dir, tokens => {
    const record = tokens[id]
    return record === undefined ? tokens : { ...tokens, [id]: edit(record as NonNullable<ConnectorTokens[K]>) }
  })
}

export function updateConnectorVersioned<K extends Exclude<keyof ConnectorTokens, 'clickup' | 'slackApp'>>(id: K, credentialVersion: string | undefined, edit: (record: NonNullable<ConnectorTokens[K]>) => NonNullable<ConnectorTokens[K]>, dir = configDir()): Promise<boolean> {
  return withCredentialLock(async () => {
    const record = (await readConnectorTokens(dir))[id]
    if (record === undefined || record.credentialVersion !== credentialVersion) return false
    await changeSharedUnlocked(dir, tokens => ({ ...tokens, [id]: edit(record as NonNullable<ConnectorTokens[K]>) }))
    return true
  })
}

export type UsedToken = { tag: string; current: () => Promise<string> }

export function markFailure(id: ConnectorId, message: string, dir = configDir(), used?: UsedToken): Promise<void> {
  const marked = { at: Date.now(), message }
  return withCredentialLock(async () => {
    if (used !== undefined && used.tag !== await used.current()) return
    await changeSharedUnlocked(dir, tokens => {
      if (id === 'clickup') return { ...tokens, clickup: { failure: marked, ...(used === undefined ? {} : { tokenTag: used.tag }) } }
      const record = tokens[id]
      return record === undefined ? tokens : { ...tokens, [id]: { ...record, failure: marked } }
    })
  })
}

export function clearFailure(id: ConnectorId, dir = configDir(), tokenTag?: string): Promise<void> {
  return change(dir, tokens => {
    const record = tokens[id]
    if (record?.failure === undefined) return tokens
    if (id === 'clickup' && tokenTag !== undefined && tokens.clickup?.tokenTag !== undefined && tokens.clickup.tokenTag !== tokenTag) return tokens
    const { failure: _cleared, ...rest } = record
    return { ...tokens, [id]: rest }
  })
}

type Shown = Pick<ConnectorView, 'status' | 'as' | 'what'>

function shown(tokens: ConnectorTokens, id: ConnectorId, clickup: ClickUpStatus): Shown {
  const off: Shown = { status: 'not-connected', as: null, what: '' }
  const status = (failed: boolean) => failed ? 'signed-out' as const : 'connected' as const
  switch (id) {
    case 'slack': return tokens.slack ? { status: status(tokens.slack.failure !== undefined), as: tokens.slack.as, what: tokens.slack.url } : off
    case 'github': return tokens.github ? { status: status(tokens.github.failure !== undefined), as: tokens.github.as, what: tokens.github.what } : off
    case 'drive': return tokens.drive ? { status: status(tokens.drive.failure !== undefined), as: tokens.drive.as, what: `Shared drives: ${tokens.drive.drives.map(drive => drive.name).join(', ')}` } : off
    case 'clickup': return clickup.status === 'connected' ? clickup : { ...off, status: clickup.status }
  }
}

export async function connectorViews(dir = configDir(), clickup: ClickUpStatus): Promise<ConnectorView[]> {
  const tokens = await readConnectorTokens(dir)
  // dynamic import: log-redaction reaches people-store, which needs this module's schemas at load
  const { redactProviderText } = await import('../log-redaction')
  const redact = (text: string | null): string | null => text === null ? null : redactProviderText(text)
  return CATALOG.map(entry => {
    const recorded = tokens[entry.id]?.failure
    const view = shown(tokens, entry.id, clickup)
    const failed = view.status === 'signed-out' ? recorded ?? null : null
    return { id: entry.id, name: entry.name, mono: entry.mono, tone: entry.tone, ...view, as: redact(view.as), what: redactProviderText(view.what), failedAt: failed?.at ?? null, failure: redact(failed?.message ?? null) }
  })
}

export function tokenValues({ slack, github, drive, slackApp: app }: ConnectorTokens): string[] {
  return [slack?.token, github?.token, drive?.clientSecret, drive?.refreshToken, drive?.accessToken, app?.clientSecret].filter((value): value is string => typeof value === 'string' && value !== '')
}

export async function secretValues(dir = configDir()): Promise<string[]> {
  return tokenValues(await readConnectorTokens(dir))
}
