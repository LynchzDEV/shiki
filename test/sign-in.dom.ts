import { afterEach, beforeAll, expect, jest, test } from 'bun:test'
import { JSDOM, VirtualConsole } from 'jsdom'

import { SignInPage, type SignInBanner } from '../server/views/sign-in'

const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', () => {})
const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:7777/?chat=c1', pretendToBeVisual: true, virtualConsole })
const doc = window.document

type Reply = (init?: RequestInit) => Response | Promise<Response>
const replies = new Map<string, Reply>()
const posted: Array<{ url: string; body: unknown }> = []
const requested: string[] = []
const replaced: string[] = []
const fakeLocation = {
  get host() { return window.location.host },
  get href() { return window.location.href },
  get pathname() { return window.location.pathname },
  get search() { return window.location.search },
  get hash() { return window.location.hash },
  replace: (url: string) => { replaced.push(url) },
}

const flush = async (): Promise<void> => { for (let index = 0; index < 20; index++) await Promise.resolve() }
const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => doc.querySelector<T>(selector)!
const email = (): HTMLInputElement => $('input[name="email"]')
const password = (): HTMLInputElement => $('input[name="password"]')
const submit = (): HTMLButtonElement => $('.si-submit')
const banner = (): HTMLElement => $('.si-banner')
const line = (): HTMLElement => $('.si-error')
const spirit = (): Element => $('.si-spirit shiki-spirit')

let startSignIn: (main: HTMLElement) => void
let googleStartHref: (where: { pathname: string; search: string }) => string

function type(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}

async function render(banner: SignInBanner = 'none', canReset = false): Promise<void> {
  const page = SignInPage({ banner, canReset })
  doc.body.innerHTML = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
  startSignIn(doc.getElementById('sign-in')!)
  await flush()
}

async function renderGoogle(banner: SignInBanner = 'none'): Promise<void> {
  const page = SignInPage({ banner, googleDomain: 'kumo.co' })
  doc.body.innerHTML = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'))
  startSignIn(doc.getElementById('sign-in')!)
  await flush()
}

async function fill(): Promise<void> {
  type(email(), 'mai@kumo.co')
  type(password(), 'long-password-2')
  await flush()
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window, document: doc, customElements: window.customElements, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    KeyboardEvent: window.KeyboardEvent, getComputedStyle: window.getComputedStyle, location: fakeLocation, localStorage: window.localStorage,
    matchMedia: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (run: () => void) => setTimeout(run, 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    IntersectionObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  })
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requested.push(String(url))
    if (init?.method === 'POST') posted.push({ url: String(url), body: JSON.parse(String(init.body)) })
    const reply = replies.get(`${init?.method ?? 'GET'} ${String(url)}`)
    if (reply === undefined) return Response.json({ error: 'Sign in first.' }, { status: 401 })
    return reply(init)
  }) as typeof fetch
  ;({ startSignIn, googleStartHref } = await import('../client/sign-in'))
})

afterEach(() => {
  jest.useRealTimers()
  replies.clear()
  posted.length = 0
  requested.length = 0
  replaced.length = 0
})

test('email has focus on load and Sign in waits for both fields', async () => {
  await render()
  expect(doc.activeElement).toBe(email())
  expect(submit().disabled).toBe(true)
  expect(submit().hasAttribute('data-off')).toBe(false)
  type(email(), 'mai@kumo.co')
  expect(submit().disabled).toBe(true)
  type(password(), 'x')
  expect(submit().disabled).toBe(false)
  type(email(), '   ')
  expect(submit().disabled).toBe(true)
})

test('the page keeps the drawn copy, the decorative spirit and no sign-up or reset link', async () => {
  await render()
  expect($('.si-title').textContent).toBe('Sign in to your team.')
  expect($('.si-accent').textContent).toBe('your team.')
  expect($('.si-lede').textContent).toBe('Ask your admin if you don’t have an account yet.')
  expect(email().placeholder).toBe('you@kumo.co')
  expect(email().autocomplete).toBe('email')
  expect(password().autocomplete).toBe('current-password')
  expect(submit().textContent).toBe('Sign in')
  expect($('.si-note').textContent).toBe('You’ll stay signed in on this device for 7 days.')
  expect($('.si-forgot').textContent).toBe('Forgot your password? Your admin can reset it.')
  expect(doc.querySelectorAll('#sign-in a')).toHaveLength(0)
  expect($('.si-spirit').getAttribute('aria-hidden')).toBe('true')
  for (const name of ['track', 'shy']) expect(spirit().hasAttribute(name)).toBe(true)
  expect(spirit().getAttribute('listen')).toBe('down')
  expect(spirit().getAttribute('kind')).toBe('mochi')
  expect(spirit().getAttribute('palette')).toBe('sakura')
  expect(spirit().getAttribute('size')).toBe('76')
  expect(banner().hidden).toBe(true)
  expect(line().hidden).toBe(true)
})

