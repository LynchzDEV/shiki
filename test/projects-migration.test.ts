import { afterEach, beforeEach, expect, test } from 'bun:test'
import { exists, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjectStore, type Project } from '../server/projects'
import { migrateFolderProjects, migrationLog, type MigrationReport } from '../server/projects-migration'
import { seedProject } from './support/projects'

let base: string
let h: string
const cleanup: string[] = []
const EMPTY: MigrationReport = { created: [], reused: [], bots: [], roles: [], dropped: [], backup: null }

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'skd-migration-config-'))
  h = await mkdtemp(join(homedir(), 'skd-migration-home-'))
  cleanup.push(base, h)
})
afterEach(async () => {
  for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true })
})

const botFile = (id: string) => join(base, 'bots', `${id}.json`)
const policyFile = () => join(base, 'tool-policy.json')
const lockFile = () => join(base, 'projects-migration.lock')

function bot(id: string, projects: unknown, extra: Record<string, unknown> = {}) {
  return {
    id, name: id, description: '', kind: 'preset', ownerId: 'owner', presetId: null, look: { kind: 'mochi', palette: 'mint' },
    engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: false, web: false },
    projects, roles: ['admin'], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...extra,
  }
}

async function writeBot(id: string, projects: unknown, extra: Record<string, unknown> = {}): Promise<string> {
  await mkdir(join(base, 'bots'), { recursive: true })
  const raw = JSON.stringify(bot(id, projects, extra), null, 2)
  await writeFile(botFile(id), raw)
  return raw
}

async function writePolicy(roles: Record<string, string[]>): Promise<string> {
  const policy = Object.fromEntries(['biz', 'po', 'dev'].map(role => [role, { read: 'allowed', edit: 'off', web: 'allowed', readProjects: roles[role] ?? [], ...(role === 'dev' ? { terminal: 'off' } : {}) }]))
  const raw = JSON.stringify(policy, null, 2)
  await writeFile(policyFile(), raw)
  return raw
}

async function folders(...names: string[]): Promise<string[]> {
  const paths = names.map(name => join(h, ...name.split('/')))
  for (const path of paths) await mkdir(path, { recursive: true })
  return paths
}

const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
const botProjects = async (id: string): Promise<string[]> => (await readJson(botFile(id))).projects
const rolePolicy = async (role: string): Promise<string[]> => (await readJson(policyFile()))[role].readProjects
const projects = () => createProjectStore(base).list()
const idFor = (list: Project[], repo: string) => list.find(project => project.repos.length === 1 && project.repos[0] === repo)?.id

async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out[join(entry.parentPath, entry.name)] = await readFile(join(entry.parentPath, entry.name), 'utf8')
  }
  return out
}

async function quietly<T>(run: () => Promise<T>): Promise<{ value: T; logged: string[] }> {
  const logged: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
  try { return { value: await run(), logged } } finally { console.error = original }
}

test('the real shape: one preset with four folders becomes four named projects', async () => {
  const kt = await folders('kt/api', 'kt/klangtech-army', 'kt/backoffice', 'kt/klangtech-moni-human')
  const original = await writeBot('bot-7a051385', kt, { futureField: { kept: true } })
  const report = await migrateFolderProjects(base, h)
  const list = await projects()
  expect(list.map(project => project.name)).toEqual(['api', 'backoffice', 'klangtech-army', 'klangtech-moni-human'])
  for (const project of list) expect(project.repos).toHaveLength(1)
  const real = await Promise.all(kt.map(path => realpath(path)))
  const stored = await readJson(botFile('bot-7a051385'))
  expect(stored.projects).toEqual(real.map(path => idFor(list, path)))
  expect(stored.futureField).toEqual({ kept: true })
  expect(report.created).toHaveLength(4)
  expect(report.bots).toEqual(['bot-7a051385'])
  expect(report.backup).not.toBeNull()
  expect(await readFile(join(report.backup!, 'bots', 'bot-7a051385.json'), 'utf8')).toBe(original)
  expect(await exists(policyFile())).toBe(false)
  expect(await exists(lockFile())).toBe(false)
})

