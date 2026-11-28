import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { checkRepo, createProjectStore, missingRepos, resolveProjects, safeRepoPath } from '../server/projects'
import { seedProject } from './support/projects'

let configDir: string
const cleanup: string[] = []

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-projects-config-'))
  process.env.SKD_CONFIG_DIR = configDir
})
afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true })
})

async function homeFolder(prefix = 'skd-projects-'): Promise<string> {
  const path = await mkdtemp(join(homedir(), prefix))
  cleanup.push(path)
  return path
}

async function repoUnder(parent: string, name: string): Promise<string> {
  const path = join(parent, name)
  await mkdir(join(path, '.git'), { recursive: true })
  return path
}

const fields = (name: string, repos = ['/h/u/api']) => ({ id: `p-${name.toLowerCase()}`, name, description: '', repos })

describe('project store', () => {
  test('list is empty with no projects folder', async () => {
    expect(await createProjectStore().list()).toEqual([])
  })

  test('save round-trips and list sorts by name ignoring case', async () => {
    const store = createProjectStore()
    for (const name of ['kchat', 'Army', 'eiz']) await store.save(fields(name))
    expect((await store.list()).map(project => project.name)).toEqual(['Army', 'eiz', 'kchat'])
    expect(await store.get('p-army')).toEqual(fields('Army'))
  })

  test('save rejects a 41-character name, a 201-character description, an empty repo list and a relative repo', async () => {
    const store = createProjectStore()
    await expect(store.save(fields('x'.repeat(41)))).rejects.toThrow()
    await expect(store.save({ ...fields('a'), description: 'x'.repeat(201) })).rejects.toThrow()
    await expect(store.save(fields('a', []))).rejects.toThrow()
    await expect(store.save(fields('a', ['api']))).rejects.toThrow()
  })

  test('save rejects a line break in the name and in the description', async () => {
    const store = createProjectStore()
    await expect(store.save(fields('a\nb'))).rejects.toThrow()
    await expect(store.save({ ...fields('a'), description: 'one\ntwo' })).rejects.toThrow()
  })

  test('a bad project file is skipped', async () => {
    await mkdir(join(configDir, 'projects'), { recursive: true })
    await writeFile(join(configDir, 'projects', 'broken.json'), '{')
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      expect(await createProjectStore().list()).toEqual([])
    } finally {
      console.error = original
    }
    expect(logged).toHaveLength(1)
    expect(String(logged[0]![0])).toContain('broken.json')
  })

  test('get refuses an id that isn’t an identifier', async () => {
    const store = createProjectStore()
    await writeFile(join(configDir, 'outside.json'), JSON.stringify(fields('Outside')))
    expect(await store.get('../outside')).toBeNull()
    await expect(store.remove('../x')).rejects.toThrow()
  })

  test('remove deletes the file', async () => {
    const store = createProjectStore()
    await store.save(fields('Army'))
    await store.remove('p-army')
    expect(await store.get('p-army')).toBeNull()
    expect(await store.list()).toEqual([])
  })
})

describe('safeRepoPath', () => {
  const cases: Array<[string, boolean]> = [
    ['/h/u/api', true],
    ['/h/u', false],
    ['/etc', false],
    ['/h/u/.config/x', false],
    ['/h/u/a/.worktree/b', false],
    ['/h/u/../x', false],
    ['/h/uu/api', false],
    ['api', false],
    ['/h/u/cfg', false],
    ['/h/u/cfg/x', false],
    ['/h/u/cfgx', true],
    ['/h/u/bad\nname', false],
  ]
  for (const [path, safe] of cases) test(`${path} is ${safe ? 'safe' : 'refused'}`, () => {
    expect(safeRepoPath(path, '/h/u', '/h/u/cfg')).toBe(safe)
  })

  test('a folder that holds the config folder is refused', () => {
    expect(safeRepoPath('/h/u/work', '/h/u', '/h/u/work/cfg')).toBe(false)
  })
})

