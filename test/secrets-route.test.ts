import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Elysia } from 'elysia'

import { createApp } from '../server/index'
import { configPath } from '../server/secrets'
import { turnToken } from '../server/turn-tokens'

const TOKEN = 'zai-token-must-never-be-echoed'

let dir: string
let app: Elysia

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mc-secrets-route-'))
  process.env.SKD_CONFIG_DIR = dir
  app = await createApp()
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(dir, { recursive: true, force: true })
})

const FOREIGN_ORIGIN = { host: '127.0.0.1:7777', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }

function post(body: unknown, foreign = false): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(foreign ? FOREIGN_ORIGIN : {}) }
  return new Request('http://localhost/api/secrets', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function get(foreign = false): Request {
  return new Request('http://localhost/api/secrets', foreign ? { headers: FOREIGN_ORIGIN } : undefined)
}

describe('local-access guard', () => {
  test('both verbs are 403 from a foreign Origin', async () => {
    expect((await app.handle(get(true))).status).toBe(403)
    expect((await app.handle(post({ zaiAuthToken: TOKEN }, true))).status).toBe(403)
  })
})

describe('GET /api/secrets', () => {
  test('returns the public view only', async () => {
    const body = await (await app.handle(get())).json()
    expect(body).toEqual({
      zaiBaseUrl: 'https://api.z.ai/api/anthropic',
      zaiAuthTokenConfigured: false,
      apiTokenConfigured: true,
      notifyWebhookUrl: null,
      notifyWebhookKeyConfigured: false,
      resendApiKeyConfigured: false,
      mailFrom: null,
    })
  })
})

describe('POST /api/secrets/api-token/reveal', () => {
  test('is refused from a foreign Origin', async () => {
    const response = await app.handle(
      new Request('http://localhost/api/secrets/api-token/reveal', { method: 'POST', headers: FOREIGN_ORIGIN }),
    )
    expect(response.status).toBe(403)
  })

  test('returns the token value once per call', async () => {
    const response = await app.handle(
      new Request('http://localhost/api/secrets/api-token/reveal', { method: 'POST' }),
    )
    expect(response.status).toBe(200)
    const body = (await response.json()) as { apiToken: string }
    expect(body.apiToken.startsWith('mct_')).toBe(true)
  })
})

describe('POST /api/secrets/api-token/rotate', () => {
  test('is refused from a foreign Origin', async () => {
    const response = await app.handle(
      new Request('http://localhost/api/secrets/api-token/rotate', { method: 'POST', headers: FOREIGN_ORIGIN }),
    )
    expect(response.status).toBe(403)
  })

  test('invalidates the previous token', async () => {
    const revealed = await app.handle(
      new Request('http://localhost/api/secrets/api-token/reveal', { method: 'POST' }),
    )
    const before = ((await revealed.json()) as { apiToken: string }).apiToken

    const rotated = await app.handle(
      new Request('http://localhost/api/secrets/api-token/rotate', { method: 'POST' }),
    )
    expect(rotated.status).toBe(200)
    const after = ((await rotated.json()) as { apiToken: string }).apiToken
    expect(after).not.toBe(before)

    const rejected = await app.handle(
      new Request('http://rebind.example/api/jobs', { headers: { authorization: `Bearer ${before}` } }),
    )
    expect(rejected.status).toBe(403)
  })
})

describe('POST /api/secrets', () => {
  test('accepts a token, stores it, and never echoes the value', async () => {
    const response = await app.handle(post({ zaiAuthToken: TOKEN }))
    expect(response.status).toBe(200)

    const written = await response.text()
    expect(written).not.toContain(TOKEN)
    expect(JSON.parse(written)).toEqual({
      ok: true,
      zaiBaseUrl: 'https://api.z.ai/api/anthropic',
      zaiAuthTokenConfigured: true,
      apiTokenConfigured: true,
      notifyWebhookUrl: null,
      notifyWebhookKeyConfigured: false,
      resendApiKeyConfigured: false,
      mailFrom: null,
    })

    const stored: unknown = JSON.parse(await readFile(configPath('secrets.json'), 'utf8'))
    expect((stored as { zaiAuthToken: string }).zaiAuthToken).toBe(TOKEN)

    const readBack = await (await app.handle(get())).text()
    expect(readBack).not.toContain(TOKEN)
    expect(JSON.parse(readBack).zaiAuthTokenConfigured).toBe(true)
  })

  test('updates the base url', async () => {
    const response = await app.handle(post({ zaiBaseUrl: 'https://proxy.example.com/anthropic' }))
    expect(response.status).toBe(200)

    const body = await (await app.handle(get())).json()
    expect(body.zaiBaseUrl).toBe('https://proxy.example.com/anthropic')
  })

  test('a partial write leaves the other values alone', async () => {
    await app.handle(post({ zaiAuthToken: TOKEN, zaiBaseUrl: 'https://one.example.com' }))
    await app.handle(post({ zaiBaseUrl: 'https://two.example.com' }))

    const body = await (await app.handle(get())).json()
    expect(body.zaiBaseUrl).toBe('https://two.example.com')
    expect(body.zaiAuthTokenConfigured).toBe(true)
  })

  test('rejects an empty patch', async () => {
    const response = await app.handle(post({}))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'nothing to update' })
  })

  test('rejects a blank token instead of clearing the stored one', async () => {
    await app.handle(post({ zaiAuthToken: TOKEN }))
    const response = await app.handle(post({ zaiAuthToken: '   ' }))
    expect(response.status).toBe(400)
    expect((await (await app.handle(get())).json()).zaiAuthTokenConfigured).toBe(true)
  })

  test('rejects a non-http base url', async () => {
    const response = await app.handle(post({ zaiBaseUrl: 'file:///etc/passwd' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'zaiBaseUrl must be an http(s) url' })
  })

  test('stores the webhook url and key, shows the url, never echoes the key', async () => {
    const key = 'whk-must-never-be-echoed'
    const response = await app.handle(post({ notifyWebhookUrl: 'https://bot.example/hook', notifyWebhookKey: key }))
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(key)
    expect(JSON.parse(text)).toMatchObject({ notifyWebhookUrl: 'https://bot.example/hook', notifyWebhookKeyConfigured: true })
    expect(await (await app.handle(get())).text()).not.toContain(key)
  })

  test('rejects an http webhook url', async () => {
    const response = await app.handle(post({ notifyWebhookUrl: 'http://bot.example/hook' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'notifyWebhookUrl must be an https url' })
  })

  test('null clears the webhook url and key, a blank key is refused', async () => {
    await app.handle(post({ notifyWebhookUrl: 'https://bot.example/hook', notifyWebhookKey: 'k' }))
    expect((await app.handle(post({ notifyWebhookKey: '  ' }))).status).toBe(400)
    const cleared = await app.handle(post({ notifyWebhookUrl: null, notifyWebhookKey: null, resendApiKey: null, mailFrom: null }))
    expect(await cleared.json()).toMatchObject({ notifyWebhookUrl: null, notifyWebhookKeyConfigured: false })
  })

  test('stores the Resend key and From address, shows the address, never echoes the key', async () => {
    const key = 're_must_never_be_echoed'
    const response = await app.handle(post({ resendApiKey: key, mailFrom: 'Shikidan <noreply@shikidan.com>' }))
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(key)
    expect(JSON.parse(text)).toMatchObject({ resendApiKeyConfigured: true, mailFrom: 'Shikidan <noreply@shikidan.com>' })
    expect(await (await app.handle(get())).text()).not.toContain(key)
  })

  test('refuses a From that is not one address', async () => {
    const response = await app.handle(post({ mailFrom: 'a@b.co, c@d.co' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'mailFrom must be one address, like noreply@example.com or Shikidan <noreply@example.com>' })
  })

  test('null clears the Resend key and From address', async () => {
    await app.handle(post({ resendApiKey: 're_k', mailFrom: 'noreply@shikidan.com' }))
    const cleared = await app.handle(post({ resendApiKey: null, mailFrom: null }))
    expect(await cleared.json()).toMatchObject({ resendApiKeyConfigured: false, mailFrom: null })
  })

  test('a bind address is not a setting any more', async () => {
    const response = await app.handle(post({ bind: '0.0.0.0:7788', confirmAnyInterface: true }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'nothing to update' })
  })
})

describe('turn tokens', () => {
  test('a bot turn token cannot reveal or rotate the API token', async () => {
    const before = (await (await app.handle(new Request('http://localhost/api/secrets/api-token/reveal', { method: 'POST' }))).json()) as { apiToken: string }
    const headers = { authorization: `Bearer ${turnToken(crypto.randomUUID(), before.apiToken)}` }
    for (const path of ['/api/secrets/api-token/reveal', '/api/secrets/api-token/rotate']) {
      const response = await app.handle(new Request(`http://localhost${path}`, { method: 'POST', headers }))
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: "Bots can't read or change the cockpit's secrets." })
    }
    expect((await app.handle(new Request('http://localhost/api/secrets', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ zaiAuthToken: TOKEN }) }))).status).toBe(403)
    const after = await app.handle(new Request('http://localhost/api/secrets/api-token/reveal', { method: 'POST' }))
    expect(after.status).toBe(200)
    expect(((await after.json()) as { apiToken: string }).apiToken).toBe(before.apiToken)
  })
})
