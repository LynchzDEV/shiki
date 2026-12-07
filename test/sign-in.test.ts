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

test('the sign-in page loads its own script and the shared stylesheet', () => {
  const page = SignInPage({ banner: 'none' })
  expect(page).toContain('<script src="/js/sign-in.js" type="module" defer></script>')
  expect(page).toContain('<link rel="stylesheet" href="/quiet.css">')
  expect(page).not.toContain('/js/shell.js')
})

test('the sign-in form posts, so a submit before the script runs never puts the password in the address', () => {
  expect(SignInPage({ banner: 'none' })).toContain('<form class="si-card" method="post" novalidate>')
})

test('the Google version has one button to Google and no email or password box', () => {
  const page = SignInPage({ banner: 'none', googleDomain: 'kumo.co' })
  expect(page).toContain('data-gate="google"')
  expect(page).toContain('Use your kumo.co account.')
  expect(page).toContain('<a class="si-submit si-google" href="/oauth2/start?rd=%2F">Sign in with Google</a>')
  expect(page).toContain('<script src="/js/sign-in.js" type="module" defer></script>')
  for (const gone of ['<form', 'type="password"', 'name="email"', 'Forgot your password', '7 days']) expect(page).not.toContain(gone)
})

test('without a Google domain the password page is unchanged', () => {
  const page = SignInPage({ banner: 'none' })
  expect(page).toContain('<form class="si-card" method="post" novalidate>')
  expect(page).not.toContain('data-gate="google"')
})
