import { lstat, mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { z, ZodError } from 'zod'
import { configDir } from './secrets'
import { atomicJson, identifier } from './workflows'
import { validateWorkspaceCwd } from './workspace'
import { settingsWrite } from './settings-lock'

export const PROJECT_NAME_MAX = 40
export const PROJECT_DESCRIPTION_MAX = 200
export const PROJECT_REPOS_MAX = 50

const oneLine = /^[^\r\n]*$/

export const projectSchema = z.object({
  id: identifier,
  name: z.string().trim().min(1).max(PROJECT_NAME_MAX).regex(oneLine),
  description: z.string().max(PROJECT_DESCRIPTION_MAX).regex(oneLine),
  repos: z.array(z.string().min(1).max(1024).refine(isAbsolute)).min(1).max(PROJECT_REPOS_MAX),
  updatedAt: z.string().max(40).optional(),
})
export type Project = z.infer<typeof projectSchema>

export const newProjectId = (): string => `proj-${crypto.randomUUID().slice(0, 8)}`

export function createProjectStore(base = configDir()) {
  const root = join(base, 'projects')
  async function get(id: string): Promise<Project | null> {
    if (!identifier.safeParse(id).success) return null
    const file = join(root, `${id}.json`)
    try { return projectSchema.parse(JSON.parse(await readFile(file, 'utf8'))) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`skipped project file ${file}: ${error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
  async function list(): Promise<Project[]> {
    const files = await readdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
    const saved = await Promise.all(files.filter(file => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.json$/.test(file)).map(file => get(file.slice(0, -5))))
    return saved.filter((project): project is Project => project !== null).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }
  function save(input: unknown): Promise<Project> {
    return settingsWrite(base, async () => {
      const project = projectSchema.parse(input)
      await mkdir(root, { recursive: true, mode: 0o700 })
      await atomicJson(join(root, `${project.id}.json`), project)
      return project
    })
  }
  function remove(id: string): Promise<void> {
    return settingsWrite(base, () => rm(join(root, `${identifier.parse(id)}.json`), { force: true }))
  }
  return { get, list, save, remove }
}

const isHidden = (path: string, home: string): boolean => path.slice(home.length + 1).split('/').some(part => part.startsWith('.'))

const holdsConfig = (path: string, config: string): boolean => {
  const settings = resolve(config)
  return path === settings || settings.startsWith(`${path}/`) || path.startsWith(`${settings}/`)
}

const CONTROL = /[\u0000-\u001f\u007f]/

export function repoPathProblem(path: string, home: string, config = configDir()): string | null {
  if (!isAbsolute(path) || resolve(path) !== path) return 'not a full folder path'
  if (path === home) return 'your home folder itself'
  if (!path.startsWith(`${home}/`)) return 'not inside your home folder'
  if (CONTROL.test(path)) return 'its name holds a line break'
  if (isHidden(path, home)) return 'in a hidden folder'
  return holdsConfig(path, config) ? 'holds Shikidan’s settings' : null
}

export const safeRepoPath = (path: string, home: string, config = configDir()): boolean => repoPathProblem(path, home, config) === null

export type RepoCheck = { ok: true; path: string } | { ok: false; error: string }

const FOLDER_ERRORS: Record<string, (name: string) => string> = {
  'cwd does not exist': name => `${name} no longer exists.`,
  'cwd is not a directory': name => `${name} no longer exists.`,
  'cwd could not be resolved': name => `${name} can't be opened.`,
  'cwd must be under $HOME': name => `${name} isn't inside your home folder.`,
}

export async function checkRepo(path: string, home: string): Promise<RepoCheck> {
  const name = basename(path)
  if (!isAbsolute(path)) return { ok: false, error: `${name} isn't inside your home folder.` }
  const folder = await validateWorkspaceCwd(path, home, { requireGit: false })
  if (!folder.ok) return { ok: false, error: (FOLDER_ERRORS[folder.error] ?? (() => folder.error))(name) }
  const realHome = await realpath(home).catch(() => home)
  if (folder.path === realHome) return { ok: false, error: `${name} is your home folder.` }
  if (isHidden(folder.path, realHome)) return { ok: false, error: `${name} is in a hidden folder.` }
  if (holdsConfig(folder.path, configDir())) return { ok: false, error: `${name} holds Shikidan's settings.` }
  if (CONTROL.test(folder.path)) return { ok: false, error: 'A repo whose name holds a line break can’t be used.' }
  if (!(await lstat(join(folder.path, '.git')).then(() => true, () => false))) return { ok: false, error: `${name} isn't a git repo.` }
  return { ok: true, path: folder.path }
}

async function keptRepo(repo: string, realHome: string, base: string): Promise<string | null> {
  if (!isAbsolute(repo)) return null
  const real = await realpath(repo).catch(() => null)
  if (real === null || !safeRepoPath(real, realHome, base)) return null
  return (await lstat(real).catch(() => null))?.isDirectory() ? real : null
}

const realHomeOf = (home: string): Promise<string> => realpath(home).catch(() => home)

export async function resolveProjects(ids: readonly string[], base: string, home = homedir()): Promise<Project[]> {
  const store = createProjectStore(base)
  const realHome = await realHomeOf(home)
  const known = (await Promise.all(ids.map(id => store.get(id)))).filter((project): project is Project => project !== null)
  return Promise.all(known.map(async project => {
    const kept = await Promise.all(project.repos.map(repo => keptRepo(repo, realHome, base)))
    return { ...project, repos: kept.filter((repo): repo is string => repo !== null) }
  }))
}

export async function missingRepos(project: Project, base: string, home = homedir()): Promise<string[]> {
  const realHome = await realHomeOf(home)
  const kept = await Promise.all(project.repos.map(repo => keptRepo(repo, realHome, base)))
  return project.repos.filter((_, index) => kept[index] === null)
}
