import { isMobileLayout } from './shared'

export type SheetOptions = { title: string; anchor: HTMLElement; onClose?: () => void; subtitle?: string; lead?: HTMLElement; note?: string }
type OpenSheet = { sheet: HTMLDialogElement; menu: HTMLElement; home: Comment | null; anchor: HTMLElement; onClose: () => void }

let current: OpenSheet | null = null

function dismiss(returnFocus: boolean): void {
  if (current === null) return
  const { sheet, menu, home, anchor, onClose } = current
  current = null
  if (home !== null) home.replaceWith(menu)
  if (sheet.open) sheet.close()
  sheet.remove()
  if (returnFocus && anchor.isConnected) anchor.focus()
  onClose()
}

export const closeSheet = (): void => dismiss(false)
export const sheetIsOpen = (): boolean => current !== null

function sheetFrame({ title, subtitle, lead }: SheetOptions): HTMLDialogElement {
  const sheet = document.createElement('dialog')
  sheet.className = 'touch-sheet'
  sheet.setAttribute('aria-label', title)
  sheet.innerHTML = '<span class="touch-sheet-grab" aria-hidden="true"></span><header class="touch-sheet-head"><h2></h2><button type="button" class="touch-sheet-close" aria-label="Close"><svg aria-hidden="true"><use href="#close-icon"/></svg></button></header>'
  const heading = sheet.querySelector('h2')!
  heading.textContent = title
  if (subtitle) heading.append(Object.assign(document.createElement('small'), { textContent: subtitle }))
  if (lead) heading.before(lead)
  sheet.addEventListener('cancel', (event) => { event.preventDefault(); dismiss(true) })
  sheet.addEventListener('click', (event) => {
    const target = event.target as Element
    if (target === sheet || target.closest('.touch-sheet-close') !== null) dismiss(true)
  })
  return sheet
}

export function presentMenu(menu: HTMLElement, options: SheetOptions): boolean {
  const { anchor, note, onClose = () => {} } = options
  if (!isMobileLayout()) return false
  closeSheet()
  const home = menu.isConnected ? document.createComment('sheet') : null
  if (home !== null) menu.replaceWith(home)
  const sheet = sheetFrame(options)
  menu.style.removeProperty('top')
  menu.style.removeProperty('right')
  sheet.append(menu)
  if (note) sheet.append(Object.assign(document.createElement('p'), { className: 'touch-sheet-note', textContent: note }))
  document.body.append(sheet)
  current = { sheet, menu, home, anchor, onClose }
  sheet.showModal()
  return true
}
