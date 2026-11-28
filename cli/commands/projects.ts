import { segment } from '../client'
import { arg, emit, flag, listOpt, records, stringOpt, UsageError, type Command, type Context } from '../command'
import { cell, keyValue, table } from '../format'

type Json = Record<string, unknown>
type FoundRepo = { name: string; path: string }

const ROLE_NAMES: Record<string, string> = { biz: 'Biz', po: 'PO', dev: 'Dev' }
const NO_CHAT_HOME = "Chat home isn't set. Set it with: shiki chat-home set <folder>"
const STOPPED_EARLY = 'Stopped early; set a narrower Chat home to see every repo.'

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])
const folderName = (path: string): string => path.split('/').filter(Boolean).pop() ?? path
const lastPart = (name: string): string => name.split('/').pop() ?? name
const named = (value: unknown): string[] => (Array.isArray(value) ? value.map((entry) => String((entry as Json | null)?.name)) : [])
const roleNames = (roles: unknown): string[] => strings(roles).map((role) => ROLE_NAMES[role] ?? role)
const joined = (names: string[]): string => names.join(', ') || 'none'
const projectPath = (project: Json): string => `/api/projects/${segment(String(project.id))}`

export const projectList = async (ctx: Context): Promise<Json[]> => records(await ctx.client.get('/api/projects'), 'projects')

export function findProject(projects: Json[], given: string): Json | undefined {
  return projects.find((project) => project.id === given) ?? projects.find((project) => String(project.name).toLowerCase() === given.toLowerCase())
}

function projectIn(projects: Json[], given: string): Json {
  const found = findProject(projects, given)
  if (found === undefined) throw new UsageError(`No project named "${given}". See: shiki projects`)
  return found
}

export const idsIn = (projects: Json[], names: string[]): string[] => names.map((given) => String(projectIn(projects, given).id))
export const namesIn = (projects: Json[]): Map<string, string> => new Map(projects.map((project) => [String(project.id), String(project.name)]))

export async function projectIdsFor(ctx: Context, names: string[]): Promise<string[]> {
  return names.length === 0 ? [] : idsIn(await projectList(ctx), names)
}

export async function projectNamesFor(ctx: Context): Promise<Map<string, string>> {
  return namesIn(await projectList(ctx))
}

async function foundRepos(ctx: Context): Promise<{ home: unknown; repos: FoundRepo[]; truncated: boolean }> {
  const found = await ctx.client.get('/api/projects/repos')
  const body = found !== null && typeof found === 'object' ? found as Json : {}
  return { home: body.home, repos: records(body, 'repos').map((repo) => ({ name: String(repo.name), path: String(repo.path) })), truncated: body.truncated === true }
}

function repoPath(given: string, found: FoundRepo[], current: string[]): string {
  const exact = found.find((repo) => repo.name === given)
  if (exact) return exact.path
  const kept = current.filter((path) => !found.some((repo) => repo.path === path)).map((path) => ({ name: folderName(path), path }))
  const matches = [...found, ...kept].filter((repo) => lastPart(repo.name) === given)
  if (matches.length === 0) throw new UsageError(`No repo named "${given}" in Chat home. See: shiki projects repos`)
  if (matches.length > 1) throw new UsageError(`More than one repo is named "${given}": ${matches.map((repo) => repo.name).join(', ')}. Give the full name.`)
  return matches[0]!.path
}

async function repoPaths(ctx: Context, current: string[] = []): Promise<string[]> {
  const found = (await foundRepos(ctx)).repos
  return listOpt(ctx, 'repo').map((given) => repoPath(given, found, current))
}

function projectRows(value: unknown): string {
  return table(records(value, 'projects'), [
    { header: 'NAME', value: (project) => cell(project.name) },
    { header: 'REPOS', value: (project) => strings(project.repos).map(folderName).join(', ') },
    { header: 'BOTS', value: (project) => String(named(project.bots).length) },
    { header: 'DESCRIPTION', value: (project) => cell(project.description) },
  ])
}

async function listProjects(ctx: Context): Promise<void> {
  emit(ctx, await ctx.client.get('/api/projects'), projectRows)
}

async function listRepos(ctx: Context): Promise<void> {
  const [found, projects] = await Promise.all([foundRepos(ctx), projectList(ctx)])
  emit(ctx, found, () => {
    if (typeof found.home !== 'string') return `${NO_CHAT_HOME}\n`
    const rows = table(found.repos, [
      { header: 'REPO', value: (repo) => repo.name },
      { header: 'PROJECTS', value: (repo) => projects.filter((project) => strings(project.repos).includes(repo.path)).map((project) => String(project.name)).join(', ') },
    ])
    return found.truncated ? `${rows}${STOPPED_EARLY}\n` : rows
  })
}

