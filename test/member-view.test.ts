import { expect, test } from 'bun:test'
import { join } from 'node:path'

import { ShellPage } from '../server/views/shell'

const runAs = (as: string, url: string): void => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/member-view.dom.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, MEMBER_VIEW_AS: as, MEMBER_VIEW_URL: url }, stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(output).not.toMatch(/\b0 pass\b/)
  expect(run.exitCode).toBe(0)
}

test('member view as biz (own process)', () => runAs('biz', '/'), 120000)
test('member view as biz opening an admin link (own process)', () => runAs('biz', '/?screen=studio'), 120000)
test('member view as biz opening the Users address (own process)', () => runAs('biz', '/?screen=users'), 120000)
test('member view as dev with terminals (own process)', () => runAs('dev', '/?terminal=t1'), 120000)
test('account menu as admin in team mode (own process)', () => runAs('admin', '/'), 120000)

test('a name with </script> stays inside the viewer JSON', () => {
  const page = ShellPage({ workspaceDir: '/work', viewer: { teamMode: true, role: 'biz', user: { id: 'u-9', name: 'Eve </script><script>alert(1)</script>', email: 'eve@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' } })
  const json = page.match(/<script type="application\/json" id="skd-viewer">([^<]*)<\/script>/)
  expect(json).not.toBeNull()
  expect(JSON.parse(json![1]!).user.name).toBe('Eve </script><script>alert(1)</script>')
  expect(page).not.toContain('<script>alert(1)')
  expect(page).toContain('<strong>Eve &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;</strong>')
})

test('with no viewer the shell renders the open admin view it always had', () => {
  const page = ShellPage({ workspaceDir: '/work' })
  expect(page).toContain('<body data-role="admin" data-team="off">')
  expect(page).not.toMatch(/data-admin hidden/)
  expect(page).toContain('<strong>You</strong><small>Admin</small>')
  expect(page).toContain('Team mode · Off')
})
