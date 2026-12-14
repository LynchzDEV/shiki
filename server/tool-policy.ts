import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z, ZodError } from 'zod'
import { atomicJson } from './workflows'
import { configDir, readConfig } from './secrets'
import { BOT_TOOLS, ROLES, SHIKIDAN_BOT_ID, type BotTool, type ResolvedBot, type Role } from './bots'
import { chatHome, realHome, sharedRoot, underHome } from './chat-home'
import type { ConnectorRow } from './connectors/catalog'
import { createMcpStore } from './mcp-store'
import { getInstalled, offersTools } from './plugins/store'
import { plainFolderError, validateWorkspaceCwd } from './workspace'
import { settingsWrite } from './settings-lock'

export { BOT_TOOLS, ROLES }
export type Access = 'allowed' | 'ask' | 'off'
export const APP_ROW = /^(slack-read|slack-post|drive|clickup|github|mcp:[a-z][a-z0-9-]{0,19}|plugin:[a-z0-9][a-z0-9-]{1,38}[a-z0-9])$/
export type AppRow = ConnectorRow | `mcp:${string}` | `plugin:${string}`

type MemberRole = 'biz' | 'po' | 'dev'
export type Policy = Record<MemberRole, { read: Access; edit: Access; web: Access; readProjects: string[]; apps: Partial<Record<AppRow, Access>> }> & { dev: { terminal: Access } }
export type EffectiveTools = Record<BotTool, Access>

const MEMBER_ROLES: readonly MemberRole[] = ['biz', 'po', 'dev']

export const DEFAULT_POLICY: Policy = {
  biz: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], apps: {} },
  po: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], apps: {} },
  dev: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], apps: {}, terminal: 'off' },
}

export const ALL_OFF_POLICY: Policy = {
  biz: { read: 'off', edit: 'off', web: 'off', readProjects: [], apps: {} },
  po: { read: 'off', edit: 'off', web: 'off', readProjects: [], apps: {} },
  dev: { read: 'off', edit: 'off', web: 'off', readProjects: [], apps: {}, terminal: 'off' },
}

export class PolicyError extends Error {}

const access = z.enum(['allowed', 'ask', 'off'])
export const readProjectsSchema = z.array(z.string().min(1).max(1024)).max(100)
const memberSchema = z.object({
  read: access.default('allowed'), edit: z.literal('off').default('off'), web: access.default('allowed'), readProjects: readProjectsSchema.default([]),
  apps: z.record(z.string().regex(APP_ROW), access).default({}),
})
const storedSchema = z.object({
  biz: memberSchema.prefault({}),
  po: memberSchema.prefault({}),
  dev: memberSchema.extend({ terminal: access.default('off') }).prefault({}),
})

const policyFile = (base: string) => join(base, 'tool-policy.json')

