import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import { ROLES } from './bots'
import { configDir } from './secrets'
import { atomicJson } from './workflows'

export const USERS_REMOVED_FILE = 'users-removed.json'

const removedUserSchema = z.object({ name: z.string(), email: z.string(), role: z.enum(ROLES), removedAt: z.string() })
export type RemovedUser = z.infer<typeof removedUserSchema>

export async function readRemovedUsers(base = configDir()): Promise<Record<string, RemovedUser>> {
  let raw: string
  try {
    raw = await readFile(join(base, USERS_REMOVED_FILE), 'utf8')
  } catch {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    console.error(`${USERS_REMOVED_FILE} could not be read; removed people show without their names`)
    return {}
  }
  const entries = typeof parsed === 'object' && parsed !== null ? Object.entries(parsed as Record<string, unknown>) : []
  return Object.fromEntries(entries.flatMap(([id, entry]) => {
    const checked = removedUserSchema.safeParse(entry)
    return checked.success ? [[id, checked.data]] : []
  }))
}

let removedWrites: Promise<unknown> = Promise.resolve()

export function recordRemovedUser(id: string, entry: RemovedUser, base = configDir()): Promise<void> {
  const write = removedWrites.then(async () => {
    await mkdir(base, { recursive: true, mode: 0o700 })
    await atomicJson(join(base, USERS_REMOVED_FILE), { ...await readRemovedUsers(base), [id]: entry })
  })
  removedWrites = write.catch(() => undefined)
  return write
}