test('running twice changes nothing', async () => {
  await writeBot('moni', await folders('kt/api', 'kt/army'))
  await writePolicy({ biz: [join(h, 'kt')] })
  await migrateFolderProjects(base, h)
  const before = await snapshot(base)
  expect(await migrateFolderProjects(base, h)).toEqual(EMPTY)
  expect(await snapshot(base)).toEqual(before)
})

test('two bots sharing a folder share one project', async () => {
  const [api] = await folders('kt/api')
  await writeBot('one', [api])
  await writeBot('two', [api])
  const report = await migrateFolderProjects(base, h)
  expect(report.created).toHaveLength(1)
  expect(report.reused).toEqual(report.created)
  expect(await botProjects('one')).toEqual(report.created)
  expect(await botProjects('two')).toEqual(report.created)
})

test('a personal bot’s copied folders map to the same projects as its preset', async () => {
  const kt = await folders('kt/api', 'kt/army')
  await writeBot('preset', kt)
  await writeBot('mine', kt, { kind: 'personal', presetId: 'preset', roles: [] })
  await migrateFolderProjects(base, h)
  expect(await botProjects('mine')).toEqual(await botProjects('preset'))
  expect(await projects()).toHaveLength(2)
})

test('a folder that no longer exists still becomes a project', async () => {
  const gone = join(h, 'kt', 'gone')
  await writeBot('moni', [gone])
  await migrateFolderProjects(base, h)
  const list = await projects()
  expect(list.map(project => [project.name, project.repos])).toEqual([['gone', [join(h, 'kt', 'gone')]]])
  expect(await botProjects('moni')).toEqual([list[0]!.id])
})

test('folders outside home, home itself and hidden folders are dropped and logged', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'skd-migration-outside-'))
  cleanup.push(outside)
  const [hidden] = await folders('.hidden/repo')
  const [api] = await folders('kt/api')
  const original = await writeBot('moni', [outside, h, hidden, api])
  const report = await migrateFolderProjects(base, h)
  expect(report.dropped).toEqual([
    { path: outside, reason: 'not inside your home folder' },
    { path: h, reason: 'your home folder itself' },
    { path: hidden!, reason: 'in a hidden folder' },
  ])
  expect(await botProjects('moni')).toEqual(report.created)
  expect(await readFile(join(report.backup!, 'bots', 'moni.json'), 'utf8')).toBe(original)
  const lines = migrationLog(report)
  for (const { path, reason } of report.dropped) expect(lines.filter(line => line === `projects: dropped ${path}: ${reason}`)).toHaveLength(1)
})

test('a link under home that points outside it is dropped', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'skd-migration-outside-'))
  cleanup.push(outside)
  const link = join(h, 'link')
  await symlink(outside, link)
  await writeBot('moni', [link])
  const report = await migrateFolderProjects(base, h)
  expect(report.dropped.map(entry => entry.path)).toEqual([link])
  expect(await botProjects('moni')).toEqual([])
  expect(await projects()).toEqual([])
})

test('a folder name over 40 characters is cut to fit', async () => {
  const name = 'my-company-internal-dashboard-frontend-ap'.padEnd(45, 'x')
  await writeBot('moni', await folders(name))
  await migrateFolderProjects(base, h)
  expect((await projects()).map(project => project.name)).toEqual([name.slice(0, 40)])
})

test('a cut name that is taken gets a suffix within 40 characters', async () => {
  const name = 'a'.repeat(45)
  const [other] = await folders('other')
  await seedProject(base, { name: name.slice(0, 40), repos: [other!] })
  await writeBot('moni', await folders(name))
  const report = await migrateFolderProjects(base, h)
  const made = (await projects()).find(project => project.id === report.created[0])!
  expect(made.name).toBe(`${'a'.repeat(38)} 2`)
  expect(made.name).toHaveLength(40)
})

