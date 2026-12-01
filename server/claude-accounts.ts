import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { rememberSecrets } from './remembered-secrets'
import { configDir } from './secrets'
import { atomicJson } from './workflows'

export const ACCOUNT_NAME_RULE = 'Account names are 1–32 lowercase letters, digits or dashes, starting with a letter or digit.'
export const ACCOUNT_CODE_RULE = 'Paste the login code that claude setup-token prints. It starts with sk-ant-oat.'

const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/
const ACCOUNT_CODE = /^sk-ant-oat[0-9A-Za-z_-]{10,1000}$/
const ACCOUNT_ENGINE = /^claude:([a-z0-9][a-z0-9-]{0,31})$/
const CLAUDE_CREDENTIALS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']

export class ClaudeAccountError extends Error {}

export type ClaudeAccount = { name: string; addedAt: string }

const fileSchema = z.object({ accounts: z.record(z.string(), z.object({ token: z.string(), addedAt: z.string() })) })
type AccountsFile = z.infer<typeof fileSchema>

export const accountEngine = (name: string): string => `claude:${name}`
export const engineAccount = (engine: string): string | null => ACCOUNT_ENGINE.exec(engine)?.[1] ?? null
export const baseEngine = (engine: string): string => engineAccount(engine) === null ? engine : 'claude'

export function accountTokenEnv(env: Record<string, string>, token: string): Record<string, string> {
  const kept = Object.fromEntries(Object.entries(env).filter(([key]) => !CLAUDE_CREDENTIALS.includes(key)))
  return { ...kept, CLAUDE_CODE_OAUTH_TOKEN: token }
}

export function createClaudeAccounts(dir = configDir()) {
  const file = join(dir, 'claude-accounts.json')
  let writes: Promise<unknown> = Promise.resolve()

  async function read(): Promise<AccountsFile> {
    let raw: string
    try { raw = await readFile(file, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { accounts: {} }
      throw error
    }
    return fileSchema.parse(JSON.parse(raw))
  }

  const codesOf = (current: AccountsFile): string[] => Object.values(current.accounts).map(account => account.token)

  function change<T>(edit: (current: AccountsFile) => { next: AccountsFile; result: T }): Promise<T> {
    const run = writes.then(async () => {
      const current = await read()
      rememberSecrets(dir, codesOf(current))
      const { next, result } = edit(current)
      await mkdir(dir, { recursive: true })
      await atomicJson(file, next)
      rememberSecrets(dir, codesOf(next))
      return result
    })
    writes = run.catch(() => undefined)
    return run
  }

  return {
    list: async (): Promise<ClaudeAccount[]> =>
      Object.entries((await read()).accounts).map(([name, { addedAt }]) => ({ name, addedAt })).sort((a, b) => a.name.localeCompare(b.name)),
    token: async (name: string): Promise<string | null> => (await read()).accounts[name]?.token ?? null,
    secretValues: async (): Promise<string[]> => codesOf(await read()),

    add(name: string, code: string): Promise<ClaudeAccount> {
      const token = code.trim()
      if (!ACCOUNT_NAME.test(name)) return Promise.reject(new ClaudeAccountError(ACCOUNT_NAME_RULE))
      if (!ACCOUNT_CODE.test(token)) return Promise.reject(new ClaudeAccountError(ACCOUNT_CODE_RULE))
      const account = { name, addedAt: new Date().toISOString() }
      return change(current => ({ next: { accounts: { ...current.accounts, [name]: { token, addedAt: account.addedAt } } }, result: account }))
    },

    remove(name: string): Promise<boolean> {
      return change(current => {
        const { [name]: removed, ...rest } = current.accounts
        return { next: { accounts: rest }, result: removed !== undefined }
      })
    },
  }
}
