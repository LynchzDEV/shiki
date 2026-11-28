import { readFileSync, unlinkSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { DIR_MODE } from './secrets'

export const INSTANCE_LOCK_FILE = 'server.lock'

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

export async function takeInstanceLock(dir: string, pid = process.pid, alive: (pid: number) => boolean = pidAlive): Promise<InstanceLock> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE })
  const path = join(dir, INSTANCE_LOCK_FILE)
  const mine = JSON.stringify({ pid, startedAt: new Date().toISOString() })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(path, mine, { flag: 'wx', mode: 0o600 })
      return { ok: true, release: () => releaseIfMine(path, mine) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const holder = holderOf(await readFile(path, 'utf8').catch(() => ''))
    if (holder !== null && alive(holder)) return { ok: false, pid: holder }
    await unlink(path).catch(() => {})
  }
  return { ok: false, pid: holderOf(await readFile(path, 'utf8').catch(() => '')) ?? 0 }
}

function releaseIfMine(path: string, mine: string): void {
  try {
    if (readFileSync(path, 'utf8') === mine) unlinkSync(path)
  } catch {}
}
