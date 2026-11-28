import { access, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { ZodError } from 'zod'
import { PROJECT_NAME_MAX, createProjectStore, newProjectId, repoPathProblem, type Project } from './projects'
import { configDir } from './secrets'
import { atomicJson } from './workflows'

export type MigrationReport = { created: string[]; reused: string[]; bots: string[]; roles: string[]; dropped: Array<{ path: string; reason: string }>; backup: string | null; skipped?: true }
export type MigrationWait = { pollMs: number; maxMs: number }

const MEMBER_ROLES = ['biz', 'po', 'dev'] as const
const NOTHING_INSIDE = 'no project’s repos sit inside it'
const STALE_EMPTY_LOCK_MS = 2000

type JsonObject = Record<string, unknown>
type BotFile = { id: string; path: string; raw: Buffer; data: JsonObject & { projects: unknown[] } }
type PolicyFile = { raw: Buffer; data: JsonObject }

const emptyReport = (): MigrationReport => ({ created: [], reused: [], bots: [], roles: [], dropped: [], backup: null })
const isLegacy = (entry: unknown): entry is string => typeof entry === 'string' && isAbsolute(entry)
const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)
const withSlash = (path: string) => path.endsWith('/') ? path : `${path}/`
const realOrResolved = (path: string): Promise<string> => realpath(path).catch(() => resolve(path))

function parsed(raw: Buffer): unknown {
  try { return JSON.parse(raw.toString('utf8')) } catch { return undefined }
}

function running(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
}

async function staleLockContent(file: string): Promise<string | null> {
  const [content, info] = await Promise.all([readFile(file, 'utf8').catch(() => null), stat(file).catch(() => null)])
  if (content === null || info === null) return null
  const pid = Number(content.trim())
  if (content.trim() !== '' && Number.isInteger(pid) && pid > 0) return running(pid) ? null : content
  return Date.now() - info.mtimeMs > STALE_EMPTY_LOCK_MS ? content : null
}

async function takeLock(file: string, wait: MigrationWait): Promise<boolean> {
  const deadline = Date.now() + wait.maxMs
  for (;;) {
    try {
      await writeFile(file, String(process.pid), { flag: 'wx', mode: 0o600 })
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const stale = await staleLockContent(file)
    if (stale !== null) {
      if (await readFile(file, 'utf8').catch(() => null) === stale) await rm(file, { force: true })
      continue
    }
    if (Date.now() >= deadline) return false
    await Bun.sleep(wait.pollMs)
  }
}

async function readBots(base: string): Promise<BotFile[]> {
  const root = join(base, 'bots')
  const names = (await readdir(root)).filter(name => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.json$/.test(name))
  const files = await Promise.all(names.map(async (name): Promise<BotFile | null> => {
    const path = join(root, name)
    const raw = await readFile(path).catch(() => null)
    if (raw === null) { console.error(`projects: ${path} can't be read, so it was left alone`); return null }
    const data = parsed(raw)
    return isObject(data) && Array.isArray(data.projects) ? { id: name.slice(0, -5), path, raw, data: data as BotFile['data'] } : null
  }))
  return files.filter((file): file is BotFile => file !== null)
}

async function readPolicyFile(base: string): Promise<PolicyFile | null> {
  const path = join(base, 'tool-policy.json')
  const raw = await readFile(path).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
  if (raw === null) return null
  const data = parsed(raw)
  if (isObject(data)) return { raw, data }
  console.error(`projects: ${path} can't be read, so its folder grants weren't mapped`)
  return null
}

const roleRoots = (policy: PolicyFile | null, role: typeof MEMBER_ROLES[number]): unknown[] | null => {
  const entry = policy?.data[role]
  return isObject(entry) && Array.isArray(entry.readProjects) ? entry.readProjects : null
}

async function backUp(base: string, bots: BotFile[], policy: PolicyFile | null): Promise<string> {
  const folder = join(base, 'backup', `named-projects-${new Date().toISOString().replaceAll(':', '-')}`)
  await mkdir(join(folder, 'bots'), { recursive: true, mode: 0o700 })
  for (const bot of bots) await writeFile(join(folder, 'bots', `${bot.id}.json`), bot.raw, { mode: 0o600 })
  if (policy) await writeFile(join(folder, 'tool-policy.json'), policy.raw, { mode: 0o600 })
  return folder
}

function freeName(path: string, taken: readonly Project[]): string {
  const base = basename(path)
  const names = new Set(taken.map(project => project.name.toLowerCase()))
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? '' : ` ${number}`
    const name = base.slice(0, PROJECT_NAME_MAX - suffix.length).trimEnd() + suffix
    if (!names.has(name.toLowerCase())) return name
  }
}

const unique = (ids: string[]): string[] => [...new Set(ids)]

