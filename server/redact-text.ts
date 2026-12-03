import { rememberedSecrets } from './remembered-secrets'
import { configDir } from './secrets'
import { TURN_TOKEN_PATTERN } from './turn-tokens'

export const MIN_REDACTED_SECRET_LENGTH = 8
export const REDACTED = '[REDACTED]'
export const TOKEN_TOO_SHORT = 'That token is too short to be real.'
export const tooShortToRedact = (value: string): boolean => value.length < MIN_REDACTED_SECRET_LENGTH

export type LogRedactor = {
  redact(chunk: string): string
  flush(): string
}

export function suffixPrefixOverlap(text: string, secret: string, maxLen: number): number {
  const upper = Math.min(maxLen, text.length)
  for (let len = upper; len > 0; len--) {
    if (text.endsWith(secret.slice(0, len))) return len
  }
  return 0
}

// Holds back only the tail that could still start a secret continuing into the next chunk.
export function createLogRedactor(secret: string | null): LogRedactor {
  if (secret === null || secret.length < MIN_REDACTED_SECRET_LENGTH) {
    return { redact: (chunk) => chunk, flush: () => '' }
  }
  const holdBack = secret.length - 1
  let carry = ''

  return {
    redact(chunk: string): string {
      const combined = carry + chunk
      const replaced = combined.split(secret).join(REDACTED)
      const overlap = suffixPrefixOverlap(combined, secret, holdBack)
      if (overlap === 0) {
        carry = ''
        return replaced
      }
      carry = combined.slice(combined.length - overlap)
      return replaced.slice(0, replaced.length - overlap)
    },
    flush(): string {
      const remaining = carry
      carry = ''
      return remaining
    },
  }
}

const withoutTurnTokens = (text: string): string => text.replace(TURN_TOKEN_PATTERN, REDACTED)

function createDigitRedactor(secret: string): LogRedactor {
  let carry = ''
  let inString = false
  let escaped = false
  const emit = (text: string): string => {
    for (const char of text) {
      if (char === '\n') inString = escaped = false
      else if (escaped) escaped = false
      else if (inString && char === '\\') escaped = true
      else if (char === '"') inString = !inString
    }
    return text
  }
  const masked = (run: string): string => !run.includes(secret) ? run : inString ? run.split(secret).join(REDACTED) : '0'
  const redactRuns = (text: string): string => text.replace(/\d+|\D+/g, part => emit(/\d/.test(part[0]!) ? masked(part) : part))
  return {
    redact(chunk) {
      const text = carry + chunk
      carry = /\d*$/.exec(text)![0]
      return redactRuns(text.slice(0, text.length - carry.length))
    },
    flush() {
      const rest = carry
      carry = ''
      return redactRuns(rest)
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

const knownSecrets = (extra: readonly string[]): string[] => [...rememberedSecrets(configDir()), ...extra].filter(value => value.length > 0).sort((a, b) => b.length - a.length)

export function redactProviderText(text: string, extra: readonly string[] = []): string {
  return redactAll(text, knownSecrets(extra))
}

export function redactShownText(text: string): string {
  return withoutTurnTokens(knownSecrets([]).filter(secret => secret.length >= MIN_REDACTED_SECRET_LENGTH).reduce((shown, secret) => shown.split(secret).join(REDACTED), text))
}
