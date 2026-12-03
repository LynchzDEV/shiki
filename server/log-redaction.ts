import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readLogFile, readLogTail } from './jobs'
import { MIN_REDACTED_SECRET_LENGTH, REDACTED, createSecretsRedactor, redactAll, type LogRedactor } from './redact-text'
import { SECRETS_FILE, configDir, readSecrets } from './secrets'
import { secretValues as connectorSecretValues } from './connectors/token-store'
import { personalSecretValues } from './connectors/people-store'
import { getSetting, settingsFile } from './plugins/settings'
import { listInstalled } from './plugins/store'
import { createMcpStore } from './mcp-store'
import { createClaudeAccounts } from './claude-accounts'
import { noteSecretOrder, rememberSecrets, rememberedSecrets, secretsRevision } from './remembered-secrets'

export { TOKEN_TOO_SHORT, createSecretsRedactor, redactAll, redactProviderText, tooShortToRedact } from './redact-text'

export const LOG_TAIL_READ_BYTES = 65_536
const ELLIPSIS = '…'

export async function logSecrets(): Promise<Array<string | null>> {
  const dir = configDir()
  const secrets = await readSecrets()
  const [connectors, personal, plugins, mcp, claudeAccounts] = await Promise.all([
    unredactedOnError('connector', connectorSecretValues(dir)), unredactedOnError('personal connector', personalSecretValues(dir)), unredactedOnError('plugin setting', pluginSecretSettings()),
    unredactedOnError('MCP server', createMcpStore(dir).secretValues()), unredactedOnError('Claude account', createClaudeAccounts(dir).secretValues()),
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

// Job logs are written raw by the child process, so every serving path redacts on read.
export async function readRedactedLog(path: string): Promise<string> {
  return redactAll(await readLogFile(path), await logSecrets())
}

const NEVER_SEEN_REVISION = -1

export async function redactedTailReader(bytes = LOG_TAIL_READ_BYTES): Promise<(path: string) => Promise<string>> {
  let secrets: ReadonlyArray<string | null> = []
  let revision = NEVER_SEEN_REVISION
  return async (path) => {
    const { content } = await readLogTail(path, bytes)
    await refreshSecretsIfChanged()
    const current = secretsRevision(configDir())
    if (current !== revision) {
      secrets = await logSecrets()
      revision = current
    }
    return redactAll(content, secrets)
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

export function liveRedactor(secrets: ReadonlyArray<string | null>, dir = configDir()): LogRedactor {
  let revision = NEVER_SEEN_REVISION
  let inner = createSecretsRedactor(secrets)
  const heldBeforeRefresh = (): string => {
    if (secretsRevision(dir) === revision) return ''
    revision = secretsRevision(dir)
    const held = inner.flush()
    const added = rememberedSecrets(dir).filter(value => !secrets.includes(value)).sort((a, b) => b.length - a.length)
    inner = createSecretsRedactor([...secrets, ...added])
    return held
  }
  return {
    redact(chunk) {
      const held = heldBeforeRefresh()
      return inner.redact(held + chunk)
    },
    flush() {
      const held = heldBeforeRefresh()
      return inner.redact(held) + inner.flush()
    },
  }
}
