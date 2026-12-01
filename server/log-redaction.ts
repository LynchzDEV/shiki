import { MIN_REDACTED_SECRET_LENGTH, createLogRedactor, readLogFile, readLogTail, suffixPrefixOverlap } from './jobs'
import type { LogRedactor } from './jobs'
import { configDir, readSecrets } from './secrets'
import { TURN_TOKEN_PATTERN } from './turn-tokens'
import { secretValues as connectorSecretValues } from './connectors/token-store'
import { createMcpStore } from './mcp-store'
import { createClaudeAccounts } from './claude-accounts'
import { noteSecretOrder, rememberSecrets, rememberedSecrets, secretsRevision } from './remembered-secrets'

export const LOG_TAIL_READ_BYTES = 65_536
const ELLIPSIS = '…'
const REDACTED = '[REDACTED]'

export async function logSecrets(): Promise<Array<string | null>> {
  const dir = configDir()
  const secrets = await readSecrets()
  const [connectors, mcp, claudeAccounts] = await Promise.all([unredactedOnError('connector', connectorSecretValues(dir)), unredactedOnError('MCP server', createMcpStore(dir).secretValues()), unredactedOnError('Claude account', createClaudeAccounts(dir).secretValues())])
  const own = [secrets.zaiAuthToken, secrets.apiToken, secrets.notifyWebhookKey, secrets.resendApiKey]
  rememberSecrets(dir, [...own, ...connectors, ...mcp, ...claudeAccounts])
  const ordered = [...own, ...rememberedSecrets(dir).filter(value => !own.includes(value)).sort((a, b) => b.length - a.length)]
  noteSecretOrder(dir, ordered)
  return ordered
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

const withoutTurnTokens = (text: string): string => text.replace(TURN_TOKEN_PATTERN, REDACTED)

export const shortSecretWarning = (value: string): string | null =>
  value.length < MIN_REDACTED_SECRET_LENGTH ? `Values shorter than ${MIN_REDACTED_SECRET_LENGTH} characters aren’t hidden from logs or bots.` : null

function createDigitRedactor(secret: string): LogRedactor {
  let carry = ''
  let inString = false
  let escaped = false
  let last = ''
  const emit = (text: string): string => {
    for (const char of text) {
      if (char === '\n') inString = escaped = false
      else if (escaped) escaped = false
      else if (inString && char === '\\') escaped = true
      else if (char === '"') inString = !inString
    }
    last = text.at(-1) ?? last
    return text
  }
  const mask = (): string => inString ? REDACTED : (/[\d.eE+]/.test(last) ? '0' : '1') + '0'.repeat(secret.length - 1)
  return {
    redact(chunk) {
      const text = carry + chunk
      let out = ''
      let from = 0
      for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, from)) {
        out += emit(text.slice(from, at))
        out += emit(mask())
        from = at + secret.length
      }
      const tail = text.slice(from)
      const held = suffixPrefixOverlap(tail, secret, secret.length - 1)
      carry = tail.slice(tail.length - held)
      return out + emit(tail.slice(0, tail.length - held))
    },
    flush() {
      const rest = carry
      carry = ''
      return emit(rest)
    },
  }
}

const isDigits = (secret: string | null): secret is string => secret !== null && secret.length >= MIN_REDACTED_SECRET_LENGTH && /^\d+$/.test(secret)

export function createSecretsRedactor(secrets: ReadonlyArray<string | null>): LogRedactor {
  const redactors = secrets.map((secret) => isDigits(secret) ? createDigitRedactor(secret) : createLogRedactor(secret))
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
