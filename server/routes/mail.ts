import { Elysia } from 'elysia'

import { gate, principalOf } from '../gate'
import type { JobRecord } from '../jobs'
import { MAIL_OFF, MailFailed, appLink, validMailAddress, type Mailer } from '../mail'
import { readSecrets } from '../secrets'
import { SECRETS_PEOPLE_ONLY, turnPrincipal } from '../turn-tokens'

export const NAME_A_RECIPIENT = 'Name an address to send the test to: shiki mail test --to you@example.com'
export const TEST_SUBJECT = 'Shikidan test email'

type Set = { status?: number | string }

export function mailFailure(set: Set, error: unknown): { error: string } {
  if (!(error instanceof MailFailed)) throw error
  set.status = error.message === MAIL_OFF ? 409 : 502
  return { error: error.message }
}

export function mailRoutes(mailer: Mailer, getJob: (id: string) => JobRecord | undefined): Elysia {
  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(async ({ request, set }) => {
      if ((await turnPrincipal(request, getJob)) === null) return
      set.status = 403
      return { error: SECRETS_PEOPLE_ONLY }
    })
    .get('/api/mail', async () => {
      const secrets = await readSecrets()
      return { configured: secrets.resendApiKey !== null && secrets.mailFrom !== null, from: secrets.mailFrom, keyConfigured: secrets.resendApiKey !== null, links: appLink('/') }
    })
    .post('/api/mail/test', async ({ body, request, set }) => {
      const asked = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).to : undefined
      const to = typeof asked === 'string' && asked.trim() !== '' ? asked.trim() : principalOf(request).user?.email ?? null
      if (to === null || !validMailAddress(to)) {
        set.status = 400
        return { error: NAME_A_RECIPIENT }
      }
      try {
        await mailer.send({ to, subject: TEST_SUBJECT, text: `This is a test from Shikidan at ${appLink('/')}.\n\nEmail works.` })
        return { ok: true, to }
      } catch (error) {
        return mailFailure(set, error)
      }
    }) as unknown as Elysia
}
