import { getJson, readArray, readRecord, type JsonRecord } from './shared'

export type Role = 'admin' | 'biz' | 'po' | 'dev'
export type Me = { teamMode: boolean; role: Role; userId: string | null }
export type Person = { id: string; name: string; email: string; role: Role; removed: boolean }

export const ROLES: Role[] = ['admin', 'biz', 'po', 'dev']
export const ROLE_NAME: Record<Role, string> = { admin: 'Admin', biz: 'Biz', po: 'PO', dev: 'Dev' }
export const UNKNOWN_PERSON: Person = { id: '', name: 'Removed person', email: '', role: 'biz', removed: true }

const isRole = (value: unknown): value is Role => ROLES.includes(value as Role)
const text = (value: unknown): string => typeof value === 'string' ? value : ''

export const initials = (name: string): string => name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase() ?? '').join('')
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name

export function viewerListen(): string {
  try {
    const listen = readRecord(JSON.parse(document.getElementById('skd-viewer')?.textContent ?? 'null')).listen
    if (typeof listen === 'string' && listen !== '') return listen
  } catch {}
  return location.host
}

function readMe(data: JsonRecord): Me {
  return { teamMode: data.teamMode === true, role: isRole(data.role) ? data.role : 'admin', userId: typeof data.userId === 'string' ? data.userId : null }
}

let asked: Promise<Me> | null = null
export function me(fresh = false): Promise<Me> {
  if (fresh || asked === null) asked = getJson('/api/auth/me').then(result => readMe(result.ok ? result.data : {}))
  return asked
}

export const seesEveryone = (viewer: Me): boolean => viewer.teamMode && viewer.role === 'admin'

export function peopleFrom(data: JsonRecord): Map<string, Person> {
  const person = (entry: JsonRecord, removed: boolean): Person[] => typeof entry.id === 'string' && typeof entry.name === 'string'
    ? [{ id: entry.id, name: entry.name, email: text(entry.email), role: isRole(entry.role) ? entry.role : 'biz', removed }]
    : []
  return new Map([...readArray(data.removed).flatMap(entry => person(entry, true)), ...readArray(data.users).flatMap(entry => person(entry, false))].map(entry => [entry.id, entry]))
}

let listed: Promise<Map<string, Person>> | null = null
export function people(): Promise<Map<string, Person>> {
  listed ??= getJson('/api/users').then(result => {
    if (!result.ok) listed = null
    return peopleFrom(result.data)
  })
  return listed
}

export function forgetPeople(): void {
  listed = null
  dispatchEvent(new Event('quiet:people'))
}
