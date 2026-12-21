import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, BrowserContextOptions } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const DUO_FOLDED: BrowserContextOptions = { viewport: { width: 382, height: 600 }, hasTouch: true, isMobile: true }
const DUO_OPEN: BrowserContextOptions = { viewport: { width: 951, height: 600 }, hasTouch: true }
const DESKTOP: BrowserContextOptions = { viewport: { width: 1440, height: 900 } }

const FIELDS = `
  <div class="question-card"><input class="question-input"></div>
  <div class="bots-search"><input></div>
  <div class="bot-search"><input></div>
  <textarea class="tc-input"></textarea>
  <div class="search-field"><input></div>
  <div class="reply-line"><textarea></textarea></div>
  <div class="ag-detail"><div class="reply-line"><textarea></textarea></div></div>
  <div class="find"><input></div>
  <div class="connection-settings"><div class="field-stack"><input><select><option>a</option></select></div></div>
  <div class="bot-new-model"><select><option>a</option></select></div>
  <div class="pw-field"><input type="password"></div>
  <div class="users-input"><input></div>
  <input class="ta-input">
  <div class="step-inspector"><input><textarea></textarea></div>
`

function fieldSizes(markup: string): Array<{ field: string; size: number }> {
  const host = document.createElement('div')
  host.innerHTML = markup
  document.body.append(host)
  return [...host.querySelectorAll<HTMLElement>('input, textarea, select')].map((el) => ({
    field: `${el.parentElement?.className ?? ''} > ${el.tagName.toLowerCase()}.${el.className}`,
    size: parseFloat(getComputedStyle(el).fontSize),
  }))
}

describe.skipIf(chromiumPath === undefined)('text boxes on touch screens', () => {
  let dir: string
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>['listen']>
  let base: string
  let browser: Browser

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mc-input-zoom-'))
    process.env.SKD_CONFIG_DIR = dir
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    base = `http://127.0.0.1:${server.server?.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
  })

  afterAll(async () => {
    await browser?.close()
    server?.stop()
    delete process.env.SKD_CONFIG_DIR
    await rm(dir, { recursive: true, force: true })
  })

  async function sizes(device: BrowserContextOptions): Promise<Array<{ field: string; size: number }>> {
    const page = await (await browser.newContext(device)).newPage()
    await page.goto(base, { waitUntil: 'load' })
    await page.waitForFunction(() => document.querySelector('#sidebar-list') !== null)
    const found = await page.evaluate(fieldSizes, FIELDS)
    await page.context().close()
    return found
  }

  for (const [name, device] of [['Duo folded 382', DUO_FOLDED], ['Duo open 951', DUO_OPEN]] as const) {
    test(`at ${name} every text box is at least 16px, so iPhone never zooms in when one is tapped`, async () => {
      const small = (await sizes(device)).filter((f) => f.size < 16)
      expect(small).toEqual([])
    })
  }

  test('on a desktop with a mouse the small text boxes keep their size', async () => {
    const found = await sizes(DESKTOP)
    expect(found.find((f) => f.field.includes('question-input'))?.size).toBe(13)
  })
})
