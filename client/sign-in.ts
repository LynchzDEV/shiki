import { firstName } from './names'
import './spirit'

const UNAVAILABLE = 'Sign-in isn’t available right now. Ask your admin to check Shikidan.'
const ENDED = 'You were signed out after 7 days. Sign in again to pick up where you left off.'
const REMOVED = 'You were removed from Shikidan. Ask an admin to add you back.'
const CAPS_LOCK = 'Caps Lock is on.'
const unreachable = (host: string): string => `Can’t reach Shikidan at ${host}. Check it’s running, then try again.`
const tooManyTries = (email: string, seconds: number): string => `Too many tries for ${email}. Try again in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}, or ask your admin to reset your password.`
const TYPE_EMAIL_FIRST = 'Type your email above first.'
const TOO_MANY_LINKS = 'Too many requests right now. Try again in a minute.'
const linkSent = (email: string): string => `If ${email} has an account here, a link to choose a new password is on its way. It works for 30 minutes.`
const WELCOME_MS = 400
const SECOND = 1000
const DEFAULT_WAIT_SECONDS = 60

type Banner = { tone: 'red' | 'plain'; icon: 'alert-icon' | 'history-icon'; text: string }
type SpiritState = 'idle' | 'thinking' | 'blocked' | 'sleep' | 'happy'

const red = (text: string): Banner => ({ tone: 'red', icon: 'alert-icon', text })

function paintBanner(box: HTMLElement, banner: Banner | null): void {
  box.hidden = banner === null
  if (banner === null) return
  box.dataset.tone = banner.tone
  box.querySelector('use')!.setAttribute('href', `#${banner.icon}`)
  box.querySelector('span')!.textContent = banner.text
}

const bannerFor = (name: string | undefined): Banner | null =>
  name === 'ended' ? { tone: 'plain', icon: 'history-icon', text: ENDED }
    : name === 'unavailable' ? red(UNAVAILABLE)
      : name === 'removed' ? red(REMOVED)
        : null

const blocks = (name: string | undefined): boolean => name === 'unavailable' || name === 'removed'

const OFF_SITE_PATH = /^\/[/\\]/

export function googleStartHref(where: { pathname: string; search: string }): string {
  const asked = where.pathname === '/sign-in' || OFF_SITE_PATH.test(where.pathname) ? '/' : `${where.pathname}${where.search}`
  return `/oauth2/start?rd=${encodeURIComponent(asked)}`
}

function startGoogleSignIn(main: HTMLElement): void {
  main.querySelector('.si-google')!.setAttribute('href', googleStartHref(location))
  paintBanner(main.querySelector<HTMLElement>('.si-banner')!, bannerFor(main.dataset.banner))
  if (blocks(main.dataset.banner)) main.querySelector('shiki-spirit')!.setAttribute('state', 'blocked')
}

