import { confirmButton } from './confirm-button'
import { reloadCurrentPluginScreen } from './plugins/plugin-screen'
import { chatTitle, currentChatId, deleteChat, renameChat, renameCurrentSession } from './sidebar'
import { renameValue } from './terminal-state'
import { closeSheet, presentMenu, sheetIsOpen, type SheetOptions } from './touch-sheet'
import { isMobileLayout } from './shared'
import { isAdmin } from './viewer'

export type ScreenAction = { label: string; icon: string; run: () => void }
export type ActionScreen = 'welcome' | 'history' | 'queue' | 'studio' | 'marketplace' | 'plugin' | 'users'

const toast = (text: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail: text })) }
const NOT_READY = 'Not ready yet'

function clickTarget(selector: string): () => void {
  return () => {
    const target = document.querySelector<HTMLElement>(selector)
    if (target) target.click()
    else toast(NOT_READY)
  }
}

export const SCREEN_ACTIONS: Record<ActionScreen, ScreenAction[]> = {
  welcome: [{ label: 'New terminal', icon: 'terminal-icon', run: clickTarget('.sb-open [data-live]') }],
  history: [{ label: 'Search history', icon: 'search-icon', run: () => { const search = document.getElementById('chat-search'); if (search) search.focus(); else toast(NOT_READY) } }],
  queue: [
    { label: 'Check replies', icon: 'mk-refresh', run: clickTarget('#queue [data-act="check"]') },
    { label: 'Add item', icon: 'plus-icon', run: clickTarget('#queue [data-act="add"]') },
  ],
  studio: [{ label: 'Core rules', icon: 'lock-icon', run: () => { dispatchEvent(new CustomEvent('quiet:studio-rules')) } }],
  marketplace: [{ label: 'Add from a link', icon: 'mk-link', run: clickTarget('#marketplace .connection-add') }],
  plugin: [{ label: 'Reload', icon: 'mk-refresh', run: () => { void reloadCurrentPluginScreen().then(ok => { if (!ok) toast(NOT_READY) }) } }],
  users: [
    { label: 'Add user', icon: 'userplus-icon', run: clickTarget('#users-add') },
    { label: 'Find a person', icon: 'search-icon', run: () => { dispatchEvent(new CustomEvent('quiet:users-find')) } },
  ],
}

const isActionScreen = (screen: string): screen is ActionScreen => screen in SCREEN_ACTIONS
const SCREEN_TITLES: Record<ActionScreen, string> = { welcome: 'New chat', history: 'History', queue: 'Queue', studio: 'Studio', marketplace: 'Marketplace', plugin: 'Plugin', users: 'Users' }

let openAnchor: HTMLElement | null = null

export function closeMenu(): void {
  if (openAnchor === null) return
  const anchor = openAnchor
  const focusWasInMenu = document.activeElement?.closest('.popover.row-menu, .touch-sheet') != null
  openAnchor = null
  if (sheetIsOpen()) closeSheet()
  document.querySelectorAll('.popover.row-menu.anchored').forEach(menu => menu.remove())
  anchor.setAttribute('aria-expanded', 'false')
  if (focusWasInMenu) anchor.focus()
}

type SheetHead = Pick<SheetOptions, 'subtitle' | 'lead'>

function placeUnder(anchor: HTMLElement, title: string, head: SheetHead = {}): (menu: HTMLElement) => void {
  return (menu) => {
    const box = anchor.getBoundingClientRect()
    menu.classList.add('anchored')
    anchor.setAttribute('aria-expanded', 'true')
    openAnchor = anchor
    if (presentMenu(menu, { ...head, title, anchor, onClose: closeMenu })) return
    menu.style.top = `${Math.round(box.bottom + 6)}px`
    menu.style.right = `${Math.max(8, Math.round(document.documentElement.clientWidth - box.right))}px`
    document.body.append(menu)
  }
}

export function actionRow(label: string, icon: string, run: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'row'
  button.setAttribute('role', 'menuitem')
  button.insertAdjacentHTML('afterbegin', `<svg viewBox="0 0 20 20"><use href="#${icon}"/></svg>`)
  button.append(Object.assign(document.createElement('span'), { textContent: label }))
  button.onclick = () => { closeMenu(); run() }
  return button
}

