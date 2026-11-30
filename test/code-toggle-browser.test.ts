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
const PLACES = {
  'chat card': '<div class="code-card html-card"><div class="code-head"><span class="code-lang">HTML</span><button type="button" class="text-button code-toggle">Code</button><button type="button" class="text-button copy-button">Copy</button></div></div>',
  'full-screen bar': '<div class="page-viewer-bar"><span class="page-viewer-title">Sales</span><button type="button" class="text-button code-toggle">Code</button></div>',
} as const

describe.skipIf(chromiumPath === undefined)('the Code toggle in Chromium', () => {
  let browser: Browser

  beforeAll(async () => { browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath }) })
  afterAll(async () => { await browser?.close() })

  for (const [place, html] of Object.entries(PLACES)) {
    test(`in the ${place} it stays a plain text button, pressed or not`, async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      await page.setContent(shell)
      const looks = await page.evaluate(async (markup) => {
        const host = document.createElement('div')
        host.innerHTML = markup
        document.getElementById('messages')!.append(host)
        const toggle = host.querySelector<HTMLButtonElement>('.code-toggle')!
        const settled = (): Promise<void> => new Promise(done => setTimeout(done, 400))
        const seen: string[][] = []
        for (const pressed of ['false', 'true']) {
          toggle.setAttribute('aria-pressed', pressed)
          await settled()
          const style = getComputedStyle(toggle)
          seen.push([pressed, style.boxShadow, style.backgroundColor])
        }
        return seen
      }, html)
      expect(looks).toEqual([['false', 'none', 'rgba(0, 0, 0, 0)'], ['true', 'none', 'rgba(0, 0, 0, 0)']])
      await page.close()
    })
  }
})
