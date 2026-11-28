import { z } from 'zod'

import { ROLES, type Role } from './bots'
import { errorMessage } from './plugins/errors'
import { defaultRuntimes } from './plugins/runtimes'
import { getInstalled } from './plugins/store'
import type { SourceDeps } from './queue-source'

export const USER_CACHE_MS = 30_000
export const GATE_CALL_MS = 3_000

export type AuthPluginDeps = SourceDeps

export const defaultAuthPluginDeps: AuthPluginDeps = { installed: getInstalled, runtimes: defaultRuntimes }

const REFUSAL_CODES = ['bad-input', 'email-taken', 'not-found', 'last-admin', 'weak-password'] as const
const REFUSAL_FIELDS = ['name', 'email', 'role', 'password'] as const
export type RefusalCode = typeof REFUSAL_CODES[number]
export type RefusalField = typeof REFUSAL_FIELDS[number]

const userSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  email: z.string().min(3).max(254),
  role: z.enum(ROLES),
  tempPassword: z.boolean(),
  createdAt: z.string().min(1).max(64),
  epoch: z.number().int().nonnegative(),
})
export type PublicUser = z.infer<typeof userSchema>

const refusalSchema = z.object({ refused: z.object({ code: z.enum(REFUSAL_CODES), message: z.string().min(1).max(500), field: z.enum(REFUSAL_FIELDS).optional() }) })
const countSchema = z.object({ users: z.number().int().nonnegative(), admins: z.number().int().nonnegative() })
const listSchema = z.object({ users: z.array(userSchema).max(10_000) })
const userResult = z.object({ user: userSchema })
const maybeUserResult = z.object({ user: userSchema.nullable() })
const passwordResult = z.object({ password: z.string().max(200).regex(/^[a-z]+-[a-z]+-\d{2}$/) })

export const SIGN_IN_UNAVAILABLE = 'Sign-in is unavailable.'

export class PluginDown extends Error {
  constructor() {
    super(SIGN_IN_UNAVAILABLE)
  }
}

export class Refused extends Error {
  readonly code: RefusalCode
  readonly field: RefusalField | undefined
  constructor(code: RefusalCode, message: string, field?: RefusalField) {
    super(message)
    this.code = code
    this.field = field
  }
}

export type AuthPlugin = {
  count(): Promise<{ users: number; admins: number }>
  list(): Promise<PublicUser[]>
  get(id: string): Promise<PublicUser | null>
  add(input: { name: string; email: string; role: Role; password: string }): Promise<PublicUser>
  setRole(id: string, role: Role): Promise<PublicUser>
  reset(id: string, password: string): Promise<PublicUser>
  remove(id: string): Promise<PublicUser>
  verify(email: string, password: string): Promise<PublicUser | null>
  generatePassword(): Promise<string>
}

export function authPlugin(pluginId: string, deps: AuthPluginDeps = defaultAuthPluginDeps): AuthPlugin {
  const down = (reason: string): PluginDown => {
    console.warn(`${pluginId} plugin is down: ${reason}`)
    return new PluginDown()
  }

  async function answer(method: string, params: unknown): Promise<unknown> {
    const installed = await deps.installed(pluginId)
    if (installed === null) throw down(`${pluginId} is not installed`)
    if (!installed.enabled) throw down(`${pluginId} is turned off`)
    if (installed.runtime !== 'isolated') throw down(`${pluginId} must run isolated`)
    const runtime = await (await deps.runtimes()).getRuntime(installed)
    if (!runtime.ok) throw down(runtime.error)
    const outcome = await runtime.runtime.call(method, params)
    if (!outcome.ok) throw down(outcome.error)
    return outcome.result
  }

  async function checked<T>(method: string, params: unknown, schema: z.ZodType<T>, refusable: boolean): Promise<T> {
    let result: unknown
    try {
      result = await answer(method, params)
    } catch (error) {
      throw error instanceof PluginDown ? error : down(errorMessage(error))
    }
    const refusal = refusable ? refusalSchema.safeParse(result) : null
    if (refusal?.success) throw new Refused(refusal.data.refused.code, refusal.data.refused.message, refusal.data.refused.field)
    const parsed = schema.safeParse(result)
    if (!parsed.success) throw down(`${pluginId} returned an unexpected ${method} result`)
    return parsed.data
  }

  function call<T>(method: string, params: unknown, schema: z.ZodType<T>, refusable = false): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(down(`${pluginId} did not answer in time`)), GATE_CALL_MS)
    })
    return Promise.race([checked(method, params, schema, refusable), late]).finally(() => clearTimeout(timer))
  }

  return {
    count: () => call('users.count', {}, countSchema),
    list: async () => (await call('users.list', {}, listSchema)).users,
    get: async id => (await call('users.get', { id }, maybeUserResult)).user,
    add: async ({ name, email, role, password }) => (await call('users.add', { name, email, role, password }, userResult, true)).user,
    setRole: async (id, role) => (await call('users.role', { id, role }, userResult, true)).user,
    reset: async (id, password) => (await call('users.reset', { id, password }, userResult, true)).user,
    remove: async id => (await call('users.remove', { id }, userResult, true)).user,
    verify: async (email, password) => (await call('auth.verify', { email, password }, maybeUserResult)).user,
    generatePassword: async () => (await call('password.generate', {}, passwordResult)).password,
  }
}

export type UserCache = {
  get(id: string): Promise<PublicUser | null>
  verifyFresh(email: string, password: string): Promise<PublicUser | null>
  drop(id: string): void
  clear(): void
}

export function createUserCache(plugin: () => AuthPlugin, clock: () => number = Date.now): UserCache {
  const entries = new Map<string, { user: PublicUser | null; at: number }>()
  const pending = new Map<string, Promise<PublicUser | null>>()

  function get(id: string): Promise<PublicUser | null> {
    const entry = entries.get(id)
    if (entry !== undefined && clock() - entry.at < USER_CACHE_MS) return Promise.resolve(entry.user)
    const inFlight = pending.get(id)
    if (inFlight !== undefined) return inFlight
    const fetching: Promise<PublicUser | null> = Promise.resolve()
      .then(() => plugin().get(id))
      .then(user => {
        if (pending.get(id) === fetching) entries.set(id, { user, at: clock() })
        return user
      })
      .finally(() => {
        if (pending.get(id) === fetching) pending.delete(id)
      })
    pending.set(id, fetching)
    return fetching
  }

  function drop(id: string): void {
    entries.delete(id)
    pending.delete(id)
  }

  async function verifyFresh(email: string, password: string): Promise<PublicUser | null> {
    const verified = await plugin().verify(email, password)
    if (verified === null) return null
    drop(verified.id)
    const current = await get(verified.id)
    return current !== null && current.epoch === verified.epoch ? current : null
  }

  return {
    get,
    verifyFresh,
    drop,
    clear: () => {
      entries.clear()
      pending.clear()
    },
  }
}
