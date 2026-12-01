import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from 'jose'

import { accessConfig, useAccessKeys, verifiedAccessEmail, type AccessConfig } from '../server/cloudflare-access'

const CONFIG: AccessConfig = { host: 'kbot.example.com', gate: 'Cloudflare Access', issuer: 'https://kumo.cloudflareaccess.com', audience: 'aud-tag-1' }
const GOOGLE: AccessConfig = { host: 'kbot.example.com', gate: 'Google sign-in', issuer: 'https://accounts.google.com', audience: '1234-abc.apps.googleusercontent.com', domain: 'kumo.co' }
const ENV_NAMES = ['SKD_PUBLIC_HOST', 'SKD_ACCESS_TEAM', 'SKD_ACCESS_AUD', 'SKD_GOOGLE_CLIENT_ID', 'SKD_GOOGLE_DOMAIN'] as const
const GOOGLE_ENV = { SKD_PUBLIC_HOST: 'kbot.example.com', SKD_GOOGLE_CLIENT_ID: '1234-abc.apps.googleusercontent.com', SKD_GOOGLE_DOMAIN: 'kumo.co' }

type Keys = Awaited<ReturnType<typeof generateKeyPair>>
let signing: Keys
let stranger: Keys

async function jwks(keys: Keys): Promise<JWK> {
  return { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256' }
}

function token(keys: Keys, claims: Record<string, unknown> = {}, options: { issuer?: string; audience?: string; expires?: string } = {}, config: AccessConfig = CONFIG): Promise<string> {
  return new SignJWT({ email: 'Aiko@Kumo.co', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(options.issuer ?? config.issuer)
    .setAudience(options.audience ?? config.audience)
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

  test('reads a Google sign-in gate instead of Cloudflare Access', () => {
    Object.assign(process.env, { ...GOOGLE_ENV, SKD_GOOGLE_DOMAIN: 'Kumo.co' })
    expect(accessConfig()).toEqual(GOOGLE)
  })

  test('stays off when the Google settings are missing, malformed or mixed with Cloudflare ones', () => {
    const broken: Array<Record<string, string>> = [
      { SKD_GOOGLE_CLIENT_ID: '' },
      { SKD_GOOGLE_DOMAIN: '' },
      { SKD_GOOGLE_CLIENT_ID: 'not-a-client-id' },
      { SKD_GOOGLE_DOMAIN: 'kumo' },
      { SKD_GOOGLE_DOMAIN: '@kumo.co' },
      { SKD_ACCESS_TEAM: 'kumo.cloudflareaccess.com', SKD_ACCESS_AUD: 'aud-tag-1' },
    ]
    for (const change of broken) {
      for (const name of ENV_NAMES) delete process.env[name]
      Object.assign(process.env, GOOGLE_ENV, change)
      for (const [name, value] of Object.entries(change)) if (value === '') delete process.env[name]
      expect(accessConfig()).toBeNull()
    }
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

describe('verifiedAccessEmail behind Google sign-in', () => {
  const google = (claims: Record<string, unknown> = {}, options: { issuer?: string; audience?: string; expires?: string } = {}, keys: Keys = signing) =>
    token(keys, { email: 'Aiko@Kumo.co', hd: 'kumo.co', email_verified: true, ...claims }, options, GOOGLE)

  test('returns the lowercased email from a Google token for this client and domain', async () => {
    expect(await verifiedAccessEmail(await google(), GOOGLE)).toBe('aiko@kumo.co')
  })

  test('takes both spellings of the Google issuer', async () => {
    expect(await verifiedAccessEmail(await google({}, { issuer: 'accounts.google.com' }), GOOGLE)).toBe('aiko@kumo.co')
  })

  test('refuses a token signed by another key, for another client or from another issuer', async () => {
    expect(await verifiedAccessEmail(await google({}, {}, stranger), GOOGLE)).toBeNull()
    expect(await verifiedAccessEmail(await google({}, { audience: 'other.apps.googleusercontent.com' }), GOOGLE)).toBeNull()
    expect(await verifiedAccessEmail(await google({}, { issuer: 'https://kumo.cloudflareaccess.com' }), GOOGLE)).toBeNull()
  })

  test('refuses an expired token', async () => {
    expect(await verifiedAccessEmail(await google({}, { expires: '-1m' }), GOOGLE)).toBeNull()
  })

  test('refuses a person outside the Workspace domain or with an unverified email', async () => {
    expect(await verifiedAccessEmail(await google({ hd: undefined, email: 'aiko@gmail.com' }), GOOGLE)).toBeNull()
    expect(await verifiedAccessEmail(await google({ hd: 'other.co', email: 'aiko@other.co' }), GOOGLE)).toBeNull()
    expect(await verifiedAccessEmail(await google({ hd: 'kumo.co', email: 'aiko@other.co' }), GOOGLE)).toBeNull()
    expect(await verifiedAccessEmail(await google({ email_verified: false }), GOOGLE)).toBeNull()
    expect(await verifiedAccessEmail(await google({ email_verified: undefined }), GOOGLE)).toBeNull()
  })

  test('a Cloudflare Access token does not pass the Google gate', async () => {
    expect(await verifiedAccessEmail(await token(signing), GOOGLE)).toBeNull()
  })
})
