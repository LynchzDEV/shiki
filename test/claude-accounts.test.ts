import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ACCOUNT_CODE_RULE, ACCOUNT_NAME_RULE, accountEngine, accountTokenEnv, baseEngine, createClaudeAccounts, ClaudeAccountError, engineAccount } from '../server/claude-accounts'
import { logSecrets } from '../server/log-redaction'

const CODE = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789'
const OTHER_CODE = 'sk-ant-oat01-zyxwvutsrqponmlkjihgfedcba9876543210'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skd-claude-accounts-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('account AI names', () => {
  test('a named account runs on Claude', () => {
    expect(accountEngine('palm')).toBe('claude:palm')
    expect(baseEngine('claude:palm')).toBe('claude')
    expect(engineAccount('claude:palm')).toBe('palm')
  })

  test('other AI names pass through untouched', () => {
    for (const engine of ['claude', 'codex', 'glm', 'grok', 'glm:palm', 'claude:', 'claude:Bad Name']) {
      expect(baseEngine(engine)).toBe(engine)
      expect(engineAccount(engine)).toBeNull()
    }
  })
})

describe('accountTokenEnv', () => {
  test('sets the account code and drops every other Claude credential', () => {
    const env = accountTokenEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'u', CLAUDE_CODE_OAUTH_TOKEN: 'old' }, CODE)
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: CODE })
  })
})

describe('createClaudeAccounts', () => {
  test('starts empty', async () => {
    const accounts = createClaudeAccounts(dir)
    expect(await accounts.list()).toEqual([])
    expect(await accounts.token('palm')).toBeNull()
  })

  test('adds an account and lists it without its code', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', `  ${CODE}\n`)
    const listed = await accounts.list()
    expect(listed.map(account => account.name)).toEqual(['palm'])
    expect(JSON.stringify(listed)).not.toContain(CODE)
    expect(await accounts.token('palm')).toBe(CODE)
  })

  test('keeps the file private', async () => {
    await createClaudeAccounts(dir).add('palm', CODE)
    expect((await stat(join(dir, 'claude-accounts.json'))).mode & 0o777).toBe(0o600)
  })

  test('adding the same name again replaces its code', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', CODE)
    await accounts.add('palm', OTHER_CODE)
    expect(await accounts.token('palm')).toBe(OTHER_CODE)
    expect((await accounts.list()).length).toBe(1)
  })

  test('lists accounts by name', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('nok', CODE)
    await accounts.add('mac', OTHER_CODE)
    expect((await accounts.list()).map(account => account.name)).toEqual(['mac', 'nok'])
  })

  test('refuses names that are not short lowercase words', async () => {
    const accounts = createClaudeAccounts(dir)
    for (const name of ['', 'Palm', 'palm bot', '-palm', 'p'.repeat(33), 'palm:x']) {
      await expect(accounts.add(name, CODE)).rejects.toThrow(ACCOUNT_NAME_RULE)
    }
  })

  test('refuses anything but a login code from claude setup-token', async () => {
    const accounts = createClaudeAccounts(dir)
    for (const code of ['', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'hello', 'sk-ant-oat01-has space here']) {
      await expect(accounts.add('palm', code)).rejects.toThrow(ACCOUNT_CODE_RULE)
    }
    await expect(accounts.add('palm', 'x')).rejects.toBeInstanceOf(ClaudeAccountError)
  })

  test('removes an account', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', CODE)
    expect(await accounts.remove('palm')).toBe(true)
    expect(await accounts.remove('palm')).toBe(false)
    expect(await accounts.token('palm')).toBeNull()
  })

  test('hides every code from logs, also after removal', async () => {
    const previous = process.env.SKD_CONFIG_DIR
    process.env.SKD_CONFIG_DIR = dir
    try {
      const accounts = createClaudeAccounts(dir)
      await accounts.add('palm', CODE)
      expect(await logSecrets()).toContain(CODE)
      await accounts.remove('palm')
      expect(await logSecrets()).toContain(CODE)
    } finally {
      if (previous === undefined) delete process.env.SKD_CONFIG_DIR
      else process.env.SKD_CONFIG_DIR = previous
    }
  })
})
