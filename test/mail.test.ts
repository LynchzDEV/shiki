import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MAIL_OFF, MailFailed, RESEND_URL, appLink, createMailer, validMailFrom } from '../server/mail'
import { writeSecrets } from '../server/secrets'

const KEY = 're_test_key_never_echoed'
const FROM = 'Shikidan <noreply@shikidan.com>'
const MAIL = { to: 'mai@kumo.co', subject: 'Hello', text: 'Body' }

type Sent = { url: string; init: RequestInit }

let dir: string

function recorder(reply: () => Response | Promise<Response> = () => Response.json({ id: 'm-1' })) {
  const sent: Sent[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} })
    return reply()
  }) as typeof fetch
  return { sent, fetchImpl }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-mail-'))
  process.env.SKD_CONFIG_DIR = dir
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  for (const name of ['SKD_PUBLIC_HOST', 'SKD_ACCESS_TEAM', 'SKD_ACCESS_AUD', 'SKD_PORT']) delete process.env[name]
  await rm(dir, { recursive: true, force: true })
})

describe('createMailer', () => {
  test('is not ready until both the key and the From address are set', async () => {
    const { fetchImpl } = recorder()
    const mailer = createMailer(fetchImpl)
    expect(await mailer.ready()).toBe(false)
    await writeSecrets({ resendApiKey: KEY })
    expect(await mailer.ready()).toBe(false)
    await writeSecrets({ mailFrom: FROM })
    expect(await mailer.ready()).toBe(true)
  })

  test('sends one plain-text mail to Resend with the key as a bearer token', async () => {
    await writeSecrets({ resendApiKey: KEY, mailFrom: FROM })
    const { sent, fetchImpl } = recorder()
    await createMailer(fetchImpl).send(MAIL)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.url).toBe(RESEND_URL)
    expect(sent[0]!.init.method).toBe('POST')
    expect(new Headers(sent[0]!.init.headers).get('authorization')).toBe(`Bearer ${KEY}`)
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ from: FROM, to: ['mai@kumo.co'], subject: 'Hello', text: 'Body' })
  })

  test('refuses to send while email is not set up, without calling Resend', async () => {
    const { sent, fetchImpl } = recorder()
    await expect(createMailer(fetchImpl).send(MAIL)).rejects.toThrow(MAIL_OFF)
    expect(sent).toHaveLength(0)
  })

  test('a refusal from Resend carries its status and message', async () => {
    await writeSecrets({ resendApiKey: KEY, mailFrom: FROM })
    const { fetchImpl } = recorder(() => Response.json({ name: 'validation_error', message: 'The shikidan.com domain is not verified.' }, { status: 403 }))
    const failure = createMailer(fetchImpl).send(MAIL)
    await expect(failure).rejects.toBeInstanceOf(MailFailed)
    await expect(failure).rejects.toThrow('Resend refused the mail (403): The shikidan.com domain is not verified.')
  })

  test('a network failure says Resend could not be reached', async () => {
    await writeSecrets({ resendApiKey: KEY, mailFrom: FROM })
    const { fetchImpl } = recorder(() => { throw new Error('connect ECONNREFUSED') })
    await expect(createMailer(fetchImpl).send(MAIL)).rejects.toThrow('Couldn’t reach Resend: connect ECONNREFUSED')
  })
})

describe('validMailFrom', () => {
  test('takes a bare address or a name with the address in angle brackets', () => {
    expect(validMailFrom('noreply@shikidan.com')).toBe(true)
    expect(validMailFrom('Shikidan <noreply@shikidan.com>')).toBe(true)
  })

  test('refuses anything that is not one address, or that could add a header', () => {
    for (const bad of ['', 'noreply', 'noreply@shikidan', 'a@b.co, c@d.co', 'Shiki <a@b.co', 'Shiki\r\nBcc: x@y.co <a@b.co>', `${'n'.repeat(81)} <a@b.co>`]) expect(validMailFrom(bad)).toBe(false)
  })
})

describe('appLink', () => {
  test('uses the public address when one is set', () => {
    Object.assign(process.env, { SKD_PUBLIC_HOST: 'kbot.example.com', SKD_ACCESS_TEAM: 'kumo.cloudflareaccess.com', SKD_ACCESS_AUD: 'aud' })
    expect(appLink('/reset')).toBe('https://kbot.example.com/reset')
  })

  test('falls back to the address on this machine', () => {
    process.env.SKD_PORT = '7791'
    expect(appLink('/reset')).toBe('http://127.0.0.1:7791/reset')
  })
})
