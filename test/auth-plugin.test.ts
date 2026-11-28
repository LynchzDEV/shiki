import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { CHANGE_UNCONFIRMED, ChangeUnconfirmed, GATE_CALL_MS, PluginDown, Refused, SIGN_IN_UNAVAILABLE, USER_CACHE_MS, WRITE_CALL_MS, authPlugin, createUserCache, type AuthPluginDeps } from '../server/auth-plugin'
import { createLoginLimiter, createVerifySlots } from '../server/login-limit'
import type { CallOutcome } from '../server/plugins/runtime-trusted'
import { fakeAuthPlugin, type FakeAuth, type FakeSeed } from './support/fake-auth-plugin'

const START = 1_700_000_000_000
const AIKO: FakeSeed = { name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin', password: 'long-password-1' }
const MAI: FakeSeed = { name: 'Mai Tran', email: 'mai@kumo.co', role: 'biz', password: 'long-password-2' }
const PUBLIC_KEYS = ['createdAt', 'email', 'epoch', 'id', 'name', 'role', 'tempPassword']

let warned: string[] = []
const originalWarn = console.warn
beforeEach(() => {
  warned = []
  console.warn = (line: unknown) => { warned.push(String(line)) }
})
afterEach(() => {
  console.warn = originalWarn
  jest.useRealTimers()
})

type Call = (method: string, params: unknown) => Promise<CallOutcome>
const wrapped = (fake: FakeAuth, around: (method: string, params: unknown, call: Call) => Promise<CallOutcome>): AuthPluginDeps => ({
  installed: fake.deps.installed,
  runtimes: async () => ({
    getRuntime: async installed => {
      const inner = await (await fake.deps.runtimes()).getRuntime(installed)
      if (!inner.ok) return inner
      return { ok: true, runtime: { ...inner.runtime, call: (method, params) => around(method, params, inner.runtime.call) } }
    },
  }),
})
const answering = (fake: FakeAuth, result: unknown): AuthPluginDeps => wrapped(fake, async () => ({ ok: true, result }))
const rawCall = async (fake: FakeAuth, method: string, params: unknown = {}) => {
  const runtime = await (await fake.deps.runtimes()).getRuntime((await fake.deps.installed('auth'))!)
  if (!runtime.ok) throw new Error(runtime.error)
  return runtime.runtime.call(method, params)
}
const raw = async (fake: FakeAuth, method: string, params: unknown = {}) => {
  const outcome = await rawCall(fake, method, params)
  if (!outcome.ok) throw new Error(outcome.error)
  return outcome.result
}
const expectDown = async (pending: Promise<unknown>, reason: string, pluginId = 'auth') => {
  const error = await pending.then(() => null, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(PluginDown)
  expect((error as PluginDown).message).toBe('Sign-in is unavailable.')
  expect(warned).toContain(`${pluginId} plugin is down: ${reason}`)
}
const usersGetCalls = (fake: FakeAuth) => fake.calls.filter(call => call.method === 'users.get').length

describe('auth plugin client', () => {
  test('the limits are the decided ones', () => {
    expect([USER_CACHE_MS, GATE_CALL_MS, WRITE_CALL_MS]).toEqual([30_000, 3_000, 30_000])
    expect([SIGN_IN_UNAVAILABLE, CHANGE_UNCONFIRMED]).toEqual(['Sign-in is unavailable.', 'The change may still have gone through. Check the list.'])
  })

  test('verify returns the user for the right password', async () => {
    const user = await authPlugin('auth', fakeAuthPlugin([AIKO]).deps).verify('aiko@kumo.co', 'long-password-1')
    expect(user).toMatchObject({ id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin', tempPassword: false, epoch: 0 })
    expect(Object.keys(user!).sort()).toEqual(PUBLIC_KEYS)
  })

  test('verify returns null for a wrong password', async () => {
    expect(await authPlugin('auth', fakeAuthPlugin([AIKO]).deps).verify('aiko@kumo.co', 'long-password-2')).toBeNull()
    expect(await authPlugin('auth', fakeAuthPlugin([AIKO]).deps).verify('nobody@kumo.co', 'long-password-1')).toBeNull()
  })

  test('a refused add throws Refused with code and field', async () => {
    const plugin = authPlugin('auth', fakeAuthPlugin([MAI]).deps)
    const refused = await plugin.add({ name: 'Mai Again', email: 'mai@kumo.co', role: 'biz', password: 'long-password-3' }).catch(error => error)
    expect(refused).toBeInstanceOf(Refused)
    expect({ code: refused.code, field: refused.field, message: refused.message }).toEqual({ code: 'email-taken', field: 'email', message: 'mai@kumo.co already has an account.' })
  })

  test('a refusal with no field throws Refused with no field', async () => {
    const plugin = authPlugin('auth', fakeAuthPlugin([AIKO]).deps)
    const refused = await plugin.setRole('u-1', 'dev').catch(error => error)
    expect(refused).toBeInstanceOf(Refused)
    expect({ code: refused.code, field: refused.field, message: refused.message }).toEqual({ code: 'last-admin', field: undefined, message: 'Make someone else admin first.' })
  })

  test('the user methods answer through the plugin', async () => {
    const plugin = authPlugin('auth', fakeAuthPlugin([AIKO]).deps)
    const mai = await plugin.add({ name: 'Mai Tran', email: 'mai@kumo.co', role: 'biz', password: 'long-password-2' })
    expect(mai).toMatchObject({ id: 'u-2', role: 'biz', tempPassword: true, epoch: 0 })
    expect(await plugin.count()).toEqual({ users: 2, admins: 1 })
    expect((await plugin.setRole('u-2', 'dev')).role).toBe('dev')
    expect(await plugin.reset('u-2', 'new-password-1')).toMatchObject({ epoch: 1, tempPassword: true })
    expect((await plugin.list()).map(user => user.id)).toEqual(['u-1', 'u-2'])
    expect((await plugin.remove('u-2')).email).toBe('mai@kumo.co')
    expect(await plugin.get('u-2')).toBeNull()
    expect([await plugin.generatePassword(), await plugin.generatePassword(), await plugin.generatePassword()]).toEqual(['plum-river-48', 'cedar-lamp-17', 'plum-river-48'])
  })

  test('a turned-off plugin is down', async () => {
    const fake = fakeAuthPlugin([AIKO])
    fake.disable()
    await expectDown(authPlugin('auth', fake.deps).count(), 'auth is turned off')
    await expect(authPlugin('auth', fake.deps).get('u-1')).rejects.toBeInstanceOf(PluginDown)
  })

  test('an uninstalled plugin is down, and so is a plugin id that is not installed', async () => {
    const fake = fakeAuthPlugin([AIKO])
    await expectDown(authPlugin('other', fake.deps).count(), 'other is not installed', 'other')
    fake.uninstall()
    await expectDown(authPlugin('auth', fake.deps).verify('aiko@kumo.co', 'long-password-1'), 'auth is not installed')
  })

  test('a failing plugin is down', async () => {
    const fake = fakeAuthPlugin([AIKO])
    fake.fail(true)
    await expectDown(authPlugin('auth', fake.deps).get('u-1'), 'The plugin stopped')
  })

  test('an unexpected result is down', async () => {
    const deps = answering(fakeAuthPlugin(), { users: 'x' })
    await expectDown(authPlugin('auth', deps).count(), 'auth returned an unexpected users.count result')
  })

  test('a refusal where none is allowed is down', async () => {
    const deps = answering(fakeAuthPlugin(), { refused: { code: 'not-found', message: 'That person isn’t in the list.' } })
    await expectDown(authPlugin('auth', deps).get('u-1'), 'auth returned an unexpected users.get result')
  })

  test('nothing the plugin adds to a user rides through', async () => {
    const deps = answering(fakeAuthPlugin(), { user: { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin', tempPassword: false, createdAt: '2026-11-28T00:00:00.000Z', epoch: 0, hash: '$argon2id$x' } })
    expect(Object.keys((await authPlugin('auth', deps).get('u-1'))!).sort()).toEqual(PUBLIC_KEYS)
  })

  test('a PluginDown never carries the plugin\'s own words', async () => {
    const deps = wrapped(fakeAuthPlugin(), async () => ({ ok: false, status: 500, error: 'users.json could not be read at /home/aiko/.config/x' }))
    const error = await authPlugin('auth', deps).count().catch((thrown: unknown) => thrown)
    expect(SIGN_IN_UNAVAILABLE).toBe('Sign-in is unavailable.')
    expect(error).toEqual(new PluginDown())
    expect(String((error as Error).message)).not.toContain('/home/aiko')
    expect(warned).toEqual(['auth plugin is down: users.json could not be read at /home/aiko/.config/x'])
  })

  test('a runtime that refuses is down', async () => {
    const fake = fakeAuthPlugin()
    const deps: AuthPluginDeps = { installed: fake.deps.installed, runtimes: async () => ({ getRuntime: async () => ({ ok: false, status: 503, error: 'Stopped after repeated crashes' }) }) }
    await expectDown(authPlugin('auth', deps).count(), 'Stopped after repeated crashes')
  })

  test('a plugin store that throws is down', async () => {
    const deps: AuthPluginDeps = { installed: async () => { throw new Error('plugins.json is broken') }, runtimes: fakeAuthPlugin().deps.runtimes }
    await expectDown(authPlugin('auth', deps).count(), 'plugins.json is broken')
  })

  test('a plugin that is not isolated is down', async () => {
    const fake = fakeAuthPlugin([AIKO])
    fake.runtimeKind('trusted')
    await expectDown(authPlugin('auth', fake.deps).count(), 'auth must run isolated')
  })

  const settlesAt = async (pending: Promise<unknown>, ms: number) => {
    let outcome: unknown = 'pending'
    pending.then(value => { outcome = value }, error => { outcome = error })
    jest.advanceTimersByTime(ms - 1)
    await Promise.resolve()
    expect(outcome).toBe('pending')
    jest.advanceTimersByTime(1)
    return pending.then(() => null, (thrown: unknown) => thrown)
  }
  const hungPlugin = () => {
    jest.useFakeTimers()
    const fake = fakeAuthPlugin([AIKO])
    fake.hang(true)
    return authPlugin('auth', fake.deps)
  }

  test('sign-in path calls that never answer are down after 3 seconds', async () => {
    const plugin = hungPlugin()
    for (const start of [() => plugin.verify('aiko@kumo.co', 'long-password-1'), () => plugin.get('u-1'), () => plugin.count(), () => plugin.list()]) {
      const error = await settlesAt(start(), 3_000)
      expect(error).toEqual(new PluginDown())
      expect(error).not.toBeInstanceOf(ChangeUnconfirmed)
    }
    expect(warned.filter(line => line === 'auth plugin is down: auth did not answer in time')).toHaveLength(4)
  })

  test('admin writes that never answer give up after 30 seconds and say the change may have gone through', async () => {
    const plugin = hungPlugin()
    const writes = [
      () => plugin.add({ name: 'Mai Tran', email: 'mai@kumo.co', role: 'biz', password: 'long-password-2' }), () => plugin.setRole('u-1', 'dev'),
      () => plugin.reset('u-1', 'new-password-1'), () => plugin.remove('u-1'),
    ]
    for (const start of writes) {
      const error = await settlesAt(start(), 30_000)
      expect(error).toBeInstanceOf(ChangeUnconfirmed)
      expect(error).toBeInstanceOf(PluginDown)
      expect((error as Error).message).toBe('The change may still have gone through. Check the list.')
    }
    expect(warned.filter(line => line === 'auth plugin may have changed anyway: auth did not answer in time')).toHaveLength(4)
  })

  test('generating a password gives up after 30 seconds as unavailable', async () => {
    const error = await settlesAt(hungPlugin().generatePassword(), 30_000)
    expect(error).toEqual(new PluginDown())
    expect(error).not.toBeInstanceOf(ChangeUnconfirmed)
  })

  test('a write that fails after reaching the plugin may have gone through; one that never reached it did not', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const plugin = authPlugin('auth', fake.deps)
    fake.fail(true)
    const reached = await plugin.reset('u-1', 'new-password-1').catch((thrown: unknown) => thrown)
    expect(reached).toBeInstanceOf(ChangeUnconfirmed)
    expect(warned).toContain('auth plugin may have changed anyway: The plugin stopped')
    const garbled = await authPlugin('auth', answering(fakeAuthPlugin(), { user: 'x' })).remove('u-1').catch((thrown: unknown) => thrown)
    expect(garbled).toBeInstanceOf(ChangeUnconfirmed)
    fake.fail(false)
    fake.disable()
    const notReached = await plugin.reset('u-1', 'new-password-1').catch((thrown: unknown) => thrown)
    expect(notReached).toEqual(new PluginDown())
    expect(notReached).not.toBeInstanceOf(ChangeUnconfirmed)
  })
})

describe('user cache', () => {
  const cacheOver = (fake: FakeAuth, time = { now: START }) => ({ time, cache: createUserCache(() => authPlugin('auth', fake.deps), () => time.now) })

  test('the cache answers for 30 seconds, then asks again', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const { time, cache } = cacheOver(fake)
    expect((await cache.get('u-1'))?.name).toBe('Aiko Sato')
    time.now = START + 29_999
    expect((await cache.get('u-1'))?.name).toBe('Aiko Sato')
    expect(usersGetCalls(fake)).toBe(1)
    time.now = START + 30_000
    expect((await cache.get('u-1'))?.name).toBe('Aiko Sato')
    expect(usersGetCalls(fake)).toBe(2)
  })

  test('drop forgets one user at once', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    const { cache } = cacheOver(fake)
    await cache.get('u-1')
    await cache.get('u-2')
    await authPlugin('auth', fake.deps).setRole('u-2', 'dev')
    cache.drop('u-2')
    expect((await cache.get('u-2'))?.role).toBe('dev')
    expect((await cache.get('u-1'))?.role).toBe('admin')
    expect(fake.calls.filter(call => call.method === 'users.get').map(call => call.params)).toEqual([{ id: 'u-1' }, { id: 'u-2' }, { id: 'u-2' }])
  })

  test('clear forgets everyone', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    const { cache } = cacheOver(fake)
    await cache.get('u-1')
    await cache.get('u-2')
    cache.clear()
    await cache.get('u-1')
    await cache.get('u-2')
    expect(usersGetCalls(fake)).toBe(4)
  })

  test('two cache misses for one user make one call', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const { cache } = cacheOver(fake)
    const [first, second] = await Promise.all([cache.get('u-1'), cache.get('u-1')])
    expect(first).toEqual(second)
    expect(usersGetCalls(fake)).toBe(1)
  })

  test('an answer that lands after drop is not kept', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let holdNext = true
    const deps = wrapped(fake, async (method, params, call) => {
      const outcome = await call(method, params)
      if (method === 'users.get' && holdNext) {
        holdNext = false
        await held
      }
      return outcome
    })
    const time = { now: START }
    const cache = createUserCache(() => authPlugin('auth', deps), () => time.now)
    const stale = cache.get('u-2')
    await Bun.sleep(0)
    await authPlugin('auth', fake.deps).setRole('u-2', 'dev')
    cache.drop('u-2')
    expect((await cache.get('u-2'))?.role).toBe('dev')
    release()
    expect((await stale)?.role).toBe('biz')
    expect((await cache.get('u-2'))?.role).toBe('dev')
    expect(usersGetCalls(fake)).toBe(2)
  })

  test('a down plugin rejects a miss and caches nothing', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const { cache } = cacheOver(fake)
    fake.fail(true)
    await expectDown(cache.get('u-1'), 'The plugin stopped')
    fake.fail(false)
    expect((await cache.get('u-1'))?.id).toBe('u-1')
    expect(usersGetCalls(fake)).toBe(2)
  })

  test('a cached user still answers while the plugin is down, until 30 seconds have passed', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const { time, cache } = cacheOver(fake)
    await cache.get('u-1')
    fake.fail(true)
    time.now = START + 29_999
    expect((await cache.get('u-1'))?.id).toBe('u-1')
    time.now = START + 30_000
    await expect(cache.get('u-1')).rejects.toBeInstanceOf(PluginDown)
  })

  test('a person who is gone reads as null, not as plugin down', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    const { cache } = cacheOver(fake)
    await authPlugin('auth', fake.deps).remove('u-2')
    expect(await cache.get('u-2')).toBeNull()
  })

  test('a plugin factory that throws rejects the miss', async () => {
    const cache = createUserCache(() => { throw new PluginDown() }, () => START)
    await expect(cache.get('u-1')).rejects.toThrow(SIGN_IN_UNAVAILABLE)
  })
})

