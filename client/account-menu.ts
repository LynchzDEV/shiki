import { icon, tag } from './bot-picker'

type Entry = { label: string; icon: string; refocus: boolean; run: () => void } | 'divider'

const MENU_GAP = 10
const RAIL_GAP = 8

const ENTRIES: Entry[] = [
  { label: 'Tools and access', icon: 'key-icon', refocus: false, run: () => dispatchEvent(new CustomEvent('quiet:show', { detail: 'tools-access' })) },
  'divider',
  { label: 'Settings', icon: 'settings-icon', refocus: true, run: () => (document.getElementById('settings') as HTMLDialogElement).showModal() },
]

let opener: HTMLElement | null = null

const items = (menu: Element): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]

function close(refocus: boolean): void {
  document.querySelector('.acct-menu')?.remove()
  if (opener === null) return
  const from = opener
  opener = null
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

function open(from: HTMLElement): void {
  const toggling = opener === from
  close(false)
  if (toggling) return
  const menu = tag('div', 'popover row-menu acct-menu')
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', 'Account')
  for (const entry of ENTRIES) {
    if (entry === 'divider') { menu.append(tag('div', 'divider')); continue }
    const item = tag('button', 'row')
    item.type = 'button'
    item.setAttribute('role', 'menuitem')
    item.innerHTML = icon(entry.icon)
    item.append(tag('span', '', entry.label))
    item.onclick = () => { close(entry.refocus); entry.run() }
    menu.append(item)
  }
  menu.addEventListener('keydown', (event) => onKey(event, menu))
  place(menu, from)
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
}