export async function readPolicy(base = configDir()): Promise<Policy> {
  let raw: string
  try { raw = await readFile(policyFile(base), 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(DEFAULT_POLICY)
    throw error
  }
  try { return storedSchema.parse(JSON.parse(raw)) } catch (error) {
    console.error(`${policyFile(base)} is unreadable, so every member tool is off until it is saved again: ${error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error)}`)
    return structuredClone(ALL_OFF_POLICY)
  }
}

function assertMemberRole(role: string): asserts role is MemberRole {
  if (role === 'admin') throw new PolicyError('Admin always has every tool.')
  if (!MEMBER_ROLES.includes(role as MemberRole)) throw new PolicyError('Unknown role or tool.')
}

let policyWrites: Promise<unknown> = Promise.resolve()

function queued(change: () => Promise<Policy>, base: string): Promise<Policy> {
  return settingsWrite(base, () => {
    const write = policyWrites.then(change)
    policyWrites = write.catch(() => undefined)
    return write
  })
}

export function setAccess(role: Role, tool: string, level: Access, base = configDir()): Promise<Policy> {
  return queued(() => changeAccess(role, tool, level, base), base)
}

async function changeAccess(role: Role, tool: string, level: Access, base: string): Promise<Policy> {
  assertMemberRole(role)
  if (!access.safeParse(level).success) throw new PolicyError('Unknown access level.')
  const policy = await readPolicy(base)
  if (tool === 'terminal') {
    if (role !== 'dev') throw new PolicyError('Terminals are for Dev only.')
    return save({ ...policy, dev: { ...policy.dev, terminal: level } }, base)
  }
  if (APP_ROW.test(tool)) {
    if (tool === 'slack-post' && level === 'allowed') throw new PolicyError('Posting always asks first.')
    if (tool.startsWith('mcp:') && (await createMcpStore(base).get(tool.slice(4))) === null) throw new PolicyError('Unknown role or tool.')
    if (tool.startsWith('plugin:') && !offersTools(await getInstalled(tool.slice('plugin:'.length)))) throw new PolicyError('That plugin offers no bot tools.')
    return save({ ...policy, [role]: { ...policy[role], apps: { ...policy[role].apps, [tool]: level } } }, base)
  }
  if (!(BOT_TOOLS as readonly string[]).includes(tool)) throw new PolicyError('Unknown role or tool.')
  if (tool === 'edit' && level !== 'off') throw new PolicyError('Edit projects and run commands is admin only.')
  return save({ ...policy, [role]: { ...policy[role], [tool]: level } }, base)
}

export function removeAppRows(rows: readonly string[], base = configDir()): Promise<Policy> {
  return queued(async () => {
    const policy = await readPolicy(base)
    const without = (role: MemberRole) => ({ ...policy[role], apps: Object.fromEntries(Object.entries(policy[role].apps).filter(([row]) => !rows.includes(row))) })
    return save({ biz: without('biz'), po: without('po'), dev: { ...without('dev'), terminal: policy.dev.terminal } }, base)
  }, base)
}

export function setReadProjects(role: Role, projects: string[], base = configDir()): Promise<Policy> {
  return queued(async () => {
    assertMemberRole(role)
    const policy = await readPolicy(base)
    return save({ ...policy, [role]: { ...policy[role], readProjects: readProjectsSchema.parse(projects) } }, base)
  }, base)
}

async function save(policy: Policy, base: string): Promise<Policy> {
  await atomicJson(policyFile(base), policy)
  return policy
}

export function effectiveTools(bot: ResolvedBot, role: Role, policy: Policy): EffectiveTools {
  const pick = (tool: BotTool): Access => {
    if (!bot.tools[tool] && !(tool === 'read' && bot.tools.edit)) return 'off'
    if (tool === 'edit' && role !== 'admin') return 'off'
    return role === 'admin' ? 'allowed' : policy[role][tool]
  }
  return { read: pick('read'), edit: pick('edit'), web: pick('web') }
}

export function effectiveProjects(bot: ResolvedBot, role: Role, policy: Policy): string[] {
  if (role === 'admin') return bot.projects
  return bot.projects.filter(id => policy[role].readProjects.includes(id))
}

export function effectiveRepos(bot: ResolvedBot, role: Role, policy: Policy): string[] {
  const ids = effectiveProjects(bot, role, policy)
  return [...new Set(bot.projectDetails.filter(project => ids.includes(project.id)).flatMap(project => project.repos))]
}

export function autoStart(bot: ResolvedBot, role: Role, policy: Policy, home: string): string | undefined {
  if (bot.id === SHIKIDAN_BOT_ID) return undefined
  const shared = sharedRoot(effectiveRepos(bot, role, policy))
  return shared !== null && underHome(shared, home) ? shared : undefined
}

export const NO_CHAT_HOME = 'Set your projects folder in Chat home first.'

export type StartFolder = { ok: true; path: string; project: string | undefined } | { ok: false; error: string }

export async function botStartFolder(bot: ResolvedBot, role: Role, knownDirectories: () => string[], sentCwd?: string): Promise<StartFolder> {
  const home = await realHome()
  const start = autoStart(bot, role, await readPolicy(), home)
  if (start !== undefined) {
    const check = await validateWorkspaceCwd(start, home, { requireGit: false })
    return check.ok ? { ok: true, path: check.path, project: check.path } : { ok: false, error: plainFolderError(check.error) }
  }
  if (sentCwd !== undefined && sentCwd !== '') return { ok: true, path: sentCwd, project: undefined }
  const chat = chatHome(await readConfig(), knownDirectories(), home)
  return chat.ok ? { ok: true, path: chat.path, project: undefined } : { ok: false, error: NO_CHAT_HOME }
}

export function powerTag(tools: EffectiveTools): 'talk' | 'read' | 'full' {
  if (tools.edit !== 'off') return 'full'
  return tools.read !== 'off' ? 'read' : 'talk'
}

export function mayOpenTerminal(role: Role, policy: Policy): boolean {
  return role === 'admin' || (role === 'dev' && policy.dev.terminal === 'allowed')
}
