import { icon, tag } from './bot-picker'
import { openChangePassword } from './change-password'
import { openMyConnections } from './my-connections'
import { closeSheet, presentMenu } from './touch-sheet'
import { isDarkTheme, setDarkTheme } from './theme'
import { openUpdate } from './update-dialog'
import { viewer } from './viewer'

type Action = { label: string; icon: string; refocus: boolean; run: () => void }
type Entry = Action | { label: string; icon: string; switch: () => boolean; flip: () => void } | 'divider'

const MENU_GAP = 10
const RAIL_GAP = 8

const show = (screen: string) => (): void => { dispatchEvent(new CustomEvent('quiet:show', { detail: screen })) }

async function signOut(): Promise<void> {
  let next = '/'
  try {
    const answer = await (await fetch('/api/auth/logout', { method: 'POST' })).json() as { next?: unknown }
    if (answer.next === '/oauth2/sign_out') next = answer.next
  } catch {}
  location.replace(next)
}

export function accountEntries(): Entry[] {
  const { role, user } = viewer()
  const settings: Entry[] = role === 'admin'
    ? [
        { label: 'Users', icon: 'users-icon', refocus: false, run: show('users') },
        { label: 'Tools and access', icon: 'key-icon', refocus: false, run: show('tools-access') },
        { label: 'My connections', icon: 'link-icon', refocus: false, run: () => void openMyConnections() },
        { label: 'Settings', icon: 'settings-icon', refocus: true, run: () => (document.getElementById('settings') as HTMLDialogElement).showModal() },
        { label: 'Update Shikidan', icon: 'down-icon', refocus: false, run: openUpdate },
      ]
    : [
        { label: 'Dark theme', icon: 'moon-icon', switch: isDarkTheme, flip: () => setDarkTheme(!isDarkTheme()) },
        { label: 'My connections', icon: 'link-icon', refocus: false, run: () => void openMyConnections() },
      ]
  if (user === null) return settings
  return [
    ...settings,
    'divider',
    { label: 'Change password', icon: 'lock-icon', refocus: false, run: openChangePassword },
    { label: 'Sign out', icon: 'signout-icon', refocus: false, run: () => void signOut() },
  ]
}

let opener: HTMLElement | null = null

const items = (menu: Element): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')]

function close(refocus: boolean): void {
  const inSheet = document.querySelector('.touch-sheet .acct-menu') !== null
  document.querySelector('.acct-menu')?.remove()
  if (opener === null) return
  const from = opener
  opener = null
  if (inSheet) closeSheet()
  from.setAttribute('aria-expanded', 'false')
  if (refocus) from.focus()
}

function onKey(event: KeyboardEvent, menu: HTMLElement): void {
  const list = items(menu)
  const at = list.indexOf(document.activeElement as HTMLElement)
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (step !== 0) list[(at + step + list.length) % list.length]?.focus()
  else if (event.key === 'Home') list[0]?.focus()
  else if (event.key === 'End') list.at(-1)?.focus()
  else if (event.key === 'Escape') close(true)
  else if (event.key === 'Tab') { close(false); return }
  else return
  event.preventDefault()
}

function place(menu: HTMLElement, from: HTMLElement): void {
  if (from.closest('.sb-strip')) {
    const box = from.getBoundingClientRect()
    menu.classList.add('anchored')
    document.body.append(menu)
    menu.style.left = `${Math.round(box.right + RAIL_GAP)}px`
    menu.style.top = `${Math.max(RAIL_GAP, Math.round(box.bottom - menu.offsetHeight))}px`
    return
  }
  const sidebar = document.getElementById('sidebar')!
  sidebar.append(menu)
  const box = from.getBoundingClientRect()
  const frame = sidebar.getBoundingClientRect()
  menu.style.left = `${Math.round(box.left - frame.left)}px`
  menu.style.width = `${Math.round(box.width)}px`
  menu.style.top = `${Math.round(box.top - frame.top + sidebar.scrollTop - MENU_GAP - menu.offsetHeight)}px`
}

function switchRow(entry: Extract<Entry, { switch: () => boolean }>): HTMLButtonElement {
  const item = tag('button', 'row acct-switch')
  item.type = 'button'
  item.setAttribute('role', 'menuitemcheckbox')
  item.innerHTML = icon(entry.icon)
  item.append(tag('span', '', entry.label), tag('i', 'acct-toggle'))
  const paint = (): void => item.setAttribute('aria-checked', String(entry.switch()))
  item.onclick = () => { entry.flip(); paint() }
  paint()
  return item
}

function actionRow(entry: Action): HTMLButtonElement {
  const item = tag('button', 'row')
  item.type = 'button'
  item.setAttribute('role', 'menuitem')
  item.innerHTML = icon(entry.icon)
  item.append(tag('span', '', entry.label))
  item.onclick = () => { close(entry.refocus); entry.run() }
  return item
}

function open(from: HTMLElement): void {
  const toggling = opener === from
  close(false)
  if (toggling) return
  const menu = tag('div', 'popover row-menu acct-menu')
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', 'Account')
  const email = viewer().user?.email
  if (email !== undefined) {
    const head = tag('div', 'acct-head', 'Signed in as ')
    head.append(tag('b', '', email))
    menu.append(head)
  }
  for (const entry of accountEntries()) {
    if (entry === 'divider') menu.append(tag('div', 'divider'))
    else menu.append('switch' in entry ? switchRow(entry) : actionRow(entry))
  }
  menu.addEventListener('keydown', (event) => onKey(event, menu))
  const { role } = viewer()
  const signedIn = `Signed in as ${email ?? role.charAt(0).toUpperCase() + role.slice(1)}`
  if (!presentMenu(menu, { title: viewer().user?.name ?? 'You', subtitle: signedIn, anchor: from, onClose: () => close(false) })) place(menu, from)
  opener = from
  from.setAttribute('aria-expanded', 'true')
  items(menu)[0]?.focus()
}

export function initAccountMenu(): void {
  for (const from of document.querySelectorAll<HTMLElement>('#open-account, [data-account]')) from.onclick = () => open(from)
  document.addEventListener('pointerdown', (event) => {
    if (opener !== null && !(event.target as Element).closest('.acct-menu, #open-account, [data-account]')) close(false)
  })
  addEventListener('quiet:sidebar-toggle', () => close(false))
  const settings = document.getElementById('settings') as HTMLDialogElement | null
  document.getElementById('settings-users')?.addEventListener('click', () => { settings?.close(); show('users')() })
}