test('the eye button shows and hides the password', async () => {
  await render()
  const eye = $<HTMLButtonElement>('.si-eye')
  expect(eye.title).toBe('Show password')
  eye.click()
  expect(password().type).toBe('text')
  expect(eye.title).toBe('Hide password')
  expect(eye.getAttribute('aria-label')).toBe('Hide password')
  eye.click()
  expect(password().type).toBe('password')
  expect(eye.title).toBe('Show password')
})

test('signing in disables the form and relabels the button', async () => {
  let answer: (response: Response) => void = () => {}
  replies.set('POST /api/auth/login', () => new Promise<Response>(resolve => { answer = resolve }))
  await render()
  await fill()
  submit().click()
  await flush()
  expect(posted).toEqual([{ url: '/api/auth/login', body: { email: 'mai@kumo.co', password: 'long-password-2' } }])
  expect(submit().textContent).toBe('Signing in…')
  expect(submit().disabled).toBe(true)
  expect(submit().hasAttribute('data-off')).toBe(true)
  expect(email().readOnly).toBe(true)
  expect(password().readOnly).toBe(true)
  expect(spirit().getAttribute('state')).toBe('thinking')
  $<HTMLFormElement>('.si-card').requestSubmit()
  await flush()
  expect(posted).toHaveLength(1)
  answer(Response.json({ error: 'That email and password don’t match.' }, { status: 401 }))
  await flush()
  expect(email().readOnly).toBe(false)
})

test('a mismatch clears the password, without the placeholder dots, as 4B draws it, and focuses it', async () => {
  replies.set('POST /api/auth/login', () => Response.json({ error: 'That email and password don’t match.' }, { status: 401 }))
  await render()
  type(email(), '  mai@kumo.co ')
  type(password(), 'wrong-one')
  submit().click()
  await flush()
  expect((posted[0]!.body as { email: string }).email).toBe('mai@kumo.co')
  expect(password().value).toBe('')
  expect(password().placeholder).toBe('')
  expect(email().value).toBe('mai@kumo.co')
  expect(doc.activeElement).toBe(password())
  expect(line().hidden).toBe(false)
  expect(line().textContent).toBe('That email and password don’t match.')
  expect(line().dataset.kind).toBe('error')
  expect(password().getAttribute('aria-invalid')).toBe('true')
  expect(spirit().getAttribute('state')).toBe('blocked')
  expect(submit().textContent).toBe('Sign in')
  expect(submit().disabled).toBe(true)
  type(password(), 'next-try')
  expect(submit().disabled).toBe(false)
  replies.set('POST /api/auth/login', () => Response.json({ error: 'Sign-in is unavailable.' }, { status: 503 }))
  submit().click()
  await flush()
  expect(password().placeholder).toBe('••••••••')
})

test('too many tries shows a live countdown', async () => {
  jest.useFakeTimers()
  replies.set('POST /api/auth/login', () => Response.json({ error: 'too many tries', retryAfter: 48 }, { status: 429 }))
  await render()
  await fill()
  submit().click()
  await flush()
  expect(banner().hidden).toBe(false)
  expect(banner().dataset.tone).toBe('red')
  expect(banner().querySelector('use')?.getAttribute('href')).toBe('#alert-icon')
  expect(banner().textContent).toBe('Too many tries for mai@kumo.co. Try again in 0:48, or ask your admin to reset your password.')
  expect(spirit().getAttribute('state')).toBe('sleep')
  expect(password().value).toBe('')
  expect(password().placeholder).toBe('')
  expect(submit().textContent).toBe('Sign in')
  type(password(), 'another-one')
  expect(submit().disabled).toBe(true)
  expect(submit().hasAttribute('data-off')).toBe(true)
  jest.advanceTimersByTime(1000)
  expect(banner().textContent).toContain('Try again in 0:47,')
  jest.advanceTimersByTime(46_000)
  expect(banner().textContent).toContain('Try again in 0:01,')
  expect(submit().disabled).toBe(true)
  jest.advanceTimersByTime(1000)
  expect(banner().hidden).toBe(true)
  expect(submit().disabled).toBe(false)
  expect(submit().hasAttribute('data-off')).toBe(false)
  expect(spirit().getAttribute('state')).toBe('idle')
  expect(password().placeholder).toBe('••••••••')
})

