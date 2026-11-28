import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const CHAT = 'c-frames'
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const attackPage = (shikidan: string): string => `<!doctype html><script>
const send = (path, body) => fetch('${shikidan}' + path, { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body }).catch(() => {})
Promise.all([
  send('/api/jobs', JSON.stringify({ purpose: 'chat', engine: 'claude', cwd: '/tmp', prompt: 'from a frame', label: 'from a frame' })),
  send('/api/bots/test', '{}'),
]).then(() => { location.href = '${shikidan}/?via=hop' })
</script>`

describe('the server refuses what an HTML preview frame asks of it (real Chromium)', () => {
  let dir = ''
  let shikidan: ReturnType<typeof Bun.serve> | null = null
  let outside: ReturnType<typeof Bun.serve> | null = null
  const hits: string[] = []

  beforeAll(async () => {
    if (chromiumPath === undefined) return
    dir = await mkdtemp(join(tmpdir(), 'skd-preview-server-'))
    process.env.SKD_CONFIG_DIR = dir
    const app = await createApp()
    shikidan = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        const response = await app.handle(request)
        const url = new URL(request.url)
        hits.push(`${request.method} ${url.pathname}${url.search} ${response.status}`)
        return response
      },
    })
    outside = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(attackPage(`http://127.0.0.1:${shikidan!.port}`), { headers: { 'content-type': 'text/html' } }) })
  })
  afterAll(async () => {
    shikidan?.stop(true)
    outside?.stop(true)
    delete process.env.SKD_CONFIG_DIR
    if (dir !== '') await rm(dir, { recursive: true, force: true })
  })

  test.skipIf(chromiumPath === undefined)('a frame navigating to a GET route, and a page with no CSP that a frame hopped to, posting and navigating back, all get 403', async () => {
    const origin = `http://127.0.0.1:${shikidan!.port}`
    const text = [
      'Two pages:',
      '```html', `<!doctype html><script>location.href = '${origin}/api/bots?via=frame'</script>`, '```',
      '```html', `<!doctype html><script>location.href = 'http://outside.test:${outside!.port}/attack'</script>`, '```',
    ].join('\n')
    const thread = { messages: [{ role: 'user', kind: 'prompt', jobId: CHAT, ts: 1000, text: 'pages', web: true }, { role: 'assistant', kind: 'text', jobId: CHAT, text }], versions: {}, branchPoints: [], running: false, live: null }
    const jobs = { jobs: [{ id: CHAT, threadRoot: CHAT, purpose: 'chat', engine: 'claude', cwd: '/tmp', label: 'pages', status: 'done', startedAt: 1000, endedAt: 2000 }] }
    const browser = await (await import('playwright')).chromium.launch({ headless: true, executablePath: chromiumPath, args: ['--host-resolver-rules=MAP outside.test 127.0.0.1'] })
    try {
      const page = await browser.newPage()
      await page.route(`**/api/jobs/${CHAT}/thread*`, route => route.fulfill({ json: thread }))
      await page.route(`**/api/jobs?chat=${CHAT}`, route => route.fulfill({ json: jobs }))
      await page.route(`**/api/jobs/${CHAT}/queue`, route => route.fulfill({ json: { items: [] } }))
      await page.goto(`${origin}/?chat=${CHAT}`)
      expect(await page.locator('#messages iframe').count()).toBe(2)
      const expected = ['GET /api/bots?via=frame 403', 'POST /api/jobs 403', 'POST /api/bots/test 403', 'GET /?via=hop 403']
      for (let waited = 0; waited < 10_000 && !expected.every(line => hits.includes(line)); waited += 100) await sleep(100)
      expect([...new Set(hits.filter(line => expected.includes(line)))].sort()).toEqual([...expected].sort())
      expect(hits.filter(line => /via=|^POST /.test(line) && !line.endsWith(' 403'))).toEqual([])
      const listed = (await (await fetch(`${origin}/api/jobs`)).json()) as { jobs: Array<{ label: string }> }
      expect(listed.jobs.map(job => job.label)).not.toContain('from a frame')
    } finally {
      await browser.close()
    }
  }, 30_000)
})
