import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { turnOf, turnToken } from '../server/turn-tokens'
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