function readable(project: Json): Json {
  const missing = strings(project.missing)
  return {
    name: project.name, id: project.id, description: project.description,
    repos: joined(strings(project.repos).map(folderName)),
    ...(missing.length > 0 ? { 'no longer exists': joined(missing.map(folderName)) } : {}),
    bots: joined(named(project.bots)), roles: joined(roleNames(project.roles)),
  }
}

async function showProject(ctx: Context): Promise<void> {
  const project = projectIn(await projectList(ctx), arg(ctx, 'name'))
  emit(ctx, project, () => keyValue(readable(project)))
}

const savedName = (value: unknown, fallback: string): string => {
  const project = value !== null && typeof value === 'object' ? (value as Json).project : undefined
  return project !== null && typeof project === 'object' ? String((project as Json).name) : fallback
}

async function addProject(ctx: Context): Promise<void> {
  const name = arg(ctx, 'name')
  const saved = await ctx.client.post('/api/projects', { name, description: stringOpt(ctx, 'description') ?? '', repos: await repoPaths(ctx) })
  emit(ctx, saved, () => `Project ${savedName(saved, name)} added.\n`)
}

async function editProject(ctx: Context): Promise<void> {
  const project = projectIn(await projectList(ctx), arg(ctx, 'name'))
  const current = strings(project.repos)
  const repos = listOpt(ctx, 'repo').length > 0 ? await repoPaths(ctx, current) : undefined
  const body = Object.fromEntries(Object.entries({ name: stringOpt(ctx, 'name'), description: stringOpt(ctx, 'description'), repos }).filter(([, value]) => value !== undefined))
  const saved = await ctx.client.put(projectPath(project), body)
  const added = (repos ?? []).some((repo) => !current.includes(repo))
  const bots = named(project.bots)
  const roles = roleNames(project.roles)
  emit(ctx, saved, () => [
    `Project ${savedName(saved, String(project.name))} saved.\n`,
    added && bots.length > 0 ? `Now reading the new repos: ${bots.join(', ')}.\n` : '',
    added && roles.length > 0 ? `Roles that can read them too: ${roles.join(', ')}.\n` : '',
  ].join(''))
}

async function removeProject(ctx: Context): Promise<void> {
  const project = projectIn(await projectList(ctx), arg(ctx, 'name'))
  const bots = named(project.bots)
  const roles = roleNames(project.roles)
  if (!flag(ctx, 'yes')) {
    throw new UsageError([
      `This removes project ${String(project.name)}.`,
      bots.length > 0 ? `Bots using it lose it: ${bots.join(', ')}.` : '',
      roles.length > 0 ? `Roles that can read it lose it too: ${roles.join(', ')}.` : '',
      'Re-run with --yes.',
    ].filter((part) => part !== '').join(' '))
  }
  const result = await ctx.client.del(projectPath(project))
  const takenOff = named(result !== null && typeof result === 'object' ? (result as Json).removedFrom : [])
  emit(ctx, result, () => `Project ${String(project.name)} removed.\n${takenOff.length > 0 ? `Taken off: ${takenOff.join(', ')}.\n` : ''}`)
}

const REPO_OPTION = { type: 'string', multiple: true, description: 'repo in Chat home, as shiki projects repos names it', placeholder: 'REPO' } as const
const DESCRIPTION_OPTION = { type: 'string', description: 'one line that tells bots what the project is, up to 200 characters', placeholder: 'TEXT' } as const

export const projectCommands: Command[] = [
  { path: ['projects'], summary: 'List the projects', run: listProjects },
  { path: ['projects', 'list'], summary: 'List the projects', run: listProjects },
  { path: ['projects', 'repos'], summary: 'List the git repos in Chat home and the projects each one is in', run: listRepos },
  { path: ['projects', 'show'], args: ['name'], summary: 'Show one project', run: showProject },
  { path: ['projects', 'add'], args: ['name'], summary: 'Make a project from repos in Chat home', options: { repo: REPO_OPTION, description: DESCRIPTION_OPTION }, run: addProject },
  {
    path: ['projects', 'edit'], args: ['name'], summary: 'Change a project; --repo replaces its repos',
    options: { name: { type: 'string', description: 'new name', placeholder: 'NAME' }, repo: REPO_OPTION, description: DESCRIPTION_OPTION },
    run: editProject,
  },
  { path: ['projects', 'remove'], args: ['name'], summary: 'Remove a project and take it off every bot and role (needs --yes)', options: { yes: { type: 'boolean', description: 'confirm' } }, run: removeProject },
]
