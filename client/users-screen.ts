import { icon, tag } from './bot-picker'
import { firstName, initials } from './names'
import { ROLES, forgetPeople, me, type Me } from './people'
import { ROLE_LABELS, readViewer, type Role } from './viewer'
import { getJson, postJson, putJson, readArray, readRecord, type ApiResult, type JsonRecord } from './shared'
import { createUndoToast, type UndoToast } from './undo-toast'
import { confirmButton } from './confirm-button'

type User = { id: string; name: string; email: string; role: Role; tempPassword: boolean; running: number; lastActive: number | null; pending: string | null }
type Status = { on: boolean; pluginState: string; admins: number | null; firstAdmin: string | null }
type List = { kind: 'loading' } | { kind: 'ready'; users: User[] } | { kind: 'failed'; reason: string | null } | { kind: 'admins-only' }
type Locks = { role: string | null; remove: string | null; reset: string | null }
type Menu = { user: User; element: HTMLElement; opener: HTMLElement }
type DialogParts = { head: string; body?: string; content?: HTMLElement[]; actions: HTMLButtonElement[] }

const ROLE_ALLOWS: Record<Role, string> = {
  admin: 'Everything, including Users, terminals and Full access bots.',
  biz: 'Chats and bots shared with Biz.',
  po: 'Chats and bots shared with PO.',
  dev: 'Chats and bots shared with Dev.',
}
const TEAM_COPY = {
  on: { title: 'Team mode is on', line: 'Everyone signs in. Each person sees only their own chats, admins included. Biz, PO and Dev see the bots shared with their role. Sessions last 7 days.', short: 'Everyone signs in' },
  off: { title: 'Team mode is off', line: 'Anyone who can reach this address gets full access. Turn it on to make people sign in.', short: 'No sign-in' },
}
const EMAIL_PATTERN = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/
const PLUGIN_FIRST = 'Install and turn on the sign-in plugin first.'
const PLUGIN_MISSING: ReadonlySet<string> = new Set(['not-installed', 'off'])
const OWNER_STAYS = 'The owner stays admin.'
const NOT_YOURSELF = 'You can’t remove yourself'
const RESET_YOURSELF = 'Change your own password from your account menu.'
const MAKE_ADMIN = 'Make someone else admin first'
const TEAM_FAILED = 'Couldn’t change team mode. Nothing changed.'
const ADMINS_ONLY = 'Only admins can see people.'
const MENU_WIDTH = 300
const MENU_SHIFT = 80
const MENU_TOP = 46
const EDGE = 8
const COPIED_MS = 1200

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const section = (): HTMLElement => $('users')
const dialog = (): HTMLDialogElement => $<HTMLDialogElement>('users-dialog')
const toast = (detail: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail })) }
const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`
const isRole = (value: unknown): value is Role => ROLES.includes(value as Role)
const path = (user: User, suffix = ''): string => `/api/users/${encodeURIComponent(user.id)}${suffix}`

let list: List = { kind: 'loading' }
let status: Status = { on: false, pluginState: 'ok', admins: null, firstAdmin: null }
let viewer: Me = { teamMode: false, role: 'admin', userId: null }
let loading = 0
let menu: Menu | null = null
let undo: UndoToast | null = null

export function lastSeen(at: number | null, now: number): string {
  if (at === null) return 'Never signed in'
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'Now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${plural(hours, 'hour')} ago`
  return `${plural(Math.floor(hours / 24), 'day')} ago`
}

const REMOVAL_PENDING = 'Removal not confirmed. Remove again.'
const removeLabel = (user: User): string => user.pending === REMOVAL_PENDING ? 'Remove again' : 'Remove'

function pendingOf(entry: JsonRecord): string | null {
  if (entry.removalUnconfirmed === true) return REMOVAL_PENDING
  return entry.resetUnconfirmed === true ? 'Reset not confirmed. Reset again.' : null
}

function readUsers(data: JsonRecord): User[] {
  return readArray(data.users).flatMap(entry => typeof entry.id === 'string' && typeof entry.name === 'string' && isRole(entry.role)
    ? [{ id: entry.id, name: entry.name, email: String(entry.email ?? ''), role: entry.role, tempPassword: entry.tempPassword === true, running: typeof entry.running === 'number' ? entry.running : 0, lastActive: typeof entry.lastActive === 'number' ? entry.lastActive : null, pending: pendingOf(entry) }]
    : [])
}

