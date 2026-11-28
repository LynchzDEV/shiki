import type { AuthPluginDeps, PublicUser } from '../../server/auth-plugin'
import { ROLES, type Role } from '../../server/bots'
import type { CallOutcome } from '../../server/plugins/runtime-trusted'
import type { InstalledPlugin } from '../../server/plugins/store'

export type FakeSeed = { name: string; email: string; role: Role; password: string }
export type FakeUser = PublicUser & { password: string }

export type FakeAuth = {
  deps: AuthPluginDeps
  users: Map<string, FakeUser>
  calls: Array<{ method: string; params: unknown }>
  fail(on: boolean): void
  hang(on: boolean): void
  loseAnswers(methods: string[]): void
  after(method: string, run: () => void): void
  slowVerify(ms: number): void
  maxInFlightVerify(): number
  runtimeKind(kind: InstalledPlugin['runtime']): void
  disable(): void
  uninstall(): void
}

type Field = 'name' | 'email' | 'role' | 'password'
type Refusal = { refused: { code: string; message: string; field?: Field } }
type Params = Record<string, unknown>

const EMAIL_PATTERN = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u
const GENERATED = ['plum-river-48', 'cedar-lamp-17']

const refuse = (code: string, message: string, field?: Field): Refusal => ({ refused: field ? { code, message, field } : { code, message } })
const NOT_FOUND = refuse('not-found', 'That person isn’t in the list.')
const LAST_ADMIN = refuse('last-admin', 'Make someone else admin first.')
const BAD_ROLE = refuse('bad-input', 'Pick a role.', 'role')
const WEAK_PASSWORD = refuse('weak-password', 'At least 10 characters.', 'password')
const emailTaken = (email: string) => refuse('email-taken', `${email} already has an account.`, 'email')