describe('sign-in check', () => {
  test('a right password answers the person as users.get reads them, and never caches the verify answer', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const deps = wrapped(fake, async (method, params, call) => {
      const outcome = await call(method, params)
      if (method !== 'auth.verify' || !outcome.ok) return outcome
      const { user } = outcome.result as { user: Record<string, unknown> }
      return { ok: true, result: { user: { ...user, name: 'From Verify' } } }
    })
    const cache = createUserCache(() => authPlugin('auth', deps), () => START)
    const user = await cache.verifyFresh('aiko@kumo.co', 'long-password-1')
    expect(user).toMatchObject({ id: 'u-1', name: 'Aiko Sato', tempPassword: false, epoch: 0 })
    expect(fake.calls.map(call => call.method)).toEqual(['auth.verify', 'users.get'])
    expect((await cache.get('u-1'))?.name).toBe('Aiko Sato')
    expect(usersGetCalls(fake)).toBe(1)
  })

  test('the re-read skips a cached copy of the person', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const cache = createUserCache(() => authPlugin('auth', fake.deps), () => START)
    expect((await cache.get('u-1'))?.tempPassword).toBe(true)
    expect((await cache.verifyFresh('aiko@kumo.co', 'long-password-1'))?.tempPassword).toBe(false)
    expect(usersGetCalls(fake)).toBe(2)
  })

  test('a reset landing between verify and the re-read gives no person', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const deps = wrapped(fake, async (method, params, call) => {
      const outcome = await call(method, params)
      if (method === 'auth.verify') await call('users.reset', { id: 'u-1', password: 'new-password-1' })
      return outcome
    })
    const cache = createUserCache(() => authPlugin('auth', deps), () => START)
    expect(await cache.verifyFresh('aiko@kumo.co', 'long-password-1')).toBeNull()
    expect(fake.users.get('u-1')?.epoch).toBe(1)
  })

  test('a wrong password gives no person and no re-read', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const cache = createUserCache(() => authPlugin('auth', fake.deps), () => START)
    expect(await cache.verifyFresh('aiko@kumo.co', 'long-password-2')).toBeNull()
    expect(fake.calls.map(call => call.method)).toEqual(['auth.verify'])
  })

  test('a plugin that goes down before the re-read is down, not a wrong password', async () => {
    const fake = fakeAuthPlugin([AIKO])
    const deps = wrapped(fake, async (method, params, call) => method === 'users.get' ? { ok: false, status: 500, error: 'The plugin stopped' } : call(method, params))
    const cache = createUserCache(() => authPlugin('auth', deps), () => START)
    await expectDown(cache.verifyFresh('aiko@kumo.co', 'long-password-1'), 'The plugin stopped')
  })

  test('ten concurrent wrong guesses reach the plugin exactly five times', async () => {
    const fake = fakeAuthPlugin([AIKO])
    fake.slowVerify(30)
    const cache = createUserCache(() => authPlugin('auth', fake.deps), () => START)
    const limiter = createLoginLimiter(() => START)
    const slots = createVerifySlots()
    const signIn = async (password: string) => {
      const attempt = limiter.reserve('aiko@kumo.co', null)
      if (!attempt.ok) return `wait ${attempt.waitMs}`
      try {
        const user = await slots.run(() => cache.verifyFresh('aiko@kumo.co', password))
        if (user !== null) return attempt.matched(), 'signed in'
        return attempt.failed().locked ? 'locked' : 'no match'
      } catch (error) {
        attempt.cancel()
        throw error
      }
    }
    const answers = await Promise.all(Array.from({ length: 10 }, (_, n) => signIn(`wrong-password-${n}`)))
    expect(answers.filter(answer => answer === 'wait 60000')).toHaveLength(5)
    expect(answers.filter(answer => answer === 'no match')).toHaveLength(4)
    expect(answers.filter(answer => answer === 'locked')).toHaveLength(1)
    expect(fake.calls.filter(call => call.method === 'auth.verify')).toHaveLength(5)
    expect(await signIn('long-password-1')).toBe('wait 60000')
  })

  test('at most 2 password checks reach the plugin at once', async () => {
    const fake = fakeAuthPlugin([AIKO])
    fake.slowVerify(30)
    const plugin = authPlugin('auth', fake.deps)
    const slots = createVerifySlots()
    const users = await Promise.all(Array.from({ length: 6 }, () => slots.run(() => plugin.verify('aiko@kumo.co', 'long-password-1'))))
    expect(users.map(user => user?.id)).toEqual(['u-1', 'u-1', 'u-1', 'u-1', 'u-1', 'u-1'])
    expect(fake.maxInFlightVerify()).toBe(2)
  })
})

