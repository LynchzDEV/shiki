import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Browser, Page } from 'playwright'

import { ShellPage } from '../server/views/shell'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const NEUMO = readFileSync(join(import.meta.dir, '..', 'public', 'vendor', 'neumo-ui.css'), 'utf8')
const CSS = readFileSync(join(import.meta.dir, '..', 'public', 'quiet.css'), 'utf8').replace("@import url('/vendor/neumo-ui.css') layer(neumo);", () => `@layer neumo {\n${NEUMO}\n}`)
const shell = ShellPage({ workspaceDir: '/work' })
  .replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`)
  .replace(/<script\b[^>]*src=[^>]*><\/script>/g, '')
const WIDTHS = [1280, 390] as const

function row(index: number, extra = ''): string {
  const target = index === 4 ? 'a/very/long/path/that/would/wrap/onto/a/second/line/without/an/ellipsis/'.repeat(4) : `client/file-${index}.ts`
  return `<details class="tool-row" data-kind="bash" data-key="${index}" data-status="${index === 5 ? 'failed' : 'done'}"${extra}><summary><span class="tool-tile"><svg></svg></span><span class="tool-verb">Bash</span><span class="tool-target">${target}</span><span class="tool-status">exit 0<svg></svg></span><svg class="tool-caret"></svg>${index === 5 ? '<span class="tool-err">command not found: frobnicate</span>' : ''}</summary><div class="tool-detail"><pre class="term-out">${'output line\n'.repeat(40)}</pre></div></details>`
}

const reply = (rows: number): string => `<div class="msg assistant" data-part="reply"><div class="msg-body"><div class="tool-card">${Array.from({ length: rows }, (_, index) => row(index)).join('')}</div><div class="tool-blocked"><article class="blocked-card" data-key="b"><div class="blocked-head"><span class="blocked-pill">Blocked</span><code>rm -rf /</code></div></article></div><div class="md"><p>Done.</p></div></div></div>`

describe.skipIf(chromiumPath === undefined)('tool calls in a reply, in Chromium', () => {
  let browser: Browser
  let scrollModule = ''

  beforeAll(async () => {
    browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath })
    const dir = await mkdtemp(join(tmpdir(), 'skd-tool-rows-'))
    const entry = join(dir, 'entry.ts')
    await writeFile(entry, `import { trackListScroll } from ${JSON.stringify(join(import.meta.dir, '../client/tool-row-scroll'))}\nObject.assign(window, { trackListScroll })\n`)
    const built = await Bun.build({ entrypoints: [entry], target: 'browser' })
    scrollModule = await built.outputs[0]!.text()
    await rm(dir, { recursive: true, force: true })
  })
  afterAll(async () => { await browser?.close() })

  async function chatWith(width: number, rows: number): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    await page.setContent(shell)
    await page.evaluate((html) => {
      document.querySelector<HTMLElement>('.canvas')!.dataset.screen = 'conversation'
      for (const section of document.querySelectorAll<HTMLElement>('.stage > section')) section.hidden = section.id !== 'conversation'
      document.getElementById('messages')!.innerHTML = html
    }, reply(rows))
    return page
  }

  for (const width of WIDTHS) {
    test(`ten calls show three rows and scroll inside one card at ${width}px`, async () => {
      const page = await chatWith(width, 10)
      const box = await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>('#messages .tool-card')!
        const rows = [...list.querySelectorAll<HTMLElement>(':scope > .tool-row')]
        const heights = rows.map(entry => Math.round(entry.getBoundingClientRect().height))
        return { client: list.clientHeight, scroll: list.scrollHeight, overflow: getComputedStyle(list).overflowY, heights }
      })
      expect(new Set(box.heights).size, `rows are one line each: ${box.heights.join(',')}`).toBe(1)
      expect(Math.abs(box.client - 3 * box.heights[0]!)).toBeLessThanOrEqual(2)
      expect(box.scroll).toBeGreaterThan(box.client)
      expect(box.overflow).toBe('auto')
      await page.close()
    })

    test(`five refused lines show three rows split by dividers and scroll inside one card at ${width}px`, async () => {
      const page = await chatWith(width, 0)
      const box = await page.evaluate(() => {
        const step = '<div class="chat-step chat-resolved"><svg></svg><span>WebSearch <code>import limits</code></span><small>denied</small></div>'
        document.querySelector('#messages .msg-body')!.insertAdjacentHTML('afterbegin', `<div class="chat-steps">${step.repeat(5)}</div>`)
        const list = document.querySelector<HTMLElement>('#messages .chat-steps')!
        const rows = [...list.children] as HTMLElement[]
        return { client: list.clientHeight, scroll: list.scrollHeight, overflow: getComputedStyle(list).overflowY, height: rows[0]!.getBoundingClientRect().height, divider: getComputedStyle(rows[1]!).borderTopWidth, firstDivider: getComputedStyle(rows[0]!).borderTopColor }
      })
      expect(Math.abs(box.client - 3 * box.height)).toBeLessThanOrEqual(2)
      expect(box.scroll).toBeGreaterThan(box.client)
      expect(box.overflow).toBe('auto')
      expect(box.divider).toBe('1px')
      expect(box.firstDivider).toBe('rgba(0, 0, 0, 0)')
      await page.close()
    })

    test(`an opened row keeps the card capped at three rows at ${width}px`, async () => {
      const page = await chatWith(width, 10)
      const { before, after } = await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>('#messages .tool-card')!
        const before = list.clientHeight
        list.querySelector<HTMLDetailsElement>('.tool-row')!.open = true
        return { before, after: list.clientHeight }
      })
      expect(after).toBe(before)
      await page.close()
    })

    test(`opening a row near the bottom of the box scrolls that row into view at ${width}px`, async () => {
      const page = await chatWith(width, 10)
      await page.addScriptTag({ content: scrollModule })
      const offset = await page.evaluate(async () => {
        const list = document.querySelector<HTMLElement>('#messages .tool-card')!
        ;(window as unknown as { trackListScroll: (list: HTMLElement) => void }).trackListScroll(list)
        const row = list.querySelectorAll<HTMLDetailsElement>('.tool-row')[2]!
        row.open = true
        await new Promise(done => setTimeout(done, 100))
        return Math.round(row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientTop)
      })
      expect(offset).toBe(0)
      await page.close()
    })

    test(`a blocked call sits outside the scroll box, in view, at ${width}px`, async () => {
      const page = await chatWith(width, 10)
      const placed = await page.evaluate(() => {
        const blocked = document.querySelector<HTMLElement>('#messages .blocked-card')!
        const list = document.querySelector<HTMLElement>('#messages .tool-card')!
        return { inside: list.contains(blocked), below: blocked.getBoundingClientRect().top >= list.getBoundingClientRect().bottom, shown: blocked.getClientRects().length > 0 }
      })
      expect(placed).toEqual({ inside: false, below: true, shown: true })
      await page.close()
    })

    test(`rows share one card split by divider lines at ${width}px`, async () => {
      const page = await chatWith(width, 3)
      const look = await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>('#messages .tool-card')!
        const rows = [...list.querySelectorAll<HTMLElement>(':scope > .tool-row')].map(entry => getComputedStyle(entry))
        const card = getComputedStyle(list)
        return {
          rowRadius: rows.map(style => style.borderTopLeftRadius),
          rowSides: rows.map(style => [style.borderLeftWidth, style.borderRightWidth, style.borderBottomWidth]),
          rowBackground: rows.map(style => style.backgroundColor),
          dividers: rows.map(style => [style.borderTopWidth, style.borderTopColor === 'rgba(0, 0, 0, 0)' ? 'clear' : 'line']),
          cardRadius: parseFloat(card.borderTopLeftRadius),
          cardBorder: card.borderTopWidth,
          cardGap: card.rowGap,
        }
      })
      expect(look.rowRadius).toEqual(['0px', '0px', '0px'])
      expect(look.rowSides).toEqual(Array(3).fill(['0px', '0px', '0px']))
      expect(look.rowBackground).toEqual(Array(3).fill('rgba(0, 0, 0, 0)'))
      expect(look.dividers).toEqual([['1px', 'clear'], ['1px', 'line'], ['1px', 'line']])
      expect(look.cardRadius).toBeGreaterThan(0)
      expect(look.cardBorder).toBe('1px')
      expect(['0px', 'normal']).toContain(look.cardGap)
      await page.close()
    })
  }
})
