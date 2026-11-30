import { beforeAll, describe, expect, test } from 'bun:test'

import { ADMIN, loadShell, type PagesShell } from './support/pages-shell'

const PROBE = process.env.PAGES_PROBE ?? '404'
const FLAKY = new Set(['503', 'unreachable'])
let probes = 0
let shell: PagesShell

function answer(url: string): Response | Promise<Response> | undefined {
  if (!url.startsWith('/api/pages')) return undefined
  if (url !== '/api/pages?limit=1') return Response.json({ pages: [], total: 0, indexing: false })
  probes++
  if (PROBE === '404') return Response.json({ error: 'not found' }, { status: 404 })
  if (PROBE === 'empty') return Response.json({})
  if (PROBE === 'unscoped') return Response.json({ pages: [], total: 0, indexing: false })
  if (PROBE === 'html') return new Response('<html>hi</html>', { status: 200, headers: { 'content-type': 'text/html' } })
  if (probes > 1) return Response.json({ pages: [], total: 0, indexing: false, scoped: true })
  if (PROBE === '503') return Response.json({ error: 'restarting' }, { status: 503 })
  return Promise.reject(new Error('offline'))
}

beforeAll(async () => { shell = await loadShell(ADMIN, answer) })

describe.skipIf(FLAKY.has(PROBE))('a server that has no Pages routes', () => {
  test('it raises no error and builds no Pages UI', () => {
    expect(shell.errors).toEqual([])
    expect(shell.doc.getElementById('pages-panel')).toBeNull()
    expect(shell.doc.getElementById('chat-pages')).toBeNull()
  })

  test('it is not asked again on later screens', async () => {
    window.dispatchEvent(new CustomEvent('quiet:screen', { detail: 'welcome' }))
    await shell.flush()
    expect(probes).toBe(1)
  })

  test('asking for the old Pages screen changes nothing, and other screens still switch', async () => {
    window.dispatchEvent(new CustomEvent('quiet:show', { detail: 'pages' }))
    await shell.flush()
    expect(shell.doc.getElementById('welcome')!.hidden).toBe(false)
    window.dispatchEvent(new CustomEvent('quiet:show', { detail: 'bots' }))
    await shell.flush()
    expect(shell.doc.getElementById('bots')!.hidden).toBe(false)
    window.dispatchEvent(new CustomEvent('quiet:show', { detail: 'welcome' }))
    await shell.flush()
    expect(shell.doc.getElementById('welcome')!.hidden).toBe(false)
  })
})

describe.skipIf(!FLAKY.has(PROBE))('a server that was briefly down', () => {
  test('there is no Pages button yet, then the next screen opens and tries again', async () => {
    expect(shell.doc.getElementById('chat-pages')).toBeNull()
    window.dispatchEvent(new CustomEvent('quiet:screen', { detail: 'bots' }))
    await shell.flush()
    expect(probes).toBe(2)
    expect(shell.doc.getElementById('chat-pages')).not.toBeNull()
    expect(shell.doc.getElementById('pages-panel')).not.toBeNull()
    expect(shell.errors).toEqual([])
  })
})

test('Full screen opens whatever the server', () => {
  const opener = shell.doc.createElement('button')
  shell.doc.body.append(opener)
  window.dispatchEvent(new CustomEvent('quiet:page-full', { detail: { html: '<p>x</p>\n', strict: false, needsRun: false, startOn: 'preview', chatTitle: '', opener } }))
  expect((shell.doc.getElementById('page-viewer') as HTMLDialogElement).open).toBe(true)
})