test('names are unique ignoring case', async () => {
  const [other] = await folders('other')
  await seedProject(base, { name: 'API', repos: [other!] })
  await writeBot('moni', await folders('kt/api'))
  const report = await migrateFolderProjects(base, h)
  expect((await projects()).find(project => project.id === report.created[0])!.name).toBe('api 2')
})

test('a folder that can’t be saved is dropped and the rest still migrate', async () => {
  const [blank, ...good] = await folders('kt/   ', 'kt/api', 'kt/army', 'kt/web')
  await writeBot('moni', [blank, ...good])
  const report = await migrateFolderProjects(base, h)
  expect(report.dropped).toEqual([{ path: blank!, reason: 'its name can’t be a project name' }])
  expect((await projects()).map(project => project.name)).toEqual(['api', 'army', 'web'])
  expect(await botProjects('moni')).toHaveLength(3)
})

test('a folder whose name holds a line break is dropped, and its log line stays one line', async () => {
  const [bad, api] = await folders('kt/bad\nname', 'kt/api')
  await writeBot('moni', [bad, api])
  const report = await migrateFolderProjects(base, h)
  expect(report.dropped).toEqual([{ path: bad!, reason: 'its name holds a line break' }])
  expect(migrationLog(report).filter(line => line.startsWith('projects: dropped'))).toEqual([`projects: dropped ${join(h, 'kt', 'bad?name')}: its name holds a line break`])
})

test('role roots map to the projects under them and never widen', async () => {
  await writeBot('moni', await folders('kt/api', 'kt/army', 'kt-old/x', 'other/y'))
  await writePolicy({ biz: [join(h, 'kt')], po: [join(h, 'nothing')] })
  const report = await migrateFolderProjects(base, h)
  const list = await projects()
  const real = await realpath(h)
  const ids = (...names: string[]) => names.map(name => idFor(list, join(real, ...name.split('/')))).sort()
  expect([...await rolePolicy('biz')].sort()).toEqual(ids('kt/api', 'kt/army'))
  expect(await rolePolicy('po')).toEqual([])
  expect(report.roles).toEqual(['biz', 'po'])
  expect(report.dropped.map(entry => entry.path)).toEqual([join(h, 'nothing')])
  expect((await readJson(policyFile())).dev.terminal).toBe('off')
})

test('a role root that is a link isn’t mapped, and the log names the role and folder', async () => {
  await writeBot('moni', await folders('Work/api'))
  await symlink(join(h, 'Work'), join(h, 'wlink'))
  await writePolicy({ biz: [join(h, 'wlink')] })
  const { value: report, logged } = await quietly(() => migrateFolderProjects(base, h))
  expect(await rolePolicy('biz')).toEqual([])
  expect(report.roles).toEqual(['biz'])
  expect(logged.filter(line => line.includes('biz') && line.includes('wlink'))).toHaveLength(1)
})

test('a bot folder reached through a link isn’t granted to a role whose root holds only its real path', async () => {
  await folders('Work/api')
  await symlink(join(h, 'Work'), join(h, 'wlink'))
  await writeBot('moni', [join(h, 'wlink', 'api')])
  await writePolicy({ biz: [join(h, 'Work')] })
  await migrateFolderProjects(base, h)
  expect(await botProjects('moni')).toHaveLength(1)
  expect(await rolePolicy('biz')).toEqual([])
})

test('a project with one repo outside the root doesn’t map to it', async () => {
  const [api, web] = await folders('kt/api', 'web')
  await seedProject(base, { name: 'Mixed', repos: [await realpath(api!), await realpath(web!)] })
  await writeBot('moni', [])
  await writePolicy({ biz: [join(h, 'kt')] })
  await migrateFolderProjects(base, h)
  expect(await rolePolicy('biz')).toEqual([])
})

