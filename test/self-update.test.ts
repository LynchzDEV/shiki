import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { ALREADY_UPDATING, createSelfUpdate, NOT_WAITING, NOTHING_TO_UPDATE, REF_SHAPE, type SelfUpdateDeps } from '../server/self-update'
import { gitIn, guardBoot, readMarker } from '../scripts/update-guard'

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main']
const dirs: string[] = []

async function git(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(['git', ...IDENTITY, ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`)
  return out.trim()
}

async function commit(cwd: string, file: string, text: string, title: string): Promise<string> {
  await writeFile(join(cwd, file), text)
  await git(cwd, 'add', file)
  await git(cwd, 'commit', '-q', '-m', title)
  return git(cwd, 'rev-parse', 'HEAD')
}

async function repos() {
  const root = await mkdtemp(join(tmpdir(), 'skd-update-'))
  dirs.push(root)
  const remote = join(root, 'remote.git'), dev = join(root, 'dev'), served = join(root, 'served')
  await git(root, 'init', '-q', '--bare', remote)
  await git(root, 'clone', '-q', remote, dev)
  await commit(dev, 'app.txt', 'one', 'first')
  await git(dev, 'push', '-q', 'origin', 'HEAD:main')
  await git(root, 'clone', '-q', '--branch', 'main', remote, served)
  await writeFile(join(root, 'guard-source.ts'), '// guard')
  return { root, remote, dev, served, marker: join(root, 'update.json') }
}

type Harness = { exits: number; releases: number; installs: number; running: string[] }

function updater(served: string, marker: string, overrides: Partial<SelfUpdateDeps> = {}) {
  const h: Harness = { exits: 0, releases: 0, installs: 0, running: [] }
  const update = createSelfUpdate({
    repoDir: served,
    ref: 'origin/main',
    configDir: dirname(marker),
    guardSource: join(dirname(marker), 'guard-source.ts'),
    supervised: true,
    runningTurns: () => h.running,
    release: () => { h.releases += 1 },
    exit: () => { h.exits += 1 },
    install: async () => { h.installs += 1; return { ok: true, out: '' } },
    pollMs: 5,
    ...overrides,
  })
  return { update, h }
}

const settle = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5)
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('self-update', () => {
  test('is off when no ref is configured', async () => {
    const { served, marker } = await repos()
    const { update } = updater(served, marker, { ref: null })
    expect((await update.check()).phase).toBe('off')
  })

  test('says current when nothing is new, and lists new commits newest first', async () => {
    const { dev, served, marker } = await repos()
    const { update } = updater(served, marker)
    expect((await update.check()).phase).toBe('current')
    await commit(dev, 'app.txt', 'two', 'second')
    await commit(dev, 'app.txt', 'three', 'third')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const status = await update.check()
    expect(status.phase).toBe('available')
    expect(status.changes.map(change => change.title)).toEqual(['third', 'second'])
  })

  test('says it can’t check when the remote is unreachable', async () => {
    const { remote, served, marker } = await repos()
    await rm(remote, { recursive: true, force: true })
    const { update } = updater(served, marker)
    const status = await update.check()
    expect(status.phase).toBe('cant-check')
    expect(status.reason).toContain('Can’t reach origin')
  })

  test('refuses a copy with uncommitted changes or commits of its own', async () => {
    const { dev, served, marker } = await repos()
    await commit(dev, 'app.txt', 'two', 'second')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    await writeFile(join(served, 'app.txt'), 'edited here')
    const { update } = updater(served, marker)
    expect((await update.check()).phase).toBe('blocked')
    await git(served, 'checkout', '-q', '--', 'app.txt')
    await commit(served, 'local.txt', 'mine', 'local only')
    const status = await update.check()
    expect(status.phase).toBe('blocked')
    expect(status.reason).toContain('1 commit(s)')
  })

  test('waits for running replies, then moves the copy, writes the marker and exits', async () => {
    const { dev, served, marker } = await repos()
    const to = await commit(dev, 'app.txt', 'two', 'second')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const from = await git(served, 'rev-parse', 'HEAD')
    const { update, h } = updater(served, marker)
    h.running = ['Aiko · Shiki']
    await update.apply()
    expect(update.holding()).toBe(true)
    expect(update.status().phase).toBe('waiting')
    expect(update.status().waitingFor).toEqual(['Aiko · Shiki'])
    await Bun.sleep(30)
    expect(await git(served, 'rev-parse', 'HEAD')).toBe(from)
    h.running = []
    await settle(() => h.exits > 0)
    expect(h.exits).toBe(1)
    expect(await git(served, 'rev-parse', 'HEAD')).toBe(to)
    expect(await readMarker(marker)).toMatchObject({ from, to })
    expect(await readFile(join(dirname(marker), 'update-guard.ts'), 'utf8')).toBe('// guard')
    expect(h.installs).toBe(0)
    expect(update.status().phase).toBe('restarting')
  })

  test('saves the running version’s rollback guard, not the one the update brings', async () => {
    const { dev, served, marker } = await repos()
    await commit(dev, 'guard.ts', 'old guard', 'guard')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    await git(served, 'pull', '-q', '--ff-only')
    await commit(dev, 'guard.ts', 'broken guard', 'break guard')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const { update, h } = updater(served, marker, { guardSource: join(served, 'guard.ts') })
    await update.apply()
    await settle(() => h.exits > 0)
    expect(await readFile(join(served, 'guard.ts'), 'utf8')).toBe('broken guard')
    expect(await readFile(join(dirname(marker), 'update-guard.ts'), 'utf8')).toBe('old guard')
  })

  test('installs packages only when package.json or bun.lock changed', async () => {
    const { dev, served, marker } = await repos()
    await commit(dev, 'package.json', '{"name":"x"}', 'deps')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const { update, h } = updater(served, marker)
    await update.apply()
    await settle(() => h.exits > 0)
    expect(h.installs).toBe(1)
  })

  test('a failed install undoes the update and lets held messages go', async () => {
    const { dev, served, marker } = await repos()
    await commit(dev, 'bun.lock', 'lock', 'deps')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const from = await git(served, 'rev-parse', 'HEAD')
    const { update, h } = updater(served, marker, { install: async () => ({ ok: false, out: 'network down' }) })
    await update.apply()
    await settle(() => update.status().phase === 'failed')
    expect(update.status().reason).toContain('network down')
    expect(await git(served, 'rev-parse', 'HEAD')).toBe(from)
    expect(update.holding()).toBe(false)
    expect(h.releases).toBe(1)
    expect(h.exits).toBe(0)
    expect(await readMarker(marker)).toBeNull()
  })

  test('cancel stops waiting and lets held messages go', async () => {
    const { dev, served, marker } = await repos()
    await commit(dev, 'app.txt', 'two', 'second')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const from = await git(served, 'rev-parse', 'HEAD')
    const { update, h } = updater(served, marker)
    h.running = ['busy']
    await update.apply()
    update.cancel()
    expect(update.holding()).toBe(false)
    expect(update.status().phase).toBe('available')
    expect(h.releases).toBe(1)
    h.running = []
    await Bun.sleep(30)
    expect(h.exits).toBe(0)
    expect(await git(served, 'rev-parse', 'HEAD')).toBe(from)
    expect(() => update.cancel()).toThrow(NOT_WAITING)
  })

  test('refuses to apply when there is nothing new', async () => {
    const { served, marker } = await repos()
    const { update } = updater(served, marker)
    await expect(update.apply()).rejects.toThrow(NOTHING_TO_UPDATE)
  })

  test('without a service manager it asks for a restart instead of exiting', async () => {
    const { dev, served, marker } = await repos()
    await commit(dev, 'app.txt', 'two', 'second')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const { update, h } = updater(served, marker, { supervised: false })
    await update.apply()
    await settle(() => update.status().phase === 'restart-needed')
    expect(h.exits).toBe(0)
    expect(update.holding()).toBe(false)
    expect(h.releases).toBe(1)
    await expect(update.apply()).rejects.toThrow(ALREADY_UPDATING)
  })

  test('after a restart it reports the update, or a rollback, and clears the marker', async () => {
    const { dev, served, marker } = await repos()
    const from = await git(served, 'rev-parse', 'HEAD')
    const to = await commit(dev, 'app.txt', 'two', 'second')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    await git(served, 'fetch', '-q')
    await git(served, 'merge', '-q', '--ff-only', 'origin/main')
    await writeFile(marker, JSON.stringify({ from, to, at: 1 }))
    const { update } = updater(served, marker)
    await update.booted()
    expect(update.status().lastUpdate).toMatchObject({ from, to, result: 'updated' })
    expect(await readMarker(marker)).not.toBeNull()
    await update.confirmBoot()
    expect(await readMarker(marker)).toBeNull()

    await git(served, 'reset', '-q', '--hard', from)
    await writeFile(marker, JSON.stringify({ from, to, at: 2 }))
    const again = updater(served, marker).update
    await again.booted()
    expect(again.status().lastUpdate?.result).toBe('rolled-back')
    await again.confirmBoot()
    expect(await readFile(marker, 'utf8').catch(() => null)).toBeNull()
  })

  test('the boot guard lets a new version try twice, then puts the previous one back', async () => {
    const { dev, served, marker } = await repos()
    const from = await git(served, 'rev-parse', 'HEAD')
    const to = await commit(dev, 'bun.lock', 'lock', 'broken')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    await git(served, 'fetch', '-q')
    await git(served, 'merge', '-q', '--ff-only', 'origin/main')
    await writeFile(marker, JSON.stringify({ from, to, at: 1 }))
    let installs = 0
    const deps = { markerPath: marker, git: gitIn(served), install: async () => { installs += 1; return { ok: true, out: '' } } }
    expect(await guardBoot(deps)).toBe('trying')
    expect(await guardBoot(deps)).toBe('trying')
    expect(await git(served, 'rev-parse', 'HEAD')).toBe(to)
    expect(await guardBoot(deps)).toBe('rolled-back')
    expect(await git(served, 'rev-parse', 'HEAD')).toBe(from)
    expect(installs).toBe(1)
    const { update } = updater(served, marker)
    await update.booted()
    expect(update.status().lastUpdate?.result).toBe('rolled-back')
  })

  test('the boot guard leaves a copy someone moved or edited by hand alone, and drops the marker', async () => {
    const { dev, served, marker } = await repos()
    const head = await git(served, 'rev-parse', 'HEAD')
    const keep = { markerPath: marker, git: gitIn(served), install: async () => ({ ok: true, out: '' }) }
    await writeFile(marker, JSON.stringify({ from: head, to: 'f'.repeat(40), at: 1, boots: 5 }))
    expect(await guardBoot(keep)).toBe('moved-by-hand')
    expect(await git(served, 'rev-parse', 'HEAD')).toBe(head)
    expect(await readMarker(marker)).toBeNull()
    const to = await commit(dev, 'app.txt', 'two', 'second')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    await git(served, 'fetch', '-q')
    await git(served, 'merge', '-q', '--ff-only', 'origin/main')
    await writeFile(join(served, 'app.txt'), 'hand fix')
    await writeFile(marker, JSON.stringify({ from: head, to, at: 1, boots: 5 }))
    expect(await guardBoot(keep)).toBe('moved-by-hand')
    expect(await readFile(join(served, 'app.txt'), 'utf8')).toBe('hand fix')
  })

  test('a marker that does not name two commits is ignored', async () => {
    const { served, marker } = await repos()
    await writeFile(marker, JSON.stringify({ from: '--hard', to: 'x', at: 1, boots: 9 }))
    expect(await guardBoot({ markerPath: marker, git: gitIn(served), install: async () => ({ ok: true, out: '' }) })).toBe('no-update')
  })

  test('a check that lands during an update leaves it alone, and a second apply is refused', async () => {
    const { dev, served, marker } = await repos()
    await commit(dev, 'app.txt', 'two', 'second')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const { update, h } = updater(served, marker)
    h.running = ['busy']
    const late = update.check()
    const [applied, second] = await Promise.allSettled([update.apply(), update.apply()])
    await late
    expect(applied.status).toBe('fulfilled')
    expect(second.status).toBe('rejected')
    expect(update.status().phase).toBe('waiting')
    await update.check()
    expect(update.status().phase).toBe('waiting')
    update.cancel()
    expect(update.holding()).toBe(false)
  })

  test('a failure after the merge puts the old commit back and lets messages go', async () => {
    const { dev, served, marker } = await repos()
    await commit(dev, 'package.json', '{}', 'deps')
    await git(dev, 'push', '-q', 'origin', 'HEAD:main')
    const from = await git(served, 'rev-parse', 'HEAD')
    const { update, h } = updater(served, marker, { install: async () => { throw new Error('spawn failed') } })
    await update.apply()
    await settle(() => update.status().phase === 'failed')
    expect(update.status().reason).toContain('spawn failed')
    expect(update.status().reason).toContain('undone')
    expect(await git(served, 'rev-parse', 'HEAD')).toBe(from)
    expect(update.holding()).toBe(false)
    expect(h.releases).toBe(1)
    expect(await readMarker(marker)).toBeNull()
  })

  test('a ref without a remote says how to name one', async () => {
    const { served, marker } = await repos()
    const { update } = updater(served, marker, { ref: 'main' })
    const status = await update.check()
    expect(status.phase).toBe('cant-check')
    expect(status.reason).toBe(REF_SHAPE)
  })

  test('confirming the boot keeps a marker a newer update wrote', async () => {
    const { served, marker } = await repos()
    const head = await git(served, 'rev-parse', 'HEAD')
    await writeFile(marker, JSON.stringify({ from: head, to: head, at: 1 }))
    const { update } = updater(served, marker)
    await update.booted()
    await writeFile(marker, JSON.stringify({ from: head, to: head, at: 2 }))
    await update.confirmBoot()
    expect(await readMarker(marker)).toMatchObject({ at: 2 })
  })

  test('the boot guard does nothing without an update', async () => {
    const { served, marker } = await repos()
    expect(await guardBoot({ markerPath: marker, git: gitIn(served), install: async () => ({ ok: true, out: '' }) })).toBe('no-update')
  })
})
