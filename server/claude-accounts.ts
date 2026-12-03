import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { rememberSecrets } from './remembered-secrets'
import { configDir } from './secrets'
import { atomicJson } from './workflows'

export const ACCOUNT_NAME_RULE = 'Account names are 1–32 lowercase letters, digits or dashes, starting with a letter or digit, and not main.'
export const ACCOUNT_CODE_RULE = 'Paste the login code that claude setup-token prints. It starts with sk-ant-oat.'
export const ACTIVE_ACCOUNT_IN_USE = 'This account is active. Switch to another account or main first.'

const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/
const RESERVED_NAME = 'main'
const ACCOUNT_CODE = /^sk-ant-oat[0-9A-Za-z_-]{10,1000}$/
const CLAUDE_CREDENTIALS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']
export const CONFLICTING_CLAUDE_CREDENTIALS = CLAUDE_CREDENTIALS.filter(name => name !== 'CLAUDE_CODE_OAUTH_TOKEN')

export class ClaudeAccountError extends Error {}
export class ClaudeAccountInUseError extends Error {
  constructor() { super(ACTIVE_ACCOUNT_IN_USE) }
}
export class ActiveAccountMissingError extends Error {
  constructor(name: string) { super(`Active Claude account ${name} was removed. Switch accounts in Studio → Manage AIs or run shiki claude-accounts use.`) }
}

export type ClaudeAccount = { name: string; addedAt: string }
export type ClaudeAccountsSnapshot = { accounts: ClaudeAccount[]; active: string | null }

const fileSchema = z.object({
  accounts: z.record(z.string(), z.object({ token: z.string(), addedAt: z.string() })),
  active: z.string().nullable().default(null),
  retired: z.array(z.string()).default([]),
})
type AccountsFile = z.infer<typeof fileSchema>

export { accountEngine, baseEngine, engineAccount } from './claude-account-name'

export function accountTokenEnv(env: Record<string, string>, token: string): Record<string, string> {
  const kept = Object.fromEntries(Object.entries(env).filter(([key]) => !CLAUDE_CREDENTIALS.includes(key)))
  return { ...kept, CLAUDE_CODE_OAUTH_TOKEN: token }
}

const EMPTY: AccountsFile = { accounts: {}, active: null, retired: [] }
const writeQueues = new Map<string, Promise<unknown>>()

const listed = (current: AccountsFile): ClaudeAccount[] =>
  Object.entries(current.accounts).map(([name, { addedAt }]) => ({ name, addedAt })).sort((a, b) => a.name.localeCompare(b.name))

const stored = (current: AccountsFile, name: string): AccountsFile['accounts'][string] | undefined =>
  Object.hasOwn(current.accounts, name) ? current.accounts[name] : undefined

const liveCodes = (current: AccountsFile): string[] => Object.values(current.accounts).map(account => account.token)

function retire(current: AccountsFile, accounts: AccountsFile['accounts'], old: string | undefined): string[] {
  const live = liveCodes({ ...current, accounts })
  const kept = current.retired.filter(code => !live.includes(code) && code !== old)
  return old === undefined || live.includes(old) ? kept : [old, ...kept]
}

export function createClaudeAccounts(dir = configDir()) {
  const file = join(dir, 'claude-accounts.json')

  async function read(): Promise<AccountsFile> {
    let raw: string
    try { raw = await readFile(file, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY
      throw error
    }
    return fileSchema.parse(JSON.parse(raw))
  }

  const codesOf = (current: AccountsFile): string[] => [...liveCodes(current), ...current.retired]

  function change<T>(edit: (current: AccountsFile) => { next: AccountsFile; result: T }): Promise<T> {
    const run = (writeQueues.get(file) ?? Promise.resolve()).then(async () => {
      const current = await read()
      rememberSecrets(dir, codesOf(current))
      const { next, result } = edit(current)
      rememberSecrets(dir, codesOf(next))
      await mkdir(dir, { recursive: true })
      await atomicJson(file, next)
      return result
    })
    writeQueues.set(file, run.catch(() => undefined))
    return run
  }

  return {
    list: async (): Promise<ClaudeAccount[]> => listed(await read()),
    snapshot: async (): Promise<ClaudeAccountsSnapshot> => {
      const current = await read()
      return { accounts: listed(current), active: current.active }
    },
    active: async (): Promise<string | null> => (await read()).active,
    token: async (name: string): Promise<string | null> => stored(await read(), name)?.token ?? null,
    secretValues: async (): Promise<string[]> => codesOf(await read()),

    add(name: string, code: string): Promise<ClaudeAccount> {
      const token = code.trim()
      if (!ACCOUNT_NAME.test(name) || name === RESERVED_NAME) return Promise.reject(new ClaudeAccountError(ACCOUNT_NAME_RULE))
      if (!ACCOUNT_CODE.test(token)) return Promise.reject(new ClaudeAccountError(ACCOUNT_CODE_RULE))
      const account = { name, addedAt: new Date().toISOString() }
      return change(current => {
        const accounts = { ...current.accounts, [name]: { token, addedAt: account.addedAt } }
        return { next: { ...current, accounts, retired: retire(current, accounts, stored(current, name)?.token) }, result: account }
      })
    },

    remove(name: string): Promise<boolean> {
      return change(current => {
        if (current.active === name) throw new ClaudeAccountInUseError()
        const removed = stored(current, name)
        if (removed === undefined) return { next: current, result: false }
        const { [name]: _removed, ...accounts } = current.accounts
        return { next: { ...current, accounts, retired: retire(current, accounts, removed.token) }, result: true }
      })
    },

    use(requested: string | null): Promise<void> {
      const name = requested === RESERVED_NAME ? null : requested
      return change(current => {
        if (name !== null && stored(current, name) === undefined) throw new ClaudeAccountError(`There’s no Claude account called ${name}.`)
        return { next: { ...current, active: name }, result: undefined }
      })
    },
  }
}

export async function activeAccountToken(dir = configDir()): Promise<string | null> {
  const accounts = createClaudeAccounts(dir)
  const active = await accounts.active()
  if (active === null) return null
  const token = await accounts.token(active)
  if (token === null) throw new ActiveAccountMissingError(active)
  return token
}
