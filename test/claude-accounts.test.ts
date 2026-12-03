import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { ACCOUNT_CODE_RULE, ACCOUNT_NAME_RULE, accountEngine, accountTokenEnv, baseEngine, createClaudeAccounts, ClaudeAccountError, ClaudeAccountInUseError, engineAccount } from '../server/claude-accounts'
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

describe('the active account', () => {
  const codeNumber = (n: number) => `sk-ant-oat01-rotation-${String(n).padStart(4, '0')}-abcdefghij`

  test('starts on the main login and switches to a named account and back', async () => {
    const accounts = createClaudeAccounts(dir)
    expect(await accounts.active()).toBeNull()
    await accounts.add('palm', CODE)
    await accounts.use('palm')
    expect(await accounts.active()).toBe('palm')
    expect(await accounts.snapshot()).toMatchObject({ active: 'palm', accounts: [{ name: 'palm' }] })
    await accounts.use(null)
    expect(await accounts.active()).toBeNull()
  })

  test('refuses an account that does not exist', async () => {
    await expect(createClaudeAccounts(dir).use('nope')).rejects.toBeInstanceOf(ClaudeAccountError)
  })

  test('a built-in object name is not an account', async () => {
    const accounts = createClaudeAccounts(dir)
    for (const name of ['constructor', 'tostring', 'hasownproperty']) await expect(accounts.use(name)).rejects.toBeInstanceOf(ClaudeAccountError)
    await expect(accounts.use('constructor')).rejects.toThrow('There’s no Claude account called constructor.')
    expect(await accounts.remove('constructor')).toBe(false)
    expect(await accounts.token('constructor')).toBeNull()
    expect(await accounts.active()).toBeNull()
  })

  test('refuses to remove the active account', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', CODE)
    await accounts.use('palm')
    await expect(accounts.remove('palm')).rejects.toBeInstanceOf(ClaudeAccountInUseError)
    expect(await accounts.token('palm')).toBe(CODE)
  })

  test('reads a file from before the switch as the main login', async () => {
    await writeFile(join(dir, 'claude-accounts.json'), JSON.stringify({ accounts: { palm: { token: CODE, addedAt: 'x' } } }))
    const accounts = createClaudeAccounts(dir)
    expect(await accounts.active()).toBeNull()
    expect((await accounts.list()).map(account => account.name)).toEqual(['palm'])
  })

  test('adding or removing other accounts keeps the active one', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', CODE)
    await accounts.use('palm')
    await accounts.add('mac', OTHER_CODE)
    await accounts.remove('mac')
    expect(await accounts.active()).toBe('palm')
  })

  test('re-adding the active account replaces its code and keeps it active', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', CODE)
    await accounts.use('palm')
    await accounts.add('palm', OTHER_CODE)
    expect(await accounts.active()).toBe('palm')
    expect(await accounts.token('palm')).toBe(OTHER_CODE)
  })

  test('main is reserved for the stored login', async () => {
    await expect(createClaudeAccounts(dir).add('main', CODE)).rejects.toThrow(ACCOUNT_NAME_RULE)
  })

  test('using main means the stored login, even next to an old account called main', async () => {
    await writeFile(join(dir, 'claude-accounts.json'), JSON.stringify({ accounts: { main: { token: CODE, addedAt: '2026-12-01T00:00:00.000Z' } }, active: null }))
    const accounts = createClaudeAccounts(dir)
    await accounts.use('main')
    expect(await accounts.active()).toBeNull()
    expect(await accounts.token('main')).toBe(CODE)
  })

  test('a switch racing a removal never leaves the active name on a removed account', async () => {
    await createClaudeAccounts(dir).add('palm', CODE)
    const results = await Promise.allSettled([createClaudeAccounts(dir).use('palm'), createClaudeAccounts(dir).remove('palm')])
    const accounts = createClaudeAccounts(dir)
    const active = await accounts.active()
    expect(active === null || await accounts.token(active) !== null).toBe(true)
    expect(results.some(result => result.status === 'fulfilled')).toBe(true)
  })

  test('adding one account while switching to another keeps both', async () => {
    await createClaudeAccounts(dir).add('palm', CODE)
    await Promise.all([createClaudeAccounts(dir).add('mac', OTHER_CODE), createClaudeAccounts(dir).use('palm')])
    const accounts = createClaudeAccounts(dir)
    expect(await accounts.active()).toBe('palm')
    expect(await accounts.token('mac')).toBe(OTHER_CODE)
  })

  test('replaced and removed codes stay known so old logs stay hidden', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', CODE)
    await accounts.add('palm', OTHER_CODE)
    expect(await accounts.secretValues()).toEqual(expect.arrayContaining([CODE, OTHER_CODE]))
    await accounts.remove('palm')
    expect(await accounts.secretValues()).toEqual(expect.arrayContaining([CODE, OTHER_CODE]))
  })

  test('every retired code is kept, and a code that comes back is only listed as live', async () => {
    const accounts = createClaudeAccounts(dir)
    for (let n = 0; n <= 51; n += 1) await accounts.add('palm', codeNumber(n))
    const stored = JSON.parse(await Bun.file(join(dir, 'claude-accounts.json')).text()) as { retired: string[] }
    expect(stored.retired).toHaveLength(51)
    expect(stored.retired).toContain(codeNumber(0))
    await accounts.add('palm', codeNumber(0))
    const again = JSON.parse(await Bun.file(join(dir, 'claude-accounts.json')).text()) as { retired: string[]; accounts: Record<string, { token: string }> }
    expect(again.retired).not.toContain(codeNumber(0))
    expect(again.retired).toContain(codeNumber(51))
    expect(again.accounts.palm?.token).toBe(codeNumber(0))
  })
})

describe('old codes in job logs after a restart', () => {
  const codeNumber = (n: number) => `sk-ant-oat01-restart-${String(n).padStart(4, '0')}-abcdefghij`

  async function servedInFreshProcess(logFile: string): Promise<string> {
    const redaction = join(import.meta.dir, '..', 'server', 'log-redaction.ts')
    const script = `const r = await import(${JSON.stringify(redaction)}); const tail = await r.redactedTailReader(); console.log(await r.readRedactedLog(${JSON.stringify(logFile)}, { ended: true })); console.log(await tail(${JSON.stringify(logFile)}, true))`
    const proc = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, SKD_CONFIG_DIR: dir, HOME: dir }, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = [await new Response(proc.stdout).text(), await new Response(proc.stderr).text(), await proc.exited]
    if (code !== 0) throw new Error(err)
    return out
  }

  test('a code rotated away 51 times is still hidden in a new server process', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', codeNumber(0))
    const logFile = join(dir, 'job.log')
    await writeFile(logFile, `job printed ${codeNumber(0)}\n`)
    for (let n = 1; n <= 51; n += 1) await accounts.add('palm', codeNumber(n))
    const served = await servedInFreshProcess(logFile)
    expect(served).not.toContain(codeNumber(0))
    expect(served.split('[REDACTED]')).toHaveLength(3)
  })

  test('a removed account’s code is still hidden in a new server process', async () => {
    const accounts = createClaudeAccounts(dir)
    await accounts.add('palm', CODE)
    const logFile = join(dir, 'job.log')
    await writeFile(logFile, `job printed ${CODE}\n`)
    await accounts.remove('palm')
    const served = await servedInFreshProcess(logFile)
    expect(served).not.toContain(CODE)
    expect(served).toContain('[REDACTED]')
  })
})
