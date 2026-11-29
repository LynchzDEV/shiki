import { beforeAll, expect, test } from 'bun:test'

import { ADMIN, loadShell, type PagesShell } from './support/pages-shell'

let shell: PagesShell
const gone = (url: string): Response | undefined => url.startsWith('/api/pages') ? Response.json({ error: 'not found' }, { status: 404 }) : undefined

beforeAll(async () => { shell = await loadShell(ADMIN, gone) })

test('a server with no Pages routes raises no error and builds no Pages UI', () => {
  expect(shell.errors).toEqual([])
  expect(shell.doc.getElementById('pages')).toBeNull()
  expect(shell.doc.getElementById('open-pages')).toBeNull()
})

test('Full screen still opens on that server', () => {
  const opener = shell.doc.createElement('button')
  shell.doc.body.append(opener)
  window.dispatchEvent(new CustomEvent('quiet:page-full', { detail: { html: '<p>x</p>\n', strict: false, needsRun: false, startOn: 'preview', chatTitle: '', opener } }))
  expect((shell.doc.getElementById('page-viewer') as HTMLDialogElement).open).toBe(true)
})

test('the other screens still switch', async () => {
  window.dispatchEvent(new CustomEvent('quiet:show', { detail: 'bots' }))
  await shell.flush()
  expect(shell.doc.getElementById('bots')!.hidden).toBe(false)
})
