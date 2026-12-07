import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser } from 'playwright'

import { SignInPage } from '../server/views/sign-in'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CSS = readFileSync(join(import.meta.dir, '..', 'public', 'quiet.css'), 'utf8')
const page = SignInPage({ banner: 'none' })
  .replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`)
  .replace(/<script\b[^>]*src=[^>]*><\/script>/g, '')

type Box = [number, number]
const FRAMES: Array<{ width: number; height: number; phone: boolean; card: Box; email: Box; logo: Box }> = [
  { width: 1440, height: 900, phone: false, card: [520, 400], email: [548, 344], logo: [520, 400] },
  { width: 390, height: 844, phone: true, card: [18, 354], email: [46, 298], logo: [55, 280] },
]

describe.skipIf(chromiumPath === undefined)('sign-in page in Chromium', () => {
  let browser: Browser

  beforeAll(async () => { browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath }) })
  afterAll(async () => { await browser?.close() })

  test('the card, fields and logo sit where 4A draws them, gutters included, at 1440 and 390', async () => {
    for (const frame of FRAMES) {
      const tab = await browser.newPage({ viewport: { width: frame.width, height: frame.height }, hasTouch: frame.phone, isMobile: frame.phone })
      await tab.setContent(page)
      const boxes = await tab.evaluate(() => Object.fromEntries((['.si-card', 'input[name="email"]', '.si-logo'] as const).map(selector => {
        const box = document.querySelector(selector)!.getBoundingClientRect()
        return [selector, [Math.round(box.x), Math.round(box.width)]]
      })))
      await tab.close()
      expect(boxes, `${frame.width}`).toEqual({ '.si-card': frame.card, 'input[name="email"]': frame.email, '.si-logo': frame.logo })
    }
  })

  test('the Google version shows the button inside the card, button-sized, with no inputs', async () => {
    const google = SignInPage({ banner: 'none', googleDomain: 'kumo.co' })
      .replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`)
      .replace(/<script\b[^>]*src=[^>]*><\/script>/g, '')
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await tab.setContent(google)
    const result = await tab.evaluate(() => {
      const card = document.querySelector('.si-card')!.getBoundingClientRect()
      const link = document.querySelector('.si-google')!
      const button = link.getBoundingClientRect()
      return { inside: button.left >= card.left && button.right <= card.right && button.top >= card.top && button.bottom <= card.bottom, tall: button.height >= 42, inputs: document.querySelectorAll('input').length, underline: getComputedStyle(link).textDecorationLine, centred: getComputedStyle(link).justifyContent }
    })
    await tab.close()
    expect(result).toEqual({ inside: true, tall: true, inputs: 0, underline: 'none', centred: 'center' })
  })
})
