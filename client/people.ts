import { getJson, readArray, type JsonRecord } from './shared'
import { readViewer, type Role } from './viewer'

export type Me = { teamMode: boolean; role: Role; userId: string | null }
export type Person = { id: string; name: string; email: string; role: Role; removed: boolean }

export const ROLES: Role[] = ['admin', 'biz', 'po', 'dev']
export const UNKNOWN_PERSON: Person = { id: '', name: 'Removed person', email: '', role: 'biz', removed: true }

const isRole = (value: unknown): value is Role => ROLES.includes(value as Role)
const text = (value: unknown): string => typeof value === 'string' ? value : ''

export async function me(): Promise<Me> {
  const { teamMode, role, user } = readViewer()
  return { teamMode, role, userId: user?.id ?? null }
}

export const seesEveryone = (viewer: Me): boolean => viewer.teamMode && viewer.role === 'admin'

function peopleFrom(data: JsonRecord): Map<string, Person> {
  const person = (entry: JsonRecord, removed: boolean): Person[] => typeof entry.id === 'string' && typeof entry.name === 'string'
    ? [{ id: entry.id, name: entry.name, email: text(entry.email), role: isRole(entry.role) ? entry.role : 'biz', removed }]
    : []
  return new Map([...readArray(data.removed).flatMap(entry => person(entry, true)), ...readArray(data.users).flatMap(entry => person(entry, false))].map(entry => [entry.id, entry]))
}

type Cache = { listed: Promise<Map<string, Person>> | null; askedAbout: Set<string>; refetch?: ReturnType<typeof setTimeout>; listening?: true }
const SHARED = Symbol.for('skd.people')
const cache: Cache = ((globalThis as typeof globalThis & { [SHARED]?: Cache })[SHARED] ??= { listed: null, askedAbout: new Set() })

export function people(): Promise<Map<string, Person>> {
  const listed = cache.listed ?? getJson('/api/users').then(result => {
    if (!result.ok && cache.listed === listed) cache.listed = null
    return peopleFrom(result.data)
  })
  cache.listed = listed
  return listed
}

export function forgetPeople(): void {
  cache.listed = null
  dispatchEvent(new Event('quiet:people'))
}

const REFETCH_MS = 300

function refetchSoon(): void {
  if (cache.listed === null) return
  clearTimeout(cache.refetch)
  cache.refetch = setTimeout(forgetPeople, REFETCH_MS)
}

export function knowOwners(owners: Iterable<string | undefined>, known: ReadonlyMap<string, Person>): void {
  for (const owner of owners) {
    if (owner === undefined || known.has(owner) || cache.askedAbout.has(owner)) continue
    cache.askedAbout.add(owner)
    refetchSoon()
  }
}

if (cache.listening !== true && typeof addEventListener === 'function') {
  cache.listening = true
  addEventListener('focus', refetchSoon)
}
