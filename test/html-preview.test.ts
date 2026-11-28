import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CDN_SCRIPT = 'https://cdn.jsdelivr.net/npm/chart.js'

const probe = (origin: string): string => `<!doctype html><title>probe</title>
<script>
const results = {}
const violations = []
document.addEventListener('securitypolicyviolation', event => violations.push(event.violatedDirective + ' ' + event.blockedURI))
const settle = (name, work) => Promise.race([work, new Promise(done => setTimeout(() => done('timeout'), 1500))]).then(value => { results[name] = value })
const loads = (tag, src) => new Promise(done => { const node = document.createElement(tag); node.onload = () => done('loaded'); node.onerror = () => done('blocked'); node.src = src; document.head.append(node) })
const attempt = (run) => { try { run(); return 'ran' } catch { return 'threw' } }
Promise.all([
  settle('fetch', fetch('${origin}/api/health').then(() => 'loaded', () => 'blocked')),
  settle('image', loads('img', '${origin}/x')),
  settle('chart', loads('script', '${CDN_SCRIPT}')),
  settle('otherCdn', loads('script', 'https://evil.example/x.js')),
]).then(() => {
  results.parent = attempt(() => parent.document.body)
  results.storage = attempt(() => localStorage.length)
  results.origin = self.origin
  results.violations = violations.sort()
  results.top = attempt(() => { top.location = '${origin}/navigated' })
  parent.postMessage(results, '*')
})
</script>`

describe('an HTML preview in real Chromium', () => {
  let dir = ''
  let server: ReturnType<typeof Bun.serve> | null = null
  const hits: string[] = []

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skd-html-preview-'))
    const entry = join(dir, 'entry.ts')
    await writeFile(entry, `import { renderMarkdown } from ${JSON.stringify(join(import.meta.dir, '../client/markdown'))}
addEventListener('message', event => { (window as unknown as { probe: unknown }).probe = event.data })
const md = document.createElement('div')
md.append(renderMarkdown(new URLSearchParams(location.search).get('reply') ?? '', { htmlPreview: 'auto' }))
document.body.append(md)
`)
    const built = await Bun.build({ entrypoints: [entry], target: 'browser' })
    if (!built.success) throw new Error(built.logs.join('\n'))
    const bundle = await built.outputs[0]!.text()
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        const path = new URL(request.url).pathname
        if (path === '/') return new Response(`<!doctype html><body><script>${bundle}</script></body>`, { headers: { 'content-type': 'text/html' } })
        hits.push(path)
        return path === '/api/health' ? Response.json({ ok: true }) : new Response('x')
      },
    })
  })
  afterAll(async () => {
    server?.stop(true)
    await rm(dir, { recursive: true, force: true })
  })

  test.skipIf(chromiumPath === undefined)('the frame cannot reach Shikidan, its page or the window around it, and may load libraries from the allowed CDNs', async () => {
    const origin = `http://127.0.0.1:${server!.port}`
    const browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] })
    try {
      const page = await browser.newPage()
      // DNS is off, so the CDN load fails on the network; only a CSP refusal would show as a violation.
      const reply = `Here is the chart:\n\n\`\`\`html\n${probe(origin)}\n\`\`\``
      await page.goto(`${origin}/?reply=${encodeURIComponent(reply)}`)
      const frame = page.locator('iframe')
      expect(await frame.getAttribute('sandbox')).toBe('allow-scripts')
      await page.waitForFunction(() => (window as unknown as { probe?: unknown }).probe !== undefined, null, { timeout: 10_000 })
      const results = await page.evaluate(() => (window as unknown as { probe: Record<string, unknown> }).probe)
      expect(results).toMatchObject({ fetch: 'blocked', image: 'blocked', otherCdn: 'blocked', parent: 'threw', storage: 'threw', origin: 'null', top: 'threw' })
      expect(results.violations).toEqual([`connect-src ${origin}/api/health`, `img-src ${origin}/x`, 'script-src-elem https://evil.example/x.js'])
      await page.waitForTimeout(300)
      expect(page.url()).toStartWith(`${origin}/?reply=`)
      expect(hits.filter(path => ['/api/health', '/x', '/navigated'].includes(path))).toEqual([])
    } finally {
      await browser.close()
    }
  }, 30_000)
})
