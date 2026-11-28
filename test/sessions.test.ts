import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmod, link, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_SESSIONS_PER_USER, SESSION_COOKIE, SESSION_MS, TOUCH_MS, clearedCookie, cookieToken, createSessionStore, loginOf, sessionCookie } from '../server/sessions'

const START = 1_700_000_000_000
let dir: string
let file: string
let now: number
const clock = () => now
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-sessions-'))
  file = join(dir, 'sessions.json')
  now = START
})
afterEach(async () => {
  await chmod(dir, 0o700)
  await rm(dir, { recursive: true, force: true })
})

const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex')
const proxiedRequest = (headers: Record<string, string> = {}) => new Request('http://127.0.0.1:7777/', { headers: { 'x-forwarded-for': '100.64.0.1', ...headers } })

describe('session store', () => {
  test('the constants are the decided ones', () => {
    expect([SESSION_COOKIE, SESSION_MS, TOUCH_MS, MAX_SESSIONS_PER_USER]).toEqual(['skd_session', 604_800_000, 60_000, 20])
  })

  test('create then find gives a live session', async () => {
    const store = await createSessionStore({ file, clock })
    const { token, id, session } = await store.create('u-1', 0, null)
    expect(id).toBe(sha256Hex(token))
    expect(session).toEqual({ userId: 'u-1', epoch: 0, login: null, createdAt: 1_700_000_000_000, expiresAt: 1_700_604_800_000, lastSeenAt: 1_700_000_000_000 })
    expect(store.find(token)).toEqual({ id, session, state: 'live' })
  })

  test('a session keeps the epoch and the tailnet login it was made with', async () => {
    const store = await createSessionStore({ file, clock })
    const { token } = await store.create('u-1', 3, 'aiko@example.com')
    expect(store.find(token)?.session).toMatchObject({ epoch: 3, login: 'aiko@example.com' })
    expect((await createSessionStore({ file, clock })).find(token)?.session).toMatchObject({ epoch: 3, login: 'aiko@example.com' })
  })

  test('two sign-ins for one person give two different tokens, and neither is caller-chosen', async () => {
    const store = await createSessionStore({ file, clock })
    const first = await store.create('u-1', 0, null)
    const second = await store.create('u-1', 0, null)
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(second.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(second.token).not.toBe(first.token)
    expect(store.find(first.token)?.state).toBe('live')
    expect(store.find(second.token)?.state).toBe('live')
    expect(store.find('not-a-token')).toBeNull()
    expect(store.find('')).toBeNull()
  })

  test('the token never appears in sessions.json', async () => {
    const store = await createSessionStore({ file, clock })
    const { token } = await store.create('u-1', 0, null)
    const text = await readFile(file, 'utf8')
    expect(text.includes(token)).toBe(false)
    expect(text.includes(sha256Hex(token))).toBe(true)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  test('a session is expired after 7 days', async () => {
    const store = await createSessionStore({ file, clock })
    const { token } = await store.create('u-1', 0, null)
    now = START + SESSION_MS - 1
    expect(store.find(token)?.state).toBe('live')
    now = START + SESSION_MS
    expect(store.find(token)?.state).toBe('expired')
    now = START + SESSION_MS + 1
    expect(store.find(token)?.state).toBe('expired')
  })

  test('a session is never extended by use', async () => {
    const store = await createSessionStore({ file, clock })
    const { token, id } = await store.create('u-1', 0, null)
    now = START + SESSION_MS - 1_000
    await store.touch(id)
    expect(store.find(token)?.session.expiresAt).toBe(1_700_604_800_000)
  })

  test('touch updates lastSeenAt at most once a minute', async () => {
    const store = await createSessionStore({ file, clock })
    const { token, id } = await store.create('u-1', 0, null)
    now = START + 30_000
    await store.touch(id)
    expect(store.find(token)?.session.lastSeenAt).toBe(1_700_000_000_000)
    expect(store.lastActive()['u-1']).toBe(1_700_000_000_000)
    now = START + 61_000
    await store.touch(id)
    expect(store.find(token)?.session.lastSeenAt).toBe(1_700_000_061_000)
    expect(store.lastActive()['u-1']).toBe(1_700_000_061_000)
    expect((await createSessionStore({ file, clock })).lastActive()['u-1']).toBe(1_700_000_061_000)
  })

  test('revokeUser removes every session of that person only', async () => {
    const store = await createSessionStore({ file, clock })
    const a = await store.create('u-1', 0, null)
    await store.create('u-1', 0, null)
    const b = await store.create('u-2', 0, null)
    expect(await store.revokeUser('u-1')).toBe(2)
    expect(store.count()).toBe(1)
    expect(store.find(a.token)).toBeNull()
    expect(store.find(b.token)?.state).toBe('live')
    expect((await createSessionStore({ file, clock })).count()).toBe(1)
  })

  test('revoke removes one session and revokeAll removes every one', async () => {
    const store = await createSessionStore({ file, clock })
    const a = await store.create('u-1', 0, null)
    const b = await store.create('u-1', 0, null)
    await store.create('u-2', 0, null)
    await store.revoke(a.id)
    expect(store.find(a.token)).toBeNull()
    expect(store.find(b.token)?.state).toBe('live')
    expect(await store.revokeAll()).toBe(2)
    expect(store.count()).toBe(0)
    expect((await createSessionStore({ file, clock })).count()).toBe(0)
  })

  test('a revoke is written to disk', async () => {
    const store = await createSessionStore({ file, clock })
    const a = await store.create('u-1', 0, null)
    const b = await store.create('u-1', 0, null)
    await store.revoke(a.id)
    const reloaded = await createSessionStore({ file, clock })
    expect(reloaded.find(a.token)).toBeNull()
    expect(reloaded.find(b.token)?.state).toBe('live')
  })

  test('a revoke whose write fails rejects and leaves the session as it was', async () => {
    const store = await createSessionStore({ file, clock })
    const a = await store.create('u-1', 0, null)
    await chmod(dir, 0o500)
    await expect(store.revoke(a.id)).rejects.toThrow()
    await expect(store.revokeUser('u-1')).rejects.toThrow()
    expect(store.find(a.token)?.state).toBe('live')
    await chmod(dir, 0o700)
    expect((await createSessionStore({ file, clock })).find(a.token)?.state).toBe('live')
    await store.revoke(a.id)
    expect(store.find(a.token)).toBeNull()
  })

  test('a second store on the same file cannot bring a revoked session back', async () => {
    const first = await createSessionStore({ file, clock })
    const revoked = await first.create('u-1', 0, null)
    const second = await createSessionStore({ file, clock })
    await first.revoke(revoked.id)
    const kept = await second.create('u-2', 0, null)
    expect(second.find(revoked.token)).toBeNull()
    const reloaded = await createSessionStore({ file, clock })
    expect(reloaded.find(revoked.token)).toBeNull()
    expect(reloaded.find(kept.token)?.state).toBe('live')
  })

  test('sessions.json is replaced by a rename, never rewritten in place', async () => {
    const store = await createSessionStore({ file, clock })
    await store.create('u-1', 0, null)
    const before = await readFile(file, 'utf8')
    await link(file, `${file}.witness`)
    await store.create('u-2', 0, null)
    expect(await readFile(`${file}.witness`, 'utf8')).toBe(before)
    expect(await readFile(file, 'utf8')).not.toBe(before)
  })

  test('reissue swaps the current session for a new token at the new epoch and ends the person\'s other sessions', async () => {
    const store = await createSessionStore({ file, clock })
    const current = await store.create('u-1', 0, 'aiko@example.com')
    const other = await store.create('u-1', 0, null)
    const someoneElse = await store.create('u-2', 0, null)
    now = START + 90_000
    const reissued = await store.reissue(current.id, 1)
    expect(reissued?.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(reissued?.token).not.toBe(current.token)
    expect(reissued?.id).toBe(sha256Hex(reissued!.token))
    expect(reissued?.session).toEqual({ userId: 'u-1', epoch: 1, login: 'aiko@example.com', createdAt: 1_700_000_000_000, expiresAt: 1_700_604_800_000, lastSeenAt: 1_700_000_090_000 })
    expect(store.find(current.token)).toBeNull()
    expect(store.find(other.token)).toBeNull()
    expect(store.find(someoneElse.token)?.state).toBe('live')
    const reloaded = await createSessionStore({ file, clock })
    expect(reloaded.find(reissued!.token)?.session.epoch).toBe(1)
    expect(reloaded.find(current.token)).toBeNull()
    expect(reloaded.count()).toBe(2)
  })

  test('the token reissue replaced stays known as replaced for 60 seconds, the person\'s other tokens never do', async () => {
    const store = await createSessionStore({ file, clock })
    const current = await store.create('u-1', 0, null)
    const other = await store.create('u-1', 0, null)
    await store.reissue(current.id, 1)
    expect(store.replaced(current.token)).toBe(true)
    expect(store.replaced(other.token)).toBe(false)
    expect(store.replaced('x'.repeat(43))).toBe(false)
    now = START + 59_999
    expect(store.replaced(current.token)).toBe(true)
    now = START + 60_000
    expect(store.replaced(current.token)).toBe(false)
  })

  test('reissue answers null for a session that is gone or expired, and changes nothing', async () => {
    const store = await createSessionStore({ file, clock })
    const other = await store.create('u-1', 0, null)
    expect(await store.reissue('0'.repeat(64), 1)).toBeNull()
    const expiring = await store.create('u-1', 0, null)
    now = START + SESSION_MS
    expect(await store.reissue(expiring.id, 1)).toBeNull()
    expect(store.find(other.token)?.state).toBe('expired')
    expect(store.count()).toBe(2)
  })

  test('sessions expired more than 7 days ago are dropped when the store loads, and when a session is created', async () => {
    const store = await createSessionStore({ file, clock })
    const old = await store.create('u-1', 0, null)
    now = START + 1_000
    const recent = await store.create('u-2', 0, null)
    now = START + 2 * SESSION_MS + 500
    const reloaded = await createSessionStore({ file, clock })
    expect(reloaded.find(old.token)).toBeNull()
    expect(reloaded.find(recent.token)?.state).toBe('expired')
    now = START + 2 * SESSION_MS + 1_001
    await reloaded.create('u-3', 0, null)
    expect(reloaded.find(recent.token)).toBeNull()
    expect(reloaded.count()).toBe(1)
  })

  test('a person keeps at most 20 sessions', async () => {
    const store = await createSessionStore({ file, clock })
    const tokens: string[] = []
    for (let n = 0; n < 21; n += 1) tokens.push((await store.create('u-1', 0, null)).token)
    expect(store.count()).toBe(20)
    expect(store.find(tokens[0]!)).toBeNull()
    expect(store.find(tokens[1]!)?.state).toBe('live')
    expect(store.find(tokens[20]!)?.state).toBe('live')
  })

  test('the 21st sign-in drops the oldest by sign-in time, not by token order', async () => {
    const store = await createSessionStore({ file, clock })
    const tokens: string[] = []
    for (let n = 0; n < 20; n += 1) {
      now = START + n * 1_000
      tokens.push((await store.create('u-1', 0, null)).token)
    }
    now = START + 30_000
    await store.create('u-1', 0, null)
    expect(store.find(tokens[0]!)).toBeNull()
    expect(store.find(tokens[1]!)?.state).toBe('live')
  })

  test('a corrupt sessions.json starts empty instead of failing the boot', async () => {
    const warned: string[] = []
    const original = console.warn
    console.warn = (line: unknown) => { warned.push(String(line)) }
    try {
      await writeFile(file, '{ "sessions": ')
      const store = await createSessionStore({ file, clock })
      expect(store.count()).toBe(0)
      await writeFile(file, JSON.stringify({ sessions: { abc: { userId: 'u-1' } }, lastActive: {} }))
      expect((await createSessionStore({ file, clock })).count()).toBe(0)
      const { token } = await store.create('u-1', 0, null)
      expect((await createSessionStore({ file, clock })).find(token)?.state).toBe('live')
    } finally {
      console.warn = original
    }
    expect(warned).toEqual(Array(3).fill(`${file} could not be read, so everyone signs in again`))
  })
})

describe('session cookie', () => {
  test('a local sign-in cookie has no Secure flag', () => {
    expect(sessionCookie('t', new Request('http://127.0.0.1:7777/'))).toBe('skd_session=t; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800')
  })

  test('a proxied sign-in sets Secure under the __Host- name', () => {
    expect(sessionCookie('t', proxiedRequest())).toBe('__Host-skd_session=t; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800; Secure')
    expect(sessionCookie('t', new Request('http://127.0.0.1:7777/', { headers: { 'tailscale-user-login': 'aiko@example.com' } }))).toBe('__Host-skd_session=t; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800; Secure')
  })

  test('the cleared cookie has the same flags and no age', () => {
    expect(clearedCookie(new Request('http://127.0.0.1:7777/'))).toBe('skd_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')
    expect(clearedCookie(proxiedRequest())).toBe('__Host-skd_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure')
  })

  test('cookieToken reads skd_session among other cookies', () => {
    const withCookie = (cookie: string) => new Request('http://127.0.0.1:7777/', { headers: { cookie } })
    expect(cookieToken(withCookie('a=1; skd_session=abc; b=2'))).toBe('abc')
    expect(cookieToken(withCookie('skd_session=abc'))).toBe('abc')
    expect(cookieToken(withCookie('not_skd_session=abc; a=1'))).toBeNull()
    expect(cookieToken(withCookie('skd_session='))).toBeNull()
    expect(cookieToken(new Request('http://127.0.0.1:7777/'))).toBeNull()
    expect(cookieToken(withCookie('__Host-skd_session=abc'))).toBeNull()
  })

  test('a proxied request reads only the __Host- cookie, so a sibling tailnet host cannot plant one', () => {
    const proxiedWith = (cookie: string) => proxiedRequest({ cookie })
    expect(cookieToken(proxiedWith('skd_session=planted; __Host-skd_session=abc'))).toBe('abc')
    expect(cookieToken(proxiedWith('skd_session=planted'))).toBeNull()
  })

  test('each request reads only the cookie name of its own transport', () => {
    const both = 'skd_session=plain-token; __Host-skd_session=tailnet-token'
    expect(cookieToken(new Request('http://127.0.0.1:7777/', { headers: { cookie: both } }))).toBe('plain-token')
    expect(cookieToken(proxiedRequest({ cookie: both }))).toBe('tailnet-token')
    expect(cookieToken(new Request('http://127.0.0.1:7777/', { headers: { cookie: '__Host-skd_session=tailnet-token' } }))).toBeNull()
    expect(cookieToken(proxiedRequest({ cookie: 'skd_session=plain-token' }))).toBeNull()
  })

  test('loginOf reads the tailnet login only from a proxied request', () => {
    expect(loginOf(proxiedRequest({ 'tailscale-user-login': ' Aiko@Example.com ' }))).toBe('aiko@example.com')
    expect(loginOf(proxiedRequest())).toBeNull()
    expect(loginOf(new Request('http://127.0.0.1:7777/'))).toBeNull()
  })
})
