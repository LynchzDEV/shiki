import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z, ZodError } from 'zod'

import { ROLES, ROLE_NAMES, botUsableBy, type ResolvedBot, type Role } from './bots'
import { configDir } from './secrets'
import { atomicJson } from './workflows'

export const GROUP_MIN_BOTS = 2
export const GROUP_MAX_BOTS = 8
export const GROUP_NAME_MAX = 80
export const GROUP_ID = /^g-[0-9a-f]{12}$/
export const GROUP_NAME_LENGTH = `A group name is 1-${GROUP_NAME_MAX} characters.`

const groupSchema = z.object({
  id: z.string().regex(GROUP_ID),
  name: z.string().trim().min(1).max(GROUP_NAME_MAX),
  bots: z.array(z.string().min(1).max(64)).min(GROUP_MIN_BOTS).max(GROUP_MAX_BOTS),
  lead: z.string().min(1).max(64),
  people: z.array(z.string().min(1).max(200)).max(100),
  role: z.enum(ROLES),
  owner: z.string().min(1).max(200).nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type Group = z.infer<typeof groupSchema>
export type NewGroup = { name?: string; bots: string[]; people?: string[] }
export type GroupPatch = { name?: string; bots?: string[]; lead?: string; people?: string[] }
export type RemovedGroup = { name: string; removedAt: number }

export class GroupError extends Error {}

const removedSchema = z.object({ name: z.string(), removedAt: z.number() })
const unique = (ids: readonly string[]): string[] => [...new Set(ids)]

export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

export function defaultGroupName(names: readonly string[]): string {
  return names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : joinNames(names)
}

type CheckDeps = {
  bot(id: string): Promise<ResolvedBot | { unavailable: string; name?: string }>
  person(id: string): Promise<{ name: string; role: Role } | null>
  team: boolean
}

export async function checkGroup(group: Pick<Group, 'bots' | 'lead' | 'people' | 'role'>, deps: CheckDeps): Promise<string | null> {
  if (group.bots.length < GROUP_MIN_BOTS) return 'Pick two or more bots.'
  if (group.bots.length > GROUP_MAX_BOTS) return `A group holds up to ${GROUP_MAX_BOTS} bots.`
  for (const id of group.bots) {
    const bot = await deps.bot(id)
    if ('unavailable' in bot) return `${ROLE_NAMES[group.role]} can’t use ${bot.name ?? id}.`
    if (bot.kind === 'personal') return 'A personal bot can’t join a group.'
    if (!botUsableBy(bot, group.role)) return `${ROLE_NAMES[group.role]} can’t use ${bot.name}.`
  }
  if (!group.bots.includes(group.lead)) return 'The lead must be one of the group’s bots.'
  if (!deps.team && group.people.length > 0) return 'People join groups in team mode.'
  for (const id of group.people) {
    const person = await deps.person(id)
    if (person === null) return 'That person isn’t on this Shikidan.'
    if (person.role !== group.role && person.role !== 'admin') return `${person.name.split(' ')[0]} is ${ROLE_NAMES[person.role]}; this group is ${ROLE_NAMES[group.role]}.`
  }
  return null
}

export function mergeGroup(group: Group, patch: GroupPatch): Group {
  const bots = patch.bots === undefined ? group.bots : unique(patch.bots)
  const lead = patch.lead ?? (bots.includes(group.lead) ? group.lead : bots[0] ?? '')
  const people = patch.people === undefined || group.owner === null ? group.people : unique([group.owner, ...patch.people])
  return { ...group, bots, lead, people, ...(patch.name === undefined ? {} : { name: groupName(patch.name) }) }
}

function groupName(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '' || trimmed.length > GROUP_NAME_MAX) throw new GroupError(GROUP_NAME_LENGTH)
  return trimmed
}

export function createGroupStore(dir = configDir()) {
  const root = join(dir, 'groups')
  const removedFile = join(dir, 'groups-removed.json')
  const fileOf = (id: string) => join(root, `${id}.json`)
  let writes: Promise<unknown> = Promise.resolve()

  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = writes.then(work)
    writes = run.catch(() => undefined)
    return run
  }

  async function read(file: string): Promise<Group | null> {
    try {
      return groupSchema.parse(JSON.parse(await readFile(file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`skipped group file ${file}: ${error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  async function get(id: string): Promise<Group | null> {
    return GROUP_ID.test(id) ? read(fileOf(id)) : null
  }

  async function list(): Promise<Group[]> {
    const files = await readdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
    const groups = await Promise.all(files.filter(file => GROUP_ID.test(file.replace(/\.json$/, '')) && file.endsWith('.json')).map(file => read(join(root, file))))
    return groups.filter((group): group is Group => group !== null)
  }

  async function write(group: Group): Promise<Group> {
    const parsed = groupSchema.safeParse(group)
    if (!parsed.success) throw new GroupError(parsed.error.issues[0]?.message ?? 'That group isn’t valid.')
    await mkdir(root, { recursive: true, mode: 0o700 })
    await atomicJson(fileOf(group.id), parsed.data)
    return parsed.data
  }

  async function create(input: NewGroup, by: { userId: string | null; role: Role }, names: string[]): Promise<Group> {
    const bots = unique(input.bots)
    const now = Date.now()
    return serial(() => write({
      id: `g-${randomBytes(6).toString('hex')}`,
      name: input.name === undefined || input.name.trim() === '' ? defaultGroupName(names) : groupName(input.name),
      bots,
      lead: bots[0] ?? '',
      people: by.userId === null ? [] : unique([by.userId, ...(input.people ?? [])]),
      role: by.role,
      owner: by.userId,
      createdAt: now,
      updatedAt: now,
    }))
  }

  async function update(id: string, patch: GroupPatch): Promise<Group> {
    return serial(async () => {
      const group = await get(id)
      if (group === null) throw new GroupError('That group was removed.')
      return write({ ...mergeGroup(group, patch), updatedAt: Date.now() })
    })
  }

  async function removed(): Promise<Record<string, RemovedGroup>> {
    const raw = await readFile(removedFile, 'utf8').catch(() => null)
    if (raw === null) return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
      return Object.fromEntries(Object.entries(parsed).flatMap(([key, entry]) => {
        const valid = removedSchema.safeParse(entry)
        return valid.success ? [[key, valid.data]] : []
      }))
    } catch {
      const aside = `${removedFile}.bad-${Date.now()}`
      await rename(removedFile, aside).catch(() => {})
      console.error(`${removedFile} could not be read, so it was moved to ${aside}`)
      return {}
    }
  }

  async function remove(id: string): Promise<void> {
    await serial(async () => {
      const group = await get(id)
      if (group === null) return
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await atomicJson(removedFile, { ...(await removed()), [id]: { name: group.name, removedAt: Date.now() } })
      await rm(fileOf(id), { force: true })
    })
  }

  return { list, get, create, update, remove, removed }
}

export type GroupStore = ReturnType<typeof createGroupStore>