function readStatus(data: JsonRecord): Status {
  return { on: data.on === true, pluginState: typeof data.pluginState === 'string' ? data.pluginState : 'ok', admins: typeof data.admins === 'number' ? data.admins : null, firstAdmin: typeof data.firstAdmin === 'string' ? data.firstAdmin : null }
}

function refusal(result: ApiResult, fallback: string): string {
  const error = result.data.error
  return result.status >= 400 && result.status !== 500 && typeof error === 'string' && error !== '' ? error : fallback
}

const users = (): User[] => list.kind === 'ready' ? list.users : []
const adminCount = (): number => users().filter(user => user.role === 'admin').length

function locksOf(user: User): Locks {
  const lastAdmin = user.role === 'admin' && adminCount() === 1
  const owner = user.id === status.firstAdmin
  const leaving = user.pending === REMOVAL_PENDING
  return {
    role: leaving ? REMOVAL_PENDING : lastAdmin ? MAKE_ADMIN : owner ? OWNER_STAYS : null,
    remove: user.id === viewer.userId ? NOT_YOURSELF : owner ? OWNER_STAYS : lastAdmin ? MAKE_ADMIN : null,
    reset: leaving ? REMOVAL_PENDING : user.id === viewer.userId ? RESET_YOURSELF : null,
  }
}

function noteOf(user: User): string {
  const self = user.id === viewer.userId
  return [self ? 'You' : null, self && user.role === 'admin' && adminCount() === 1 ? 'the only admin' : null, user.tempPassword ? 'Temporary password' : null].filter(Boolean).join(' · ')
}

function actionButton(className: string, iconId: string, label: string, why: string | null, run: () => void): HTMLButtonElement {
  const element = tag('button', className)
  element.type = 'button'
  element.innerHTML = icon(iconId)
  element.title = why ?? label
  element.setAttribute('aria-label', why === null ? label : `${label}: ${why}`)
  element.disabled = why !== null
  element.onclick = run
  return element
}

function rowElement(user: User, now: number): HTMLElement {
  const locks = locksOf(user)
  const row = tag('div', 'users-row')
  row.dataset.user = user.id
  const ini = tag('span', 'users-ini', initials(user.name))
  ini.dataset.role = user.role
  const who = tag('span', 'users-who')
  who.append(tag('span', 'users-name', user.name))
  if (user.pending !== null) who.append(tag('span', 'users-note users-pending', user.pending))
  const note = noteOf(user)
  if (note !== '') who.append(tag('span', 'users-note', note))
  who.append(tag('span', 'users-sub', `${ROLE_LABELS[user.role]} · ${user.email} · ${lastSeen(user.lastActive, now)}`))
  const person = tag('span', 'users-person')
  person.append(ini, who)
  const chip = tag('button', 'users-role')
  chip.type = 'button'
  chip.dataset.role = user.role
  chip.title = locks.role ?? 'Change role'
  chip.disabled = locks.role !== null
  chip.setAttribute('aria-haspopup', 'menu')
  chip.setAttribute('aria-expanded', 'false')
  chip.setAttribute('aria-label', `Role: ${ROLE_LABELS[user.role]}. ${locks.role ?? 'Change role'}`)
  chip.append(ROLE_LABELS[user.role])
  chip.insertAdjacentHTML('beforeend', icon('chevron-icon'))
  chip.onclick = () => { if (menu?.opener === chip) closeMenu(true); else openRoleMenu(user, chip) }
  const actions = tag('span', 'users-actions')
  const more = actionButton('users-more', 'more-icon', `More for ${user.name}`, null, () => openRowMenu(user, more))
  more.title = 'More'
  more.setAttribute('aria-haspopup', 'menu')
  more.setAttribute('aria-expanded', 'false')
  actions.append(
    actionButton('users-act users-reset', 'key-icon', 'Reset password', locks.reset, () => void resetPassword(user)),
    actionButton('users-act users-remove', 'trash-icon', removeLabel(user), locks.remove, () => void confirmRemove(user)),
    more,
  )
  row.append(person, tag('span', 'users-email', user.email), chip, runningCell(user), tag('span', 'users-seen', lastSeen(user.lastActive, now)), actions)
  return row
}

