import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { Elysia } from 'elysia'
import { gate, principalOf } from '../gate'
import { isMember, seesBot } from '../ownership'
import { SHIKIDAN_BOT_ID, createBotStore, madeFromBlank, type Bot } from '../bots'
import { chatHome } from '../chat-home'
import type { JobRecord } from '../jobs'
import { PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX, PROJECT_REPOS_MAX, checkRepo, createProjectStore, missingRepos, newProjectId, safeRepoPath, type Project } from '../projects'
import { discoverRepos } from '../repo-discovery'
import { configDir, readConfig } from '../secrets'
import { readPolicy } from '../tool-policy'
import { PROJECT_REPOS_LOCKED } from '../turn-tokens'
import { MEMBER_ROLES, projectUsers, removeProjectEverywhere } from '../project-access'
import { askCard, settingsCaller } from '../settings-cards'
import type { SettingsApprovals } from '../settings-approvals'
import { settingsScope, withSettingsLock } from '../settings-lock'
import { identifier } from '../workflows'

export type ProjectsDeps = { knownDirectories: () => string[]; getJob: (id: string) => JobRecord | undefined; home?: string; approvals?: SettingsApprovals }

const NOT_FOUND = 'project not found'
export const REPO_MOVED = 'A repo on this card now points to a different folder.'
type Failure = { error: string; field?: 'name' }
type Fields = { name: string; description: string; repos: string[] }

const oneLine = (text: string) => !/[\r\n]/.test(text)

function fieldsProblem(fields: Fields, taken: readonly Project[]): Failure | null {
  const name = fields.name.trim()
  if (name === '') return { error: 'Give the project a name.', field: 'name' }
  if (name.length > PROJECT_NAME_MAX) return { error: `Names can be up to ${PROJECT_NAME_MAX} characters.`, field: 'name' }
  if (!oneLine(name)) return { error: 'Names fit on one line.', field: 'name' }
  if (taken.some(project => project.name.toLowerCase() === name.toLowerCase())) return { error: 'A project with that name already exists.', field: 'name' }
  if (fields.description.length > PROJECT_DESCRIPTION_MAX) return { error: `Descriptions can be up to ${PROJECT_DESCRIPTION_MAX} characters.` }
  if (!oneLine(fields.description)) return { error: 'Descriptions fit on one line.' }
  if (fields.repos.length === 0) return { error: 'Tick at least one repo.' }
  if (fields.repos.length > PROJECT_REPOS_MAX) return { error: `A project can have up to ${PROJECT_REPOS_MAX} repos.` }
  return null
}

const text = (value: unknown, fallback: string): string => typeof value === 'string' ? value : fallback
const strings = (value: unknown, fallback: string[]): string[] => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : fallback
const sameRepos = (given: string[], stored: readonly string[]) => new Set(given).size === new Set(stored).size && given.every(repo => stored.includes(repo))

function fieldsFrom(body: unknown, stored: Project | null): Fields {
  const given = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  return { name: text(given.name, stored?.name ?? ''), description: text(given.description, stored?.description ?? ''), repos: strings(given.repos, stored?.repos ?? []) }
}

export function projectChecker(given?: string) {
  const home = () => realpath(given ?? homedir()).catch(() => given ?? homedir())
  const store = () => createProjectStore()

  async function checkedRepos(repos: string[], kept: readonly string[]): Promise<string[] | Failure> {
    const realHome = await home()
    const checked: string[] = []
    for (const repo of repos) {
      if (kept.includes(repo) && safeRepoPath(repo, realHome)) { checked.push(repo); continue }
      const check = await checkRepo(repo, realHome)
      if (!check.ok) return { error: check.error }
      checked.push(check.path)
    }
    return [...new Set(checked)]
  }

  async function checked(fields: Fields, stored: Project | null): Promise<Project | Failure> {
    const others = (await store().list()).filter(project => project.id !== stored?.id)
    const problem = fieldsProblem(fields, others)
    if (problem) return problem
    const repos = await checkedRepos(fields.repos, stored?.repos ?? [])
    if (!Array.isArray(repos)) return repos
    return { id: stored?.id ?? newProjectId(), name: fields.name.trim(), description: fields.description, repos }
  }

  return checked
}

