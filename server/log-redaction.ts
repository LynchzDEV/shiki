import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readLogFile } from './jobs'
import { MIN_REDACTED_SECRET_LENGTH, REDACTED, createSecretsRedactor, redactAll, type LogRedactor } from './redact-text'
import { SECRETS_FILE, configDir, readSecrets } from './secrets'
import { secretValues as connectorSecretValues } from './connectors/token-store'
import { personalSecretValues } from './connectors/people-store'
import { getSetting, settingsFile } from './plugins/settings'
import { listInstalled } from './plugins/store'
import { createMcpStore } from './mcp-store'
import { createClaudeAccounts } from './claude-accounts'
import { noteSecretOrder, rememberSecrets, rememberedSecrets, secretsRevision } from './remembered-secrets'
import { createTextDeltaView, headOfRedacted, tailOfRedacted, type TextDeltaView } from './text-delta-redaction'

export { TOKEN_TOO_SHORT, createSecretsRedactor, redactAll, redactProviderText, tooShortToRedact } from './redact-text'

export const LOG_TAIL_READ_BYTES = 65_536
const ELLIPSIS = '…'

type StoreRead = (what: string, values: Promise<string[]>) => Promise<string[]>

export async function logSecrets(): Promise<Array<string | null>> {
  return knownSecrets(unredactedOnError)
}

export async function outboundSecrets(): Promise<Array<string | null>> {
  return knownSecrets((_what, values) => values)
}

async function knownSecrets(storeRead: StoreRead): Promise<Array<string | null>> {
  const dir = configDir()
  const secrets = await readSecrets()
  const [connectors, personal, plugins, mcp, claudeAccounts] = await Promise.all([
    storeRead('connector', connectorSecretValues(dir)), storeRead('personal connector', personalSecretValues(dir)), storeRead('plugin setting', pluginSecretSettings()),
    storeRead('MCP server', createMcpStore(dir).secretValues()), storeRead('Claude account', createClaudeAccounts(dir).secretValues()),
  ])
  const own = [secrets.zaiAuthToken, secrets.apiToken, secrets.notifyWebhookKey, secrets.resendApiKey]
  rememberSecrets(dir, [...own, ...connectors, ...personal, ...plugins, ...mcp, ...claudeAccounts])
  const ordered = [...own, ...rememberedSecrets(dir).filter(value => !own.includes(value)).sort((a, b) => b.length - a.length)]
  noteSecretOrder(dir, ordered)
  return ordered
}

async function pluginSecretSettings(): Promise<string[]> {
  const declared = (await listInstalled()).flatMap(plugin => (plugin.settingsFields ?? []).filter(field => field.type === 'secret').map(field => [plugin.id, field.key] as const))
  const values = await Promise.all([[CLICKUP_PLUGIN, 'token'] as const, ...declared].map(([id, key]) => getSetting(id, key)))
  return values.filter((value): value is string => value !== null)
}

const CLICKUP_PLUGIN = 'clickup-board'
const CREDENTIAL_FILES = ['connector-tokens.json', 'connector-people.json', 'mcp-servers.json', 'claude-accounts.json', SECRETS_FILE, settingsFile(CLICKUP_PLUGIN)]
const seenCredentialFiles = new Map<string, { signature: string; refreshed: Promise<unknown> }>()

export async function refreshSecretsIfChanged(dir = configDir()): Promise<void> {
  const stats = await Promise.all(CREDENTIAL_FILES.map(file => stat(join(dir, file)).then(found => `${found.mtimeMs}:${found.size}`, () => '-')))
  const signature = stats.join('|')
  const seen = seenCredentialFiles.get(resolve(dir))
  if (seen?.signature === signature) {
    await seen.refreshed
    return
  }
  const refreshed = logSecrets()
  seenCredentialFiles.set(resolve(dir), { signature, refreshed })
  await refreshed
}

export async function logSecretsRevision(): Promise<number> {
  await logSecrets()
  return secretsRevision(configDir())
}

