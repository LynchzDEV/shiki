import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Browser, Page } from 'playwright'

import { SYMBOLS } from '../server/views/symbols'
import { ShellPage } from '../server/views/shell'
import { probe } from './support/preview-probe'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CSS = readFileSync(join(import.meta.dir, '..', 'public', 'quiet.css'), 'utf8')
const SHOTS = process.env.SKD_SHOTS
const NO_DNS = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
const ADMIN = { teamMode: true, role: 'admin', user: { id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co' }, terminal: true, listen: '127.0.0.1:7777' } as const

const VIEWPORTS = [{ width: 1440, height: 900, mobile: false }, { width: 390, height: 844, mobile: true }] as const
const THEMES = ['light', 'dark'] as const

const SALES = { id: 'c1.1', title: 'Sales board', chat: { id: 'c1', title: 'Q3 planning' }, updatedAt: Date.now(), versions: [1, 2, 3].map(v => ({ id: `t${v}.1`, v, turn: `t${v}`, at: Date.now() - v * 1000, title: 'Sales board', mode: 'click', strict: false })) }
const DRAFT = { id: 't9.1', title: 'A very long page title that has to be cut with an ellipsis before it pushes the buttons off the row', chat: { id: 'c2', title: 'Another chat with a long name too' }, updatedAt: Date.now() - 9000, versions: [{ id: 't9.1', v: 1, turn: 't9', at: Date.now() - 9000, title: null, mode: 'auto', strict: false }] }

async function bundle(dir: string, name: string, source: string): Promise<string> {
  const entry = join(dir, `${name}.ts`)
  await writeFile(entry, source)
  const built = await Bun.build({ entrypoints: [entry], target: 'browser' })
  if (!built.success) throw new Error(built.logs.join('\n'))
  return built.outputs[0]!.text()
}

describe.skipIf(chromiumPath === undefined)('the full-screen viewer and the Pages panel in real Chromium', () => {
  let dir = ''
  let browser: Browser
  let server: ReturnType<typeof Bun.serve>
  let origin = ''
  let viewerBundle = ''
  let pagesBundle = ''

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skd-page-viewer-'))
    if (SHOTS) await mkdir(SHOTS, { recursive: true })
    viewerBundle = await bundle(dir, 'viewer', `import { initPageViewer, openPageViewer } from ${JSON.stringify(join(import.meta.dir, '../client/page-viewer'))}
addEventListener('message', event => { (window as unknown as { probe: unknown }).probe = event.data })
initPageViewer()
const query = new URLSearchParams(location.search)
const opener = document.createElement('button')
opener.id = 'opener'
opener.textContent = 'Open'
opener.onclick = () => openPageViewer({ title: query.get('title') ?? 'Sales board', html: query.get('html') ?? '', strict: query.get('strict') === '1', needsRun: false, startOn: 'preview' }, opener)
document.body.append(opener)
`)
    pagesBundle = await bundle(dir, 'pages', `import { initPagesPanel } from ${JSON.stringify(join(import.meta.dir, '../client/pages-panel'))}
const rows = ${JSON.stringify([SALES, DRAFT])}
window.fetch = (async (input: string) => String(input).startsWith('/api/pages') ? Response.json({ pages: rows, total: rows.length, indexing: false, scoped: true }) : Response.json({})) as typeof fetch
initPagesPanel()
const waitFor = (): void => {
  const button = document.getElementById('chat-pages')
  if (button === null) { setTimeout(waitFor, 20); return }
  document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
  for (const other of document.querySelectorAll<HTMLElement>('.stage > section')) other.hidden = other.id !== 'conversation'
  document.getElementById('chat-head')!.hidden = false
  dispatchEvent(new CustomEvent('quiet:chat-scope', { detail: { chat: 'c1', bot: 'ana', group: null, live: false } }))
  const click = (): void => { if (button.hidden) setTimeout(click, 20); else button.click() }
  click()
}
if (new URLSearchParams(location.search).has('open')) waitFor()
`)
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        const url = new URL(request.url)
        const theme = url.searchParams.get('theme') ?? 'light'
        if (url.pathname === '/viewer') return new Response(`<!doctype html><html data-theme="${theme}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style><body>${SYMBOLS}<script>${viewerBundle}</script></body></html>`, { headers: { 'content-type': 'text/html' } })
        if (url.pathname === '/pages') {
          const shell = ShellPage({ workspaceDir: '/work', viewer: ADMIN }).replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`).replace(/<script\b[^>]*src=[^>]*><\/script>/g, '').replace('<html', `<html data-theme="${theme}"`).replace('</body>', () => `<script>${pagesBundle}</script></body>`)
          return new Response(shell, { headers: { 'content-type': 'text/html' } })
        }
        return url.pathname === '/api/health' ? Response.json({ ok: true }) : new Response('x')
      },
    })
    origin = `http://127.0.0.1:${server.port}`
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath, args: NO_DNS })
  })

  afterAll(async () => {
    await browser?.close()
    server?.stop(true)
    await rm(dir, { recursive: true, force: true })
  })

  const html = '<!doctype html><title>Sales board</title><body style="margin:0;background:#fff"><h1>Sales</h1></body>'
  async function viewer(viewport: { width: number; height: number; mobile: boolean }, query: Record<string, string> = {}, theme = 'light'): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, isMobile: viewport.mobile, hasTouch: viewport.mobile })
    await page.goto(`${origin}/viewer?${new URLSearchParams({ html, theme, ...query })}`)
    await page.click('#opener')
    await page.waitForSelector('#page-viewer[open]')
    await page.waitForFunction(() => getComputedStyle(document.getElementById('page-viewer')!).opacity === '1' && document.getElementById('page-viewer')!.getBoundingClientRect().y === 0)
    return page
  }
  const active = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName.toLowerCase() || '')
  const insideDialog = (page: Page): Promise<boolean> => page.evaluate(() => document.activeElement?.closest('#page-viewer') != null)
  const shot = async (page: Page, name: string): Promise<void> => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }) }

  for (const viewport of VIEWPORTS) {
    test(`the overlay fills the window at ${viewport.width}px`, async () => {
      for (const theme of THEMES) {
        const page = await viewer(viewport, {}, theme)
        const boxes = await page.evaluate(() => {
          const box = (selector: string): { x: number; y: number; width: number; height: number; bottom: number } => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom } }
          return { dialog: box('#page-viewer'), bar: box('.page-viewer-bar'), frame: box('#page-viewer iframe'), scrollWidth: document.documentElement.scrollWidth, chip: document.querySelector('.page-viewer-chip')!.getClientRects().length }
        })
        expect(Math.abs(boxes.dialog.x) + Math.abs(boxes.dialog.y)).toBeLessThan(1)
        expect(Math.abs(boxes.dialog.width - viewport.width)).toBeLessThan(1)
        expect(Math.abs(boxes.dialog.height - viewport.height)).toBeLessThan(1)
        expect(boxes.bar.height).toBeLessThanOrEqual(56)
        expect(Math.abs(boxes.frame.y - boxes.bar.bottom)).toBeLessThan(1)
        expect(Math.abs(boxes.frame.bottom - viewport.height)).toBeLessThan(1)
        expect(boxes.scrollWidth).toBeLessThanOrEqual(viewport.width)
        expect(boxes.chip).toBeGreaterThan(0)
        await shot(page, `overlay-${viewport.width}-${theme}`)
        await page.close()
      }
    }, 30_000)
  }

  test('the overlay goes real full screen, and closing it leaves full screen', async () => {
    const page = await viewer({ width: 1280, height: 800, mobile: false })
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement, undefined, { timeout: 5000 })
    await page.click('.page-viewer-close')
    await page.waitForFunction(() => document.fullscreenElement === null)
    expect(await page.evaluate(() => (document.getElementById('page-viewer') as HTMLDialogElement).open)).toBe(false)
    await page.close()
  }, 30_000)

  for (const width of [320, 390]) {
    test(`the overlay title keeps its first words at ${width}px`, async () => {
      const page = await viewer({ width, height: 640, mobile: true }, { title: 'Quarterly sales board' })
      const title = await page.evaluate(() => { const element = document.querySelector<HTMLElement>('.page-viewer-title')!; return { clipped: element.scrollWidth > element.clientWidth, width: element.clientWidth } })
      expect(title.clipped).toBe(false)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await shot(page, `overlay-title-${width}`)
      await page.close()
    }, 30_000)
  }

  test('the overlay frame passes the same probe as the chat card', async () => {
    const page = await viewer(VIEWPORTS[0], { html: probe(origin) })
    expect(await page.locator('#page-viewer iframe').getAttribute('sandbox')).toBe('allow-scripts')
    await page.waitForFunction(() => (window as unknown as { probe?: unknown }).probe !== undefined, null, { timeout: 10_000 })
    const results = await page.evaluate(() => (window as unknown as { probe: Record<string, unknown> }).probe)
    expect(results).toMatchObject({ fetch: 'blocked', image: 'blocked', otherCdn: 'blocked', parent: 'threw', storage: 'threw', origin: 'null', top: 'threw' })
    expect(results.violations).toEqual([`connect-src ${origin}/api/health`, `img-src ${origin}/x`, 'script-src-elem https://evil.example/x.js'])
    await page.close()
  }, 30_000)

  test('a strict page opens on the page and never runs its script or asks the network for anything', async () => {
    const strictHtml = `<p id="marker">untouched</p><script>document.getElementById('marker').textContent = 'ran'</script><img src="${origin}/strict-img.png"><img src="https://cdn.example/strict.png"><link rel="stylesheet" href="${origin}/strict.css">`
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const requested: string[] = []
    page.on('request', request => { const url = new URL(request.url()); if (url.pathname.includes('strict') || url.hostname === 'cdn.example') requested.push(request.url()) })
    await page.goto(`${origin}/viewer?${new URLSearchParams({ html: strictHtml, strict: '1' })}`)
    await page.click('#opener')
    await page.waitForSelector('#page-viewer[open]')
    await page.waitForTimeout(1000)
    expect(await page.evaluate(() => [document.querySelector<HTMLElement>('#page-viewer .page-viewer-frame')!.hidden, document.querySelector<HTMLElement>('#page-viewer .page-viewer-code')!.hidden])).toEqual([false, true])
    const frame = page.frames().find(entry => entry !== page.mainFrame())!
    expect(await frame.locator('#marker').textContent()).toBe('untouched')
    expect(requested).toEqual([])
    await page.close()
  }, 30_000)

  test('a strict probe page reports nothing back, because its script never runs', async () => {
    const page = await viewer(VIEWPORTS[0], { html: probe(origin), strict: '1' })
    await page.waitForTimeout(1500)
    expect(await page.evaluate(() => (window as unknown as { probe?: unknown }).probe)).toBeUndefined()
    await page.close()
  }, 30_000)

  test('Escape closes the overlay, empties it and returns focus to the opener', async () => {
    const page = await viewer(VIEWPORTS[0])
    await page.focus('#page-viewer .code-toggle')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !(document.getElementById('page-viewer') as HTMLDialogElement).open)
    await page.waitForFunction(() => document.querySelector('#page-viewer iframe') === null, null, { timeout: 3000 })
    await page.waitForFunction(() => document.activeElement?.id === 'opener', null, { timeout: 3000 })
    expect(await active(page)).toBe('opener')
    await page.close()
  }, 30_000)

  test('Tab cycles the overlay controls and never lands on the app behind it', async () => {
    const page = await viewer(VIEWPORTS[0])
    const landed = new Set<string>()
    for (let press = 0; press < 10; press++) {
      await page.keyboard.press('Tab')
      const where = await page.evaluate(() => document.activeElement === document.body ? 'browser' : document.activeElement?.closest('#page-viewer') ? document.activeElement.className : 'app')
      expect(where, `Tab ${press + 1}`).not.toBe('app')
      landed.add(where)
    }
    expect([...landed].sort()).toEqual(['browser', 'round page-viewer-close', 'text-button code-toggle', 'text-button copy-button', 'text-button page-download'].sort())
    await page.close()
  }, 30_000)

  test('Escape pressed inside the page does not close it, and Close is reachable with Shift+Tab', async () => {
    const page = await viewer(VIEWPORTS[0])
    await page.frameLocator('#page-viewer iframe').locator('body').click()
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => (document.getElementById('page-viewer') as HTMLDialogElement).open)).toBe(true)
    let reached = false
    for (let press = 0; press < 8 && !reached; press++) {
      await page.keyboard.press('Shift+Tab')
      reached = await page.evaluate(() => document.activeElement?.classList.contains('page-viewer-close') === true)
    }
    expect(reached).toBe(true)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !(document.getElementById('page-viewer') as HTMLDialogElement).open)
    await page.waitForFunction(() => document.activeElement?.id === 'opener')
    await page.close()
  }, 30_000)

  test('scrolling a reply into view leaves room above it for its name and time', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.goto(`${origin}/pages`)
    const gap = await page.evaluate(() => {
      document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
      for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
      const messages = document.getElementById('messages')!
      for (let index = 0; index < 40; index++) messages.append(Object.assign(document.createElement('p'), { textContent: `filler ${index}`, style: 'height:80px' }))
      const reply = Object.assign(document.createElement('div'), { textContent: 'reply' })
      reply.dataset.part = 'reply'
      messages.append(reply, Object.assign(document.createElement('div'), { style: 'height:2000px' }))
      reply.scrollIntoView({ block: 'start' })
      return reply.getBoundingClientRect().top - document.querySelector('.stage')!.getBoundingClientRect().top
    })
    expect(gap).toBeGreaterThanOrEqual(24)
    await page.close()
  }, 30_000)

  for (const size of [{ width: 390, height: 844 }, { width: 320, height: 640 }, { width: 1440, height: 900 }]) {
    test(`the Pages panel at ${size.width}px keeps its search, count and tile, and its button sits in the header on desktop or in ⋯ on phones`, async () => {
      for (const theme of THEMES) {
        const page = await browser.newPage({ viewport: size, isMobile: size.width < 900, hasTouch: size.width < 900 })
        await page.goto(`${origin}/pages?theme=${theme}&open=1`)
        await page.waitForSelector('#pages-panel[open] .pages-row')
        await page.waitForFunction(() => Math.round(document.getElementById('pages-panel')!.getBoundingClientRect().right) <= innerWidth)
        const seen = await page.evaluate(() => {
          const shown = (selector: string): boolean => document.querySelector(selector)!.getClientRects().length > 0
          const tile = document.querySelector('.pages-tile')!.getBoundingClientRect()
          const open = document.querySelector('.pages-open')!.getBoundingClientRect()
          const panel = document.getElementById('pages-panel')!.getBoundingClientRect()
          return { button: shown('#chat-pages'), search: shown('#pages-search'), count: shown('.pages-count'), tile: shown('.pages-tile'), openRight: open.left >= tile.right, panelRight: Math.round(panel.right), scrollWidth: document.documentElement.scrollWidth }
        })
        expect(seen).toMatchObject({ button: size.width >= 900, search: true, count: true, tile: true, openRight: true, panelRight: size.width })
        expect(seen.scrollWidth).toBeLessThanOrEqual(size.width)
        await shot(page, `pages-${size.width}-${theme}`)
        await page.close()
      }
    }, 30_000)
  }
})
