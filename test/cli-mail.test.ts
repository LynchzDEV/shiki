import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-cli-mail-'))
  process.env.SKD_CONFIG_DIR = configDir
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
})

type Call = { method: string; path: string; body: Record<string, unknown> | undefined }

function harness(reply: (call: Call) => Response | undefined = () => undefined, stdin = '') {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: url.pathname, body: text === '' ? undefined : JSON.parse(text) as Record<string, unknown> }
      calls.push(call)
      return reply(call) ?? Response.json({ ok: true })
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    stdin: async () => stdin,
    cwd: '/work/here',
  }
  return { deps, calls, out: () => out, err: () => err }
}

describe('shiki mail', () => {
  test('status shows whether email is set up, the From address and where links point', async () => {
    const h = harness(() => Response.json({ configured: true, from: 'Shikidan <noreply@shikidan.com>', keyConfigured: true, links: 'https://kbot.shikidan.com/' }))
    expect(await main(['mail'], h.deps)).toBe(0)
    expect(h.calls.map(call => `${call.method} ${call.path}`)).toEqual(['GET /api/mail'])
    for (const text of ['Shikidan <noreply@shikidan.com>', 'https://kbot.shikidan.com/', 'configured']) expect(h.out()).toContain(text)
  })

  test('test sends to the given address and says where it went', async () => {
    const h = harness(() => Response.json({ ok: true, to: 'ops@kumo.co' }))
    expect(await main(['mail', 'test', '--to', 'ops@kumo.co'], h.deps)).toBe(0)
    expect(h.calls[0]).toEqual({ method: 'POST', path: '/api/mail/test', body: { to: 'ops@kumo.co' } })
    expect(h.out()).toBe('Sent a test email to ops@kumo.co.\n')
  })

  test('test shows why a send failed and exits non-zero', async () => {
    const h = harness(() => Response.json({ error: 'Resend refused the mail (401): Invalid API key.' }, { status: 502 }))
    expect(await main(['mail', 'test', '--to', 'ops@kumo.co'], h.deps)).not.toBe(0)
    expect(h.err()).toContain('Invalid API key')
  })

  test('set-from posts the address to secrets', async () => {
    const h = harness()
    expect(await main(['mail', 'set-from', 'Shikidan <noreply@shikidan.com>'], h.deps)).toBe(0)
    expect(h.calls[0]).toEqual({ method: 'POST', path: '/api/secrets', body: { mailFrom: 'Shikidan <noreply@shikidan.com>' } })
    expect(h.out()).toBe('Saved the From address.\n')
  })

  test('set-key - reads the key from stdin and never prints it', async () => {
    const h = harness(() => undefined, 're_from_stdin\n')
    expect(await main(['mail', 'set-key', '-'], h.deps)).toBe(0)
    expect(h.calls[0]?.body).toEqual({ resendApiKey: 're_from_stdin' })
    expect(h.out()).not.toContain('re_from_stdin')
  })

  test('set-key refuses an empty key without calling the server', async () => {
    const h = harness(() => undefined, '\n')
    expect(await main(['mail', 'set-key', '-'], h.deps)).not.toBe(0)
    expect(h.calls).toHaveLength(0)
  })

  test('clear removes the key and the From address', async () => {
    const h = harness()
    expect(await main(['mail', 'clear'], h.deps)).toBe(0)
    expect(h.calls[0]?.body).toEqual({ resendApiKey: null, mailFrom: null })
  })
})
