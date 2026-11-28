const MIN = 10
const MAX = 200
const AT_LEAST = 'At least 10 characters.'
const MISMATCH = 'The passwords don’t match.'
const UNAVAILABLE = 'Sign-in isn’t available right now. Ask your admin to check Shikidan.'
const WRONG_CURRENT = 'That isn’t your current password.'
const unreachable = (host: string): string => `Can’t reach Shikidan at ${host}. Check it’s running, then try again.`
const waitFor = (seconds: number): string => `Too many tries. Try again in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.`

type Field = { input: HTMLInputElement; help: HTMLElement }

const el = <K extends keyof HTMLElementTagNameMap>(name: K, className: string, text?: string): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { className, ...(text === undefined ? {} : { textContent: text }) })

function field(form: HTMLElement, name: string, label: string, autocomplete: string, help = ''): Field {
  const wrap = el('div', 'pw-field')
  const id = `pw-${name}`
  const caption = el('label', 'pw-label', label)
  caption.htmlFor = id
  const input = Object.assign(el('input', ''), { id, name, type: 'password', autocomplete, maxLength: MAX, required: true })
  const note = el('span', 'pw-help', help)
  note.id = `${id}-help`
  note.hidden = help === ''
  input.setAttribute('aria-describedby', note.id)
  wrap.append(caption, input, note)
  form.append(wrap)
  return { input, help: note }
}

function build(): HTMLDialogElement {
  const dialog = el('dialog', 'cfg-confirm pw-dialog')
  dialog.id = 'change-password'
  dialog.setAttribute('aria-labelledby', 'pw-head')
  const form = el('form', 'pw-form')
  form.noValidate = true
  const head = el('strong', 'cfg-confirm-head', 'Change password')
  head.id = 'pw-head'
  form.append(head, el('p', 'cfg-confirm-body', 'You stay signed in here. Your other devices are signed out.'))
  const current = field(form, 'current', 'Current password', 'current-password')
  const next = field(form, 'next', 'New password', 'new-password', AT_LEAST)
  const confirm = field(form, 'confirm', 'Confirm new password', 'new-password')
  const error = el('p', 'pw-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const actions = el('div', 'cfg-confirm-actions')
  const cancel = Object.assign(el('button', '', 'Cancel'), { type: 'button' as const })
  const save = Object.assign(el('button', 'cfg-confirm-primary', 'Change password'), { type: 'submit' as const, disabled: true })
  actions.append(cancel, save)
  form.append(error, actions)
  dialog.append(form)
  document.body.append(dialog)

  let busy = false
  const mismatch = (): boolean => confirm.input.value !== '' && confirm.input.value.length >= next.input.value.length && confirm.input.value !== next.input.value
  const ready = (): boolean => current.input.value !== '' && next.input.value.length >= MIN && next.input.value.length <= MAX && confirm.input.value === next.input.value

  function mark(target: Field, text: string, invalid: boolean, fallback = ''): void {
    target.help.textContent = text || fallback
    target.help.hidden = (text || fallback) === ''
    target.help.dataset.kind = invalid ? 'error' : ''
    if (invalid) target.input.setAttribute('aria-invalid', 'true')
    else target.input.removeAttribute('aria-invalid')
  }

  function sync(): void {
    mark(confirm, mismatch() ? MISMATCH : '', mismatch())
    save.disabled = busy || !ready()
  }

  function fail(text: string, target: Field | null = null): void {
    if (target === null) { error.textContent = text; error.hidden = false; return }
    mark(target, text, true, target === next ? AT_LEAST : '')
    target.input.focus()
  }

  function reset(): void {
    form.reset()
    busy = false
    error.hidden = true
    mark(current, '', false)
    mark(next, '', false, AT_LEAST)
    save.textContent = 'Change password'
    sync()
  }

  async function submit(): Promise<void> {
    busy = true
    error.hidden = true
    mark(current, '', false)
    mark(next, '', false, AT_LEAST)
    save.textContent = 'Changing…'
    sync()
    let response: Response
    try {
      response = await fetch('/api/auth/password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ current: current.input.value, next: next.input.value }) })
    } catch {
      busy = false
      save.textContent = 'Change password'
      sync()
      fail(unreachable(location.host))
      return
    }
    const payload = await response.json().catch(() => ({})) as { error?: unknown; retryAfter?: unknown }
    busy = false
    save.textContent = 'Change password'
    if (response.ok) {
      dialog.close()
      dispatchEvent(new CustomEvent('quiet:toast', { detail: 'Password changed.' }))
      return
    }
    const message = typeof payload.error === 'string' ? payload.error : response.statusText
    if (response.status === 401) { current.input.value = ''; fail(WRONG_CURRENT, current) }
    else if (response.status === 429) fail(waitFor(typeof payload.retryAfter === 'number' ? Math.ceil(payload.retryAfter) : 60))
    else if (response.status === 503) fail(UNAVAILABLE)
    else if (response.status === 400 && message === AT_LEAST) fail(message, next)
    else fail(message)
    sync()
  }

  form.addEventListener('input', sync)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (!busy && ready()) void submit()
  })
  cancel.onclick = () => dialog.close()
  dialog.addEventListener('close', reset)
  return dialog
}

export function openChangePassword(): void {
  const dialog = (document.getElementById('change-password') as HTMLDialogElement | null) ?? build()
  dialog.showModal()
  dialog.querySelector<HTMLInputElement>('#pw-current')?.focus()
}
