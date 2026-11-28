import { ApiError } from './client'
import { records, stringOpt, type Context, type OptionSpec } from './command'
import { cell, type Column } from './format'

type Row = Record<string, unknown>

export const OWNER_OPTION: Record<string, OptionSpec> = {
  owner: { type: 'string', description: 'in team mode, only what this person owns (email, id or me)', placeholder: 'EMAIL' },
}

export const NOT_IN_LIST = 'That person isn’t in the list.'

export async function people(ctx: Context): Promise<{ users: Row[]; removed: Row[] }> {
  const listed = await ctx.client.get('/api/users')
  return { users: records(listed, 'users'), removed: records(listed, 'removed') }
}

export function findPerson(rows: readonly Row[], ref: string): Row {
  const found = rows.find(row => row.id === ref) ?? rows.find(row => String(row.email).toLowerCase() === ref.toLowerCase())
  if (found === undefined) throw new Error(NOT_IN_LIST)
  return found
}

export type Owners = { keep(rows: Row[]): Row[]; column: Column<Row>[]; name(owner: unknown): string }

async function ownerNames(ctx: Context): Promise<Map<string, string>> {
  try {
    const { users, removed } = await people(ctx)
    return new Map([...users, ...removed].map(person => [String(person.id), String(person.name)]))
  } catch (error) {
    if (error instanceof ApiError) return new Map()
    throw error
  }
}

async function wantedOwner(ctx: Context): Promise<string | null> {
  const wanted = stringOpt(ctx, 'owner')
  if (wanted === undefined) return null
  if (wanted === 'me') {
    const me = await ctx.client.get('/api/auth/me') as { userId?: unknown }
    if (typeof me.userId !== 'string') throw new Error('No one owns anything yet: team mode has never been on.')
    return me.userId
  }
  const { users, removed } = await people(ctx)
  return String(findPerson([...users, ...removed], wanted).id)
}

export async function ownersOf(ctx: Context, rows: readonly Row[]): Promise<Owners> {
  const only = await wantedOwner(ctx)
  const owned = rows.some(row => typeof row.owner === 'string')
  const names = owned ? await ownerNames(ctx) : new Map<string, string>()
  const name = (owner: unknown) => typeof owner === 'string' ? names.get(owner) ?? owner : cell(owner)
  return {
    keep: (list) => only === null ? list : list.filter(row => row.owner === only),
    column: owned ? [{ header: 'OWNER', value: (row) => name(row.owner) }] : [],
    name,
  }
}
