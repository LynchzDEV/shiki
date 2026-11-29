import { z } from 'zod'

import { ROLES, type Role } from './bots'
import { errorMessage } from './plugins/errors'
import { defaultRuntimes, type RuntimeHandle } from './plugins/runtimes'
import { getInstalled } from './plugins/store'
import type { SourceDeps } from './queue-source'

export const USER_CACHE_MS = 30_000
export const GATE_CALL_MS = 3_000
export const WRITE_CALL_MS = 30_000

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
export const ENTER_A_NAME = 'Enter a name.'
const MAX_NAME = 80
export const isPersonName = (name: string): boolean => name.trim().length <= MAX_NAME && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)

export const CHANGE_UNCONFIRMED = 'The change may still have gone through. Check the list.'

export class PluginDown extends Error {
  constructor() {
    super(SIGN_IN_UNAVAILABLE)
  }
}

export class ChangeUnconfirmed extends PluginDown {
  constructor() {
    super()
    this.message = CHANGE_UNCONFIRMED
  }
}

type CallKind = { ms: number; write: boolean }
const SIGN_IN_PATH: CallKind = { ms: GATE_CALL_MS, write: false }
const ADMIN_WRITE: CallKind = { ms: WRITE_CALL_MS, write: true }
const ADMIN_READ: CallKind = { ms: WRITE_CALL_MS, write: false }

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

export type InstallState = 'ok' | 'not-installed' | 'off'

export async function pluginInstallState(pluginId: string, deps: AuthPluginDeps = defaultAuthPluginDeps): Promise<InstallState> {
  const installed = await deps.installed(pluginId).catch(() => null)
  if (installed === null) return 'not-installed'
  return installed.enabled && installed.runtime === 'isolated' ? 'ok' : 'off'
}

export function authPlugin(pluginId: string, deps: AuthPluginDeps = defaultAuthPluginDeps): AuthPlugin {
  const down = (reason: string): PluginDown => {
    console.warn(`${pluginId} plugin is down: ${reason}`)
    return new PluginDown()
  }
  const failed = (kind: CallKind, reason: string): PluginDown => {
    if (!kind.write) return down(reason)
    console.warn(`${pluginId} plugin may have changed anyway: ${reason}`)
    return new ChangeUnconfirmed()
  }

  async function runtimeOf(): Promise<RuntimeHandle> {
    try {
      const installed = await deps.installed(pluginId)
      if (installed === null) throw down(`${pluginId} is not installed`)
      if (!installed.enabled) throw down(`${pluginId} is turned off`)
      if (installed.runtime !== 'isolated') throw down(`${pluginId} must run isolated`)
      const runtime = await (await deps.runtimes()).getRuntime(installed)
      if (!runtime.ok) throw down(runtime.error)
      return runtime.runtime
    } catch (error) {
      throw error instanceof PluginDown ? error : down(errorMessage(error))
    }
  }

  async function checked<T>(method: string, params: unknown, schema: z.ZodType<T>, kind: CallKind): Promise<T> {
    const runtime = await runtimeOf()
    let result: unknown
    try {
      const outcome = await runtime.call(method, params)
      if (!outcome.ok) throw failed(kind, outcome.error)
      result = outcome.result
    } catch (error) {
      throw error instanceof PluginDown ? error : failed(kind, errorMessage(error))
    }
    const refusal = kind.write ? refusalSchema.safeParse(result) : null
    if (refusal?.success) throw new Refused(refusal.data.refused.code, refusal.data.refused.message, refusal.data.refused.field)
    const parsed = schema.safeParse(result)
    if (!parsed.success) throw failed(kind, `${pluginId} returned an unexpected ${method} result`)
    return parsed.data
  }

  function call<T>(method: string, params: unknown, schema: z.ZodType<T>, kind: CallKind): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(failed(kind, `${pluginId} did not answer in time`)), kind.ms)
    })
    return Promise.race([checked(method, params, schema, kind), late]).finally(() => clearTimeout(timer))
  }

  return {
    count: () => call('users.count', {}, countSchema, SIGN_IN_PATH),
    list: async () => (await call('users.list', {}, listSchema, SIGN_IN_PATH)).users,
    get: async id => (await call('users.get', { id }, maybeUserResult, SIGN_IN_PATH)).user,
    verify: async (email, password) => (await call('auth.verify', { email, password }, maybeUserResult, SIGN_IN_PATH)).user,
    add: async ({ name, email, role, password }) => (await call('users.add', { name, email, role, password }, userResult, ADMIN_WRITE)).user,
    setRole: async (id, role) => (await call('users.role', { id, role }, userResult, ADMIN_WRITE)).user,
    reset: async (id, password) => (await call('users.reset', { id, password }, userResult, ADMIN_WRITE)).user,
    remove: async id => (await call('users.remove', { id }, userResult, ADMIN_WRITE)).user,
    generatePassword: async () => (await call('password.generate', {}, passwordResult, ADMIN_READ)).password,
  }
}

export type UserCache = {
  get(id: string): Promise<PublicUser | null>
  peek(id: string): PublicUser | null
  verifyFresh(email: string, password: string): Promise<PublicUser | null>
  fresh(verified: PublicUser | null): Promise<PublicUser | null>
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

  async function fresh(verified: PublicUser | null): Promise<PublicUser | null> {
    if (verified === null) return null
    drop(verified.id)
    const current = await get(verified.id)
    return current !== null && current.epoch === verified.epoch ? current : null
  }

  return {
    get,
    peek: id => entries.get(id)?.user ?? null,
    verifyFresh: async (email, password) => fresh(await plugin().verify(email, password)),
    fresh,
    drop,
    clear: () => {
      entries.clear()
      pending.clear()
    },
  }
}
