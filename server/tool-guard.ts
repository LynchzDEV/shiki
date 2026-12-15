import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { AppGrant } from './app-grant'
import { ASK_TOOL, TASK_TOOL } from './ask-bot-tool'
import type { ResolvedBot, Role } from './bots'
import { configDir } from './secrets'
import { effectiveRepos, effectiveTools, powerTag, type Access, type EffectiveTools, type Policy } from './tool-policy'

export type ToolGuard = { botName: string; tools: EffectiveTools; projects: string[]; cwd: string; drops?: string; webOnly?: true; apps?: Record<string, 'allow'> }
export type GuardDecision = { decision: 'allow' } | { decision: 'ask' } | { decision: 'deny'; reason: string } | { decision: 'pass' }

type Capability = keyof EffectiveTools

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'BashOutput', 'KillShell', 'KillBash', 'Task', 'Agent', 'Skill', 'SlashCommand', 'ListMcpResourcesTool', 'ReadMcpResourceTool'])
const WEB_TOOLS = new Set(['WebSearch', 'WebFetch'])
const FREE_TOOLS = new Set(['TodoWrite', 'ToolSearch', 'ExitPlanMode', 'EnterPlanMode', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', ASK_TOOL, TASK_TOOL])
const PATH_FIELDS: Record<string, string> = { Read: 'file_path', NotebookRead: 'notebook_path', LS: 'path', Glob: 'path', Grep: 'path' }
const SEARCH_TOOLS = new Set(['Grep', 'Glob'])
const TOOL_LABELS: [Capability, string][] = [['read', 'project files'], ['edit', 'commands and file changes'], ['web', 'web search']]

export function toolGuardFor(bot: ResolvedBot, role: Role, policy: Policy, cwd: string, grant?: AppGrant, drops?: string): ToolGuard | null {
  const tools = effectiveTools(bot, role, policy)
  const apps = grant === undefined || grant.tools.length === 0 ? undefined : Object.fromEntries(grant.tools.map(entry => [entry.name, 'allow' as const]))
  const guard: ToolGuard = { botName: bot.name, tools, projects: effectiveRepos(bot, role, policy), cwd, ...(drops === undefined ? {} : { drops }), ...(apps === undefined ? {} : { apps }) }
  if (role !== 'admin' || powerTag(tools) !== 'full') return guard
  return tools.web === 'off' ? { ...guard, webOnly: true } : null
}

export async function decideTool(guard: ToolGuard, toolName: string, input: unknown): Promise<GuardDecision> {
  const capability = capabilityFor(toolName)
  if (guard.webOnly) return capability === 'web' ? deny(`${offReason(guard.botName, 'web')} ${toolsSentence(guard.tools)}`) : { decision: 'pass' }
  if (FREE_TOOLS.has(toolName)) return { decision: 'allow' }
  const granted = guard.apps !== undefined && Object.hasOwn(guard.apps, toolName) ? guard.apps[toolName] : undefined
  if (granted !== undefined) return { decision: granted }
  if (!capability) return deny(`Blocked: ${guard.botName} can’t use ${toolName}.`)
  const access = guard.tools[capability]
  if (access === 'off') return deny(`${offReason(guard.botName, capability)} ${toolsSentence(guard.tools)}`)
  if (capability === 'read' && !(await readsStayInProjects(guard, toolName, input)))
    return deny(`Blocked: ${guard.botName} can only open files in its projects.${guard.projects.length === 0 ? '' : ' Pass a repo folder from your Projects list as the path.'}`)
  if (toolName === 'WebFetch' && guard.apps !== undefined) return { decision: 'ask' }
  return verdict(access)
}

function capabilityFor(toolName: string): Capability | null {
  if (Object.hasOwn(PATH_FIELDS, toolName)) return 'read'
  if (EDIT_TOOLS.has(toolName) || toolName.startsWith('mcp__')) return 'edit'
  return WEB_TOOLS.has(toolName) ? 'web' : null
}

const deny = (reason: string): GuardDecision => ({ decision: 'deny', reason })
const verdict = (access: Access): GuardDecision => ({ decision: access === 'ask' ? 'ask' : 'allow' })

function offReason(botName: string, capability: Capability): string {
  if (capability === 'edit') return `Blocked: ${botName} can’t run commands or change files.`
  if (capability === 'read') return `Blocked: ${botName} can’t open project files.`
  return `Blocked: ${botName} can’t search the web.`
}

export function toolsSentence(tools: EffectiveTools, voice: 'it' | 'you' = 'it'): string {
  const labels = TOOL_LABELS.filter(([capability]) => tools[capability] !== 'off').map(([, label]) => label)
  const [subject, whose] = voice === 'you' ? ['You', 'Your'] : ['It', 'Its']
  if (labels.length === 0) return `${subject} can only talk.`
  if (labels.length === 1) return `${whose} only tool is ${labels[0]}.`
  return `${whose} tools are ${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}.`
}

const hasDotDot = (value: string) => value.split(/[\\/]/).includes('..')
const MAX_GLOB_EXPANSIONS = 256
const MAX_GLOB_LENGTH = 1000
const MAX_GLOB_BRACES = 64
const leavesProjects = (pattern: string) => isAbsolute(pattern) || pattern.startsWith('~') || pattern.includes('..')

function globLeavesProjects(pattern: string): boolean {
  if (pattern.length > MAX_GLOB_LENGTH || pattern.split('{').length - 1 > MAX_GLOB_BRACES || leavesProjects(pattern)) return true
  const expanded = expandBraces(pattern, MAX_GLOB_EXPANSIONS)
  return expanded === null || expanded.some(leavesProjects)
}

function expandBraces(pattern: string, limit: number): string[] | null {
  const start = pattern.indexOf('{')
  if (start < 0) return [pattern]
  const cuts = [start]
  let depth = 0
  for (let index = start; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === '{') depth++
    else if (char === ',' && depth === 1) cuts.push(index)
    else if (char === '}' && --depth === 0) {
      cuts.push(index)
      const out: string[] = []
      for (let at = 0; at < cuts.length - 1; at++) {
        const more = expandBraces(pattern.slice(0, start) + pattern.slice(cuts[at]! + 1, cuts[at + 1]) + pattern.slice(index + 1), limit - out.length)
        if (more === null || out.push(...more) > limit) return null
      }
      return out
    }
  }
  const rest = expandBraces(pattern.slice(start + 1), limit)
  return rest && rest.map(tail => pattern.slice(0, start + 1) + tail)
}

async function readsStayInProjects(guard: ToolGuard, toolName: string, input: unknown): Promise<boolean> {
  try {
    const args = (input && typeof input === 'object' ? input : null) as Record<string, unknown> | null
    if (!args) return false
    if (toolName === 'Glob' && typeof args.pattern === 'string' && globLeavesProjects(args.pattern)) return false
    if (toolName === 'Grep' && typeof args.glob === 'string' && args.glob.includes('..')) return false
    const given = args[PATH_FIELDS[toolName]]
    if (given !== undefined && typeof given !== 'string') return false
    if (typeof given === 'string' && hasDotDot(given)) return false
    const canonical = await canonicalTarget(guard, given ?? guard.cwd)
    if (!canonical) return false
    const config = await realpath(configDir()).catch(() => null)
    if (SEARCH_TOOLS.has(toolName) && config !== null && within(config, canonical)) return false
    return await insideProjects(guard, canonical, config)
  } catch { return false }
}

const within = (path: string, root: string | null): boolean => root !== null && (path === root || path.startsWith(root + sep))

function canonicalTarget(guard: ToolGuard, path: string): Promise<string | null> {
  const expanded = path === '~' || path.startsWith('~/') ? join(process.env.HOME || homedir(), path.slice(1)) : path
  return canonicalPath(resolve(guard.cwd, expanded))
}

async function insideProjects(guard: ToolGuard, canonical: string, config: string | null): Promise<boolean> {
  const drops = guard.drops === undefined ? null : await realpath(guard.drops).catch(() => null)
  if (within(canonical, drops)) return true
  if (within(canonical, config)) return false
  return inAnyProject(guard.projects, canonical)
}

async function inAnyProject(projects: readonly string[], canonical: string): Promise<boolean> {
  for (const project of projects) if (within(canonical, await realpath(project).catch(() => null))) return true
  return false
}

async function canonicalPath(absolute: string): Promise<string | null> {
  try { return await realpath(absolute) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
  }
  const parent = await realpath(dirname(absolute)).catch(() => null)
  return parent && join(parent, basename(absolute))
}
