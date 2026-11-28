import { afterEach, describe, expect, test } from 'bun:test'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { clearConnector, updateConnector, writeConnector } from '../server/connectors/token-store'
import { logSecrets, redactAll, redactLine, shortSecretWarning } from '../server/log-redaction'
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

  test('a short env value leaves a log line valid JSON, and an 8-character secret is redacted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await createMcpStore(dir).add({ name: 'Debug', line: 'debug-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'env', name: 'DEBUG', value: 'true' }] })
    expect(JSON.parse(redactAll('{"type":"result","is_error":true}', await logSecrets()))).toEqual({ type: 'result', is_error: true })
    await createMcpStore(dir).add({ name: 'Pins', line: 'pins-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'env', name: 'PIN', value: '48213579' }, { kind: 'env', name: 'WIDE', value: 'xx48213579yy' }] })
    expect(redactAll('pin 48213579 key xx48213579yy', await logSecrets())).toBe('pin [REDACTED] key [REDACTED]')
    await rm(dir, { recursive: true, force: true })
  })

  test('a value shorter than 8 characters gets a warning', () => {
    expect(shortSecretWarning('4f2a9')).toBe('Values shorter than 8 characters aren’t hidden in logs.')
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
