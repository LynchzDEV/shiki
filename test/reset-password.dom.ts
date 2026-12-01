import { afterEach, beforeAll, expect, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { ResetPasswordPage } from '../server/views/reset-password'

const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:7777/reset', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Reply = () => Response | Promise<Response>
let reply: Reply = () => Response.json({ ok: true, email: 'mai@kumo.co' })
const posted: Array<{ url: string; body: unknown }> = []
const replaced: string[] = []

const flush = async (): Promise<void> => { for (let index = 0; index < 20; index++) await Promise.resolve() }
const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => doc.querySelector<T>(selector)!
const password = (): HTMLInputElement => $('input[name="password"]')
const submit = (): HTMLButtonElement => $('.si-submit')
const banner = (): HTMLElement => $('.si-banner')
const line = (): HTMLElement => $('.si-error')

let startResetPassword: (main: HTMLElement, token: string) => void

function type(value: string): void {
  password().value = value
  password().dispatchEvent(new window.Event('input', { bubbles: true }))
}

function render(token: string): void {
  const page = ResetPasswordPage()
  doc.body.innerHTML = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
  startResetPassword(doc.getElementById('reset-password')!, token)
}

beforeAll(async () => {
  Object.assign(globalThis, { window, document: doc, HTMLElement: window.HTMLElement, Event: window.Event, location: { host: '127.0.0.1:7777', pathname: '/reset', hash: '', replace: (url: string) => { replaced.push(url) } } })
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    posted.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    return reply()
  }) as typeof fetch
  ;({ startResetPassword } = await import('../client/reset-password'))
})

afterEach(() => {
  posted.length = 0
  replaced.length = 0
  reply = () => Response.json({ ok: true, email: 'mai@kumo.co' })
})

test('Save waits for 10 characters, then posts the token and the password', async () => {
  render('tok-1')
  expect(doc.activeElement).toBe(password())
  type('short')
  expect(submit().disabled).toBe(true)
  type('a-brand-new-password')
  expect(submit().disabled).toBe(false)
  submit().click()
  await flush()
  expect(posted).toEqual([{ url: '/api/auth/reset', body: { token: 'tok-1', password: 'a-brand-new-password' } }])
  expect(banner().textContent).toBe('Password saved. Taking you to sign in…')
  expect(submit().textContent).toBe('Password saved')
})

test('an expired link shows the reason in the banner and lets the person read it', async () => {
  reply = () => Response.json({ error: 'This link has expired or was already used. Ask for a new one on the sign-in page.' }, { status: 400 })
  render('tok-old')
  type('a-brand-new-password')
  submit().click()
  await flush()
  expect(banner().dataset.tone).toBe('red')
  expect(banner().textContent).toBe('This link has expired or was already used. Ask for a new one on the sign-in page.')
  expect(submit().textContent).toBe('Save password')
  expect(replaced).toEqual([])
})

test('a password refusal shows under the field', async () => {
  reply = () => Response.json({ error: 'At least 10 characters.', field: 'password' }, { status: 400 })
  render('tok-1')
  type('a-brand-new-password')
  submit().click()
  await flush()
  expect(line().hidden).toBe(false)
  expect(line().textContent).toBe('At least 10 characters.')
  expect(password().getAttribute('aria-invalid')).toBe('true')
})

test('without a token the page says to use the link from the email and never posts', async () => {
  render('')
  type('a-brand-new-password')
  expect(submit().disabled).toBe(true)
  expect(banner().textContent).toBe('Open the link from your email again. If it has expired, ask for a new one on the sign-in page.')
  expect(posted).toEqual([])
})
