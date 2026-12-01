const NO_LINK = 'Open the link from your email again. If it has expired, ask for a new one on the sign-in page.'
const SHORT = 'At least 10 characters.'
const MIN_PASSWORD = 10
const SIGN_IN_AFTER_MS = 1500

export function startResetPassword(main: HTMLElement, token: string): void {
  const form = main.querySelector<HTMLFormElement>('.si-card')!
  const password = form.querySelector<HTMLInputElement>('input[name="password"]')!
  const submit = form.querySelector<HTMLButtonElement>('.si-submit')!
  const bannerBox = form.querySelector<HTMLElement>('.si-banner')!
  const line = form.querySelector<HTMLElement>('.si-error')!
  let busy = false

  const sync = (): void => { submit.disabled = busy || token === '' || password.value.length < MIN_PASSWORD }

  function showBanner(tone: 'red' | 'plain', message: string): void {
    bannerBox.hidden = false
    bannerBox.dataset.tone = tone
    bannerBox.querySelector('span')!.textContent = message
  }

  function showLine(message: string): void {
    line.hidden = message === ''
    line.textContent = message
    if (message === '') password.removeAttribute('aria-invalid')
    else password.setAttribute('aria-invalid', 'true')
  }

  async function save(): Promise<void> {
    busy = true
    showLine('')
    submit.textContent = 'Saving…'
    sync()
    let response: Response
    try {
      response = await fetch('/api/auth/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: password.value }) })
    } catch {
      busy = false
      submit.textContent = 'Save password'
      showBanner('red', `Can’t reach Shikidan at ${location.host}. Try again.`)
      sync()
      return
    }
    const payload = await response.json().catch(() => ({})) as { error?: unknown; field?: unknown }
    if (response.ok) {
      password.readOnly = true
      submit.textContent = 'Password saved'
      showBanner('plain', 'Password saved. Taking you to sign in…')
      setTimeout(() => location.replace('/'), SIGN_IN_AFTER_MS)
      return
    }
    busy = false
    submit.textContent = 'Save password'
    const message = typeof payload.error === 'string' ? payload.error : response.statusText
    if (payload.field === 'password') showLine(message)
    else showBanner('red', message)
    sync()
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (busy) return
    if (password.value.length < MIN_PASSWORD) { showLine(SHORT); return }
    void save()
  })
  form.addEventListener('input', sync)
  if (token === '') showBanner('red', NO_LINK)
  else password.focus()
  sync()
}

const main = typeof document === 'undefined' ? null : document.getElementById('reset-password')
if (main !== null) {
  const token = new URLSearchParams(location.search).get('token') ?? ''
  history.replaceState(null, '', location.pathname)
  startResetPassword(main, token)
}
