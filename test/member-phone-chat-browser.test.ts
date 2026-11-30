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

  for (const width of [320, 390, 1280]) {
    test(`the usage ring fits in the composer and reveals its details on focus at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 844 } })
      try {
        await page.setContent(staticShell(AIKO))
        await page.evaluate(() => document.getElementById('sb-shell')!.classList.add('collapsed'))
        await page.evaluate(openConversation)
        const composer = page.locator('#composer')
        const meter = page.locator('#ctx-meter')
        const tooltip = page.locator('#ctx-tooltip')
        const label = '83% of context used · $121.62 so far · compacts soon · Excludes stopped replies'
        await page.locator('#bot-chip').evaluate(chip => {
          chip.dataset.kind = 'locked'
          chip.innerHTML = '<span class="bot-chip-name">Shiki</span>'
        })
        const before = (await composer.boundingBox())!.height
        await meter.evaluate((element, text) => {
          element.hidden = false
          element.setAttribute('aria-label', text)
          element.querySelector('#ctx-text')!.textContent = '83%'
        }, label)
        await tooltip.evaluate((element, text) => { element.textContent = text }, label)
        const box = (await meter.boundingBox())!
        expect(box.width).toBeLessThanOrEqual(36)
        expect(box.width).toBeGreaterThanOrEqual(28)
        expect((await composer.boundingBox())!.height).toBe(before)
        expect(await page.locator('#ctx-text').innerText()).toBe('83%')
        expect(await tooltip.isVisible()).toBe(false)
        await page.locator('#message').focus()
        await page.keyboard.press('Tab')
        expect(await tooltip.isVisible()).toBe(true)
        expect(await tooltip.innerText()).toBe(label)
        const bounds = (await tooltip.boundingBox())!
        const pane = (await page.locator('.chat-container').boundingBox())!
        expect(bounds.x).toBeGreaterThanOrEqual(Math.max(0, pane.x))
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(Math.min(width, pane.x + pane.width))
        await page.locator('#message').focus()
        expect(await tooltip.isVisible()).toBe(false)
        await meter.hover()
        expect(await tooltip.isVisible()).toBe(true)
      } finally {
        await page.close()
      }
    })
  }

  test('a member’s phone composer keeps the bot chip, message box, paperclip and send on one row, as 6B draws it', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    await page.setContent(staticShell(MAI))
    await page.evaluate(openConversation)
    for (const [name, kind] of [['Mai scribe', 'locked'], ['Biz grill bot', 'locked'], ['Biz grill bot', 'bot'], ['Quarterly pricing research helper', 'bot']]) {
      const { rows, cut } = await page.evaluate(([botName, chipKind]) => {
        const chip = document.getElementById('bot-chip')!
        chip.dataset.kind = chipKind
        chip.innerHTML = `<shiki-spirit style="display:inline-block;width:20px;height:20px"></shiki-spirit><span class="bot-chip-name"></span><svg class="bot-power"><use href="#chat-icon"/></svg>${chipKind === 'bot' ? '<svg class="caret-sm"><use href="#chevron-icon"/></svg>' : ''}`
        const label = chip.querySelector<HTMLElement>('.bot-chip-name')!
        label.textContent = botName
        const parts = [chip, document.getElementById('message')!, document.getElementById('attach-files')!, document.querySelector('#composer .send')!]
        return { rows: parts.map(part => { const box = part.getBoundingClientRect(); return Math.round(box.top + box.height / 2) }), cut: label.scrollWidth > label.clientWidth }
      }, [name, kind])
      expect(new Set(rows).size, `${name} ${kind}`).toBe(1)
      if (name === 'Biz grill bot') expect(cut, `${name} ${kind} shows in full, as the frames draw it`).toBe(false)
    }
    await page.close()
  })

  test('on narrow phones the paperclip and send stay together, so send never sits alone on a second row', async () => {
    for (const width of [320, 360, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true })
      await page.setContent(staticShell(MAI))
      await page.evaluate(openConversation)
      for (const name of ['Shiki', 'Mai scribe', 'Quarterly pricing research helper']) {
        const [clip, send] = await page.evaluate((botName) => {
          const chip = document.getElementById('bot-chip')!
          chip.dataset.kind = 'bot'
          chip.innerHTML = '<shiki-spirit style="display:inline-block;width:20px;height:20px"></shiki-spirit><span class="bot-chip-name"></span><svg class="bot-power"><use href="#chat-icon"/></svg><svg class="caret-sm"><use href="#chevron-icon"/></svg>'
          chip.querySelector('.bot-chip-name')!.textContent = botName
          return [document.getElementById('attach-files')!, document.querySelector('#composer .send')!].map(part => { const box = part.getBoundingClientRect(); return Math.round(box.top + box.height / 2) })
        }, name)
        expect(clip, `${name} at ${width}`).toBe(send)
      }
      await page.close()
    }
  })

  test('a group chat keeps its chip and send on one row below 390 by shortening the chip, and shows the name whole at 390 and wider', async () => {
    for (const width of [320, 360, 375, 390, 430]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true })
      await page.setContent(staticShell(MAI))
      await page.evaluate(openConversation)
      const [chipRow, sendRow, cut] = await page.evaluate(() => {
        document.body.dataset.chatGroup = 'g-1'
        const chip = document.getElementById('bot-chip')!
        chip.dataset.kind = 'locked'
        chip.innerHTML = '<shiki-spirit style="display:inline-block;width:20px;height:20px"></shiki-spirit><span class="bot-chip-name">Q3 launch review</span><svg class="bot-power"><use href="#chat-icon"/></svg>'
        const name = chip.querySelector<HTMLElement>('.bot-chip-name')!
        const row = (part: Element) => { const box = part.getBoundingClientRect(); return Math.round(box.top + box.height / 2) }
        return [row(chip), row(document.querySelector('#composer .send')!), name.scrollWidth > name.clientWidth]
      })
      expect(sendRow, `send at ${width}`).toBe(chipRow)
      if (width >= 390) expect(cut, `name at ${width}`).toBe(false)
      await page.close()
    }
  })

  test('on phones the empty message box cuts B3’s placeholder with “…”, never mid-letter, and typed text still wraps', async () => {
    for (const width of [390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true })
      await page.setContent(staticShell(MAI))
      await page.evaluate(openConversation)
      const read = () => page.evaluate(() => {
        const box = document.getElementById('message') as HTMLTextAreaElement
        const style = getComputedStyle(box)
        const hint = getComputedStyle(box, '::placeholder')
        return [box.placeholder, style.whiteSpace, style.overflowX, style.textOverflow, hint.whiteSpace, hint.textOverflow]
      })
      expect(await read(), `empty at ${width}`).toEqual(['Write a message here…', 'nowrap', 'hidden', 'ellipsis', 'nowrap', 'ellipsis'])
      await page.fill('#message', 'a long message that has to wrap onto the next line')
      expect((await read())[1], `typed at ${width}`).not.toBe('nowrap')
      await page.close()
    }
  })

  test('on a phone, Everyone lets the groups fill the sidebar and puts Bots, Connectors and Marketplace after them; Mine keeps them in view', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    await page.setContent(staticShell(AIKO))
    const layout = async (scope: 'mine' | 'everyone') => page.evaluate((pressed) => {
      document.getElementById('sb-shell')!.classList.remove('collapsed')
      const control = document.getElementById('sb-scope')!
      control.hidden = false
      for (const button of control.querySelectorAll<HTMLElement>('[data-scope]')) button.setAttribute('aria-pressed', String(button.dataset.scope === pressed))
      const list = document.getElementById('sidebar-list')!
      list.innerHTML = Array.from({ length: 9 }, (_, index) => `<div class="sb-person"><button type="button" class="sb-person-head"><span class="sb-person-ini">P${index}</span><span class="sb-person-who"><span class="sb-person-name">Person ${index}</span></span></button></div>`).join('')
      const box = (element: Element) => element.getBoundingClientRect()
      const sidebar = document.getElementById('sidebar')!
      return { listBottom: Math.round(box(list).bottom), footTop: Math.round(box(document.querySelector('.sb-foot')!).top), footBottom: Math.round(box(document.querySelector('.sb-foot')!).bottom), scrolls: sidebar.scrollHeight > sidebar.clientHeight }
    }, scope)
    const everyone = await layout('everyone')
    expect(everyone.listBottom).toBeGreaterThanOrEqual(844)
    expect(everyone.footTop).toBeGreaterThanOrEqual(everyone.listBottom)
    expect(everyone.scrolls).toBe(true)
    const mine = await layout('mine')
    expect(mine.footBottom).toBeLessThanOrEqual(844)
    await page.close()
  })

  test('the phone welcome logo is drawn at the frames’ size: 1D at 390×844 and the 08 home at 382×618', async () => {
    const widths: number[] = []
    for (const [width, height] of [[390, 844], [382, 618]] as const) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true })
      await page.setContent(staticShell(MAI))
      widths.push(await page.evaluate(() => Math.round(document.querySelector('#welcome-title img')!.getBoundingClientRect().width)))
      await page.close()
    }
    expect(widths[0]).toBeGreaterThanOrEqual(318)
    expect(widths[0]).toBeLessThanOrEqual(321)
    expect(widths[1]).toBeGreaterThanOrEqual(246)
    expect(widths[1]).toBeLessThanOrEqual(252)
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