function paintTeam(): void {
  const copy = status.on ? TEAM_COPY.on : TEAM_COPY.off
  $('users-team-title').textContent = copy.title
  section().querySelector('.users-team-line')!.textContent = copy.line
  section().querySelector('.users-team-short')!.textContent = copy.short
  const toggle = $<HTMLButtonElement>('users-team-switch')
  const blocked = !status.on && status.pluginState !== 'ok'
  toggle.setAttribute('aria-checked', String(status.on))
  toggle.disabled = blocked
  toggle.title = blocked ? PLUGIN_FIRST : status.on ? 'Turn off team mode' : 'Turn on team mode'
  $<HTMLButtonElement>('users-add').disabled = status.pluginState !== 'ok'
}

function render(): void {
  closeMenu(false)
  paintTeam()
  const host = section().querySelector<HTMLElement>('.users-list')!
  const count = section().querySelector<HTMLElement>('.users-count')!
  const adminsOnly = list.kind === 'admins-only'
  for (const part of [section().querySelector<HTMLElement>('.users-team')!, $('users-add'), section().querySelector<HTMLElement>('.users-search')!]) part.hidden = adminsOnly
  if (adminsOnly) {
    count.textContent = ''
    const card = tag('div', 'users-card')
    card.append(tag('p', 'users-empty', ADMINS_ONLY))
    host.replaceChildren(card)
    return
  }
  if (list.kind === 'failed') {
    count.textContent = ''
    const line = tag('p', 'users-error', list.reason ?? 'Couldn’t load users · ')
    if (list.reason === null) {
      const retry = tag('button', 'text-button', 'Try again')
      retry.type = 'button'
      retry.onclick = () => void load()
      line.append(retry)
    }
    host.replaceChildren(line)
    return
  }
  const all = users()
  count.textContent = list.kind === 'ready' && all.length > 0 ? `${plural(all.length, 'person', 'people')} · ${plural(adminCount(), 'admin')}` : ''
  const query = $<HTMLInputElement>('users-search').value.trim().toLowerCase()
  const shown = [...all].sort((a, b) => (b.lastActive ?? -1) - (a.lastActive ?? -1)).filter(user => `${user.name}\n${user.email}`.toLowerCase().includes(query))
  const card = tag('div', 'users-card')
  const cols = tag('div', 'users-row users-cols')
  cols.setAttribute('aria-hidden', 'true')
  for (const label of ['Person', 'Email', 'Role', 'Running', 'Last active', '']) cols.append(tag('span', '', label))
  const now = Date.now()
  card.append(cols, ...shown.map(user => rowElement(user, now)))
  const empty = query !== '' && shown.length === 0 ? `No one matches ‘${query}’.`
    : list.kind !== 'ready' || query !== '' || all.length > 1 ? null
    : all.length === 0 ? 'No one here yet. Turn on team mode to become the first admin.' : 'Just you so far. Add the first person.'
  if (empty !== null) card.append(tag('p', 'users-empty', empty))
  host.replaceChildren(card)
}

async function load(): Promise<void> {
  const mine = ++loading
  const who = await me()
  if (mine !== loading) return
  viewer = who
  if (who.teamMode && who.role !== 'admin') { list = { kind: 'admins-only' }; render(); return }
  const state = await getJson('/api/auth/status')
  if (mine !== loading) return
  status = readStatus(state.ok ? state.data : {})
  if (PLUGIN_MISSING.has(status.pluginState)) { list = { kind: 'failed', reason: PLUGIN_FIRST }; render(); return }
  const listed = await getJson('/api/users')
  if (mine !== loading) return
  list = listed.ok ? { kind: 'ready', users: readUsers(listed.data) } : { kind: 'failed', reason: listed.status === 409 ? refusal(listed, PLUGIN_FIRST) : null }
  render()
}

function closeMenu(refocus: boolean): void {
  if (menu === null) return
  const { element, opener } = menu
  menu = null
  element.remove()
  opener.setAttribute('aria-expanded', 'false')
  opener.closest('.users-row')?.classList.remove('menu-open')
  if (refocus && opener.isConnected) opener.focus()
}

function menuKeys(element: HTMLElement, selector: string): void {
  element.addEventListener('keydown', (event) => {
    const items = [...element.querySelectorAll<HTMLElement>(selector)].filter(item => !(item as HTMLButtonElement).disabled)
    const at = items.indexOf(document.activeElement as HTMLElement)
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step !== 0) items[(at + step + items.length) % items.length]?.focus()
    else if (event.key === 'Escape') closeMenu(true)
    else if (event.key === 'Tab') { closeMenu(false); return }
    else return
    event.preventDefault()
    event.stopPropagation()
  })
}