test('a run that stopped after rewriting the bot files still maps the role roots', async () => {
  const [api, army] = await folders('kt/api', 'kt/army')
  const one = await seedProject(base, { name: 'api', repos: [await realpath(api!)] })
  const two = await seedProject(base, { name: 'army', repos: [await realpath(army!)] })
  await writeBot('moni', [one.id, two.id])
  await writePolicy({ biz: [join(h, 'kt')] })
  const report = await migrateFolderProjects(base, h)
  expect([...await rolePolicy('biz')].sort()).toEqual([one.id, two.id].sort())
  expect(report.roles).toEqual(['biz'])
  expect(await botProjects('moni')).toEqual([one.id, two.id])
})

test('a run that stopped after writing the project files makes no duplicates', async () => {
  const kt = await folders('kt/api', 'kt/army')
  const seeded = await Promise.all(kt.map(async (path, index) => seedProject(base, { name: ['api', 'army'][index]!, repos: [await realpath(path)] })))
  await writeBot('moni', kt)
  await writePolicy({ biz: [join(h, 'kt')] })
  const report = await migrateFolderProjects(base, h)
  expect(report.created).toEqual([])
  expect(await projects()).toHaveLength(2)
  expect(await botProjects('moni')).toEqual(seeded.map(project => project.id))
  expect([...await rolePolicy('biz')].sort()).toEqual(seeded.map(project => project.id).sort())
})

test('a run that stopped after writing tool-policy.json still maps the bots', async () => {
  const kt = await folders('kt/api', 'kt/army')
  const seeded = await Promise.all(kt.map(async (path, index) => seedProject(base, { name: ['api', 'army'][index]!, repos: [await realpath(path)] })))
  await writeBot('moni', kt)
  const policy = await writePolicy({ biz: seeded.map(project => project.id) })
  await migrateFolderProjects(base, h)
  expect(await botProjects('moni')).toEqual(seeded.map(project => project.id))
  expect(await readFile(policyFile(), 'utf8')).toBe(policy)
})

test('a project write that fails stops the migration and leaves the bot files as they were', async () => {
  const original = await writeBot('moni', await folders('kt/api'))
  await writeFile(join(base, 'projects'), 'not a folder')
  await expect(migrateFolderProjects(base, h)).rejects.toThrow()
  expect(await readFile(botFile('moni'), 'utf8')).toBe(original)
  const [backup] = await readdir(join(base, 'backup'))
  expect(await readFile(join(base, 'backup', backup!, 'bots', 'moni.json'), 'utf8')).toBe(original)
  expect(await exists(lockFile())).toBe(false)
})

test('an unreadable bot file is left alone', async () => {
  await writeBot('moni', await folders('kt/api'))
  await writeFile(botFile('broken'), '{')
  await migrateFolderProjects(base, h)
  expect(await readFile(botFile('broken'), 'utf8')).toBe('{')
  expect(await botProjects('moni')).toHaveLength(1)
})

test('a dangling link and a folder named like a bot file are left alone, logged once each, and the rest migrate', async () => {
  await writeBot('moni', await folders('kt/api'))
  await symlink(join(base, 'nowhere.json'), botFile('dangling'))
  await mkdir(botFile('folder'))
  const { value: report, logged } = await quietly(() => migrateFolderProjects(base, h))
  expect(report.bots).toEqual(['moni'])
  expect(await botProjects('moni')).toHaveLength(1)
  expect(logged.filter(line => line.includes('dangling.json'))).toHaveLength(1)
  expect(logged.filter(line => line.includes('folder.json'))).toHaveLength(1)
  expect(await readdir(botFile('folder'))).toEqual([])
})