export function openMenu(anchor: HTMLElement, rows: HTMLElement[], title = 'Actions', head: SheetHead = {}): void {
  const menu = document.createElement('div')
  menu.className = 'popover row-menu'
  menu.setAttribute('role', 'menu')
  menu.append(...rows)
  placeUnder(anchor, title, head)(menu)
  menu.querySelector<HTMLElement>('.row')?.focus()
}

export function chatExportUrl(id: string): string {
  let leaf: string | null = null
  try { leaf = localStorage.getItem(`skd.chat.leaf.${id}`) } catch {}
  return `/api/jobs/${encodeURIComponent(id)}/export.md${leaf ? `?leaf=${encodeURIComponent(leaf)}` : ''}`
}

const shownButton = (id: string): HTMLElement | null => {
  const button = document.getElementById(id)
  return button === null || button.hidden ? null : button
}

function headRows(): HTMLElement[] {
  const chats = shownButton('chat-chats')
  const pages = shownButton('chat-pages')
  const tasks = document.querySelector<HTMLElement>('#chat-head .chat-tasks:not([hidden]) .chat-tasks-button')
  const name = document.getElementById('chat-head-name')?.textContent ?? 'this bot'
  return [
    ...(chats === null ? [] : [countedRow(actionRow(`Chats with ${name}`, 'history-icon', () => chats.click()), chats)]),
    ...(pages === null ? [] : [countedRow(actionRow('Pages', 'file-icon', () => pages.click()), pages)]),
    ...(tasks === null ? [] : [countedRow(actionRow('Tasks in this chat', 'q-clock', () => tasks.click()), tasks)]),
  ]
}

function countedRow(row: HTMLButtonElement, source: HTMLElement): HTMLButtonElement {
  const count = source.textContent?.trim() ?? ''
  if (count !== '') row.append(Object.assign(document.createElement('small'), { className: 'row-count', textContent: count }))
  row.insertAdjacentHTML('beforeend', '<svg class="row-chev" aria-hidden="true"><use href="#chevron-icon"/></svg>')
  return row
}