function impactNote(note: HTMLElement, user: User, to: Role, data: JsonRecord): void {
  const stops = readArray(data.stops).map(stop => ({ name: String(stop.name ?? ''), preset: typeof stop.preset === 'string' ? stop.preset : null }))
  note.replaceChildren(`Moving ${firstName(user.name)} to ${ROLE_LABELS[to]}: `)
  if (stops.length === 0) note.append('no bots stop working.')
  else {
    stops.forEach((stop, index) => {
      if (index > 0) note.append(index === stops.length - 1 ? ' and ' : ', ')
      note.append(tag('b', '', stop.name))
    })
    const presets = new Set(stops.map(stop => stop.preset))
    const preset = presets.size === 1 ? [...presets][0] : null
    const presetName = preset === null || /\bpreset$/i.test(preset) ? preset : `${preset} preset`
    note.append(presetName ? ` ${stops.length === 1 ? 'uses' : 'use'} the ${presetName} and will stop working.` : ' will stop working.')
  }
  note.hidden = false
}

function openRoleMenu(user: User, opener: HTMLElement): void {
  closeMenu(false)
  const row = opener.closest<HTMLElement>('.users-row')!
  const element = tag('div', 'popover users-menu')
  element.setAttribute('role', 'menu')
  element.setAttribute('aria-label', `Role for ${user.name}`)
  const note = tag('div', 'users-impact')
  note.hidden = true
  const impacts = new Map<Role, Promise<ApiResult>>()
  let previewed: Role | null = null
  const preview = (to: Role): void => {
    previewed = to
    if (to === user.role) { note.hidden = true; return }
    if (!impacts.has(to)) impacts.set(to, getJson(`${path(user, '/impact')}?role=${to}`))
    void impacts.get(to)!.then(result => {
      if (menu?.element !== element || previewed !== to) return
      if (result.ok) impactNote(note, user, to, result.data)
      else note.hidden = true
    })
  }
  for (const role of ROLES) {
    const item = tag('button', 'users-menu-item')
    item.type = 'button'
    item.setAttribute('role', 'menuitemradio')
    item.setAttribute('aria-checked', String(role === user.role))
    item.append(tag('span', 'users-menu-label', ROLE_LABELS[role]))
    const check = tag('span', 'users-menu-check')
    if (role === user.role) check.innerHTML = icon('check-icon')
    item.append(check, tag('span', 'users-menu-desc', ROLE_ALLOWS[role]))
    item.addEventListener('focus', () => preview(role))
    item.addEventListener('pointerenter', () => preview(role))
    item.onclick = () => void pickRole(user, role)
    element.append(item)
  }
  element.append(note)
  menuKeys(element, '.users-menu-item')
  row.append(element)
  row.classList.add('menu-open')
  const chip = row.querySelector<HTMLElement>('.users-role')!
  if (chip.offsetParent !== null) {
    element.style.left = `${Math.max(EDGE, Math.min(chip.offsetLeft + MENU_SHIFT, row.clientWidth - MENU_WIDTH - EDGE))}px`
    element.style.top = `${MENU_TOP}px`
  }
  opener.setAttribute('aria-expanded', 'true')
  menu = { user, element, opener }
  element.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
}

function openRowMenu(user: User, opener: HTMLButtonElement): void {
  const open = menu?.opener === opener
  closeMenu(false)
  if (open) return
  const locks = locksOf(user)
  const element = tag('div', 'popover row-menu users-row-menu')
  element.setAttribute('role', 'menu')
  element.setAttribute('aria-label', user.name)
  const entry = (label: string, iconId: string, why: string | null, run: () => void, danger = false): HTMLButtonElement => {
    const item = tag('button', `row${danger ? ' danger' : ''}`)
    item.type = 'button'
    item.setAttribute('role', 'menuitem')
    item.innerHTML = icon(iconId)
    item.append(tag('span', '', label))
    item.disabled = why !== null
    if (why !== null) item.title = why
    item.onclick = () => { closeMenu(false); run() }
    return item
  }
  element.append(
    entry('Change role', 'users-icon', locks.role, () => openRoleMenu(user, opener)),
    entry('Reset password', 'key-icon', locks.reset, () => void resetPassword(user)),
    entry(removeLabel(user), 'trash-icon', locks.remove, () => void confirmRemove(user), true),
  )
  menuKeys(element, '[role="menuitem"]')
  const row = opener.closest<HTMLElement>('.users-row')!
  row.append(element)
  row.classList.add('menu-open')
  opener.setAttribute('aria-expanded', 'true')
  menu = { user, element, opener }
  element.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
}

