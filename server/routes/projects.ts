import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { Elysia } from 'elysia'
import { gate, principalOf } from '../gate'
import { isMember, seesBot } from '../ownership'
import { SHIKIDAN_BOT_ID, createBotStore, type Bot } from '../bots'
import { chatHome } from '../chat-home'
import type { JobRecord } from '../jobs'
import { PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX, PROJECT_REPOS_MAX, checkRepo, createProjectStore, missingRepos, newProjectId, safeRepoPath, type Project } from '../projects'
import { discoverRepos } from '../repo-discovery'
import { configDir, readConfig } from '../secrets'
import { readPolicy, setReadProjects, type Policy } from '../tool-policy'
import { PROJECT_REPOS_LOCKED, turnPrincipal } from '../turn-tokens'
import { identifier } from '../workflows'

export type ProjectsDeps = { knownDirectories: () => string[]; getJob: (id: string) => JobRecord | undefined; home?: string }

const NOT_FOUND = 'project not found'
const MEMBER_ROLES = ['biz', 'po', 'dev'] as const
type Failure = { error: string; field?: 'name' }
type Fields = { name: string; description: string; repos: string[] }

const oneLine = (text: string) => !/[\r\n]/.test(text)
const named = (bot: Bot) => ({ id: bot.id, name: bot.name })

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

export function projectsRoutes(deps: ProjectsDeps): Elysia {
  const home = () => realpath(deps.home ?? homedir()).catch(() => deps.home ?? homedir())
  const store = () => createProjectStore()
  const byBot = async (request: Request) => (await turnPrincipal(request, deps.getJob)) !== null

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

  async function saved(fields: Fields, stored: Project | null): Promise<Project | Failure> {
    const others = (await store().list()).filter(project => project.id !== stored?.id)
    const problem = fieldsProblem(fields, others)
    if (problem) return problem
    const repos = await checkedRepos(fields.repos, stored?.repos ?? [])
    if (!Array.isArray(repos)) return repos
    return store().save({ id: stored?.id ?? newProjectId(), name: fields.name.trim(), description: fields.description, repos, updatedAt: new Date().toISOString() })
  }

  function users(id: string, bots: Bot[], policy: Policy) {
    const byName = (a: Bot, b: Bot) => a.name.localeCompare(b.name)
    const direct = bots.filter(bot => bot.kind !== 'personal' && bot.projects.includes(id)).sort(byName)
    const presets = new Set(direct.filter(bot => bot.kind === 'preset').map(bot => bot.id))
    const personal = bots.filter(bot => bot.kind === 'personal' && bot.presetId !== null && presets.has(bot.presetId)).sort(byName)
    return { bots: [...direct, ...personal].map(named), roles: MEMBER_ROLES.filter(role => policy[role].readProjects.includes(id)) }
  }

  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/projects', async ({ request }) => {
      const [projects, bots, policy, realHome] = await Promise.all([store().list(), createBotStore().list(), readPolicy(), home()])
      const principal = principalOf(request)
      if (isMember(principal)) {
        const presets = new Map(bots.map(bot => [bot.id, bot]))
        const used = new Set(bots.filter(bot => seesBot(principal, bot)).flatMap(bot => bot.kind === 'personal' ? presets.get(bot.presetId ?? '')?.projects ?? [] : bot.projects))
        return { projects: projects.filter(project => used.has(project.id)).map(({ id, name, description }) => ({ id, name, description })) }
      }
      const stored = bots.filter(bot => bot.id !== SHIKIDAN_BOT_ID)
      return { projects: await Promise.all(projects.map(async project => ({ ...project, missing: await missingRepos(project, configDir(), realHome), ...users(project.id, stored, policy) }))) }
    })
    .get('/api/projects/repos', async () => {
      const realHome = await home()
      const chat = chatHome(await readConfig(), deps.knownDirectories(), realHome)
      if (!chat.ok) return { home: null, repos: [], truncated: false }
      return { home: chat.path, ...await discoverRepos(chat.path, { home: realHome }) }
    })
    .post('/api/projects', async ({ body, set }) => {
      const result = await saved(fieldsFrom(body, null), null)
      if ('error' in result) { set.status = 400; return result }
      return { project: result }
    })
    .put('/api/projects/:id', async ({ params, body, request, set }) => {
      const stored = await store().get(params.id)
      if (stored === null) { set.status = 404; return { error: NOT_FOUND } }
      const fields = fieldsFrom(body, stored)
      if (!sameRepos(fields.repos, stored.repos) && await byBot(request)) { set.status = 403; return { error: PROJECT_REPOS_LOCKED } }
      const result = await saved(fields, stored)
      if ('error' in result) { set.status = 400; return result }
      return { project: result }
    })
    .delete('/api/projects/:id', async ({ params, request, set }) => {
      if (await byBot(request)) { set.status = 403; return { error: PROJECT_REPOS_LOCKED } }
      const stored = identifier.safeParse(params.id).success ? await store().get(params.id) : null
      if (stored === null) { set.status = 404; return { error: NOT_FOUND } }
      const bots = createBotStore()
      const removedFrom: Array<{ id: string; name: string }> = []
      for (const bot of await bots.list()) {
        if (bot.id === SHIKIDAN_BOT_ID || !bot.projects.includes(stored.id)) continue
        await bots.save({ ...bot, projects: bot.projects.filter(other => other !== stored.id) })
        removedFrom.push(named(bot))
      }
      const policy = await readPolicy()
      for (const role of MEMBER_ROLES) {
        if (policy[role].readProjects.includes(stored.id)) await setReadProjects(role, policy[role].readProjects.filter(other => other !== stored.id))
      }
      await store().remove(stored.id)
      return { ok: true, removedFrom }
    })
}