export function projectApprovalCheck(given?: string): (project: Project, stored: Project) => Promise<string | null> {
  const checked = projectChecker(given)
  return async (project, stored) => {
    const result = await checked(project, stored)
    if ('error' in result) return result.error
    return sameRepos(result.repos, project.repos) ? null : REPO_MOVED
  }
}

export function projectsRoutes(deps: ProjectsDeps): Elysia {
  const home = () => realpath(deps.home ?? homedir()).catch(() => deps.home ?? homedir())
  const store = () => createProjectStore()
  const checked = projectChecker(deps.home)

  return new Elysia()
    .use(settingsScope)
    .onBeforeHandle(gate)
    .get('/api/projects', async ({ request }) => {
      const [projects, bots, policy, realHome] = await Promise.all([store().list(), createBotStore().list(), readPolicy(), home()])
      const principal = principalOf(request)
      if (isMember(principal)) {
        const presets = new Map(bots.map(bot => [bot.id, bot]))
        const readable = principal.role === 'admin' ? [] : policy[principal.role].readProjects
        const used = new Set([...readable, ...bots.filter(bot => seesBot(principal, bot)).flatMap(bot => madeFromBlank(bot) ? [] : bot.kind === 'personal' ? presets.get(bot.presetId ?? '')?.projects ?? [] : bot.projects)])
        return { projects: projects.filter(project => used.has(project.id)).map(({ id, name, description }) => ({ id, name, description })) }
      }
      const stored = bots.filter(bot => bot.id !== SHIKIDAN_BOT_ID)
      return { projects: await Promise.all(projects.map(async project => ({ ...project, missing: await missingRepos(project, configDir(), realHome), ...projectUsers(project.id, stored, policy) }))) }
    })
    .get('/api/projects/repos', async () => {
      const realHome = await home()
      const chat = chatHome(await readConfig(), deps.knownDirectories(), realHome)
      if (!chat.ok) return { home: null, repos: [], truncated: false }
      return { home: chat.path, ...await discoverRepos(chat.path, { home: realHome }) }
    })
    .post('/api/projects', ({ body, set }) => withSettingsLock(async () => {
      const result = await checked(fieldsFrom(body, null), null)
      if ('error' in result) { set.status = 400; return result }
      return { project: await store().save({ ...result, updatedAt: new Date().toISOString() }) }
    }))
    .put('/api/projects/:id', ({ params, body, request, set }) => withSettingsLock(async () => {
      const stored = await store().get(params.id)
      if (stored === null) { set.status = 404; return { error: NOT_FOUND } }
      const fields = fieldsFrom(body, stored)
      const caller = sameRepos(fields.repos, stored.repos) ? { kind: 'person' as const } : await settingsCaller(request, deps.getJob)
      if (caller.kind === 'bot' && (!caller.eligible || deps.approvals === undefined)) { set.status = 403; return { error: PROJECT_REPOS_LOCKED } }
      const result = await checked(fields, stored)
      if ('error' in result) { set.status = 400; return result }
      if (caller.kind === 'bot' && caller.eligible && deps.approvals !== undefined) return askCard(set, deps.approvals, caller, { action: 'project-edit', project: result })
      return { project: await store().save({ ...result, updatedAt: new Date().toISOString() }) }
    }))
    .delete('/api/projects/:id', ({ params, request, set }) => withSettingsLock(async () => {
      const caller = await settingsCaller(request, deps.getJob)
      if (caller.kind === 'bot' && (!caller.eligible || deps.approvals === undefined)) { set.status = 403; return { error: PROJECT_REPOS_LOCKED } }
      const stored = identifier.safeParse(params.id).success ? await store().get(params.id) : null
      if (stored === null) { set.status = 404; return { error: NOT_FOUND } }
      if (caller.kind === 'bot' && caller.eligible && deps.approvals !== undefined) return askCard(set, deps.approvals, caller, { action: 'project-remove', id: stored.id })
      return { ok: true, removedFrom: await removeProjectEverywhere(stored.id, configDir()) }
    }))
}