test('a wait over a minute reads in minutes and seconds', async () => {
  jest.useFakeTimers()
  replies.set('POST /api/auth/login', () => Response.json({ error: 'too many tries', retryAfter: 75 }, { status: 429 }))
  await render()
  await fill()
  submit().click()
  await flush()
  expect(banner().textContent).toContain('Try again in 1:15,')
})

test('an unreachable server keeps the input and offers Try again', async () => {
  replies.set('POST /api/auth/login', () => { throw new TypeError('Failed to fetch') })
  await render()
  await fill()
  submit().click()
  await flush()
  expect(banner().hidden).toBe(false)
  expect(banner().dataset.tone).toBe('red')
  expect(banner().querySelector('use')?.getAttribute('href')).toBe('#alert-icon')
  expect(banner().textContent).toBe('Can’t reach Shikidan at 127.0.0.1:7777. Check it’s running, then try again.')
  expect(submit().textContent).toBe('Try again')
  expect(submit().disabled).toBe(false)
  expect(email().value).toBe('mai@kumo.co')
  expect(password().value).toBe('long-password-2')
  expect(spirit().getAttribute('state')).toBe('blocked')
  replies.set('POST /api/auth/login', () => Response.json({ error: 'That email and password don’t match.' }, { status: 401 }))
  submit().click()
  await flush()
  expect(posted).toHaveLength(2)
  expect(banner().hidden).toBe(true)
  expect(submit().textContent).toBe('Sign in')
})

test('a 503 on sign-in shows the unavailable banner and Try again', async () => {
  replies.set('POST /api/auth/login', () => Response.json({ error: 'Sign-in is unavailable.' }, { status: 503 }))
  await render()
  await fill()
  submit().click()
  await flush()
  expect(banner().textContent).toBe('Sign-in isn’t available right now. Ask your admin to check Shikidan.')
  expect(banner().dataset.tone).toBe('red')
  expect(submit().textContent).toBe('Try again')
  expect(password().value).toBe('long-password-2')
})

test('the unavailable banner uses the owner-question copy', async () => {
  await render('unavailable')
  expect(banner().hidden).toBe(false)
  expect(banner().dataset.tone).toBe('red')
  expect(banner().querySelector('use')?.getAttribute('href')).toBe('#alert-icon')
  expect(banner().textContent).toBe('Sign-in isn’t available right now. Ask your admin to check Shikidan.')
  expect(submit().textContent).toBe('Try again')
  expect(submit().disabled).toBe(false)
  submit().click()
  await flush()
  expect(posted).toHaveLength(0)
  expect(replaced).toEqual(['http://127.0.0.1:7777/?chat=c1'])
})

test('the ended banner', async () => {
  await render('ended')
  expect(banner().hidden).toBe(false)
  expect(banner().dataset.tone).toBe('plain')
  expect(banner().querySelector('use')?.getAttribute('href')).toBe('#history-icon')
  expect(banner().textContent).toBe('You were signed out after 7 days. Sign in again to pick up where you left off.')
  expect(submit().textContent).toBe('Sign in')
  expect(spirit().getAttribute('state') ?? 'idle').toBe('idle')
})

