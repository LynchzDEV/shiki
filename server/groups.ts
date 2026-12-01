import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z, ZodError } from 'zod'

import { isPersonName } from './auth-plugin'
import { ROLES, ROLE_NAMES, botUsableBy, type ResolvedBot, type Role } from './bots'
import { configDir } from './secrets'
import { atomicJson } from './workflows'
import { settingsWrite } from './settings-lock'

export const GROUP_MIN_BOTS = 2
export const GROUP_MAX_BOTS = 8
export const GROUP_NAME_MAX = 80
export const GROUP_ID = /^g-[0-9a-f]{12}$/
export const GROUP_NAME_LENGTH = `A group name is 1-${GROUP_NAME_MAX} characters.`
const GROUP_NAME_ONE_LINE = 'A group name must be one line, with no control characters.'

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
  deletedAt: z.number().optional(),
})
export type Group = z.infer<typeof groupSchema>
export type NewGroup = { name?: string; bots: string[]; people?: string[] }
export type GroupPatch = { name?: string; bots?: string[]; lead?: string; people?: string[] }

export class GroupError extends Error {}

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

export async function checkGroup(group: Pick<Group, 'bots' | 'lead' | 'people' | 'role'>, deps: CheckDeps, kept: readonly string[] = []): Promise<string | null> {
  if (group.bots.length < GROUP_MIN_BOTS) return 'Pick two or more bots.'
  if (group.bots.length > GROUP_MAX_BOTS) return `A group holds up to ${GROUP_MAX_BOTS} bots.`
  for (const id of group.bots.filter(bot => !kept.includes(bot))) {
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

export function nextInCast(cast: readonly string[], from: string, fits: (id: string) => boolean): string | undefined {
  const start = Math.max(cast.indexOf(from), 0)
  return [...cast.slice(start), ...cast.slice(0, start)].find(fits)
}

export type GroupCheckInput = Pick<Group, 'bots' | 'lead' | 'people' | 'role'>
export type GroupCheck = (group: GroupCheckInput, kept?: readonly string[]) => Promise<string | null>

export function editCheckInput(before: Group, patch: GroupPatch): { group: GroupCheckInput; kept: string[] } {
  const merged = mergeGroup(before, patch)
  const people = patch.people === undefined ? [] : before.owner === null ? patch.people : merged.people.filter(id => id !== before.owner)
  return { group: { ...merged, people }, kept: before.bots.filter(id => id !== patch.lead) }
}

export function mergeGroup(group: Group, patch: GroupPatch): Group {
  const bots = patch.bots === undefined ? group.bots : unique(patch.bots)
  const lead = patch.lead ?? nextInCast(group.bots, group.lead, id => bots.includes(id)) ?? bots[0] ?? ''
  const people = patch.people === undefined || group.owner === null ? group.people : unique([group.owner, ...patch.people])
  return { ...group, bots, lead, people, ...(patch.name === undefined ? {} : { name: groupName(patch.name) }) }
}

function groupName(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '' || trimmed.length > GROUP_NAME_MAX) throw new GroupError(GROUP_NAME_LENGTH)
  if (!isPersonName(trimmed)) throw new GroupError(GROUP_NAME_ONE_LINE)
  return trimmed
}

export type GroupMaker = { userId: string | null; role: Role }

export function newGroupRecord(input: NewGroup, by: GroupMaker, names: string[], now = Date.now()): Group {
  const bots = unique(input.bots)
  return {
    id: `g-${randomBytes(6).toString('hex')}`,
    name: input.name === undefined || input.name.trim() === '' ? defaultGroupName(names) : groupName(input.name),
    bots,
    lead: bots[0] ?? '',
    people: by.userId === null ? [] : unique([by.userId, ...(input.people ?? [])]),
    role: by.role,
    owner: by.userId,
    createdAt: now,
    updatedAt: now,
  }
}

export function createGroupStore(dir = configDir()) {
  const root = join(dir, 'groups')
  const fileOf = (id: string) => join(root, `${id}.json`)
  let writes: Promise<unknown> = Promise.resolve()

  const serial = <T>(work: () => Promise<T>): Promise<T> => settingsWrite(dir, () => {
    const run = writes.then(work)
    writes = run.catch(() => undefined)
    return run
  })

  async function read(file: string): Promise<Group | null> {
    try {
      return groupSchema.parse(JSON.parse(await readFile(file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`skipped group file ${file}: ${error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  async function getAny(id: string): Promise<Group | null> {
    return GROUP_ID.test(id) ? read(fileOf(id)) : null
  }

  async function get(id: string): Promise<Group | null> {
    const group = await getAny(id)
    return group?.deletedAt === undefined ? group : null
  }

  async function listAny(): Promise<Group[]> {
    const files = await readdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
    const groups = await Promise.all(files.filter(file => GROUP_ID.test(file.replace(/\.json$/, '')) && file.endsWith('.json')).map(file => read(join(root, file))))
    return groups.filter((group): group is Group => group !== null)
  }

  async function list(): Promise<Group[]> {
    return (await listAny()).filter(group => group.deletedAt === undefined)
  }

  async function write(group: Group): Promise<Group> {
    const parsed = groupSchema.safeParse(group)
    if (!parsed.success) throw new GroupError(parsed.error.issues[0]?.message ?? 'That group isn’t valid.')
    await mkdir(root, { recursive: true, mode: 0o700 })
    await atomicJson(fileOf(group.id), parsed.data)
    return parsed.data
  }

  async function create(input: NewGroup, by: GroupMaker, names: string[]): Promise<Group> {
    return serial(() => write(newGroupRecord(input, by, names)))
  }

  async function insert(group: Group): Promise<Group> {
    return serial(async () => (await getAny(group.id)) ?? write(group))
  }

  async function update(id: string, patch: GroupPatch): Promise<Group> {
    return serial(async () => {
      const group = await get(id)
      if (group === null) throw new GroupError('That group was removed.')
      return write({ ...mergeGroup(group, patch), updatedAt: Date.now() })
    })
  }

  async function remove(id: string): Promise<void> {
    await serial(async () => {
      const group = await get(id)
      if (group !== null) await write({ ...group, deletedAt: Date.now() })
    })
  }

  return { list, listAny, get, getAny, create, insert, update, remove }
}

export type GroupStore = ReturnType<typeof createGroupStore>
