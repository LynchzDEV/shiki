import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { externalText } from '../server/connectors/catalog'
import { readPeople, retireSecrets } from '../server/connectors/people-store'
import { redactProviderText } from '../server/log-redaction'
import { longToken, tokenRuns } from './support/long-token'

const MAX_RESULT = 30_000

let dir: string
const savedConfigDir = process.env.SKD_CONFIG_DIR
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-catalog-'))
  process.env.SKD_CONFIG_DIR = dir
})
afterEach(async () => {
  if (savedConfigDir === undefined) delete process.env.SKD_CONFIG_DIR
  else process.env.SKD_CONFIG_DIR = savedConfigDir
  await rm(dir, { recursive: true, force: true })
})

async function knownToken(): Promise<string> {
  const token = longToken('github_pat_')
  await retireSecrets([token], dir)
  expect((await readPeople(dir)).retired).toContain(token)
  expect(redactProviderText(token)).toBe('[REDACTED]')
  return token
}

describe('externalText redaction', () => {
  test('a known token straddling the clip is redacted before it is fenced and clipped', async () => {
    const token = await knownToken()
    const result = externalText('github', 'search', `${'a'.repeat(MAX_RESULT - 60)}${token} tail`)
    expect(tokenRuns(result, token)).toEqual([])
    expect(result).toContain('[REDACTED]')
  })

  test('a known token in where is redacted', async () => {
    const token = await knownToken()
    const header = externalText('github', `kumo-co/app#${token}`, 'body').split('\n')[0]
    expect(tokenRuns(header, token)).toEqual([])
    expect(header).toContain('[REDACTED]')
  })
})