test('a bot file whose projects isn’t an array is left alone', async () => {
  const raw = await writeBot('odd', join(h, 'kt'))
  await writeBot('moni', await folders('kt/api'))
  await migrateFolderProjects(base, h)
  expect(await readFile(botFile('odd'), 'utf8')).toBe(raw)
})

test('an unreadable tool-policy.json is left alone', async () => {
  await writeBot('moni', await folders('kt/api'))
  await writeFile(policyFile(), '{')
  const { logged } = await quietly(() => migrateFolderProjects(base, h))
  expect(await readFile(policyFile(), 'utf8')).toBe('{')
  expect(logged.filter(line => line.includes('tool-policy.json'))).toHaveLength(1)
  expect(await botProjects('moni')).toHaveLength(1)
})

test('ids already in place are kept', async () => {
  const [api] = await folders('kt/api')
  await writeBot('moni', ['proj-aaaa1111', api])
  await migrateFolderProjects(base, h)
  expect(await botProjects('moni')).toEqual(['proj-aaaa1111', idFor(await projects(), await realpath(api!))])
})

test('two migrations at once make each project once', async () => {
  await writeBot('moni', await folders('kt/api', 'kt/army', 'kt/web', 'kt/docs'))
  await Promise.all([migrateFolderProjects(base, h), migrateFolderProjects(base, h)])
  const list = await projects()
  expect(list).toHaveLength(4)
  const ids = await botProjects('moni')
  expect(ids).toHaveLength(4)
  expect(ids.every(id => list.some(project => project.id === id))).toBe(true)
})

test('a lock left by a process that has exited is taken over', async () => {
  await writeBot('moni', await folders('kt/api'))
  const gone = Bun.spawn(['bun', '-e', ''])
  await gone.exited
  await writeFile(lockFile(), String(gone.pid))
  const report = await migrateFolderProjects(base, h, { pollMs: 50, maxMs: 2000 })
  expect(report.created).toHaveLength(1)
  expect(await exists(lockFile())).toBe(false)
})

test('a lock with no PID older than 2 seconds is taken over', async () => {
  await writeBot('moni', await folders('kt/api'))
  await writeFile(lockFile(), '')
  const old = new Date(Date.now() - 5000)
  await utimes(lockFile(), old, old)
  const report = await migrateFolderProjects(base, h, { pollMs: 50, maxMs: 2000 })
  expect(report.created).toHaveLength(1)
})

test('a lock held by a running process past the wait skips', async () => {
  const original = await writeBot('moni', await folders('kt/api'))
  await writeFile(lockFile(), String(process.pid))
  const report = await migrateFolderProjects(base, h, { pollMs: 50, maxMs: 300 })
  expect(report).toEqual({ ...EMPTY, skipped: true })
  expect(await readFile(botFile('moni'), 'utf8')).toBe(original)
  expect(await exists(join(base, 'projects'))).toBe(false)
  expect(await exists(lockFile())).toBe(true)
  expect(migrationLog(report)).toEqual(['projects: another start is migrating; skipped'])
})

test('a config folder with no bots folder is left alone', async () => {
  expect(await migrateFolderProjects(base, h)).toEqual(EMPTY)
  expect(await readdir(base)).toEqual([])
})

test('when only role grants change, the log still says where the backup is', async () => {
  const [api] = await folders('kt/api')
  await seedProject(base, { name: 'api', repos: [await realpath(api!)] })
  await writeBot('moni', [])
  await writePolicy({ biz: [join(h, 'kt')] })
  const report = await migrateFolderProjects(base, h)
  expect(migrationLog(report)).toEqual([`projects: mapped the folder grants of biz to named projects; backup in ${report.backup}`])
})

test('migrationLog names how many projects were made and where the backup is', async () => {
  await writeBot('moni', await folders('kt/api', 'kt/army'))
  const report = await migrateFolderProjects(base, h)
  expect(migrationLog(report)).toEqual([`projects: made 2 named projects from bot folders (1 bots); backup in ${report.backup}`])
})