function chatSheetHead(): SheetHead {
  const tile = document.getElementById('chat-head-tile')
  const lead = tile?.firstElementChild ? tile.cloneNode(true) as HTMLElement : undefined
  lead?.removeAttribute('id')
  const count = document.querySelectorAll('#messages .msg').length
  const started = document.querySelector('#messages time')?.textContent?.trim()
  const subtitle = [started ? `Started ${started}` : '', count > 0 ? `${count} message${count === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')
  return { lead, subtitle }
}

function contextRow(): HTMLElement[] {
  const meter = shownButton('ctx-meter')
  const text = document.getElementById('ctx-text')?.textContent?.trim() ?? ''
  if (meter === null || text === '') return []
  const row = Object.assign(document.createElement('div'), { className: 'row row-info' })
  row.append(meter.querySelector('svg')!.cloneNode(true), Object.assign(document.createElement('span'), { textContent: 'Context used' }), Object.assign(document.createElement('small'), { className: 'row-count', textContent: text }))
  return [row]
}

function openChatMenu(anchor: HTMLElement): void {
  const id = currentChatId()
  if (id === null) { toast('Open a chat first'); return }
  const remove = actionRow('Delete chat', 'trash-icon', () => {})
  remove.classList.add('danger')
  remove.onclick = null
  const exported = actionRow('Export as Markdown', 'export-icon', () => { window.location.href = chatExportUrl(id) })
  const refused = (flag: string): boolean => document.body.hasAttribute('data-chat-others') || document.body.hasAttribute(flag)
  const title = document.getElementById('chat-head-name')?.textContent || 'Chat'
  const deletes = refused('data-chat-no-delete') ? [] : [Object.assign(document.createElement('div'), { className: 'divider' }), remove]
  const mobileRows = (rows: () => HTMLElement[]): HTMLElement[] => isMobileLayout() ? rows() : []
  openMenu(anchor, [...mobileRows(headRows), ...mobileRows(() => refused('data-chat-no-rename') ? [] : [actionRow('Rename', 'pencil-icon', () => openChatRename(id, anchor))]), exported, ...mobileRows(contextRow), ...deletes], title, chatSheetHead())
  confirmButton(remove, 'Delete chat', () => { closeMenu(); void deleteChat(id) })
}

function openChatRename(id: string, anchor: HTMLElement): void {
  const current = chatTitle(id)
  const form = Object.assign(document.createElement('form'), { className: 'rename-sheet' })
  const input = Object.assign(document.createElement('input'), { value: current, maxLength: 60, autocomplete: 'off' })
  input.setAttribute('aria-label', 'Chat name')
  form.append(input, Object.assign(document.createElement('button'), { type: 'submit', textContent: 'Save' }))
  form.onsubmit = (event) => {
    event.preventDefault()
    const title = renameValue(current, input.value)
    closeSheet()
    anchor.focus()
    if (title !== null) void renameChat(id, title)
  }
  if (!presentMenu(form, { title: 'Rename chat', anchor })) return
  input.focus()
  input.select()
}

function renameRow(): HTMLButtonElement {
  return actionRow('Rename', 'pencil-icon', () => { if (!renameCurrentSession()) toast('Open a chat or terminal first') })
}

function openScreenMenu(anchor: HTMLElement, screen: string): void {
  if (screen === 'conversation') { openChatMenu(anchor); return }
  if (!isActionScreen(screen)) { toast(NOT_READY); return }
  openMenu(anchor, SCREEN_ACTIONS[screen].map(action => actionRow(action.label, action.icon, action.run)), SCREEN_TITLES[screen])
}

function accountRow(select: HTMLSelectElement, option: HTMLOptionElement): HTMLButtonElement {
  const row = actionRow(option.text, 'key-icon', () => {
    closeMenu()
    if (select.value === option.value) return
    select.value = option.value
    select.dispatchEvent(new Event('change'))
  })
  row.setAttribute('role', 'menuitemradio')
  row.setAttribute('aria-checked', String(select.value === option.value))
  return row
}

function openTerminalMenu(anchor: HTMLElement): void {
  const id = anchor.closest<HTMLElement>('.term-host')?.dataset.id
  const close = actionRow('Close terminal', 'close-icon', () => {})
  close.classList.add('danger')
  close.onclick = null
  const account = anchor.closest('.term-host')?.querySelector<HTMLSelectElement>('.term-bar-account')
  const accounts = account && isMobileLayout() ? [...account.options].map(option => accountRow(account, option)) : []
  openMenu(anchor, [renameRow(), ...accounts, close], anchor.closest('.term-host')?.querySelector('.term-bar-name')?.textContent || 'Terminal')
  confirmButton(close, 'Close terminal', () => {
    closeMenu()
    if (id) dispatchEvent(new CustomEvent('quiet:terminal-end', { detail: id }))
    else toast(NOT_READY)
  })
}

export function initScreenActions(): void {
  const button = document.getElementById('screen-actions')
  let screen = 'welcome'
  addEventListener('quiet:screen', (event) => {
    screen = String((event as CustomEvent<string>).detail)
    if (button) button.hidden = !isAdmin() || !(screen === 'conversation' || isActionScreen(screen))
    closeMenu()
  })
  for (const trigger of [button, ...document.querySelectorAll<HTMLElement>('[data-screen-actions]')]) {
    trigger?.addEventListener('click', (event) => {
      event.stopPropagation()
      const open = trigger.getAttribute('aria-expanded') === 'true'
      closeMenu()
      if (!open) openScreenMenu(trigger, screen)
    })
  }
  document.getElementById('live')?.addEventListener('click', (event) => {
    const anchor = (event.target as Element).closest<HTMLElement>('[data-term-menu]')
    if (!anchor) return
    event.stopPropagation()
    const open = anchor.getAttribute('aria-expanded') === 'true'
    closeMenu()
    if (!open) openTerminalMenu(anchor)
  })
  document.addEventListener('click', (event) => {
    if (!(event.target as Element).closest('.row-menu.anchored, .touch-sheet, [data-term-menu], #screen-actions, [data-screen-actions]')) closeMenu()
  })
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMenu() }, true)
}
