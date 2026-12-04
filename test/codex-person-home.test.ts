import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { lstat, mkdir, mkdtemp, readlink, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { codexFolders, codexPersonFor, ensurePersonCodexHome } from '../server/codex-person-home'

let dir: string
let shared: string
let people: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mc-codex-person-'))
  shared = join(dir, 'shared-codex')
  people = join(dir, 'codex-people')
  await mkdir(join(shared, 'skills'), { recursive: true })
  await mkdir(join(shared, 'sessions'), { recursive: true })
  for (const name of ['auth.json', 'config.toml', 'AGENTS.md', 'history.jsonl']) await writeFile(join(shared, name), name)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('ensurePersonCodexHome', () => {
  test('gives a person their own Codex folder that shares the login, config, rules and skills but not sessions or history', async () => {
    const home = await ensurePersonCodexHome('u-3', { shared, people })
    expect(home).toBe(join(people, 'u-3'))
    expect((await stat(home!)).mode & 0o777).toBe(0o700)
    for (const name of ['auth.json', 'config.toml', 'AGENTS.md', 'skills']) expect(await readlink(join(home!, name))).toBe(join(shared, name))
    for (const name of ['sessions', 'history.jsonl']) expect(await lstat(join(home!, name)).catch(() => null)).toBeNull()
  })

  test('is safe to run again and skips what the shared folder lacks', async () => {
    await rm(join(shared, 'config.toml'))
    await ensurePersonCodexHome('u-3', { shared, people })
    const home = await ensurePersonCodexHome('u-3', { shared, people })
    expect(await readlink(join(home!, 'auth.json'))).toBe(join(shared, 'auth.json'))
    expect(await lstat(join(home!, 'config.toml')).catch(() => null)).toBeNull()
  })

  test('refuses a person id that could leave the folder', async () => {
    for (const person of ['../u-1', 'a/b', '', '.']) expect(await ensurePersonCodexHome(person, { shared, people })).toBeNull()
  })
})

describe('codexPersonFor', () => {
  test('team members get their own Codex folder; the server owner and team-mode-off terminals use the shared one', () => {
    expect(codexPersonFor('u-3', 'u-1')).toBe('u-3')
    expect(codexPersonFor('u-1', 'u-1')).toBeNull()
    expect(codexPersonFor(null, null)).toBeNull()
    expect(codexPersonFor(null, 'u-1')).toBeNull()
  })
})

describe('codexFolders', () => {
  test('are absolute even when the config folder or CODEX_HOME is given as a relative path, since terminals start in another folder', () => {
    const before = { config: process.env.SKD_CONFIG_DIR, codex: process.env.CODEX_HOME }
    Object.assign(process.env, { SKD_CONFIG_DIR: 'state', CODEX_HOME: 'codex' })
    try {
      const folders = codexFolders()
      expect([isAbsolute(folders.people), isAbsolute(folders.shared)]).toEqual([true, true])
    } finally {
      for (const [key, value] of [['SKD_CONFIG_DIR', before.config], ['CODEX_HOME', before.codex]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})
