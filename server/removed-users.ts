import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import { ROLES } from './bots'
import { configDir } from './secrets'
import { atomicJson } from './workflows'

export const USERS_REMOVED_FILE = 'users-removed.json'
export const RESETS_UNCONFIRMED_FILE = 'users-reset-unconfirmed.json'

const removedUserSchema = z.object({ name: z.string(), email: z.string(), role: z.enum(ROLES), removedAt: z.string(), unconfirmed: z.literal(true).optional() })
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

let writes: Promise<unknown> = Promise.resolve()

function written(file: string, base: string, next: () => Promise<unknown>): Promise<void> {
  const write = writes.then(async () => {
    await mkdir(base, { recursive: true, mode: 0o700 })
    await atomicJson(join(base, file), await next())
  })
  writes = write.catch(() => undefined)
  return write
}

const changeRemoved = (base: string, change: (entries: Record<string, RemovedUser>) => Record<string, RemovedUser>): Promise<void> =>
  written(USERS_REMOVED_FILE, base, async () => change(await readRemovedUsers(base)))

export const recordRemovedUser = (id: string, entry: RemovedUser, base = configDir()): Promise<void> => changeRemoved(base, entries => ({ ...entries, [id]: entry }))

export const forgetRemovedUser = (id: string, base = configDir()): Promise<void> => changeRemoved(base, ({ [id]: _kept, ...rest }) => rest)

export const confirmRemovedUser = (id: string, base = configDir()): Promise<void> => changeRemoved(base, entries => {
  const entry = entries[id]
  if (entry === undefined) return entries
  const { unconfirmed: _pending, ...confirmed } = entry
  return { ...entries, [id]: confirmed }
})


export async function readUnconfirmedResets(base = configDir()): Promise<Set<string>> {
  const parsed: unknown = await readFile(join(base, RESETS_UNCONFIRMED_FILE), 'utf8').then(JSON.parse).catch(() => [])
  return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [])
}

const changeResets = (base: string, change: (ids: Set<string>) => void): Promise<void> =>
  written(RESETS_UNCONFIRMED_FILE, base, async () => {
    const ids = await readUnconfirmedResets(base)
    change(ids)
    return [...ids]
  })

export const markResetUnconfirmed = (id: string, base = configDir()): Promise<void> => changeResets(base, ids => ids.add(id))

export const clearResetUnconfirmed = (id: string, base = configDir()): Promise<void> => changeResets(base, ids => ids.delete(id))
