import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser } from 'playwright'

import { ShellPage, type Viewer } from '../server/views/shell'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CSS = readFileSync(join(import.meta.dir, '..', 'public', 'quiet.css'), 'utf8')
const MAI: Viewer = { teamMode: true, role: 'biz', user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' }
const AIKO: Viewer = { teamMode: true, role: 'admin', user: { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co' }, terminal: true, listen: '127.0.0.1:7777' }

const staticShell = (viewer: Viewer): string => ShellPage({ workspaceDir: '/work', viewer })
  .replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`)
  .replace(/<script\b[^>]*src=[^>]*><\/script>/g, '')

function openConversation(): void {
  document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
  for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
  document.querySelector<HTMLElement>('.chat-head')!.hidden = false
}

describe.skipIf(chromiumPath === undefined)('member phone chat header in Chromium', () => {
  let browser: Browser

  beforeAll(async () => { browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath }) })
  afterAll(async () => { await browser?.close() })

  async function header(viewer: Viewer): Promise<Record<string, boolean>> {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    await page.setContent(staticShell(viewer))
    await page.evaluate(openConversation)
    const result = await page.evaluate((selectors) => Object.fromEntries(selectors.map(selector => {
      const element = document.querySelector(selector)
      return [selector, element !== null && element.getClientRects().length > 0]
    })), ['.chat-head', '#phone-sessions', '.phone-logo', '#screen-actions'])
    await page.close()
    return result
  }

  test('a member’s phone chat keeps the 6B header: sidebar button and logo, no chat head, no ⋯', async () => {
    expect(await header(MAI)).toEqual({ '.chat-head': false, '#phone-sessions': true, '.phone-logo': true, '#screen-actions': false })
  })

  test('an admin’s phone chat keeps the chat head in place of the toolbar', async () => {
    expect(await header(AIKO)).toEqual({ '.chat-head': true, '#phone-sessions': false, '.phone-logo': false, '#screen-actions': false })
  })

  test('a toast shows above the open phone sidebar, so a member bounced from an admin link reads why', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    await page.setContent(staticShell(MAI))
    const onTop = await page.evaluate(() => {
      const toast = document.getElementById('toast')!
      toast.textContent = 'That page is for admins.'
      toast.hidden = false
      const box = toast.getBoundingClientRect()
      const sidebar = document.getElementById('sidebar')!.getBoundingClientRect()
      const overlaps = box.left < sidebar.right && box.top < sidebar.bottom
      return overlaps && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('#toast') !== null
    })
    await page.close()
    expect(onTop).toBe(true)
  })
})
