import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, Route } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const ASK = 'Here is the plan.\n\n```ask\n{"question":"Ship today?","choices":["Yes","No"]}\n```'
const prompt = (jobId: string, text: string) => ({ role: 'user', kind: 'prompt', jobId, ts: 1000, text })
const said = (jobId: string, text: string) => ({ role: 'assistant', kind: 'text', jobId, text })
const job = (id: string) => ({ id, threadRoot: 'c-q', purpose: 'chat', engine: 'claude', cwd: '/work', label: 'Ship plan', status: 'done', startedAt: 1000, endedAt: 2000 })

describe.skipIf(chromiumPath === undefined)('a question card in Chromium', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-question-browser-'))
    Object.assign(process.env, { SKD_CONFIG_DIR: dir, SKD_FAKE_ENGINES: '1', SKD_FAKE_CHAT_BRIDGE: '1' })
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
  }, 60000)

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    for (const name of ['SKD_CONFIG_DIR', 'SKD_FAKE_ENGINES', 'SKD_FAKE_CHAT_BRIDGE']) delete process.env[name]
    await rm(dir, { recursive: true, force: true })
  })

  test('a finished reply with an ask block shows a card; a choice posts the reply and the card turns answered', async () => {
    const messages: unknown[] = [prompt('c-q', 'Plan it'), said('c-q', ASK)]
    const jobs = [job('c-q')]
    const posted: unknown[] = []
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const json = (route: Route, body: unknown, status = 200): Promise<void> => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    await page.route(/\/api\/jobs\/c-q\/thread/, route => json(route, { rootId: 'c-q', messages, versions: {}, branchPoints: [], running: false, live: null, canReply: true }))
    await page.route(/\/api\/jobs\?chat=c-q/, route => json(route, { jobs }))
    await page.route(/\/api\/jobs\/c-q\/queue$/, route => json(route, { items: [] }))
    await page.route(/\/api\/jobs\/c-q\/reply$/, async route => {
      const body = route.request().postDataJSON() as { message: string }
      posted.push(body)
      messages.push(prompt('c-q-2', body.message), said('c-q-2', 'Shipping today.'))
      jobs.push(job('c-q-2'))
      await json(route, { ok: true, id: 'c-q-2' })
    })
    await page.goto(`${base}/?chat=c-q`)
    const card = page.locator('[data-turn="c-q"][data-part="reply"] .question-card')
    await card.waitFor()
    expect(await card.locator('.question-text').textContent()).toBe('Ship today?')
    expect(await card.locator('.question-choice').allTextContents()).toEqual(['Yes', 'No'])
    expect(await card.locator('.question-input').getAttribute('placeholder')).toBe('Something else…')
    await card.locator('.question-choice', { hasText: 'Yes' }).click()
    await page.locator('[data-turn="c-q"][data-part="reply"] .question-card.answered').waitFor()
    expect(posted).toEqual([expect.objectContaining({ message: 'Yes', parentTurnId: 'c-q' })])
    const answered = page.locator('[data-turn="c-q"][data-part="reply"] .question-card')
    expect(await answered.locator('.question-choice.picked').textContent()).toBe('Yes')
    expect(await answered.locator('.question-choice').evaluateAll(buttons => buttons.every(button => (button as HTMLButtonElement).disabled))).toBe(true)
    expect(await page.locator('[data-turn="c-q-2"][data-part="prompt"] .user-message').textContent()).toBe('Yes')
    await page.close()
  }, 60000)
})
