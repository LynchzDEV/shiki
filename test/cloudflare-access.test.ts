import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from 'jose'

import { accessConfig, useAccessKeys, verifiedAccessEmail, type AccessConfig } from '../server/cloudflare-access'

const CONFIG: AccessConfig = { host: 'kbot.example.com', issuer: 'https://kumo.cloudflareaccess.com', audience: 'aud-tag-1' }
const ENV_NAMES = ['SKD_PUBLIC_HOST', 'SKD_ACCESS_TEAM', 'SKD_ACCESS_AUD'] as const

type Keys = Awaited<ReturnType<typeof generateKeyPair>>
let signing: Keys
let stranger: Keys

async function jwks(keys: Keys): Promise<JWK> {
  return { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256' }
}

function token(keys: Keys, claims: Record<string, unknown> = {}, options: { issuer?: string; audience?: string; expires?: string } = {}): Promise<string> {
  return new SignJWT({ email: 'Aiko@Kumo.co', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(options.issuer ?? CONFIG.issuer)
    .setAudience(options.audience ?? CONFIG.audience)
    .setIssuedAt()
    .setExpirationTime(options.expires ?? '10m')
    .sign(keys.privateKey)
}

beforeAll(async () => {
  signing = await generateKeyPair('RS256')
  stranger = await generateKeyPair('RS256')
  useAccessKeys(createLocalJWKSet({ keys: [await jwks(signing)] }))
})

afterEach(() => {
  for (const name of ENV_NAMES) delete process.env[name]
})

describe('accessConfig', () => {
  test('is off when none of the three settings is set', () => {
    expect(accessConfig()).toBeNull()
  })

  test('reads the host, team and audience', () => {
    Object.assign(process.env, { SKD_PUBLIC_HOST: 'KBot.Example.com', SKD_ACCESS_TEAM: 'kumo.cloudflareaccess.com', SKD_ACCESS_AUD: 'aud-tag-1' })
    expect(accessConfig()).toEqual(CONFIG)
  })

  test('stays off when any one setting is missing or malformed', () => {
    const full = { SKD_PUBLIC_HOST: 'kbot.example.com', SKD_ACCESS_TEAM: 'kumo.cloudflareaccess.com', SKD_ACCESS_AUD: 'aud-tag-1' }
    const broken: Array<Record<string, string>> = [
      { SKD_PUBLIC_HOST: '' },
      { SKD_ACCESS_TEAM: '' },
      { SKD_ACCESS_AUD: '' },
      { SKD_PUBLIC_HOST: 'pc.tail1234.ts.net' },
      { SKD_PUBLIC_HOST: 'localhost' },
      { SKD_PUBLIC_HOST: 'kbot.example.com:8443' },
      { SKD_ACCESS_TEAM: 'kumo.example.com' },
      { SKD_ACCESS_TEAM: 'https://kumo.cloudflareaccess.com' },
    ]
    for (const change of broken) {
      for (const name of ENV_NAMES) delete process.env[name]
      Object.assign(process.env, full, change)
      for (const [name, value] of Object.entries(change)) if (value === '') delete process.env[name]
      expect(accessConfig()).toBeNull()
    }
  })
})

describe('verifiedAccessEmail', () => {
  test('returns the lowercased email from a token Access signed for this app', async () => {
    expect(await verifiedAccessEmail(await token(signing), CONFIG)).toBe('aiko@kumo.co')
  })

  test('refuses a missing or garbled token', async () => {
    expect(await verifiedAccessEmail(null, CONFIG)).toBeNull()
    expect(await verifiedAccessEmail('', CONFIG)).toBeNull()
    expect(await verifiedAccessEmail('not.a.token', CONFIG)).toBeNull()
  })

  test('refuses a token signed by another key', async () => {
    expect(await verifiedAccessEmail(await token(stranger), CONFIG)).toBeNull()
  })

  test('refuses a token for another application or another team', async () => {
    expect(await verifiedAccessEmail(await token(signing, {}, { audience: 'other-aud' }), CONFIG)).toBeNull()
    expect(await verifiedAccessEmail(await token(signing, {}, { issuer: 'https://other.cloudflareaccess.com' }), CONFIG)).toBeNull()
  })

  test('refuses an expired token', async () => {
    expect(await verifiedAccessEmail(await token(signing, {}, { expires: '-1m' }), CONFIG)).toBeNull()
  })

  test('refuses a token without an email, such as a service token', async () => {
    expect(await verifiedAccessEmail(await token(signing, { email: undefined, common_name: 'svc' }), CONFIG)).toBeNull()
    expect(await verifiedAccessEmail(await token(signing, { email: '' }), CONFIG)).toBeNull()
  })
})