async function setRole(user: User, to: Role): Promise<boolean> {
  const result = await putJson(path(user, '/role'), { role: to })
  if (!result.ok) {
    await load()
    return failed(result, `Couldn’t change ${firstName(user.name)}’s role.`)
  }
  forgetPeople()
  await load()
  return true
}

function failed(result: ApiResult, fallback: string): false {
  toast(refusal(result, fallback))
  return false
}

const chipOf = (user: User): HTMLElement | null => section().querySelector<HTMLElement>(`.users-row[data-user="${CSS.escape(user.id)}"] .users-role`)

async function pickRole(user: User, to: Role): Promise<void> {
  closeMenu(to === user.role)
  if (to === user.role) return
  if (!(await setRole(user, to))) {
    const chip = chipOf(user)
    if (chip !== null) openRoleMenu(user, chip)
    return
  }
  chipOf(user)?.focus()
  undo?.show(`${user.name} is now ${ROLE_LABELS[to]}.`, () => void setRole({ ...user, role: to }, user.role))
}

function field(label: string, input: HTMLInputElement, help = ''): HTMLLabelElement {
  const element = tag('label', 'users-field')
  const box = tag('span', 'users-input')
  box.append(input)
  element.append(tag('span', 'users-field-label', label), box, tag('span', 'users-help', help))
  return element
}

function textInput(type: string, autocomplete: AutoFill): HTMLInputElement {
  const input = tag('input', '')
  input.type = type
  input.autocomplete = autocomplete
  input.spellcheck = false
  return input
}

function secretField(label: string, value: string, help = ''): HTMLLabelElement {
  const input = textInput('text', 'off')
  input.value = value
  input.readOnly = true
  input.classList.add('users-mono')
  const element = field(label, input, help)
  const copy = tag('button', 'users-copy')
  copy.type = 'button'
  copy.innerHTML = icon('copy-icon')
  const word = tag('span', '', 'Copy')
  copy.append(word)
  copy.onclick = () => void navigator.clipboard.writeText(value).then(() => {
    word.textContent = 'Copied'
    setTimeout(() => { word.textContent = 'Copy' }, COPIED_MS)
  }, () => toast('Couldn’t copy. Select the password and copy it yourself.'))
  element.querySelector('.users-input')!.append(copy)
  return element
}

function dialogButton(label: string, kind: 'plain' | 'primary' | 'danger', run: () => void): HTMLButtonElement {
  const element = tag('button', kind === 'plain' ? '' : `cfg-confirm-${kind}`, label)
  element.type = 'button'
  element.onclick = run
  return element
}

const closeDialog = (): void => dialog().close()

