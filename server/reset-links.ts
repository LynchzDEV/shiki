import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import { configDir } from './secrets'
import { atomicJson } from './workflows'

export const RESET_LINKS_FILE = 'reset-links.json'
export const LINK_LIFETIME_MS = { reset: 30 * 60_000, invite: 7 * 24 * 60 * 60_000 } as const
export type LinkKind = keyof typeof LINK_LIFETIME_MS

const entrySchema = z.object({ userId: z.string().min(1), epoch: z.number().int().nonnegative(), kind: z.enum(['reset', 'invite']), expiresAt: z.number() })
export type ResetLink = z.infer<typeof entrySchema>
type Entries = Record<string, ResetLink>

export type ResetLinks = {
  issue(userId: string, epoch: number, kind: LinkKind): Promise<string>
  consume(token: string): Promise<ResetLink | null>
}

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex')

export function createResetLinks(clock: () => number = Date.now, base: () => string = configDir): ResetLinks {
  const file = () => join(base(), RESET_LINKS_FILE)
  let queue: Promise<unknown> = Promise.resolve()

  async function read(): Promise<Entries> {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(file(), 'utf8'))
    } catch {
      return {}
    }
    const entries = typeof parsed === 'object' && parsed !== null ? Object.entries(parsed as Record<string, unknown>) : []
    return Object.fromEntries(entries.flatMap(([hash, entry]) => {
      const checked = entrySchema.safeParse(entry)
      return checked.success && checked.data.expiresAt > clock() ? [[hash, checked.data]] : []
    }))
  }

  function change<T>(work: (entries: Entries) => { entries: Entries; result: T }): Promise<T> {
    const run = queue.then(async () => {
      const { entries, result } = work(await read())
      await mkdir(base(), { recursive: true, mode: 0o700 })
      await atomicJson(file(), entries)
      return result
    })
    queue = run.catch(() => undefined)
    return run
  }

  return {
    issue: (userId, epoch, kind) => change(entries => {
      const token = randomBytes(32).toString('base64url')
      const kept = Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry.userId !== userId))
      return { entries: { ...kept, [hashOf(token)]: { userId, epoch, kind, expiresAt: clock() + LINK_LIFETIME_MS[kind] } }, result: token }
    }),
    consume: token => change(entries => {
      const hash = hashOf(token)
      const { [hash]: found, ...rest } = entries
      return { entries: rest, result: found ?? null }
    }),
  }
}
