import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Elysia } from 'elysia'
import { resolveBotTurn } from '../server/bot-turn'
import { createBotStore, type Bot } from '../server/bots'
import { createJobManager, type JobManager, type JobRecord } from '../server/jobs'
import { projectsRoutes } from '../server/routes/projects'
import { readApiToken, writeConfig } from '../server/secrets'
import { decideTool } from '../server/tool-guard'
import { readPolicy, setReadProjects } from '../server/tool-policy'
import { PROJECT_REPOS_LOCKED, turnToken } from '../server/turn-tokens'
import { seedProject } from './support/projects'

let configDir: string
let kt: string
const cleanup: string[] = []

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-projects-routes-config-'))
  process.env.SKD_CONFIG_DIR = configDir
  kt = await mkdtemp(join(homedir(), 'skd-projects-routes-'))
  cleanup.push(configDir, kt)
})
afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true })
})

async function repo(name: string): Promise<string> {
  await mkdir(join(kt, name, '.git'), { recursive: true })
  return realpath(join(kt, name))
}

const noJobs = (): JobRecord | undefined => undefined
const app = (getJob: (id: string) => JobRecord | undefined = noJobs) => new Elysia().use(projectsRoutes({ knownDirectories: () => [], getJob }))
const send = (method: string, path: string, body?: unknown) => app().handle(new Request(`http://localhost${path}`, {
  method,
  headers: body === undefined ? {} : { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
}))

type Listed = { id: string; name: string; description: string; repos: string[]; missing: string[]; bots: Array<{ id: string; name: string }>; roles: string[] }
const listed = async (): Promise<Listed[]> => ((await (await send('GET', '/api/projects')).json()) as { projects: Listed[] }).projects

const bot = (overrides: Partial<Bot>): Bot => ({
  id: 'moni', name: 'moni bot', description: '', kind: 'preset', ownerId: 'owner', presetId: null, look: { kind: 'mochi', palette: 'mint' },
  engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: false, web: false },
  projects: [], roles: ['admin', 'biz'], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})

test('POST makes a project from repos under home and stores their real paths', async () => {
  const api = await repo('api')
  const response = await send('POST', '/api/projects', { name: 'KlangTech', description: 'Call center', repos: [join(kt, 'api'), join(kt, 'api')] })
  expect(response.status).toBe(200)
  const { project } = (await response.json()) as { project: Listed & { updatedAt: string } }
  expect(project).toMatchObject({ name: 'KlangTech', description: 'Call center', repos: [api] })
  expect(project.id).toMatch(/^proj-[0-9a-f]{8}$/)
  expect(project.updatedAt).toBeString()
  expect((await listed()).map(entry => entry.name)).toEqual(['KlangTech'])
})

test('a name already taken, ignoring case, is refused', async () => {
  const api = await repo('api')
  await seedProject(configDir, { name: 'KlangTech', repos: [api] })
  const response = await send('POST', '/api/projects', { name: 'klangtech', repos: [api] })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'A project with that name already exists.', field: 'name' })
})

test('names and descriptions are checked with plain messages', async () => {
  const api = await repo('api')
  const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
    [{ name: '  ', repos: [api] }, { error: 'Give the project a name.', field: 'name' }],
    [{ name: 'x'.repeat(41), repos: [api] }, { error: 'Names can be up to 40 characters.', field: 'name' }],
    [{ name: 'a\nb', repos: [api] }, { error: 'Names fit on one line.', field: 'name' }],
    [{ name: 'KT', description: 'x'.repeat(201), repos: [api] }, { error: 'Descriptions can be up to 200 characters.' }],
    [{ name: 'KT', description: 'one\ntwo', repos: [api] }, { error: 'Descriptions fit on one line.' }],
    [{ name: 'KT', repos: Array.from({ length: 51 }, (_, index) => join(kt, `r${index}`)) }, { error: 'A project can have up to 50 repos.' }],
  ]
  for (const [body, error] of cases) {
    const response = await send('POST', '/api/projects', body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual(error)
  }
})

test('a repo outside home is refused', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'skd-projects-routes-outside-'))
  cleanup.push(outside)
  const response = await send('POST', '/api/projects', { name: 'KT', repos: [outside] })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: `${basename(outside)} isn't inside your home folder.` })
})

test('a folder that isn’t a git repo is refused', async () => {
  await mkdir(join(kt, 'plain'))
  const response = await send('POST', '/api/projects', { name: 'KT', repos: [join(kt, 'plain')] })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: "plain isn't a git repo." })
})

test('no repos is refused', async () => {
  const response = await send('POST', '/api/projects', { name: 'KT', repos: [] })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'Tick at least one repo.' })
})

