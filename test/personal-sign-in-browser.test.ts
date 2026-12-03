import { existsSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContext, Page } from 'playwright'

import { personalRecord } from '../server/connectors/people-store'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)

const SLACK = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.startsWith('https://slack.com/api/oauth.v2.access')) {
    const code = new URLSearchParams(String(init.body ?? '')).get('code') ?? ''
    return Response.json({ ok: true, authed_user: { access_token: `xoxp-${code}-user-token` } })
  }
  if (url.startsWith('https://slack.com/api/auth.test')) return Response.json({ ok: true, url: 'https://kumo.slack.com/', team: 'Kumo', user: 'someone' })
  return new Response('{}', { status: 404 })
}) as typeof fetch

describe.skipIf(chromiumPath === undefined)('personal sign-in through a real browser', () => {
  let team: TeamApp
  let server: ReturnType<TeamApp['app']['listen']>
  let provider: ReturnType<typeof Bun.serve>
  let browser: Browser
  let base: string
  let codes = 0

  beforeAll(async () => {
    team = await teamApp({ fetch: SLACK })
    server = team.app.listen({ hostname: '127.0.0.1', port: 0 })
    const port = server.server!.port
    process.env.SKD_PORT = String(port)
    base = `http://127.0.0.1:${port}`
    provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request => {
        const query = new URL(request.url).searchParams
        codes += 1
        return Response.redirect(`${query.get('redirect_uri')}?code=c${codes}&state=${encodeURIComponent(query.get('state') ?? '')}`, 302)
      },
    })
    expect((await team.call('PUT', '/api/connectors/slack/app', { bearer: team.bearer, body: { clientId: 'slack-client-1', clientSecret: 'slack-secret-0001' } })).status).toBe(200)
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
  }, 60000)

  afterAll(async () => {
    await browser?.close()
    provider?.stop(true)
    server?.stop()
    await closeTeamApps()
  })

  async function signedIn(email: string, password: string): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(`${base}/api/health`)
    const status = await page.evaluate(async ([email, password]) => (await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })).status, [email, password])
    expect(status).toBe(200)
    return { context, page }
  }

  const startIn = (page: Page) => page.evaluate(async () => {
    const response = await fetch('/api/connectors/mine/slack/start', { method: 'POST' })
    return { status: response.status, body: await response.json() as { url?: string; error?: string } }
  })

  async function viaProvider(page: Page, signInUrl: string): Promise<{ status: number; text: string; url: string }> {
    const query = new URL(signInUrl).searchParams
    const finished = page.waitForResponse(response => response.url().includes('/connect/slack/finish'))
    await page.goto(`http://localhost:${provider.port}/authorize?redirect_uri=${encodeURIComponent(query.get('redirect_uri')!)}&state=${encodeURIComponent(query.get('state')!)}`)
    const response = await finished
    await page.waitForLoadState()
    return { status: response.status(), text: await response.text(), url: response.url() }
  }

  test('a cross-site return lands on a same-site finish that signs in the person who started it', async () => {
    const mai = await signedIn('mai@kumo.co', 'long-password-2')
    const started = await startIn(mai.page)
    expect(started.status).toBe(200)
    expect(new URL(started.body.url!).searchParams.get('redirect_uri')).toBe(`${base}/connect/slack/callback`)
    const finished = await viaProvider(mai.page, started.body.url!)
    expect(finished.status).toBe(200)
    expect(finished.text).toContain('Slack is connected')
    expect((await personalRecord('u-2', 'slack'))?.token).toMatch(/^xoxp-c\d+-user-token$/)
    await mai.context.close()
  })

  test('someone else opening the finish link is refused and nothing is stored', async () => {
    const mai = await signedIn('mai@kumo.co', 'long-password-2')
    const kenji = await signedIn('kenji@kumo.co', 'long-password-4')
    const started = await startIn(mai.page)
    const finished = await viaProvider(kenji.page, started.body.url!)
    expect(finished.status).toBe(403)
    expect(finished.text).toContain('belongs to someone else')
    expect(await personalRecord('u-4', 'slack')).toBeUndefined()
    await mai.context.close()
    await kenji.context.close()
  })

  test('a sign-in started from the CLI and finished in the owner’s browser connects the owner', async () => {
    const started = await team.call('POST', '/api/connectors/mine/slack/start', { bearer: team.bearer })
    expect(started.status).toBe(200)
    const aiko = await signedIn('aiko@kumo.co', 'long-password-1')
    const finished = await viaProvider(aiko.page, ((await started.json()) as { url: string }).url)
    expect(finished.status).toBe(200)
    expect((await personalRecord('owner', 'slack'))?.token).toMatch(/^xoxp-c\d+-user-token$/)
    await aiko.context.close()
  })

  test('a start from another origin than the Shikidan address is refused', async () => {
    expect((await team.call('PUT', '/api/connectors/address', { bearer: team.bearer, body: { address: 'https://shiki.example.com' } })).status).toBe(200)
    const mai = await signedIn('mai@kumo.co', 'long-password-2')
    try {
      expect(await startIn(mai.page)).toEqual({ status: 409, body: { error: 'Set the Shikidan address first, or sign in on this computer.' } })
    } finally {
      await team.call('PUT', '/api/connectors/address', { bearer: team.bearer, body: { address: null } })
      await mai.context.close()
    }
  })

  test('the shared Drive sign-in state can’t finish a personal sign-in', async () => {
    const shared = await team.call('POST', '/api/connectors/drive/start', { bearer: team.bearer, headers: { host: new URL(base).host }, body: { clientId: 'client-1', clientSecret: 'client-secret-0001', roles: [] } })
    expect(shared.status).toBe(200)
    const state = new URL(((await shared.json()) as { url: string }).url).searchParams.get('state')!
    const mai = await signedIn('mai@kumo.co', 'long-password-2')
    const response = await mai.page.goto(`${base}/connect/drive/finish?state=${encodeURIComponent(state)}`)
    expect(response?.status()).toBe(400)
    expect(await mai.page.textContent('body')).toContain('no longer valid')
    expect(await personalRecord('u-2', 'drive')).toBeUndefined()
    await mai.context.close()
  })
})