describe('the fake keeps the plugin contract', () => {
  const add = (fake: FakeAuth, params: Record<string, unknown>) => raw(fake, 'users.add', { name: 'Tom Reyes', email: 'tom@kumo.co', role: 'dev', password: 'long-password-4', ...params })

  test('add refuses with the plugin messages, curly apostrophes included', async () => {
    const fake = fakeAuthPlugin([MAI])
    expect(await add(fake, { name: '   ' })).toStrictEqual({ refused: { code: 'bad-input', message: 'Enter a name.', field: 'name' } })
    expect(await add(fake, { name: 'x'.repeat(81) })).toStrictEqual({ refused: { code: 'bad-input', message: 'Enter a name.', field: 'name' } })
    expect(await add(fake, { name: 'Tom​Reyes' })).toStrictEqual({ refused: { code: 'bad-input', message: 'Enter a name.', field: 'name' } })
    expect(await add(fake, { name: 'Tom\u0007' })).toStrictEqual({ refused: { code: 'bad-input', message: 'Enter a name.', field: 'name' } })
    expect(await add(fake, { name: 42 })).toStrictEqual({ refused: { code: 'bad-input', message: 'Enter a name.', field: 'name' } })
    for (const email of ['tom', 'tom@kumo', 'tom<@kumo.co', 'tom"x@kumo.co', 'töm@kumo.co', `${' '.repeat(249)}t@k.co`, 7]) {
      expect(await add(fake, { email })).toStrictEqual({ refused: { code: 'bad-input', message: 'That email doesn’t look right.', field: 'email' } })
    }
    expect(await add(fake, { role: 'owner' })).toStrictEqual({ refused: { code: 'bad-input', message: 'Pick a role.', field: 'role' } })
    expect(await add(fake, { password: 'x'.repeat(9) })).toStrictEqual({ refused: { code: 'weak-password', message: 'At least 10 characters.', field: 'password' } })
    expect(await add(fake, { password: 'x'.repeat(201) })).toStrictEqual({ refused: { code: 'weak-password', message: 'At least 10 characters.', field: 'password' } })
    expect(await add(fake, { email: ' MAI@Kumo.co ' })).toStrictEqual({ refused: { code: 'email-taken', message: 'mai@kumo.co already has an account.', field: 'email' } })
    expect(await add(fake, { name: '', email: 'bad', role: 'x', password: 'short' })).toStrictEqual({ refused: { code: 'bad-input', message: 'Enter a name.', field: 'name' } })
    expect(await add(fake, { email: 'bad', role: 'x', password: 'short' })).toStrictEqual({ refused: { code: 'bad-input', message: 'That email doesn’t look right.', field: 'email' } })
    expect(await add(fake, { role: 'x', password: 'short' })).toStrictEqual({ refused: { code: 'bad-input', message: 'Pick a role.', field: 'role' } })
    expect(await add(fake, { email: 'mai@kumo.co', password: 'short' })).toStrictEqual({ refused: { code: 'weak-password', message: 'At least 10 characters.', field: 'password' } })
    expect(fake.users.size).toBe(1)
  })

  test('add trims, lowercases and starts with a temporary password at epoch 0', async () => {
    const fake = fakeAuthPlugin([], () => START)
    expect(await add(fake, { name: '  Tom Reyes ', email: ' Tom@Kumo.CO ', password: 'x'.repeat(200) })).toStrictEqual({
      user: { id: 'u-1', name: 'Tom Reyes', email: 'tom@kumo.co', role: 'dev', tempPassword: true, createdAt: '2023-11-14T22:13:20.000Z', epoch: 0 },
    })
  })

  test('role, reset and remove refuse with the plugin messages, with no field where the plugin sends none', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    expect(await raw(fake, 'users.role', { id: 'u-2', role: 'owner' })).toStrictEqual({ refused: { code: 'bad-input', message: 'Pick a role.', field: 'role' } })
    expect(await raw(fake, 'users.role', { id: 'u-9', role: 'owner' })).toStrictEqual({ refused: { code: 'bad-input', message: 'Pick a role.', field: 'role' } })
    expect(await raw(fake, 'users.role', { id: 'u-9', role: 'dev' })).toStrictEqual({ refused: { code: 'not-found', message: 'That person isn’t in the list.' } })
    expect(await raw(fake, 'users.role', { id: 'u-1', role: 'dev' })).toStrictEqual({ refused: { code: 'last-admin', message: 'Make someone else admin first.' } })
    expect(await raw(fake, 'users.reset', { id: 'u-9', password: 'short' })).toStrictEqual({ refused: { code: 'weak-password', message: 'At least 10 characters.', field: 'password' } })
    expect(await raw(fake, 'users.reset', { id: 'u-9', password: 'new-password-1' })).toStrictEqual({ refused: { code: 'not-found', message: 'That person isn’t in the list.' } })
    expect(await raw(fake, 'users.remove', { id: 'u-9' })).toStrictEqual({ refused: { code: 'not-found', message: 'That person isn’t in the list.' } })
    expect(await raw(fake, 'users.remove', { id: 'u-1' })).toStrictEqual({ refused: { code: 'last-admin', message: 'Make someone else admin first.' } })
  })

  test('a role change never moves the epoch, and the same role changes nothing', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    expect(await raw(fake, 'users.role', { id: 'u-2', role: 'biz' })).toMatchObject({ user: { role: 'biz', epoch: 0 } })
    expect(await raw(fake, 'users.role', { id: 'u-2', role: 'admin' })).toMatchObject({ user: { role: 'admin', epoch: 0 } })
    expect(await raw(fake, 'users.role', { id: 'u-1', role: 'dev' })).toMatchObject({ user: { role: 'dev', epoch: 0 } })
  })

  test('reset moves the epoch and sets a temporary password; the old password stops working', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    await raw(fake, 'auth.verify', { email: 'mai@kumo.co', password: 'long-password-2' })
    expect(await raw(fake, 'users.reset', { id: 'u-2', password: 'new-password-1' })).toMatchObject({ user: { epoch: 1, tempPassword: true } })
    expect(await raw(fake, 'auth.verify', { email: 'mai@kumo.co', password: 'long-password-2' })).toStrictEqual({ user: null })
    expect(await raw(fake, 'auth.verify', { email: 'mai@kumo.co', password: 'new-password-1' })).toMatchObject({ user: { epoch: 1, tempPassword: false } })
  })

  test('remove answers the removed person', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    expect(await raw(fake, 'users.remove', { id: 'u-2' })).toMatchObject({ user: { id: 'u-2', email: 'mai@kumo.co' } })
    expect(await raw(fake, 'users.count')).toStrictEqual({ users: 1, admins: 1 })
  })

  test('verify never refuses, normalises the email and clears the temporary password', async () => {
    const fake = fakeAuthPlugin([AIKO])
    expect(await raw(fake, 'auth.verify', { email: 7, password: 'long-password-1' })).toStrictEqual({ user: null })
    expect(await raw(fake, 'auth.verify', { email: `${'a'.repeat(250)}@k.co`, password: 'long-password-1' })).toStrictEqual({ user: null })
    expect(await raw(fake, 'auth.verify', { email: 'aiko@kumo.co', password: 'x'.repeat(201) })).toStrictEqual({ user: null })
    expect(await raw(fake, 'auth.verify', { email: 'aiko@kumo.co', password: 7 })).toStrictEqual({ user: null })
    expect(await raw(fake, 'auth.verify', 'nonsense')).toStrictEqual({ user: null })
    expect(await raw(fake, 'users.get', { id: 'u-1' })).toMatchObject({ user: { tempPassword: true } })
    expect(await raw(fake, 'auth.verify', { email: ' AIKO@Kumo.co ', password: 'long-password-1' })).toMatchObject({ user: { id: 'u-1', tempPassword: false } })
    expect(await raw(fake, 'users.get', { id: 'u-1' })).toMatchObject({ user: { tempPassword: false } })
  })

  test('get, list, count and generate answer the plugin shapes', async () => {
    const fake = fakeAuthPlugin([AIKO, MAI])
    expect(await raw(fake, 'users.get', { id: 7 })).toStrictEqual({ user: null })
    expect(await raw(fake, 'users.get', { id: 'u-9' })).toStrictEqual({ user: null })
    expect(Object.keys((await raw(fake, 'users.get', { id: 'u-1' }) as { user: object }).user).sort()).toEqual(PUBLIC_KEYS)
    expect(((await raw(fake, 'users.list')) as { users: Array<{ id: string }> }).users.map(user => user.id)).toEqual(['u-1', 'u-2'])
    expect(await raw(fake, 'users.count')).toStrictEqual({ users: 2, admins: 1 })
    const passwords = [await raw(fake, 'password.generate'), await raw(fake, 'password.generate'), await raw(fake, 'password.generate')]
    expect(passwords).toStrictEqual([{ password: 'plum-river-48' }, { password: 'cedar-lamp-17' }, { password: 'plum-river-48' }])
    for (const { password } of passwords as Array<{ password: string }>) expect(password).toMatch(/^[a-z]+-[a-z]+-\d{2}$/)
  })

  test('an unknown method answers 404 the way the runtime maps it', async () => {
    expect(await rawCall(fakeAuthPlugin(), 'users.nope')).toStrictEqual({ ok: false, status: 404, error: 'No method users.nope' })
  })
})
