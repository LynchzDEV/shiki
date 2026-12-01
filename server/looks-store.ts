import { mkdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { configDir } from './secrets'
import { atomicJson } from './workflows'
import { shapeKind, shapeSchema, type Shape } from './look-shape'

export const MY_LOOKS_MAX = 24
export const PROMPT_MAX = 200

export class LooksFullError extends Error {
  constructor() { super(`You have ${MY_LOOKS_MAX} characters. Remove one first.`) }
}

const entrySchema = z.object({ kind: z.string(), shape: shapeSchema, prompt: z.string().max(PROMPT_MAX), createdAt: z.string().max(40) })
  .refine(entry => shapeKind(entry.shape) === entry.kind)
export type MyLook = z.infer<typeof entrySchema>
type Stored = { byUser: Record<string, unknown> }

const entriesOf = (raw: unknown): MyLook[] => Array.isArray(raw) ? raw.flatMap(entry => {
  const parsed = entrySchema.safeParse(entry)
  return parsed.success ? [parsed.data] : []
}) : []

const writesByFile = new Map<string, Promise<unknown>>()

export function createLooksStore(base = configDir()) {
  const root = join(base, 'looks')
  const file = join(root, 'mine.json')

  async function readStored(): Promise<Stored | null> {
    const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return '{}'; throw error })
    try {
      const parsed: unknown = JSON.parse(raw)
      const byUser = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).byUser : undefined
      return { byUser: typeof byUser === 'object' && byUser !== null && !Array.isArray(byUser) ? byUser as Record<string, unknown> : {} }
    } catch { return null }
  }

  async function list(key: string): Promise<MyLook[]> {
    return entriesOf((await readStored())?.byUser[key])
  }

  async function shapeOf(key: string, kind: string): Promise<Shape | null> {
    return (await list(key)).find(entry => entry.kind === kind)?.shape ?? null
  }

  function change<T>(key: string, edit: (mine: MyLook[]) => { mine: MyLook[]; result: T }): Promise<T> {
    const write = (writesByFile.get(file) ?? Promise.resolve()).then(async () => {
      const stored = await readStored()
      if (stored === null) {
        const aside = `${file}.bad-${Date.now()}`
        await rename(file, aside)
        console.error(`${file} could not be read, so it was moved to ${aside}`)
      }
      const byUser = stored?.byUser ?? {}
      const { mine, result } = edit(entriesOf(byUser[key]))
      await mkdir(root, { recursive: true, mode: 0o700 })
      await atomicJson(file, { byUser: { ...byUser, [key]: mine } })
      return result
    })
    writesByFile.set(file, write.catch(() => undefined))
    return write
  }

  function add(key: string, shape: Shape, prompt: string): Promise<MyLook> {
    const entry: MyLook = { kind: shapeKind(shape), shape, prompt: prompt.slice(0, PROMPT_MAX), createdAt: new Date().toISOString() }
    return change(key, mine => {
      const existing = mine.find(item => item.kind === entry.kind)
      if (existing) return { mine, result: existing }
      if (mine.length >= MY_LOOKS_MAX) throw new LooksFullError()
      return { mine: [entry, ...mine], result: entry }
    })
  }

  function remove(key: string, kind: string): Promise<boolean> {
    return change(key, mine => ({ mine: mine.filter(item => item.kind !== kind), result: mine.some(item => item.kind === kind) }))
  }

  return { list, shapeOf, add, remove }
}
export type LooksStore = ReturnType<typeof createLooksStore>
