import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { turnOf, turnPrincipal, turnToken } from '../server/turn-tokens'
import type { JobRecord } from '../server/jobs'
import { readApiToken } from '../server/secrets'
import { resolveToken } from '../cli/shiki'

const key = 'k'.repeat(64)
let id: string
let tmp: string

beforeEach(async () => {
  id = crypto.randomUUID()
  tmp = await mkdtemp(join(tmpdir(), 'mc-turn-tokens-'))
})

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true })
})

describe('turn tokens', () => {
  test('a turn token names its job', () => {
    expect(turnOf(`Bearer ${turnToken(id, key)}`, key)).toBe(id)
  })

  test('a token from before a key change is invalid, not missing', () => {
    expect(turnOf(`Bearer ${turnToken(id, 'x'.repeat(64))}`, key)).toBe('invalid')
  })

  test('a token with another job id is invalid', () => {
    const forged = turnToken(id, key).replace(id, crypto.randomUUID())
    expect(turnOf(`Bearer ${forged}`, key)).toBe('invalid')
  })

  test('the API token is not a turn token', () => {
    expect(turnOf(`Bearer ${key}`, key)).toBeNull()
    expect(turnOf(null, key)).toBeNull()
  })

  test("the CLI sends a bot turn's own token, not the owner's file", async () => {
    await writeFile(join(tmp, 'secrets.json'), JSON.stringify({ apiToken: 'owner' }))
    const token = turnToken(id, key)
    expect(await resolveToken({ SKD_TOKEN: token, SKD_CONFIG_DIR: tmp })).toBe(token)
  })
})

describe('turnPrincipal', () => {
  beforeEach(() => { process.env.SKD_CONFIG_DIR = tmp })
  afterEach(() => { delete process.env.SKD_CONFIG_DIR })
  const turnRecord = (extra: Partial<JobRecord> = {}) => ({ id, status: 'running', purpose: 'chat', threadRoot: 'chat-1', owner: 'u-2', chatRole: 'biz', ...extra }) as JobRecord
  const sent = async () => new Request('http://localhost/api/jobs', { headers: { authorization: `Bearer ${turnToken(id, await readApiToken())}` } })

  test("a running turn names its chat, its chat's owner and the owner's role", async () => {
    expect(await turnPrincipal(await sent(), () => turnRecord())).toEqual({ via: 'turn', turn: id, chatId: 'chat-1', userId: 'u-2', role: 'biz' })
  })

  test('a running turn with no chatRole is invalid, never Admin', async () => {
    expect(await turnPrincipal(await sent(), () => turnRecord({ chatRole: undefined }))).toBe('invalid')
  })

  test('a turn that has ended is invalid', async () => {
    expect(await turnPrincipal(await sent(), () => turnRecord({ status: 'done' }))).toBe('invalid')
  })

  test('a request without a turn token has no turn principal', async () => {
    expect(await turnPrincipal(new Request('http://localhost/api/jobs'), () => turnRecord())).toBeNull()
  })
})