function openDialog(parts: DialogParts): HTMLElement {
  const host = dialog()
  const head = tag('strong', 'cfg-confirm-head', parts.head)
  head.id = 'users-dialog-head'
  const error = tag('p', 'users-dialog-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const actions = tag('div', 'cfg-confirm-actions')
  actions.append(...parts.actions)
  host.replaceChildren(head, ...(parts.body === undefined ? [] : [tag('p', 'cfg-confirm-body', parts.body)]), ...(parts.content ?? []), error, actions)
  if (!host.open) host.showModal()
  ;(host.querySelector<HTMLElement>('input:not([readonly])') ?? parts.actions[0])?.focus()
  return error
}

function showError(error: HTMLElement, message: string): void {
  error.textContent = message
  error.hidden = false
}

function runningCell(user: User): HTMLElement {
  const cell = tag('span', 'users-chats')
  if (user.running === 0) { cell.textContent = '—'; return cell }
  const stop = tag('button', 'text-button users-stop', 'Stop')
  stop.type = 'button'
  stop.setAttribute('aria-label', `Stop ${firstName(user.name)}’s ${user.running} running`)
  cell.append(`${user.running} running · `, stop)
  confirmButton(stop, `Stop all of ${firstName(user.name)}’s running work and terminals`, () => void stopTurns(user))
  return cell
}

async function stopTurns(user: User): Promise<void> {
  const result = await postJson(path(user, '/stop-turns'), {})
  if (!result.ok) failed(result, 'Couldn’t stop them. Try again.')
  else toast(`Stopped ${Number(result.data.stopped ?? 0)}.`)
  await load()
}

async function resetPassword(user: User): Promise<void> {
  const result = await postJson(path(user, '/reset'), {})
  if (!result.ok || typeof result.data.password !== 'string') {
    failed(result, 'Couldn’t reset. Try again.')
    await load()
    return
  }
  const first = firstName(user.name)
  openDialog({
    head: `New password for ${first}`,
    body: `${first} is signed out on every device. Share this with them; it won’t be shown again.`,
    content: [secretField('Password', result.data.password)],
    actions: [dialogButton('Done', 'primary', closeDialog)],
  })
  void load()
}

async function botsOf(user: User): Promise<number> {
  const feed = await getJson('/api/bots')
  return readArray(feed.data.bots).filter(bot => bot.kind === 'personal' && bot.owner === user.id).length
}

function removeBody(user: User, bots: number): string {
  const first = firstName(user.name)
  const goes = bots === 0 ? `${first} can’t sign in any more.` : `${first} can’t sign in any more and their ${bots === 1 ? '1 bot is' : `${bots} bots are`} removed.`
  return `${goes} Their chats stay on this computer, and nobody can open them in Shikidan.`
}

async function confirmRemove(user: User): Promise<void> {
  const bots = await botsOf(user)
  const confirm = dialogButton(`Remove ${firstName(user.name)}`, 'danger', () => void remove())
  const error = openDialog({ head: `Remove ${user.name}?`, body: removeBody(user, bots), actions: [dialogButton('Cancel', 'plain', closeDialog), confirm] })
  async function remove(): Promise<void> {
    confirm.disabled = true
    const result = await fetch(path(user), { method: 'DELETE' }).then(async response => ({ ok: response.ok, status: response.status, data: readRecord(await response.json().catch(() => ({}))) }), () => ({ ok: false, status: 0, data: {} }))
    confirm.disabled = false
    if (!result.ok) {
      showError(error, refusal(result, 'Couldn’t remove.'))
      await load()
      return
    }
    closeDialog()
    forgetPeople()
    await load()
  }
}

function announceInvite(added: Record<string, unknown>, address: string, first: string): void {
  if (added.invite === 'sent') toast(`Emailed an invite to ${address}.`)
  if (added.invite === 'failed') toast(`Couldn’t email the invite: ${String(added.inviteError)} Share the temporary password with ${first} yourself.`)
}

async function addUser(): Promise<void> {
  const [generated, mail] = await Promise.all([getJson('/api/users/password'), getJson('/api/mail')])
  const password = typeof generated.data.password === 'string' ? generated.data.password : ''
  if (password === '') { failed(generated, 'Couldn’t make a password. Try again.'); return }
  const invites = mail.ok && mail.data.configured === true
  const emailHelp = invites ? 'Used to sign in. They’ll get an email with a link to choose a password.' : 'Used to sign in. Shikidan sends no email.'
  const name = textInput('text', 'off')
  name.maxLength = 80
  const email = textInput('email', 'off')
  email.maxLength = 254
  const nameField = field('Name', name)
  const emailField = field('Email', email, emailHelp)
  const secret = secretField('Temporary password', password)
  let role: Role = 'biz'
  let blurred = false
  let saving = false
  const seg = tag('div', 'users-seg')
  seg.setAttribute('role', 'group')
  seg.setAttribute('aria-label', 'Role')
  const segButtons = ROLES.map(value => {
    const element = tag('button', '', ROLE_LABELS[value])
    element.type = 'button'
    element.onclick = () => { role = value; check() }
    return element
  })
  seg.append(...segButtons)
  const roleField = tag('div', 'users-field')
  roleField.append(tag('span', 'users-field-label', 'Role'), seg)
  const create = dialogButton('Add user', 'primary', () => void save())
  const error = openDialog({ head: 'Add a person', content: [nameField, emailField, secret, roleField], actions: [dialogButton('Cancel', 'plain', closeDialog), create] })

  function setHelp(target: HTMLElement, text: string, bad: boolean): void {
    target.querySelector('.users-help')!.textContent = text
    target.toggleAttribute('data-error', bad)
  }

  function check(): void {
    const address = email.value.trim().toLowerCase()
    const taken = users().some(user => user.email === address)
    const valid = EMAIL_PATTERN.test(address)
    if (taken) setHelp(emailField, `${address} already has an account.`, true)
    else if (blurred && address !== '' && !valid) setHelp(emailField, 'That email doesn’t look right.', true)
    else setHelp(emailField, emailHelp, false)
    const first = name.value.trim() === '' ? 'them' : firstName(name.value)
    secret.querySelector('.users-help')!.textContent = invites ? `${first === 'them' ? 'They' : first} can also sign in with this. You can reset it any time.` : `Share it with ${first} directly. You can reset it any time.`
    segButtons.forEach((element, index) => element.setAttribute('aria-pressed', String(ROLES[index] === role)))
    create.disabled = saving || name.value.trim() === '' || !valid || taken
  }

  async function save(): Promise<void> {
    saving = true
    check()
    const result = await postJson('/api/users', { name: name.value.trim(), email: email.value.trim(), role, password })
    saving = false
    check()
    if (result.ok) {
      closeDialog()
      forgetPeople()
      announceInvite(result.data, email.value.trim().toLowerCase(), firstName(name.value))
      await load()
      return
    }
    void load()
    const message = refusal(result, 'Couldn’t add the person. Try again.')
    const target = result.data.field === 'email' ? emailField : result.data.field === 'name' ? nameField : null
    if (target === null) showError(error, message)
    else setHelp(target, message, true)
  }

  name.addEventListener('input', check)
  email.addEventListener('input', check)
  email.addEventListener('blur', () => { blurred = true; check() })
  check()
}

function confirmTeamOn(): void {
  const email = textInput('email', 'username')
  const password = textInput('password', 'current-password')
  const first = status.admins === 0
  const turnOn = dialogButton('Turn on', 'primary', () => void submit())
  const error = openDialog({
    head: 'Turn on team mode',
    body: first ? 'People will need to sign in. You become the first admin; set your own sign-in first.' : 'People will need to sign in. Sign in with an admin account to turn it on.',
    content: [field('Your email', email), field('Your password', password, 'At least 10 characters.')],
    actions: [dialogButton('Cancel', 'plain', closeDialog), turnOn],
  })
  const ready = (): void => { turnOn.disabled = email.value.trim() === '' || password.value === '' }
  email.addEventListener('input', ready)
  password.addEventListener('input', ready)
  ready()
  async function submit(): Promise<void> {
    turnOn.disabled = true
    const result = await postJson('/api/auth/on', { email: email.value.trim(), password: password.value })
    ready()
    if (result.ok) { location.reload(); return }
    password.value = ''
    ready()
    showError(error, refusal(result, TEAM_FAILED))
  }
}

function confirmTeamOff(): void {
  const turnOff = dialogButton('Turn off', 'danger', () => void submit())
  const error = openDialog({
    head: 'Turn off team mode?',
    body: `Everyone is signed out. Shikidan opens without sign-in, and anyone who can reach ${readViewer().listen} gets full access, as before. Users, roles and owners are kept for when you turn it back on.`,
    actions: [dialogButton('Cancel', 'plain', closeDialog), turnOff],
  })
  async function submit(): Promise<void> {
    turnOff.disabled = true
    const result = await postJson('/api/auth/off', {})
    turnOff.disabled = false
    if (result.ok) { location.reload(); return }
    showError(error, refusal(result, TEAM_FAILED))
  }
}

export function initUsersScreen(): void {
  undo = createUndoToast($('users-toast'))
  $('users-search').addEventListener('input', render)
  $('users-search').addEventListener('blur', () => { if ($<HTMLInputElement>('users-search').value === '') section().classList.remove('finding') })
  addEventListener('quiet:users-find', () => { section().classList.add('finding'); $('users-search').focus() })
  $('users-add').onclick = () => void addUser()
  $('users-team-switch').onclick = () => { if (status.on) confirmTeamOff(); else confirmTeamOn() }
  addEventListener('quiet:screen', (event) => {
    closeMenu(false)
    undo?.hide()
    if ((event as CustomEvent<string>).detail === 'users') void load()
  })
  document.addEventListener('pointerdown', (event) => {
    const target = event.target as Element
    if (!target.closest('.users-menu, .users-row-menu, .users-role, .users-more')) closeMenu(false)
  })
}
