import { afterEach, beforeEach, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { discoverRepos } from '../server/repo-discovery'

let root: string
const cleanup: string[] = []

beforeEach(async () => {
  root = await mkdtemp(join(homedir(), 'skd-discovery-'))
  cleanup.push(root)
})
afterEach(async () => {
  for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true })
})

async function repo(...parts: string[]): Promise<void> {
  await mkdir(join(root, ...parts, '.git'), { recursive: true })
}

const names = async (options = {}) => (await discoverRepos(root, options)).repos.map(found => found.name)

test('finds repos one to three levels down, sorted by name', async () => {
  for (const path of [['api'], ['org', 'army'], ['a', 'b', 'deep'], ['a', 'b', 'c', 'toodeep']]) await repo(...path)
  const found = await discoverRepos(root)
  expect(found.repos.map(entry => entry.name)).toEqual(['a/b/deep', 'api', 'org/army'])
  expect(found.repos[1]!.path).toBe(join(await realpath(root), 'api'))
  expect(found.truncated).toBe(false)
})

test('does not look inside a repo', async () => {
  await repo('api')
  await repo('api', 'packages', 'inner')
  expect(await names()).toEqual(['api'])
})

test('skips hidden folders, node_modules, vendor and links', async () => {
  await repo('.worktree', 'x')
  await repo('node_modules', 'y')
  await repo('vendor', 'z')
  const elsewhere = await mkdtemp(join(homedir(), 'skd-discovery-elsewhere-'))
  cleanup.push(elsewhere)
  await mkdir(join(elsewhere, '.git'))
  await symlink(elsewhere, join(root, 'link'))
  expect(await names()).toEqual([])
})

test('a folder whose name holds a line break is not offered', async () => {
  await repo('bad\nname')
  await repo('api')
  expect(await names()).toEqual(['api'])
})

test('a .git file counts as a repo', async () => {
  await mkdir(join(root, 'wt'))
  await writeFile(join(root, 'wt', '.git'), 'gitdir: /somewhere/else\n')
  expect(await names()).toEqual(['wt'])
})

test('the root being a repo gives only the root', async () => {
  await mkdir(join(root, '.git'))
  await repo('inner')
  expect(await discoverRepos(root)).toEqual({ repos: [{ name: basename(root), path: await realpath(root) }], truncated: false })
})

test('stops at the repo cap and says so', async () => {
  for (const name of ['r1', 'r2', 'r3', 'r4', 'r5']) await repo(name)
  const found = await discoverRepos(root, { maxRepos: 3 })
  expect(found.repos).toHaveLength(3)
  expect(found.truncated).toBe(true)
})

test('stops at the folder cap, counting every folder checked', async () => {
  for (let index = 0; index < 10; index++) await mkdir(join(root, `plain-${index}`))
  expect((await discoverRepos(root, { maxFolders: 5 })).truncated).toBe(true)
})

test('stops when the time budget is spent', async () => {
  await repo('api')
  let clock = 0
  expect((await discoverRepos(root, { budgetMs: 0, now: () => clock++ })).truncated).toBe(true)
})

test('a repo in a hidden Chat home is not offered', async () => {
  const hidden = await mkdtemp(join(homedir(), '.skd-discovery-hidden-'))
  cleanup.push(hidden)
  await mkdir(join(hidden, 'api', '.git'), { recursive: true })
  expect((await discoverRepos(hidden)).repos).toEqual([])
})

test('an unreadable folder is skipped', async () => {
  await repo('api')
  await repo('locked', 'inner')
  await chmod(join(root, 'locked'), 0o000)
  try {
    expect(await names()).toEqual(['api'])
  } finally {
    await chmod(join(root, 'locked'), 0o755)
  }
})
