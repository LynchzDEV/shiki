import { expect, test } from 'bun:test'
import { join } from 'node:path'

import { SignInPage } from '../server/views/sign-in'

test('sign-in page (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/sign-in.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)

test('the sign-in page loads its own script and the shared stylesheet, and escapes the listen address', () => {
  const page = SignInPage({ banner: 'none', listen: '127.0.0.1:7777"><script>' })
  expect(page).toContain('<script src="/js/sign-in.js" type="module" defer></script>')
  expect(page).toContain('<link rel="stylesheet" href="/quiet.css">')
  expect(page).toContain('data-listen="127.0.0.1:7777&quot;>&lt;script>"')
  expect(page).not.toContain('/js/shell.js')
})

test('the sign-in form posts, so a submit before the script runs never puts the password in the address', () => {
  expect(SignInPage({ banner: 'none', listen: '127.0.0.1:7777' })).toContain('<form class="si-card" method="post" novalidate>')
})
