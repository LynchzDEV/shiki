import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, Frame } from 'playwright'

import { FRAME_LAYOUT_SCRIPT } from '../server/routes/plugins'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)

const FRAME = `<!doctype html><html><head><link rel="stylesheet" href="/ui.css"></head><body>
<div class="mk-field"><input id="small"></div><textarea id="note"></textarea><select id="pick"><option>a</option></select>
<input id="tick" type="checkbox"><script>${FRAME_LAYOUT_SCRIPT}</script></body></html>`
const HOST = '<!doctype html><html><body><iframe id="plugin" src="/frame?layout=desktop"></iframe></body></html>'

const sizes = (frame: Frame) => frame.evaluate(() => Object.fromEntries(['small', 'note', 'pick', 'tick'].map((id) => [id, parseFloat(getComputedStyle(document.getElementById(id)!).fontSize)])))

describe.skipIf(chromiumPath === undefined)('plugin frames follow the app layout', () => {
  let server: ReturnType<typeof Bun.serve>
  let browser: Browser

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname
        if (path === '/ui.css') return new Response(Bun.file(join(import.meta.dir, '../public/plugin-ui.css')))
        return new Response(path === '/frame' ? FRAME : HOST, { headers: { 'content-type': 'text/html' } })
      },
    })
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
  })

  afterAll(async () => {
    await browser?.close()
    server?.stop(true)
  })

  test('a mobile frame lifts every typing field to 16px so iOS does not zoom', async () => {
    const page = await browser.newPage()
    await page.goto(`${server.url}frame?layout=mobile`)
    expect(await page.evaluate(() => document.documentElement.dataset.layout)).toBe('mobile')
    const { small, note, pick } = await sizes(page.mainFrame())
    expect(Math.min(small, note, pick)).toBeGreaterThanOrEqual(16)
    await page.close()
  })

  test('a desktop frame keeps the plugin font sizes', async () => {
    const page = await browser.newPage()
    await page.goto(`${server.url}frame?layout=desktop`)
    expect((await sizes(page.mainFrame())).small).toBe(13)
    await page.close()
  })

  test('the frame switches when the parent posts a new layout, and ignores other windows', async () => {
    const page = await browser.newPage()
    await page.goto(server.url.href)
    const frame = page.frames().find((f) => f.url().includes('/frame'))!
    await frame.waitForFunction(() => document.documentElement.dataset.layout === 'desktop')
    await frame.evaluate(() => window.postMessage({ skdLayout: 'mobile' }, '*'))
    await page.waitForTimeout(50)
    expect(await frame.evaluate(() => document.documentElement.dataset.layout)).toBe('desktop')
    await page.evaluate(() => (document.getElementById('plugin') as HTMLIFrameElement).contentWindow!.postMessage({ skdLayout: 'mobile' }, '*'))
    await frame.waitForFunction(() => document.documentElement.dataset.layout === 'mobile')
    expect((await sizes(frame)).small).toBeGreaterThanOrEqual(16)
    await page.close()
  })
})
