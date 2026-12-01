import { afterEach, describe, expect, test } from 'bun:test'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { clearConnector, updateConnector, writeConnector } from '../server/connectors/token-store'
import { createSecretsRedactor, logSecrets, redactAll, redactLine, shortSecretWarning } from '../server/log-redaction'
import { createMcpStore } from '../server/mcp-store'

const TOKEN = 'mct_0123456789abcdef0123456789abcdef'

describe('redactLine', () => {
  test('redacts every named secret in a line', () => {
    expect(redactAll(`a=${TOKEN} b=zai-secret-value`, [TOKEN, 'zai-secret-value', null])).toBe('a=[REDACTED] b=[REDACTED]')
  })
  test('redacts a secret cut off by a clipped preview', () => {
    expect(redactLine(`token=${TOKEN.slice(0, 20)}…`, [TOKEN])).toBe('token=[REDACTED]…')
  })
  test('leaves short look-alikes and unclipped lines alone', () => {
    expect(redactLine('token=mct_01…', [TOKEN])).toBe('token=mct_01…')
    expect(redactLine(`token=${TOKEN.slice(0, 20)}`, [TOKEN])).toBe(`token=${TOKEN.slice(0, 20)}`)
  })
})

describe('logSecrets', () => {
  afterEach(() => { delete process.env.SKD_CONFIG_DIR })

  test('includes the webhook key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await Bun.write(join(dir, 'secrets.json'), JSON.stringify({ notifyWebhookKey: 'whk-secret-key' }))
    expect(await logSecrets()).toContain('whk-secret-key')
    await rm(dir, { recursive: true, force: true })
  })

  test('includes the Resend key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await Bun.write(join(dir, 'secrets.json'), JSON.stringify({ resendApiKey: 're_secret_key_1' }))
    expect(await logSecrets()).toContain('re_secret_key_1')
    await rm(dir, { recursive: true, force: true })
  })

  test('settings are never redacted, and secrets are', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    const settings = [{ kind: 'env' as const, name: 'DEBUG', value: 'true' }, { kind: 'env' as const, name: 'LEVEL', value: '1' }, { kind: 'env' as const, name: 'NODE_ENV', value: 'production' }]
    await createMcpStore(dir).add({ name: 'Army', line: 'army-mcp', tools: [], by: 'u-1', secrets: [...settings, { kind: 'header', name: 'Authorization', value: 'Bearer hdr-secret-1' }] })
    const secrets = await logSecrets()
    expect(redactAll('{"ok":true,"n":1,"env":"production"}', secrets)).toBe('{"ok":true,"n":1,"env":"production"}')
    expect(redactAll('auth Bearer hdr-secret-1', secrets)).toBe('auth [REDACTED]')
    await rm(dir, { recursive: true, force: true })
  })

  test('an all-digit secret is redacted without breaking JSON, however the stream is cut', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await createMcpStore(dir).add({ name: 'Pins', line: 'pins-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'env', name: 'PIN', value: '48213579', treatAs: 'secret' }, { kind: 'env', name: 'WIDE_TOKEN', value: 'xx48213579yy' }] })
    const secrets = await logSecrets()
    const line = '{"pin":48213579,"neg":-48213579,"twice":4821357948213579,"ts":1764448213579,"cost":0.48213579,"note":"pin \\"48213579\\"","wide":"xx48213579yy"}\n'
    const redacted = redactAll(line, secrets)
    expect(JSON.parse(redacted)).toEqual({ pin: 10000000, neg: -10000000, twice: 1000000000000000, ts: 1764400000000, cost: 0, note: 'pin "[REDACTED]"', wide: '[REDACTED]' })
    for (let cut = 1; cut < line.length; cut += 1) {
      const redactor = createSecretsRedactor(secrets)
      expect(redactor.redact(line.slice(0, cut)) + redactor.redact(line.slice(cut)) + redactor.flush()).toBe(redacted)
    }
    await rm(dir, { recursive: true, force: true })
  })

  test('an odd quote on one line never changes how the next line is masked', () => {
    expect(redactAll('she said "hi\n{"pin":48213579}\n', ['48213579'])).toBe('she said "hi\n{"pin":10000000}\n')
  })

  test('an all-digit secret under 8 characters is left alone', () => {
    expect(redactAll('{"pin":4821,"id":"4821"}', ['4821'])).toBe('{"pin":4821,"id":"4821"}')
  })

  test('a line with a turn token and MCP secrets redacts all of them and stays valid JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await createMcpStore(dir).add({ name: 'Army', line: 'army-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'header', name: 'Authorization', value: 'Bearer mcp-hdr-secret' }, { kind: 'env', name: 'PIN_TOKEN', value: '48213579' }] })
    const turn = `skt_123e4567-e89b-12d3-a456-426614174000_${'a'.repeat(64)}`
    const line = JSON.stringify({ type: 'tool', env: `SKD_TOKEN=${turn}`, auth: 'Bearer mcp-hdr-secret', pin: 48213579 })
    expect(JSON.parse(redactAll(line, await logSecrets()))).toEqual({ type: 'tool', env: 'SKD_TOKEN=[REDACTED]', auth: '[REDACTED]', pin: 10000000 })
    await rm(dir, { recursive: true, force: true })
  })

  test('a value shorter than 8 characters gets a warning', () => {
    expect(shortSecretWarning('4f2a9')).toBe('Values shorter than 8 characters aren’t hidden from logs or bots.')
    expect(shortSecretWarning('48213579')).toBeNull()
  })

  test('a removed, rotated or disconnected value stays redacted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    const store = createMcpStore(dir)
    const { id } = await store.add({ name: 'Sentry', line: 'sentry-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'env', name: 'TOKEN', value: 'mcp-old-value' }] })
    await store.setSecret(id, { kind: 'env', name: 'TOKEN', value: 'mcp-new-value' })
    await store.remove(id)
    await writeConnector('github', { token: 'ghp_old_token', as: 'octo', what: 'acme org · 1 repo', by: 'u-1', connectedAt: 1 }, dir)
    await clearConnector('github', dir)
    await writeConnector('drive', { clientId: 'c', clientSecret: 'drive-client-secret', refreshToken: 'drive-refresh', accessToken: 'drive-access-old', expiresAt: 1, as: 'a@b.c', drives: [], by: 'u-1', connectedAt: 1 }, dir)
    await updateConnector('drive', record => ({ ...record, accessToken: 'drive-access-new' }), dir)
    expect(await logSecrets()).toEqual(expect.arrayContaining(['mcp-old-value', 'mcp-new-value', 'ghp_old_token', 'drive-access-old', 'drive-access-new']))
    await rm(dir, { recursive: true, force: true })
  })
})
