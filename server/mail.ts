import { accessConfig } from './cloudflare-access'
import { mcUrl, readSecrets } from './secrets'

export const RESEND_URL = 'https://api.resend.com/emails'
export const MAIL_OFF = 'Email isn’t set up. Add the Resend key and the From address in Studio → Manage AIs, or with shiki mail.'
const SEND_MS = 15_000
const MAX_FROM = 200
const ADDRESS = '[^\\s<>@,"]+@[^\\s<>@,"]+\\.[^\\s<>@,"]+'
const FROM_PATTERN = new RegExp(`^(?:${ADDRESS}|[^<>\\r\\n,"]{1,80} <${ADDRESS}>)$`)
const ADDRESS_PATTERN = new RegExp(`^${ADDRESS}$`)

export type Mail = { to: string; subject: string; text: string }
export type Mailer = { ready(): Promise<boolean>; send(mail: Mail): Promise<void> }

export class MailFailed extends Error {}

export const validMailFrom = (value: string): boolean => value.length <= MAX_FROM && FROM_PATTERN.test(value)
export const validMailAddress = (value: string): boolean => value.length <= MAX_FROM && ADDRESS_PATTERN.test(value)

export function appLink(path: string): string {
  const host = accessConfig()?.host
  return host === undefined ? `${mcUrl()}${path}` : `https://${host}${path}`
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function createMailer(fetchImpl: typeof fetch = fetch): Mailer {
  async function settings(): Promise<{ key: string; from: string } | null> {
    const secrets = await readSecrets()
    return secrets.resendApiKey === null || secrets.mailFrom === null ? null : { key: secrets.resendApiKey, from: secrets.mailFrom }
  }

  return {
    ready: async () => (await settings()) !== null,
    async send(mail) {
      const config = await settings()
      if (config === null) throw new MailFailed(MAIL_OFF)
      let response: Response
      try {
        response = await fetchImpl(RESEND_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${config.key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from: config.from, to: [mail.to], subject: mail.subject, text: mail.text }),
          signal: AbortSignal.timeout(SEND_MS),
        })
      } catch (error) {
        throw new MailFailed(`Couldn’t reach Resend: ${reason(error)}`)
      }
      if (response.ok) return
      const body = await response.json().catch(() => ({})) as { message?: unknown }
      const detail = typeof body.message === 'string' && body.message !== '' ? `: ${body.message.slice(0, 300).replace(/\.$/, '')}` : ''
      throw new MailFailed(`Resend refused the mail (${response.status})${detail}.`)
    },
  }
}