export function startSignIn(main: HTMLElement): void {
  if (main.dataset.gate === 'google') return startGoogleSignIn(main)
  const form = main.querySelector<HTMLFormElement>('.si-card')!
  const email = form.querySelector<HTMLInputElement>('input[name="email"]')!
  const password = form.querySelector<HTMLInputElement>('input[name="password"]')!
  const eye = form.querySelector<HTMLButtonElement>('.si-eye')!
  const submit = form.querySelector<HTMLButtonElement>('.si-submit')!
  const bannerBox = form.querySelector<HTMLElement>('.si-banner')!
  const line = form.querySelector<HTMLElement>('.si-error')!
  const spirit = form.querySelector<HTMLElement>('shiki-spirit')!
  const dots = password.placeholder

  let busy = false
  let done = false
  let retry = false
  let lockedUntil = 0
  let error = ''
  let capsLock = false

  const ready = (): boolean => email.value.trim() !== '' && password.value !== ''
  const locked = (): boolean => lockedUntil > Date.now()
  const sync = (): void => {
    submit.toggleAttribute('data-off', busy || locked())
    submit.disabled = busy || locked() || (!retry && !ready())
    password.placeholder = error !== '' || locked() ? '' : dots
  }
  const setSpirit = (state: SpiritState): void => spirit.setAttribute('state', state)
  const label = (text: string): void => { submit.textContent = text }

  const showBanner = (banner: Banner | null): void => paintBanner(bannerBox, banner)

  function paintLine(): void {
    const text = capsLock ? CAPS_LOCK : error
    line.hidden = text === ''
    line.textContent = text
    line.dataset.kind = capsLock ? 'caps' : 'error'
    if (error === '') password.removeAttribute('aria-invalid')
    else password.setAttribute('aria-invalid', 'true')
  }

  function setRetry(on: boolean): void {
    retry = on
    label(on ? 'Try again' : 'Sign in')
  }

  function lockFor(seconds: number, who: string): void {
    lockedUntil = Date.now() + seconds * SECOND
    setSpirit('sleep')
    const tick = (): void => {
      const left = Math.ceil((lockedUntil - Date.now()) / SECOND)
      if (left <= 0) { lockedUntil = 0; showBanner(null); setSpirit('idle'); sync(); return }
      showBanner(red(tooManyTries(who, left)))
      setTimeout(tick, (lockedUntil - Date.now()) % SECOND || SECOND)
    }
    tick()
    sync()
  }

  function setBusy(on: boolean): void {
    busy = on
    email.readOnly = on
    password.readOnly = on
    form.toggleAttribute('data-busy', on)
    sync()
  }

  async function signIn(): Promise<void> {
    const who = email.value.trim()
    showBanner(null)
    error = ''
    paintLine()
    setRetry(false)
    label('Signing in…')
    setSpirit('thinking')
    setBusy(true)
    let response: Response
    try {
      response = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: who, password: password.value }) })
    } catch {
      setBusy(false)
      setRetry(true)
      setSpirit('blocked')
      showBanner(red(unreachable(location.host)))
      return
    }
    const payload = await response.json().catch(() => ({})) as { user?: { name?: unknown }; error?: unknown; retryAfter?: unknown }
    if (response.ok && typeof payload.user?.name === 'string') {
      done = true
      setBusy(false)
      email.readOnly = true
      password.readOnly = true
      label(`Welcome back, ${firstName(payload.user.name)}`)
      setSpirit('happy')
      setTimeout(() => location.replace('/'), WELCOME_MS)
      return
    }
    setBusy(false)
    label('Sign in')
    if (response.status === 429) {
      password.value = ''
      lockFor(typeof payload.retryAfter === 'number' && payload.retryAfter > 0 ? Math.ceil(payload.retryAfter) : DEFAULT_WAIT_SECONDS, who)
      return
    }
    if (response.status === 503) {
      setRetry(true)
      setSpirit('blocked')
      showBanner(red(UNAVAILABLE))
      return
    }
    setSpirit('blocked')
    error = typeof payload.error === 'string' ? payload.error : response.statusText
    if (response.status === 401) { password.value = ''; password.focus() }
    paintLine()
    sync()
  }

  async function askForLink(button: HTMLButtonElement): Promise<void> {
    const who = email.value.trim()
    if (who === '') { showBanner(red(TYPE_EMAIL_FIRST)); email.focus(); return }
    button.disabled = true
    try {
      const response = await fetch('/api/auth/forgot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: who }) })
      const payload = await response.json().catch(() => ({})) as { error?: unknown }
      if (response.ok) showBanner({ tone: 'plain', icon: 'history-icon', text: linkSent(who) })
      else showBanner(red(response.status === 429 ? TOO_MANY_LINKS : typeof payload.error === 'string' ? payload.error : response.statusText))
    } catch {
      showBanner(red(unreachable(location.host)))
    } finally {
      button.disabled = false
    }
  }

  const forgot = main.querySelector<HTMLButtonElement>('.si-forgot-send')
  forgot?.addEventListener('click', () => void askForLink(forgot))

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (busy || done || locked()) return
    if (retry && !ready()) { location.replace(location.href); return }
    if (ready()) void signIn()
  })
  form.addEventListener('input', sync)
  for (const type of ['keydown', 'keyup'] as const) password.addEventListener(type, (event) => {
    const on = event.getModifierState?.('CapsLock') === true
    if (on === capsLock) return
    capsLock = on
    paintLine()
  })
  eye.addEventListener('click', () => {
    const show = password.type === 'password'
    password.type = show ? 'text' : 'password'
    const text = show ? 'Hide password' : 'Show password'
    eye.title = text
    eye.setAttribute('aria-label', text)
    eye.setAttribute('aria-pressed', String(show))
  })

  const banner = main.dataset.banner
  showBanner(bannerFor(banner))
  if (banner === 'unavailable') setRetry(true)
  if (blocks(banner)) setSpirit('blocked')
  sync()
  email.focus()
  void fetch('/api/auth/me').then(async (response) => {
    if (!response.ok) return
    const me = await response.json() as { user?: unknown }
    if (me.user !== null && typeof me.user === 'object') location.replace(location.href)
  }).catch(() => {})
}

const main = typeof document === 'undefined' ? null : document.getElementById('sign-in')
if (main !== null) startSignIn(main)