describe('checkRepo', () => {
  test('checkRepo returns the real path of a repo under home', async () => {
    const repo = await repoUnder(await homeFolder(), 'api')
    expect(await checkRepo(repo, homedir())).toEqual({ ok: true, path: await realpath(repo) })
  })

  test('checkRepo refuses a relative path', async () => {
    expect(await checkRepo('.', homedir())).toEqual({ ok: false, error: ". isn't inside your home folder." })
  })

  test('checkRepo refuses a link to a folder outside home', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'skd-projects-outside-'))
    cleanup.push(outside)
    await mkdir(join(outside, '.git'))
    const link = join(await homeFolder(), 'outside-link')
    await symlink(outside, link)
    expect(await checkRepo(link, homedir())).toEqual({ ok: false, error: "outside-link isn't inside your home folder." })
  })

  test('checkRepo refuses a gone folder', async () => {
    const gone = join(await homeFolder(), 'gone')
    expect(await checkRepo(gone, homedir())).toEqual({ ok: false, error: 'gone no longer exists.' })
  })

  test('checkRepo refuses the home folder', async () => {
    expect(await checkRepo(homedir(), homedir())).toEqual({ ok: false, error: `${basename(homedir())} is your home folder.` })
  })

  test('checkRepo refuses a hidden folder', async () => {
    const repo = await repoUnder(await homeFolder('.skd-projects-hidden-'), 'repo')
    expect(await checkRepo(repo, homedir())).toEqual({ ok: false, error: 'repo is in a hidden folder.' })
  })

  test('checkRepo refuses the config folder', async () => {
    const config = await homeFolder('skd-projects-cfg-')
    await mkdir(join(config, '.git'))
    process.env.SKD_CONFIG_DIR = config
    expect(await checkRepo(config, homedir())).toEqual({ ok: false, error: `${basename(config)} holds Shikidan's settings.` })
  })

  test('checkRepo refuses a repo whose name holds a line break', async () => {
    const repo = await repoUnder(await homeFolder(), 'bad\nname')
    expect(await checkRepo(repo, homedir())).toEqual({ ok: false, error: 'A repo whose name holds a line break can’t be used.' })
  })

  test('checkRepo refuses a folder that isn’t a git repo', async () => {
    const plain = join(await homeFolder(), 'plain')
    await mkdir(plain)
    expect(await checkRepo(plain, homedir())).toEqual({ ok: false, error: "plain isn't a git repo." })
  })
})

describe('resolveProjects', () => {
  test('resolveProjects keeps id order, skips unknown ids and drops missing, outside, home, hidden and config repos', async () => {
    const base = await homeFolder('skd-projects-base-')
    const parent = await homeFolder()
    const good = await repoUnder(parent, 'good')
    const gone = await repoUnder(parent, 'gone')
    await seedProject(base, { id: 'A', name: 'A', repos: [good, gone] })
    await rm(gone, { recursive: true })
    const outside = await mkdtemp(join(tmpdir(), 'skd-projects-outside-'))
    cleanup.push(outside)
    const link = join(parent, 'link')
    await symlink(outside, link)
    const hidden = await repoUnder(await homeFolder('.skd-projects-hidden-'), 'repo')
    await writeFile(join(base, 'projects', 'B.json'), JSON.stringify({ id: 'B', name: 'B', description: '', repos: [link, homedir(), hidden, base] }))
    const resolved = await resolveProjects(['B', 'nope', 'A'], base)
    expect(resolved.map(project => project.id)).toEqual(['B', 'A'])
    expect(resolved[0]!.repos).toEqual([])
    expect(resolved[1]!.repos).toEqual([await realpath(good)])
  })

  test('a plain file listed as a repo by hand is dropped', async () => {
    const base = await homeFolder('skd-projects-base-')
    const parent = await homeFolder()
    const notes = join(parent, 'notes.txt')
    await writeFile(notes, 'not a repo')
    await seedProject(base, { id: 'A', name: 'A', repos: [notes] })
    expect((await resolveProjects(['A'], base))[0]!.repos).toEqual([])
  })

  test('missingRepos lists the repos resolution drops', async () => {
    const base = await homeFolder('skd-projects-base-')
    const parent = await homeFolder()
    const good = await repoUnder(parent, 'good')
    const gone = await repoUnder(parent, 'gone')
    const project = await seedProject(base, { id: 'A', name: 'A', repos: [good, gone] })
    await rm(gone, { recursive: true })
    expect(await missingRepos(project, base)).toEqual([gone])
  })
})
