import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync } from 'node:fs'
import { link, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { DIR_MODE } from './secrets'

export const INSTANCE_LOCK_FILE = 'server.lock'
const MAX_CLAIM_DEPTH = 4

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

const readRaw = (path: string): Promise<string | null> => readFile(path, 'utf8').catch(() => null)
const holderAt = async (path: string): Promise<number | null> => holderOf(await readRaw(path) ?? '')

export const takeoverClaim = (path: string, raw: string): string => `${path}.claim.${createHash('sha256').update(raw).digest('hex').slice(0, 16)}`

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

async function claimStale(path: string, raw: string, mine: string, alive: (pid: number) => boolean, depth = 0): Promise<string[] | null> {
  const claim = takeoverClaim(path, raw)
  if (await createdWith(claim, mine)) return [claim]
  const held = await readRaw(claim)
  if (held === null || depth >= MAX_CLAIM_DEPTH) return null
  const holder = holderOf(held)
  if (holder !== null && alive(holder)) return null
  const deeper = await claimStale(claim, held, mine, alive, depth + 1)
  return deeper === null ? null : [...deeper, claim]
}

export async function takeInstanceLock(dir: string, pid = process.pid, alive: (pid: number) => boolean = pidAlive): Promise<InstanceLock> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE })
  const path = join(dir, INSTANCE_LOCK_FILE)
  const mine = JSON.stringify({ pid, startedAt: new Date().toISOString() })
  const held = (): InstanceLock => ({ ok: true, release: () => releaseIfMine(path, mine) })
  const refused = async (): Promise<InstanceLock> => ({ ok: false, pid: await holderAt(path) ?? 0 })
  if (await createdWith(path, mine)) return held()
  const stale = await readRaw(path)
  if (stale === null) return await createdWith(path, mine) ? held() : refused()
  const holder = holderOf(stale)
  if (holder !== null && alive(holder)) return { ok: false, pid: holder }
  const claims = await claimStale(path, stale, mine, alive)
  if (claims === null) return refused()
  try {
    if (await readRaw(path) !== stale) return refused()
    const moved = `${path}.stale.${pid}`
    await rename(path, moved)
    await unlink(moved).catch(() => {})
    return await createdWith(path, mine) ? held() : refused()
  } finally {
    for (const claim of claims) await unlink(claim).catch(() => {})
  }
}

function releaseIfMine(path: string, mine: string): void {
  try {
    if (readFileSync(path, 'utf8') === mine) unlinkSync(path)
  } catch {}
}
