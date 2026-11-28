import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Elysia } from 'elysia'
import { createBotStore, type Bot } from '../server/bots'
import { projectsRoutes } from '../server/routes/projects'
import { writeConfig } from '../server/secrets'
import { readPolicy, setReadProjects } from '../server/tool-policy'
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

const app = () => new Elysia().use(projectsRoutes({ knownDirectories: () => [] }))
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