test('PUT renames without changing the id and keeps a repo that no longer exists', async () => {
  const api = await repo('api')
  const gone = await repo('gone')
  const project = await seedProject(configDir, { name: 'api', repos: [api, gone] })
  await rm(gone, { recursive: true })
  const response = await send('PUT', `/api/projects/${project.id}`, { name: 'KlangTech', repos: [api, gone] })
  expect(response.status).toBe(200)
  expect(((await response.json()) as { project: Listed }).project).toMatchObject({ id: project.id, name: 'KlangTech', repos: [api, gone] })
  expect((await listed())[0]).toMatchObject({ id: project.id, name: 'KlangTech', missing: [gone] })
})

test('PUT doesn’t keep a stored repo that is no longer safe, such as a hidden folder added by hand', async () => {
  const api = await repo('api')
  await mkdir(join(kt, '.secret', '.git'), { recursive: true })
  const hidden = await realpath(join(kt, '.secret'))
  const project = await seedProject(configDir, { name: 'api', repos: [api, hidden] })
  const response = await send('PUT', `/api/projects/${project.id}`, { name: 'KlangTech', repos: [api, hidden] })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: '.secret is in a hidden folder.' })
})

test('PUT refuses a new repo that doesn’t exist', async () => {
  const api = await repo('api')
  const project = await seedProject(configDir, { name: 'api', repos: [api] })
  const response = await send('PUT', `/api/projects/${project.id}`, { repos: [api, join(kt, 'nope')] })
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'nope no longer exists.' })
})

test('PUT of an unknown project is 404', async () => {
  const response = await send('PUT', '/api/projects/proj-nope', { name: 'X' })
  expect(response.status).toBe(404)
  expect(await response.json()).toEqual({ error: 'project not found' })
})

test('GET /api/projects lists missing repos, the bots using it and the roles that may read it', async () => {
  const api = await repo('api')
  const gone = await repo('gone')
  const project = await seedProject(configDir, { name: 'KlangTech', repos: [api, gone] })
  await rm(gone, { recursive: true })
  const store = createBotStore()
  await store.save(bot({ projects: [project.id] }))
  await store.save(bot({ id: 'mine', name: 'my moni', kind: 'personal', presetId: 'moni', roles: [], projects: [] }))
  await store.save(bot({ id: 'other', name: 'other bot', projects: [] }))
  await setReadProjects('biz', [project.id])
  const [entry] = await listed()
  expect(entry!.missing).toEqual([gone])
  expect(entry!.bots).toEqual([{ id: 'moni', name: 'moni bot' }, { id: 'mine', name: 'my moni' }])
  expect(entry!.roles).toEqual(['biz'])
})

test('GET /api/projects/repos lists repos under Chat home', async () => {
  await repo('api')
  await repo('army')
  await writeConfig({ chatHome: kt })
  const body = (await (await send('GET', '/api/projects/repos')).json()) as { home: string; repos: Array<{ name: string; path: string }>; truncated: boolean }
  expect(body.home).toBe(kt)
  expect(body.repos.map(entry => entry.name)).toEqual(['api', 'army'])
  expect(body.truncated).toBe(false)
})

test('with no Chat home the repos list is empty', async () => {
  expect(await (await send('GET', '/api/projects/repos')).json()).toEqual({ home: null, repos: [], truncated: false })
})

test('DELETE takes the project off every bot and role, then removes it', async () => {
  const api = await repo('api')
  const project = await seedProject(configDir, { name: 'KlangTech', repos: [api] })
  const keep = await seedProject(configDir, { name: 'Other', repos: [api] })
  await createBotStore().save(bot({ projects: [project.id, keep.id] }))
  await setReadProjects('biz', [keep.id, project.id])
  const response = await send('DELETE', `/api/projects/${project.id}`)
  expect(await response.json()).toEqual({ ok: true, removedFrom: [{ id: 'moni', name: 'moni bot' }] })
  expect((await createBotStore().get('moni'))!.projects).toEqual([keep.id])
  expect((await readPolicy()).biz.readProjects).toEqual([keep.id])
  expect((await listed()).map(entry => entry.id)).toEqual([keep.id])
})

test('DELETE of an unknown project is 404', async () => {
  for (const id of ['proj-nope', '..%2Fx']) {
    const response = await send('DELETE', `/api/projects/${id}`)
    expect(response.status).toBe(404)
  }
})