test('success says welcome back, then opens the app', async () => {
  jest.useFakeTimers()
  replies.set('POST /api/auth/login', () => Response.json({ user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co', role: 'biz' } }))
  await render()
  await fill()
  submit().click()
  await flush()
  expect(submit().textContent).toBe('Welcome back, Mai')
  expect(spirit().getAttribute('state')).toBe('happy')
  expect(email().readOnly).toBe(true)
  submit().click()
  await flush()
  expect(posted).toHaveLength(1)
  jest.advanceTimersByTime(399)
  expect(replaced).toEqual([])
  jest.advanceTimersByTime(1)
  expect(replaced).toEqual(['/'])
})

test('a signed-in person who arrives from a link is forwarded', async () => {
  replies.set('GET /api/auth/me', () => Response.json({ teamMode: true, via: 'session', role: 'biz', user: { id: 'u-2', name: 'Mai Tanaka', email: 'mai@kumo.co' }, userId: 'u-2', terminal: false }))
  await render()
  expect(replaced).toEqual(['http://127.0.0.1:7777/?chat=c1'])
})

test('a 401 or a token answer from me keeps the page', async () => {
  await render()
  replies.set('GET /api/auth/me', () => Response.json({ teamMode: true, via: 'token', role: 'admin', user: null, userId: 'u-1', terminal: true }))
  await render()
  expect(replaced).toEqual([])
})

test('Caps Lock shows the warning', async () => {
  replies.set('POST /api/auth/login', () => Response.json({ error: 'That email and password don’t match.' }, { status: 401 }))
  await render()
  const key = (capsLock: boolean): void => { password().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true, modifierCapsLock: capsLock })) }
  key(true)
  expect(line().hidden).toBe(false)
  expect(line().textContent).toBe('Caps Lock is on.')
  expect(line().dataset.kind).toBe('caps')
  key(false)
  expect(line().hidden).toBe(true)
  await fill()
  submit().click()
  await flush()
  key(true)
  expect(line().textContent).toBe('Caps Lock is on.')
  key(false)
  expect(line().textContent).toBe('That email and password don’t match.')
  expect(line().dataset.kind).toBe('error')
})

test('with email set up, Forgot your password? emails a link to the typed address', async () => {
  await render('none', true)
  expect($('.si-forgot').textContent).toBe('Forgot your password? We’ll email you a link.')
  replies.set('POST /api/auth/forgot', () => Response.json({ ok: true }))
  type(email(), ' mai@kumo.co ')
  $<HTMLButtonElement>('.si-forgot-send').click()
  await flush()
  expect(posted).toEqual([{ url: '/api/auth/forgot', body: { email: 'mai@kumo.co' } }])
  expect(banner().hidden).toBe(false)
  expect(banner().dataset.tone).toBe('plain')
  expect(banner().textContent).toBe('If mai@kumo.co has an account here, a link to choose a new password is on its way. It works for 30 minutes.')
})

test('Forgot your password? asks for the email first and sends nothing', async () => {
  await render('none', true)
  $<HTMLButtonElement>('.si-forgot-send').click()
  await flush()
  expect(posted).toEqual([])
  expect(banner().dataset.tone).toBe('red')
  expect(banner().textContent).toBe('Type your email above first.')
  expect(doc.activeElement).toBe(email())
})

test('Forgot your password? shows the server’s reason when it cannot send', async () => {
  await render('none', true)
  replies.set('POST /api/auth/forgot', () => Response.json({ error: 'Email isn’t set up here. Ask your admin to reset your password.' }, { status: 409 }))
  type(email(), 'mai@kumo.co')
  $<HTMLButtonElement>('.si-forgot-send').click()
  await flush()
  expect(banner().dataset.tone).toBe('red')
  expect(banner().textContent).toBe('Email isn’t set up here. Ask your admin to reset your password.')
  replies.set('POST /api/auth/forgot', () => Response.json({ error: 'too many tries', retryAfter: 60 }, { status: 429 }))
  $<HTMLButtonElement>('.si-forgot-send').click()
  await flush()
  expect(banner().textContent).toBe('Too many requests right now. Try again in a minute.')
})

test('googleStartHref sends the page that was asked for, and never another site', () => {
  expect(googleStartHref({ pathname: '/', search: '?chat=c1&pane=1' })).toBe('/oauth2/start?rd=%2F%3Fchat%3Dc1%26pane%3D1')
  for (const where of [{ pathname: '/sign-in', search: '' }, { pathname: '/sign-in', search: '?rd=https://evil.example' }, { pathname: '//evil.example/x', search: '' }, { pathname: '/\\evil', search: '' }]) {
    expect(googleStartHref(where)).toBe('/oauth2/start?rd=%2F')
  }
})

test('the Google version points its button back at the page that was asked for and asks the server nothing', async () => {
  await renderGoogle()
  expect($('.si-google').getAttribute('href')).toBe('/oauth2/start?rd=%2F%3Fchat%3Dc1')
  expect(doc.querySelector('input')).toBeNull()
  expect(requested.filter(url => url.startsWith('/api/'))).toEqual([])
})

test('the Google version shows the removed and unavailable messages', async () => {
  await renderGoogle('removed')
  expect(banner().hidden).toBe(false)
  expect(banner().textContent).toContain('You were removed from Shikidan.')
  await renderGoogle('unavailable')
  expect(banner().textContent).toContain('Sign-in isn’t available right now.')
})
