import { MIN_REDACTED_SECRET_LENGTH, createLogRedactor, readLogFile, readLogTail } from './jobs'
import type { LogRedactor } from './jobs'
import { configDir, readSecrets } from './secrets'
import { TURN_TOKEN_PATTERN } from './turn-tokens'
import { secretValues as connectorSecretValues } from './connectors/token-store'
import { createMcpStore } from './mcp-store'
import { rememberSecrets, rememberedSecrets } from './remembered-secrets'

export const LOG_TAIL_READ_BYTES = 65_536
const ELLIPSIS = '…'
const REDACTED = '[REDACTED]'

export async function logSecrets(): Promise<Array<string | null>> {
  const dir = configDir()
  const secrets = await readSecrets()
  const [connectors, mcp] = await Promise.all([unredactedOnError('connector', connectorSecretValues(dir)), unredactedOnError('MCP server', createMcpStore(dir).secretValues())])
  const own = [secrets.zaiAuthToken, secrets.apiToken, secrets.notifyWebhookKey]
  rememberSecrets(dir, [...own, ...connectors, ...mcp])
  return [...own, ...rememberedSecrets(dir).filter(value => !own.includes(value)).sort((a, b) => b.length - a.length)]
}

function unredactedOnError(what: string, values: Promise<string[]>): Promise<string[]> {
  return values.catch((error: unknown) => {
    console.error(`${what} secrets are not redacted from logs: ${error instanceof Error ? error.message : String(error)}`)
    return []
  })
}

const withoutTurnTokens = (text: string): string => text.replace(TURN_TOKEN_PATTERN, REDACTED)

export const shortSecretWarning = (value: string): string | null =>
  value.length < MIN_REDACTED_SECRET_LENGTH ? `Values shorter than ${MIN_REDACTED_SECRET_LENGTH} characters aren’t hidden in logs.` : null

export function createSecretsRedactor(secrets: ReadonlyArray<string | null>): LogRedactor {
  const redactors = secrets.map((secret) => createLogRedactor(secret))
  return {
    // shortcut: a token split across two stream chunks is not redacted; it can't start chats or answer permissions.
    redact: (chunk) => withoutTurnTokens(redactors.reduce((text, redactor) => redactor.redact(text), chunk)),
    flush: () => withoutTurnTokens(redactors.reduce((text, redactor) => redactor.redact(text) + redactor.flush(), '')),
  }
}

export function redactAll(content: string, secrets: ReadonlyArray<string | null>): string {
  const redactor = createSecretsRedactor(secrets)
  return withoutTurnTokens(redactor.redact(content) + redactor.flush())
}

// Job logs are written raw by the child process, so every serving path redacts on read.
export async function readRedactedLog(path: string): Promise<string> {
  return redactAll(await readLogFile(path), await logSecrets())
}

export async function redactedTailReader(bytes = LOG_TAIL_READ_BYTES): Promise<(path: string) => Promise<string>> {
  const secrets = await logSecrets()
  return async (path) => redactAll((await readLogTail(path, bytes)).content, secrets)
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
