import { Elysia } from 'elysia'

import { gate } from '../gate'
import { validMailFrom } from '../mail'
import type { JobRecord } from '../jobs'
import { SECRETS_PEOPLE_ONLY, turnPrincipal } from '../turn-tokens'
import {
  type PublicSecretsView,
  publicView,
  readApiToken,
  readSecrets,
  rotateApiToken,
  writeSecrets,
} from '../secrets'

export type SecretsPatch = {
  zaiAuthToken?: unknown
  zaiBaseUrl?: unknown
  notifyWebhookUrl?: unknown
  notifyWebhookKey?: unknown
  resendApiKey?: unknown
  mailFrom?: unknown
}

export type SecretsResponse = PublicSecretsView

export const MAIL_FROM_RULE = 'mailFrom must be one address, like noreply@example.com or Shikidan <noreply@example.com>'

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function validUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function validHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

type Field = { present: boolean; value: string | null }

function field(patch: SecretsPatch, key: 'notifyWebhookUrl' | 'notifyWebhookKey' | 'resendApiKey' | 'mailFrom'): Field {
  if (patch[key] === null) return { present: true, value: null }
  const value = cleanString(patch[key])
  return { present: value !== null, value }
}

export async function currentView(): Promise<SecretsResponse> {
  const [secrets, apiToken] = await Promise.all([readSecrets(), readApiToken()])
  return publicView({ ...secrets, apiToken })
}

export async function applyPatch(
  patch: SecretsPatch,
): Promise<{ ok: true; view: SecretsResponse } | { ok: false; status: number; error: string }> {
  const token = cleanString(patch.zaiAuthToken)
  const baseUrl = cleanString(patch.zaiBaseUrl)

  const notifyUrl = field(patch, 'notifyWebhookUrl')
  const notifyKey = field(patch, 'notifyWebhookKey')
  const resendKey = field(patch, 'resendApiKey')
  const mailFrom = field(patch, 'mailFrom')

  if (token === null && baseUrl === null && !notifyUrl.present && !notifyKey.present && !resendKey.present && !mailFrom.present) {
    return { ok: false, status: 400, error: 'nothing to update' }
  }
  if (baseUrl !== null && !validUrl(baseUrl)) {
    return { ok: false, status: 400, error: 'zaiBaseUrl must be an http(s) url' }
  }

  if (notifyUrl.value !== null && !validHttpsUrl(notifyUrl.value)) {
    return { ok: false, status: 400, error: 'notifyWebhookUrl must be an https url' }
  }
  if (mailFrom.value !== null && !validMailFrom(mailFrom.value)) {
    return { ok: false, status: 400, error: MAIL_FROM_RULE }
  }

  await writeSecrets({
    ...(notifyUrl.present ? { notifyWebhookUrl: notifyUrl.value } : {}),
    ...(notifyKey.present ? { notifyWebhookKey: notifyKey.value } : {}),
    ...(resendKey.present ? { resendApiKey: resendKey.value } : {}),
    ...(mailFrom.present ? { mailFrom: mailFrom.value } : {}),
    ...(token === null ? {} : { zaiAuthToken: token }),
    ...(baseUrl === null ? {} : { zaiBaseUrl: baseUrl }),
  })

  return { ok: true, view: await currentView() }
}

export function secretsRoutes(webhookCleared: () => Promise<void>, getJob: (id: string) => JobRecord | undefined = () => undefined): Elysia {
  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(async ({ request, set }) => {
      if (request.method === 'GET' || (await turnPrincipal(request, getJob)) === null) return
      set.status = 403
      return { error: SECRETS_PEOPLE_ONLY }
    })
    .get('/api/secrets', () => currentView())
    .post('/api/secrets', async ({ body, set }) => {
      const patch = (body ?? {}) as SecretsPatch
      const result = await applyPatch(patch)
      if (!result.ok) {
        set.status = result.status
        return { error: result.error }
      }
      if (patch.notifyWebhookUrl === null) await webhookCleared()
      return { ok: true, ...result.view }
    })
    .post('/api/secrets/api-token/reveal', async () => ({ apiToken: await readApiToken() }))
    .post('/api/secrets/api-token/rotate', async () => ({ apiToken: await rotateApiToken() }))
}