describe('bot turn tokens', () => {
  let manager: JobManager
  let turn: string
  let api: string
  let payroll: string
  beforeEach(async () => {
    api = await repo('api')
    payroll = await repo('payroll')
    await createBotStore().save(bot({}))
    manager = createJobManager()
    const created = await manager.createJob({ purpose: 'chat', bot: 'moni', engine: 'claude', cwd: kt, prompt: 'hi', label: 'Chat' }, () => ({ cmd: 'sleep', args: ['30'], env: {} }))
    if (!created.ok) throw new Error(created.error)
    turn = created.job.id
  })
  afterEach(async () => { await manager.killJob(turn).catch(() => {}) })

  const sendAs = async (method: string, path: string, body?: unknown) => app(manager.getJob).handle(new Request(`http://localhost${path}`, {
    method,
    headers: { authorization: `Bearer ${turnToken(turn, await readApiToken())}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }))
  const expectLocked = async (response: Response) => {
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: PROJECT_REPOS_LOCKED })
  }

  test('a bot can make a project, since a new project grants nothing', async () => {
    const response = await sendAs('POST', '/api/projects', { name: 'Payroll', repos: [payroll] })
    expect(response.status).toBe(200)
    expect((await listed()).map(entry => entry.name)).toEqual(['Payroll'])
  })

  test('a bot can rename and describe a project, even when it sends the repos back unchanged', async () => {
    const project = await seedProject(configDir, { name: 'API', repos: [api] })
    const response = await sendAs('PUT', `/api/projects/${project.id}`, { name: 'Core API', description: 'The call center API', repos: [api] })
    expect(response.status).toBe(200)
    expect(await listed()).toMatchObject([{ name: 'Core API', description: 'The call center API', repos: [api] }])
  })

  test("a bot can't add a repo to a project", async () => {
    const project = await seedProject(configDir, { name: 'API', repos: [api] })
    await expectLocked(await sendAs('PUT', `/api/projects/${project.id}`, { repos: [api, payroll] }))
    expect((await listed())[0]!.repos).toEqual([api])
  })

  test("a bot can't remove a repo from a project", async () => {
    const project = await seedProject(configDir, { name: 'API', repos: [api, payroll] })
    await expectLocked(await sendAs('PUT', `/api/projects/${project.id}`, { repos: [api] }))
    expect((await listed())[0]!.repos).toEqual([api, payroll])
  })

  test("a bot can't remove a project", async () => {
    const project = await seedProject(configDir, { name: 'API', repos: [api] })
    await createBotStore().save(bot({ projects: [project.id] }))
    await setReadProjects('biz', [project.id])
    await expectLocked(await sendAs('DELETE', `/api/projects/${project.id}`))
    expect((await listed()).map(entry => entry.id)).toEqual([project.id])
    expect((await createBotStore().get('moni'))!.projects).toEqual([project.id])
    expect((await readPolicy()).biz.readProjects).toEqual([project.id])
  })

  test("a bot can't merge projects by moving one project's repos into another and removing it", async () => {
    const kept = await seedProject(configDir, { name: 'API', repos: [api] })
    const merged = await seedProject(configDir, { name: 'Payroll', repos: [payroll] })
    await expectLocked(await sendAs('PUT', `/api/projects/${kept.id}`, { name: 'KlangTech', repos: [api, payroll] }))
    await expectLocked(await sendAs('DELETE', `/api/projects/${merged.id}`))
    expect(await listed()).toMatchObject([{ name: 'API', repos: [api] }, { name: 'Payroll', repos: [payroll] }])
  })

  test("Biz still can't read payroll after a bot tries to add it to a project Biz may read", async () => {
    const project = await seedProject(configDir, { name: 'API', repos: [api] })
    await createBotStore().save(bot({ id: 'reader', name: 'Reader', projects: [project.id] }))
    await setReadProjects('biz', [project.id])
    await writeFile(join(payroll, 'salaries.csv'), 'name,pay\n')
    await expectLocked(await sendAs('PUT', `/api/projects/${project.id}`, { repos: [api, payroll] }))
    const bizTurn = await resolveBotTurn(configDir, 'reader', api, undefined, 'biz')
    expect(bizTurn?.guard).not.toBeNull()
    expect((await decideTool(bizTurn!.guard!, 'Read', { file_path: join(payroll, 'salaries.csv') })).decision).toBe('deny')
    expect((await decideTool(bizTurn!.guard!, 'Read', { file_path: join(api, '.git') })).decision).not.toBe('deny')
    expect((await send('PUT', `/api/projects/${project.id}`, { repos: [api, payroll] })).status).toBe(200)
    const widened = await resolveBotTurn(configDir, 'reader', api, undefined, 'biz')
    expect((await decideTool(widened!.guard!, 'Read', { file_path: join(payroll, 'salaries.csv') })).decision).not.toBe('deny')
  })
})
