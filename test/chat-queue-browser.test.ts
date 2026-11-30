import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser } from 'playwright'

import { ShellPage } from '../server/views/shell'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const NEUMO = readFileSync(join(import.meta.dir, '..', 'public', 'vendor', 'neumo-ui.css'), 'utf8')
const CSS = readFileSync(join(import.meta.dir, '..', 'public', 'quiet.css'), 'utf8').replace("@import url('/vendor/neumo-ui.css') layer(neumo);", () => `@layer neumo {\n${NEUMO}\n}`)
const shell = ShellPage({ workspaceDir: '/work' })
  .replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`)
  .replace(/<script\b[^>]*src=[^>]*><\/script>/g, '')
const queuedRow = (text: string): string => `<div class="msg user queued-row"><div class="queued-column"><div class="user-message">${text}</div><div class="queued-meta"><small>Queued · sends when the reply finishes</small><button type="button" class="round queued-x" aria-label="Remove this queued message"><svg><use href="#close-icon"/></svg></button></div></div></div>`

describe.skipIf(chromiumPath === undefined)('a queued message in Chromium', () => {
  let browser: Browser

  beforeAll(async () => { browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath }) })
  afterAll(async () => { await browser?.close() })

  for (const width of [1280, 390]) {
    test(`its × sits next to the Queued line inside the message column at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } })
      await page.setContent(shell)
      const box = await page.evaluate((html) => {
        document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
        for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
        const queued = document.getElementById('queued')!
        queued.innerHTML = html
        const rect = (selector: string): DOMRect => queued.querySelector(selector)!.getBoundingClientRect()
        const cancel = rect('.queued-x')
        const meta = rect('.queued-meta small')
        const column = rect('.queued-column')
        const stage = document.querySelector('.stage')!.getBoundingClientRect()
        return { cancel: { left: cancel.left, right: cancel.right, top: cancel.top, bottom: cancel.bottom }, meta: { left: meta.left, right: meta.right, top: meta.top, bottom: meta.bottom }, column: { left: column.left, right: column.right }, stageLeft: stage.left }
      }, queuedRow('Then summarise the findings in three bullet points'))
      expect(box.cancel.left).toBeGreaterThanOrEqual(box.column.left - 1)
      expect(box.cancel.right).toBeLessThanOrEqual(box.column.right + 1)
      expect(box.cancel.left - box.meta.right).toBeGreaterThanOrEqual(0)
      expect(box.cancel.left - box.meta.right).toBeLessThanOrEqual(16)
      expect(box.cancel.bottom).toBeGreaterThan(box.meta.top)
      expect(box.cancel.top).toBeLessThan(box.meta.bottom)
      expect(box.cancel.left - box.stageLeft).toBeGreaterThan(width / 3)
      await page.close()
    })
  }
})
