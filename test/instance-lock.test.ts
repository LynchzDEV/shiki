import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { INSTANCE_LOCK_FILE, takeInstanceLock } from '../server/instance-lock'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skd-instance-lock-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const lockPath = () => join(dir, INSTANCE_LOCK_FILE)
const deadPid = (): number => {
  const child = Bun.spawnSync(['true'])
  return child.pid
}

test('the first server takes the lock with its pid and start time', async () => {
  const lock = await takeInstanceLock(dir, 4242, () => true)
  expect(lock.ok).toBe(true)
  const held = JSON.parse(await readFile(lockPath(), 'utf8'))
  expect(held.pid).toBe(4242)
  expect(typeof held.startedAt).toBe('string')
  expect((await stat(lockPath())).mode & 0o777).toBe(0o600)
})

test('a second server on the same config folder is refused while the first is alive', async () => {
  const first = await takeInstanceLock(dir, process.pid)
  expect(first.ok).toBe(true)
  const second = await takeInstanceLock(dir, process.pid + 1)
  expect(second).toEqual({ ok: false, pid: process.pid })
})

test('a lock left by a dead server is taken over', async () => {
  await writeFile(lockPath(), JSON.stringify({ pid: deadPid(), startedAt: '2026-11-01T00:00:00.000Z' }))
  const lock = await takeInstanceLock(dir, process.pid)
  expect(lock.ok).toBe(true)
  expect(JSON.parse(await readFile(lockPath(), 'utf8')).pid).toBe(process.pid)
})

test('an unreadable lock file is treated as stale', async () => {
  await writeFile(lockPath(), 'not json')
  expect((await takeInstanceLock(dir, process.pid)).ok).toBe(true)
})

test('releasing removes only our own lock', async () => {
  const lock = await takeInstanceLock(dir, process.pid)
  if (!lock.ok) throw new Error('expected the lock')
  lock.release()
  expect(await stat(lockPath()).catch(() => null)).toBeNull()
  await writeFile(lockPath(), JSON.stringify({ pid: 4242, startedAt: 'x' }))
  lock.release()
  expect(await stat(lockPath()).catch(() => null)).not.toBeNull()
})