export async function migrateFolderProjects(base = configDir(), home = homedir(), wait: MigrationWait = { pollMs: 100, maxMs: 10_000 }): Promise<MigrationReport> {
  if (!(await access(join(base, 'bots')).then(() => true, () => false))) return emptyReport()
  const lock = join(base, 'projects-migration.lock')
  if (!(await takeLock(lock, wait))) return { ...emptyReport(), skipped: true }
  try {
    return await migrate(base, home)
  } finally {
    await rm(lock, { force: true })
  }
}

async function migrate(base: string, home: string): Promise<MigrationReport> {
  const report = emptyReport()
  const realHome = await realpath(home).catch(() => home)
  const writtenHome = resolve(home)
  const asWritten = (path: string): string => {
    const written = resolve(path)
    return written === writtenHome || written.startsWith(withSlash(writtenHome)) ? join(realHome, relative(writtenHome, written)) : written
  }
  const bots = (await readBots(base)).filter(bot => bot.data.projects.some(isLegacy))
  const policy = await readPolicyFile(base)
  const roles = MEMBER_ROLES.filter(role => roleRoots(policy, role)?.some(isLegacy))
  if (bots.length === 0 && roles.length === 0) return report
  report.backup = await backUp(base, bots, roles.length > 0 ? policy : null)

  const store = createProjectStore(base)
  const projects = await store.list()
  const folderIds = new Map<string, string | null>()
  const writtenFolders = new Map<string, string[]>()
  const mapTo = (folder: string, id: string) => { folderIds.set(folder, id); writtenFolders.set(id, [...(writtenFolders.get(id) ?? []), asWritten(folder)]) }
  const drop = (path: string, reason: string) => { if (!report.dropped.some(entry => entry.path === path)) report.dropped.push({ path, reason }) }
  const reuse = (id: string) => { if (!report.reused.includes(id)) report.reused.push(id) }
  for (const folder of bots.flatMap(bot => bot.data.projects.filter(isLegacy))) {
    const known = folderIds.get(folder)
    if (known !== undefined) { if (known !== null) reuse(known); continue }
    const path = await realOrResolved(folder)
    const problem = repoPathProblem(path, realHome, base)
    if (problem !== null) { folderIds.set(folder, null); drop(folder, problem); continue }
    const existing = projects.find(project => project.repos.length === 1 && project.repos[0] === path)
    if (existing) { mapTo(folder, existing.id); reuse(existing.id); continue }
    try {
      const made = await store.save({ id: newProjectId(), name: freeName(path, projects), description: '', repos: [path], updatedAt: new Date().toISOString() })
      projects.push(made)
      report.created.push(made.id)
      mapTo(folder, made.id)
    } catch (error) {
      if (!(error instanceof ZodError)) throw error
      folderIds.set(folder, null)
      drop(folder, 'its name can’t be a project name')
    }
  }

  if (policy && roles.length > 0) {
    const next: JsonObject = { ...policy.data }
    for (const role of roles) {
      const granted: string[] = []
      for (const entry of roleRoots(policy, role)!) {
        if (!isLegacy(entry)) { if (typeof entry === 'string') granted.push(entry); continue }
        const root = await realOrResolved(entry)
        if (root !== asWritten(entry)) { console.error(`projects: ${role}'s folder grant ${basename(entry)} is a link, so it wasn't mapped; grant its projects by name in Tools and access`); continue }
        const inside = (path: string) => path === root || path.startsWith(withSlash(root))
        const under = projects.filter(project => project.repos.every(inside) && (writtenFolders.get(project.id) ?? []).every(inside))
        if (under.length === 0) drop(entry, NOTHING_INSIDE)
        granted.push(...under.map(project => project.id))
      }
      next[role] = { ...(policy.data[role] as JsonObject), readProjects: unique(granted) }
      report.roles.push(role)
    }
    await atomicJson(join(base, 'tool-policy.json'), next)
  }

  for (const bot of bots) {
    const ids = bot.data.projects.flatMap(entry => isLegacy(entry) ? [folderIds.get(entry) ?? []].flat() : [entry])
    await atomicJson(bot.path, { ...bot.data, projects: [...new Set(ids)] })
    report.bots.push(bot.id)
  }
  return report
}

export function migrationLog(report: MigrationReport): string[] {
  return [
    ...(report.created.length + report.bots.length > 0 ? [`projects: made ${report.created.length} named projects from bot folders (${report.bots.length} bots); backup in ${report.backup}`] : []),
    ...(report.created.length + report.bots.length === 0 && report.roles.length > 0 ? [`projects: mapped the folder grants of ${report.roles.join(', ')} to named projects; backup in ${report.backup}`] : []),
    ...report.dropped.map(entry => `projects: dropped ${entry.path.replace(/[\u0000-\u001f\u007f]/g, '?')}: ${entry.reason}`),
    ...(report.skipped ? ['projects: another start is migrating; skipped'] : []),
  ]
}
