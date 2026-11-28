import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditAuth } from '../server/audit-log'
import { writeConfig } from '../server/secrets'
import { AUTH_FILE, DEFAULT_AUTH_PLUGIN, readTeamMode, setAsideBrokenTeamMode, writeTeamMode } from '../server/team-mode'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-team-mode-'))
  process.env.SKD_CONFIG_DIR = dir
})
afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(dir, { recursive: true, force: true })
})

const authPath = () => join(dir, AUTH_FILE)
const BROKEN = { on: true, plugin: null, firstAdmin: null, broken: true }

describe('team mode', () => {
  test('no auth.json reads as off with the auth plugin', async () => {
    expect(DEFAULT_AUTH_PLUGIN).toBe('auth')
    expect(await readTeamMode()).toEqual({ on: false, plugin: 'auth', firstAdmin: null, broken: false })
  })

  test('a corrupt auth.json reads as on and broken', async () => {
    await writeFile(authPath(), '{ on: tru')
    expect(await readTeamMode()).toEqual(BROKEN)
  })

  test('a corrupt auth.json keeps firstAdmin from a lenient read', async () => {
    await writeFile(authPath(), '{"on":true,"firstAdmin":"u-0123456789ab",')
    expect(await readTeamMode()).toEqual({ on: true, plugin: null, firstAdmin: 'u-0123456789ab', broken: true })
  })

  test('the lenient read takes the first firstAdmin with spaces around the colon', async () => {
    await writeFile(authPath(), '{"firstAdmin" :  "u-aaaaaaaaaaaa", "firstAdmin": "u-bbbbbbbbbbbb"')
    expect((await readTeamMode()).firstAdmin).toBe('u-aaaaaaaaaaaa')
  })

  test('a wrong shape reads as on and broken', async () => {
    await writeFile(authPath(), '{"on":"yes"}')
    expect(await readTeamMode()).toEqual(BROKEN)
  })

  test('an empty file and an off file with no plugin both read as on and broken', async () => {
    await writeFile(authPath(), '')
    expect(await readTeamMode()).toEqual(BROKEN)
    await writeFile(authPath(), '{"on":false}')
    expect(await readTeamMode()).toEqual(BROKEN)
  })

  test('a file that cannot be read reads as on and broken', async () => {
    await mkdir(authPath())
    expect(await readTeamMode()).toEqual(BROKEN)
  })

  test('a broken file is set aside', async () => {
    await writeFile(authPath(), '{ on: tru')
    expect(await setAsideBrokenTeamMode(dir, 1700000000000)).toBe(join(dir, 'auth.json.bad-1700000000000'))
    expect(await readFile(join(dir, 'auth.json.bad-1700000000000'), 'utf8')).toBe('{ on: tru')
    expect(await stat(authPath()).catch(() => null)).toBeNull()
  })

  test('a good file and a missing file are not set aside', async () => {
    expect(await setAsideBrokenTeamMode(dir, 1700000000000)).toBeNull()
    await writeTeamMode({ on: true, plugin: 'auth', firstAdmin: 'u-1' }, 'cli', dir)
    expect(await setAsideBrokenTeamMode(dir, 1700000000000)).toBeNull()
    expect(await readTeamMode(dir)).toEqual({ on: true, plugin: 'auth', firstAdmin: 'u-1', broken: false })
  })

  test('write then read round-trips and the file is 0600', async () => {
    const written = await writeTeamMode({ on: true, plugin: 'auth', firstAdmin: 'u-0123456789ab' }, 'u-0123456789ab', dir)
    expect(written).toEqual({ on: true, plugin: 'auth', firstAdmin: 'u-0123456789ab', broken: false })
    expect(await readTeamMode(dir)).toEqual(written)
    expect((await stat(authPath())).mode & 0o777).toBe(0o600)
    const raw = JSON.parse(await readFile(authPath(), 'utf8'))
    expect(raw).toMatchObject({ on: true, plugin: 'auth', firstAdmin: 'u-0123456789ab', changedBy: 'u-0123456789ab' })
    expect(Number.isNaN(Date.parse(raw.changedAt))).toBe(false)
  })

  test('writing chat home does not touch auth.json', async () => {
    await writeTeamMode({ on: true, plugin: 'auth', firstAdmin: 'u-1' }, 'cli')
    await writeConfig({ chatHome: dir })
    expect(await readTeamMode()).toEqual({ on: true, plugin: 'auth', firstAdmin: 'u-1', broken: false })
  })
})

describe('auth audit', () => {
  test('an auth audit line is chained', async () => {
    await auditAuth({ actor: 'cli', action: 'user.add', target: 'mai@kumo.co', result: 'ok' }, 1700000000000)
    await auditAuth({ actor: 'cli', action: 'user.add', target: 'mai@kumo.co', result: 'ok' }, 1700000001000)
    const lines = (await readFile(join(dir, 'queue-audit', '_auth.jsonl'), 'utf8')).trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]!)).toEqual({ at: 1700000000000, actor: 'cli', action: 'user.add', target: 'mai@kumo.co', result: 'ok', prev: '' })
    expect(JSON.parse(lines[1]!).prev).toBe(createHash('sha256').update(lines[0]!).digest('hex'))
  })
})
