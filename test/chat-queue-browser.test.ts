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
  for (const width of [1280, 390]) {
    test(`a queued balloon sits flush right like a sent one at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } })
      await page.setContent(shell)
      const box = await page.evaluate((html) => {
        document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
        for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
        const queued = document.getElementById('queued')!
        queued.innerHTML = html
        const bubble = queued.querySelector('.user-message')!
        const range = document.createRange(); range.selectNodeContents(bubble)
        const tops = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)))
        return { bubble: bubble.getBoundingClientRect().right, lane: queued.getBoundingClientRect().right, lines: tops.size, gap: queued.querySelector('.queued-meta')!.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom }
      }, queuedRow('and ballon is bug'))
      expect(box.lane - box.bubble).toBeLessThanOrEqual(1)
      expect(box.lines).toBe(1)
      expect(box.gap).toBeLessThanOrEqual(12)
      await page.close()
    })
  }

  test('text in a balloon with images keeps a readable width', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    await page.setContent(shell)
    const box = await page.evaluate(() => {
      document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
      for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
      const figure = (name: string): string => `<figure class="chat-attach"><span class="attach-icon"></span><figcaption>${name} · sent as image</figcaption></figure>`
      const long = 'three more 1. left side, under the bot name show first message instead of latest message 2. the image is snipped but the link is still there'
      document.getElementById('messages')!.innerHTML = `<div class="chat"><div class="msg user"><div class="u-stack"><div class="user-message chat-user-with-image"><span>${long}\nsecond line</span>${figure('Screenshot 2569-11-30 at 23.32.53.png')}${figure('Screenshot 2569-11-30 at 23.33.02.png')}${figure('Screenshot 2569-11-30 at 23.34.00.png')}</div></div></div></div>`
      const bubble = document.querySelector('.user-message')!.getBoundingClientRect()
      const text = document.querySelector('.chat-user-with-image > span')!.getBoundingClientRect()
      const figures = [...document.querySelectorAll('.chat-attach')].map(node => node.getBoundingClientRect())
      return { textWidth: text.width, bubbleRight: bubble.right, figureRights: figures.map(rect => rect.right), lines: Math.round(text.height / parseFloat(getComputedStyle(document.querySelector('.chat-user-with-image > span')!).lineHeight)) }
    })
    expect(box.textWidth).toBeGreaterThan(240)
    for (const right of box.figureRights) expect(right).toBeLessThanOrEqual(box.bubbleRight + 1)
    expect(box.lines).toBeGreaterThanOrEqual(2)
    await page.close()
  })
  const balloonWithImages = async (width: number, prompt: string, images: number): Promise<{ bubble: DOMRect; text: { width: number; lines: number } | null; figures: DOMRect[] }> => {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    await page.setContent(shell)
    const box = await page.evaluate(({ prompt, images }) => {
      document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
      for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
      const figure = '<figure class="chat-attach"><span class="attach-icon"></span><figcaption>Screenshot 2569-11-30 at 23.32.53.png · sent as image</figcaption></figure>'
      const plain = (rect: DOMRect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width })
      const text = document.createElement('span')
      text.textContent = prompt
      const bubble = document.createElement('div')
      bubble.className = 'user-message chat-user-with-image'
      bubble.append(text)
      bubble.insertAdjacentHTML('beforeend', figure.repeat(images))
      document.getElementById('messages')!.innerHTML = '<div class="chat"><div class="msg user"><div class="u-stack"></div></div></div>'
      document.querySelector('.u-stack')!.append(bubble)
      const range = document.createRange(); range.selectNodeContents(text)
      const tops = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)))
      return { bubble: plain(bubble.getBoundingClientRect()), text: prompt === '' ? null : { width: text.getBoundingClientRect().width, lines: tops.size }, figures: [...bubble.querySelectorAll('.chat-attach')].map(node => plain(node.getBoundingClientRect())) }
    }, { prompt, images })
    await page.close()
    return box as never
  }

  test('a line break in a balloon with images stays a line break', async () => {
    const box = await balloonWithImages(1280, 'one\ntwo', 1)
    expect(box.text!.lines).toBe(2)
  })

  test('an image-only balloon has no blank line above the image', async () => {
    const box = await balloonWithImages(390, '', 1)
    expect(box.figures[0]!.top - box.bubble.top).toBeLessThanOrEqual(13)
  })

  for (const width of [1280, 240]) {
    test(`images stay inside their balloon at ${width}px`, async () => {
      const box = await balloonWithImages(width, 'look at these', 5)
      for (const figure of box.figures) expect(figure.right).toBeLessThanOrEqual(box.bubble.right + 0.5)
    })
  }
  for (const [label, shot, name] of [['a large image', '<img class="chat-shot" width="2000" height="1500" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%222000%22 height=%221500%22/%3E">', 'a.png'], ['a very long file name', '<span class="attach-icon"></span>', `${'W'.repeat(240)}.png`]] as const) {
    test(`a balloon with only ${label} hugs its image`, async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      await page.setContent(shell)
      const box = await page.evaluate(({ shot, name }) => {
        document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
        for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
        document.getElementById('messages')!.innerHTML = `<div class="chat"><div class="msg user"><div class="u-stack"><div class="user-message chat-user-with-image"><span></span><figure class="chat-attach">${shot}<figcaption>${name} · sent as image</figcaption></figure></div></div></div></div>`
        return { bubble: document.querySelector('.user-message')!.getBoundingClientRect().width, figure: document.querySelector('.chat-attach')!.getBoundingClientRect().width }
      }, { shot, name })
      expect(box.figure).toBe(172)
      expect(box.bubble).toBeLessThanOrEqual(box.figure + 48)
      await page.close()
    })
  }
})