function unredactedOnError(what: string, values: Promise<string[]>): Promise<string[]> {
  return values.catch((error: unknown) => {
    console.error(`${what} secrets are not redacted from logs: ${error instanceof Error ? error.message : String(error)}`)
    return []
  })
}

export const shortSecretWarning = (value: string): string | null =>
  value.length < MIN_REDACTED_SECRET_LENGTH ? `Values shorter than ${MIN_REDACTED_SECRET_LENGTH} characters aren’t hidden from logs or bots.` : null

const NEVER_SEEN_REVISION = -1

export type StreamRedactor = (chunk: string, end?: boolean) => Promise<string>

const deltaCodes = (secrets: ReadonlyArray<string | null>): string[] => secrets.filter((secret): secret is string => secret !== null && secret.length >= MIN_REDACTED_SECRET_LENGTH)

function renderView(view: TextDeltaView, raw: string, from: number): string {
  const pieces = raw.split('\n')
  const open = pieces.pop() ?? ''
  const lines: string[] = []
  let lineEnd = 0
  for (const piece of open === '' ? pieces : [...pieces, open]) {
    const out = view.line(piece)
    lineEnd += Buffer.byteLength(piece) + 1
    if (lineEnd > from) lines.push(...out)
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}${open === '' ? '\n' : ''}`
}

const endsOpen = (text: string, before: boolean): boolean => text === '' ? before : !text.endsWith('\n')
const appendLines = (text: string, lines: string[], open: boolean): string => lines.length === 0 ? text : `${text}${open ? '\n' : ''}${lines.join('\n')}\n`

export function redactLogText(raw: string, secrets: ReadonlyArray<string | null>, { from = 0, ended }: { from?: number; ended: boolean }): string {
  const codes = deltaCodes(secrets)
  const view = createTextDeltaView(() => codes)
  const text = renderView(view, raw, from)
  const redactor = createSecretsRedactor(secrets)
  const redacted = redactor.redact(appendLines(text, ended ? view.end() : [], endsOpen(text, false)))
  return ended ? redacted + redactor.flush() : redacted
}

export function streamRedactor(initial: ReadonlyArray<string | null>): StreamRedactor {
  const dir = configDir()
  let revision = NEVER_SEEN_REVISION
  let secrets = initial
  let redactor = createSecretsRedactor(initial)
  const view = createTextDeltaView(() => deltaCodes(secrets))
  let openLine = false
  let queue: Promise<unknown> = Promise.resolve()
  const redact = async (chunk: string): Promise<string> => {
    if (secretsRevision(dir) === revision) return redactor.redact(chunk)
    secrets = await logSecrets()
    revision = secretsRevision(dir)
    const held = redactor.flush()
    redactor = createSecretsRedactor(secrets)
    return redactor.redact(held + chunk)
  }
  let ended = false
  const step = async (chunk: string, asked: boolean): Promise<string> => {
    const end = asked && !ended
    ended ||= end
    const redacted = await redact(chunk)
    const lines = renderView(view, end ? redacted + redactor.flush() : redacted, 0)
    const text = appendLines(lines, end ? view.end() : [], endsOpen(lines, openLine))
    openLine = endsOpen(text, openLine)
    return text
  }
  return (chunk, end = false) => {
    const next = queue.then(() => step(chunk, end))
    queue = next.catch(() => undefined)
    return next
  }
}

export async function replayLogBefore(redact: StreamRedactor, path: string, offset: number): Promise<void> {
  if (offset > 0) await redact(await Bun.file(path).slice(0, offset).text().catch(() => ''))
}

export const holdsSecret = (text: string, secrets: ReadonlyArray<string | null>): boolean => redactAll(text, secrets) !== text

export const redactedHead = (text: string, max: number, secrets: ReadonlyArray<string | null>): string => headOfRedacted(redactAll(text, secrets), max)
export const redactedTail = (text: string, max: number, secrets: ReadonlyArray<string | null>): string => tailOfRedacted(redactAll(text, secrets), max)
export const headCut = (text: string, max: number, secrets: ReadonlyArray<string | null>): string => text.length <= max ? text : redactedHead(text, max, secrets)
export const tailCut = (text: string, max: number, secrets: ReadonlyArray<string | null>): string => text.length <= max ? text : redactedTail(text, max, secrets)

// Job logs are written raw by the child process, so every serving path redacts on read.
// Job logs are written raw by the child process, so every serving path redacts on read.
export async function readRedactedLog(path: string, { ended }: { ended: boolean }): Promise<string> {
  return redactLogText(await readLogFile(path), await logSecrets(), { ended })
}

function tailStart(log: Buffer, bytes: number): number {
  if (log.length <= bytes) return 0
  const newline = log.indexOf(0x0a, log.length - bytes - 1)
  return newline === -1 ? log.length : newline + 1
}

export async function redactedTailReader(bytes = LOG_TAIL_READ_BYTES): Promise<(path: string, ended: boolean) => Promise<string>> {
  let secrets: ReadonlyArray<string | null> = []
  let revision = NEVER_SEEN_REVISION
  return async (path, ended) => {
    const log = await readLogFile(path)
    await refreshSecretsIfChanged()
    const current = secretsRevision(configDir())
    if (current !== revision) {
      secrets = await logSecrets()
      revision = current
    }
    return redactLogText(log, secrets, { from: tailStart(Buffer.from(log), bytes), ended })
  }
}

function clippedSecretPrefix(line: string, secret: string): number {
  for (let length = Math.min(secret.length - 1, line.length); length >= MIN_REDACTED_SECRET_LENGTH; length -= 1) {
    if (line.endsWith(secret.slice(0, length))) return length
  }
  return 0
}

export function redactLine(line: string, secrets: ReadonlyArray<string | null>): string {
  const full = redactAll(line, secrets)
  if (!full.endsWith(ELLIPSIS)) return full
  const body = full.slice(0, -ELLIPSIS.length)
  for (const secret of secrets) {
    if (secret === null || secret.length < MIN_REDACTED_SECRET_LENGTH) continue
    const clipped = clippedSecretPrefix(body, secret)
    if (clipped > 0) return `${body.slice(0, body.length - clipped)}${REDACTED}${ELLIPSIS}`
  }
  return full
}

export async function activityRedactor(): Promise<(line: string | null) => string | null> {
  const secrets = await logSecrets()
  return (line) => (line === null ? null : redactLine(line, secrets))
}

export async function parsedLogRedactor(): Promise<<T>(value: T) => T> {
  return deepRedactor(await logSecrets())
}

export const sameSecrets = (kept: ReadonlyArray<string | null>, current: ReadonlyArray<string | null>): boolean => kept === current || (kept.length === current.length && kept.every((value, index) => value === current[index]))

let cleanedMessages: { secrets: ReadonlyArray<string | null>; clean: WeakMap<object, object> } = { secrets: [], clean: new WeakMap() }

export async function messageRedactor(): Promise<<T extends object>(message: T) => T> {
  const secrets = await logSecrets()
  if (!sameSecrets(cleanedMessages.secrets, secrets)) cleanedMessages = { secrets, clean: new WeakMap() }
  const { clean } = cleanedMessages
  const redactDeep = deepRedactor(secrets)
  return <T extends object>(message: T): T => {
    const kept = clean.get(message) as T | undefined
    if (kept !== undefined) return kept
    const cleaned = redactDeep(message)
    clean.set(message, cleaned)
    return cleaned
  }
}

export function deepRedactor(secrets: ReadonlyArray<string | null>): <T>(value: T) => T {
  const redactDeep = <T>(value: T): T => {
    if (typeof value === 'string') return redactLine(value, secrets) as T
    if (Array.isArray(value)) return value.map(redactDeep) as T
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => redactAll(key, secrets) === key).map(([key, item]) => [key, redactDeep(item)])) as T
    return value
  }
  return redactDeep
}