const paramsOf = (params: unknown): Params => typeof params === 'object' && params !== null ? params as Params : {}
const emailOf = (value: unknown): string => typeof value === 'string' && value.length <= 254 ? value.trim().toLowerCase() : ''
const isRole = (value: unknown): value is Role => ROLES.includes(value as Role)
const isPassword = (value: unknown): value is string => typeof value === 'string' && value.length >= 10 && value.length <= 200
const publicOf = ({ password: _password, ...user }: FakeUser): PublicUser => ({ ...user })
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export function fakeAuthPlugin(seed: FakeSeed[] = [], clock: () => number = Date.now, pluginId = 'auth'): FakeAuth {
  const users = new Map<string, FakeUser>()
  const calls: FakeAuth['calls'] = []
  let failing = false
  let hanging = false
  let lost = new Set<string>()
  const afters = new Map<string, () => void>()
  let verifyDelay = 0
  let verifying = 0
  let mostVerifying = 0
  let generated = 0
  let enabled = true
  let installed = true
  let runtime: InstalledPlugin['runtime'] = 'isolated'
  let nextId = 1

  const adminCount = () => [...users.values()].filter(user => user.role === 'admin').length

  function add(params: unknown): Refusal | { user: PublicUser } {
    const input = paramsOf(params)
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    const email = emailOf(input.email)
    if (name.length === 0 || name.length > 80 || CONTROL_OR_FORMAT.test(name)) return refuse('bad-input', 'Enter a name.', 'name')
    if (!EMAIL_PATTERN.test(email) || !PRINTABLE_ASCII.test(email)) return refuse('bad-input', 'That email doesn’t look right.', 'email')
    if (!isRole(input.role)) return BAD_ROLE
    if (!isPassword(input.password)) return WEAK_PASSWORD
    if ([...users.values()].some(user => user.email === email)) return emailTaken(email)
    const user: FakeUser = { id: `u-${nextId++}`, name, email, role: input.role, tempPassword: true, createdAt: new Date(clock()).toISOString(), epoch: 0, password: input.password }
    users.set(user.id, user)
    return { user: publicOf(user) }
  }

  function change(id: unknown, next: (user: FakeUser) => FakeUser | Refusal): Refusal | { user: PublicUser } {
    const user = typeof id === 'string' ? users.get(id) : undefined
    if (user === undefined) return NOT_FOUND
    const changed = next(user)
    if ('refused' in changed) return changed
    users.set(user.id, changed)
    return { user: publicOf(changed) }
  }

  const methods: Record<string, (params: unknown) => unknown> = {
    'users.count': () => ({ users: users.size, admins: adminCount() }),
    'users.list': () => ({ users: [...users.values()].map(publicOf) }),
    'users.get': params => {
      const { id } = paramsOf(params)
      const user = typeof id === 'string' ? users.get(id) : undefined
      return { user: user ? publicOf(user) : null }
    },
    'users.add': add,
    'users.role': params => {
      const { id, role } = paramsOf(params)
      if (!isRole(role)) return BAD_ROLE
      return change(id, user => user.role === 'admin' && role !== 'admin' && adminCount() === 1 ? LAST_ADMIN : { ...user, role })
    },
    'users.reset': params => {
      const { id, password } = paramsOf(params)
      if (!isPassword(password)) return WEAK_PASSWORD
      return change(id, user => ({ ...user, password, epoch: user.epoch + 1, tempPassword: true }))
    },
    'users.remove': params => {
      const { id } = paramsOf(params)
      const user = typeof id === 'string' ? users.get(id) : undefined
      if (user === undefined) return NOT_FOUND
      if (user.role === 'admin' && adminCount() === 1) return LAST_ADMIN
      users.delete(user.id)
      return { user: publicOf(user) }
    },
    'auth.verify': params => {
      const input = paramsOf(params)
      const email = emailOf(input.email)
      if (email === '') return { user: null }
      const found = [...users.values()].find(user => user.email === email)
      const matched = typeof input.password === 'string' && input.password.length <= 200 && input.password === found?.password
      if (found === undefined || !matched) return { user: null }
      const signedIn = { ...found, tempPassword: false }
      users.set(found.id, signedIn)
      return { user: publicOf(signedIn) }
    },
    'password.generate': () => ({ password: GENERATED[generated++ % GENERATED.length] }),
  }

  async function call(method: string, params: unknown): Promise<CallOutcome> {
    calls.push({ method, params })
    if (hanging) return new Promise<never>(() => {})
    if (failing) return { ok: false, status: 500, error: 'The plugin stopped' }
    const handler = methods[method]
    if (handler === undefined) return { ok: false, status: 404, error: `No method ${method}` }
    if (lost.has(method)) {
      handler(params)
      afters.get(method)?.()
      return { ok: false, status: 504, error: 'The plugin took too long to answer' }
    }
    if (method !== 'auth.verify') {
      const result = handler(params)
      afters.get(method)?.()
      return { ok: true, result }
    }
    verifying += 1
    mostVerifying = Math.max(mostVerifying, verifying)
    try {
      if (verifyDelay > 0) await pause(verifyDelay)
      const result = handler(params)
      afters.get(method)?.()
      return { ok: true, result }
    } finally {
      verifying -= 1
    }
  }

  for (const entry of seed) {
    const added = add(entry)
    if ('refused' in added) throw new Error(`fake auth seed refused: ${added.refused.message}`)
  }

  const record = (): InstalledPlugin => ({
    id: pluginId, name: 'Sign-in', version: '0.1.0', description: 'Team sign-in for Shikidan: keeps the user list and checks passwords.',
    runtime, source: { repo: 'file:///fake/skd-plugin-auth', ref: 'v0.1.0' }, commit: 'fake', permissions: {}, settingsFields: [],
    server: 'src/server.ts', enabled, installedAt: '2026-11-28T00:00:00.000Z', updatedAt: '2026-11-28T00:00:00.000Z',
  })

  return {
    deps: {
      installed: async id => installed && id === pluginId ? record() : null,
      runtimes: async () => ({ getRuntime: async () => ({ ok: true, runtime: { call, dispose: async () => {} } }) }),
    },
    users,
    calls,
    fail: on => { failing = on },
    hang: on => { hanging = on },
    loseAnswers: methods => { lost = new Set(methods) },
    after: (method, run) => { afters.set(method, run) },
    slowVerify: ms => { verifyDelay = ms },
    maxInFlightVerify: () => mostVerifying,
    runtimeKind: kind => { runtime = kind },
    disable: () => { enabled = false },
    uninstall: () => { installed = false },
  }
}
