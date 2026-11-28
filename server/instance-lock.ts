import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync } from 'node:fs'
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { DIR_MODE } from './secrets'

export const INSTANCE_LOCK_FILE = 'server.lock'
const TAKEOVER_FILE = `${INSTANCE_LOCK_FILE}.takeover`

export type InstanceLock = { ok: true; release(): void } | { ok: false; pid: number }

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function holderOf(raw: string): number | null {
  try {
    const pid = (JSON.parse(raw) as { pid?: unknown }).pid
    return Number.isInteger(pid) && (pid as number) > 0 ? pid as number : null
  } catch {
    return null
  }
}

const holderAt = async (path: string): Promise<number | null> => holderOf(await readFile(path, 'utf8').catch(() => ''))

async function createdWith(path: string, content: string): Promise<boolean> {
  const draft = `${path}.${randomUUID()}`
  await writeFile(draft, content, { flag: 'wx', mode: 0o600 })
  try {
    await link(draft, path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return false
  } finally {
    await unlink(draft).catch(() => {})
  }
}

async function takeOver(sentinel: string, pid: number, alive: (pid: number) => boolean): Promise<boolean> {
  const mine = JSON.stringify({ pid })
  if (await createdWith(sentinel, mine)) return true
  const owner = await holderAt(sentinel)
  if (owner !== null && alive(owner)) return false
  await unlink(sentinel).catch(() => {})
  return createdWith(sentinel, mine)
}

export async function takeInstanceLock(dir: string, pid = process.pid, alive: (pid: number) => boolean = pidAlive): Promise<InstanceLock> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE })
  const path = join(dir, INSTANCE_LOCK_FILE)
  const mine = JSON.stringify({ pid, startedAt: new Date().toISOString() })
  const held = (): InstanceLock => ({ ok: true, release: () => releaseIfMine(path, mine) })
  const refused = async (): Promise<InstanceLock> => ({ ok: false, pid: await holderAt(path) ?? 0 })
  if (await createdWith(path, mine)) return held()
  const holder = await holderAt(path)
  if (holder !== null && alive(holder)) return { ok: false, pid: holder }
  const sentinel = join(dir, TAKEOVER_FILE)
  if (!await takeOver(sentinel, pid, alive)) return refused()
  try {
    const still = await holderAt(path)
    if (still !== null && alive(still)) return { ok: false, pid: still }
    await unlink(path).catch(() => {})
    return await createdWith(path, mine) ? held() : refused()
  } finally {
    await unlink(sentinel).catch(() => {})
  }
}

function releaseIfMine(path: string, mine: string): void {
  try {
    if (readFileSync(path, 'utf8') === mine) unlinkSync(path)
  } catch {}
}
