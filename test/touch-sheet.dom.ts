import { beforeAll, beforeEach, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

import { MOBILE_QUERY } from '../client/shared'

const { window } = new JSDOM('<body><button id="anchor">More</button><button id="elsewhere">Else</button></body>', { url: 'http://127.0.0.1:7777/', pretendToBeVisual: true })
const doc = window.document
let mobile = true
let closes = 0

beforeAll(() => {
  Object.assign(globalThis, {
    window, document: doc, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
    location: window.location,
    matchMedia: (query: string) => ({ get matches() { return mobile && query === MOBILE_QUERY }, media: query, addEventListener() {}, removeEventListener() {} }),
  })
  const dialogProto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>
  dialogProto.showModal = function (this: HTMLDialogElement): void { this.open = true }
  dialogProto.close = function (this: HTMLDialogElement): void { this.open = false }
})

const { presentMenu, closeSheet } = await import('../client/touch-sheet')

function menu(): HTMLElement {
  const element = doc.createElement('div')
  element.className = 'popover row-menu'
  element.innerHTML = '<button type="button" class="row" role="menuitem">Rename</button>'
  return element
}
const anchor = (): HTMLElement => doc.getElementById('anchor') as HTMLElement
const sheet = (): HTMLDialogElement | null => doc.querySelector('dialog.touch-sheet')
const present = (shown = menu()): boolean => presentMenu(shown, { title: 'Shiki', anchor: anchor(), onClose: () => { closes++ } })

beforeEach(() => {
  closeSheet()
  mobile = true
  closes = 0
  anchor().focus()
})

test('on the mobile layout a menu opens in a modal sheet with a grab handle, its title and a close button', () => {
  expect(present()).toBe(true)
  expect(sheet()?.open).toBe(true)
  expect(sheet()!.querySelector('.touch-sheet-grab')).not.toBeNull()
  expect(sheet()!.querySelector('h2')!.textContent).toBe('Shiki')
  expect(sheet()!.querySelector('.touch-sheet-close')!.getAttribute('aria-label')).toBe('Close')
  expect(sheet()!.querySelector('[role="menuitem"]')!.textContent).toBe('Rename')
})

test('off the mobile layout it does nothing, so the caller keeps its popover', () => {
  mobile = false
  expect(present()).toBe(false)
  expect(sheet()).toBeNull()
})

for (const [path, close] of [
  ['the close button', () => (sheet()!.querySelector('.touch-sheet-close') as HTMLElement).click()],
  ['a tap on the scrim', () => sheet()!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))],
  ['Escape', () => sheet()!.dispatchEvent(new window.Event('cancel', { cancelable: true }))],
] as const) {
  test(`${path} closes the sheet once and returns focus to the button that opened it`, () => {
    present()
    sheet()!.querySelector<HTMLElement>('[role="menuitem"]')!.focus()
    close()
    expect(sheet()).toBeNull()
    expect(closes).toBe(1)
    expect(doc.activeElement).toBe(anchor())
  })
}

test('a tap inside the sheet body leaves it open', () => {
  present()
  sheet()!.querySelector('h2')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  expect(sheet()?.open).toBe(true)
})

test('a menu that lived somewhere goes back to its place when the sheet closes', () => {
  const host = doc.createElement('div')
  const shown = menu()
  host.append(shown)
  doc.body.append(host)
  present(shown)
  expect(sheet()!.contains(shown)).toBe(true)
  closeSheet()
  expect(shown.parentElement).toBe(host)
  host.remove()
})

test('closing from code leaves focus where the caller put it', () => {
  present()
  doc.getElementById('elsewhere')!.focus()
  closeSheet()
  expect(doc.activeElement).toBe(doc.getElementById('elsewhere'))
  expect(closes).toBe(1)
})

test('opening a second sheet closes the first', () => {
  present()
  present()
  expect(doc.querySelectorAll('dialog.touch-sheet')).toHaveLength(1)
  expect(closes).toBe(1)
})

test('a sheet can carry a picture before its title, a line under the title and a note under the menu', () => {
  const face = Object.assign(doc.createElement('span'), { className: 'face' })
  presentMenu(menu(), { title: 'Shiki', subtitle: 'Started 13:18 · 4 messages', lead: face, note: 'Codex gets the conversation as text.', anchor: anchor() })
  const head = sheet()!.querySelector('.touch-sheet-head')!
  expect(head.firstElementChild).toBe(face)
  expect(head.querySelector('h2')!.firstChild!.textContent).toBe('Shiki')
  expect(head.querySelector('h2 small')!.textContent).toBe('Started 13:18 · 4 messages')
  expect(sheet()!.lastElementChild!.matches('p.touch-sheet-note')).toBe(true)
  expect(sheet()!.lastElementChild!.textContent).toBe('Codex gets the conversation as text.')
})

test('without them the head is just the title', () => {
  present()
  expect(sheet()!.querySelector('h2')!.children).toHaveLength(0)
  expect(sheet()!.querySelector('.touch-sheet-note')).toBeNull()
})
