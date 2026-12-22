import { chatDragSource, type OpenBeside, type OpenBesideResult } from './chat-split'
import { startPaneDrag } from './pane-drag'
import { isPane } from './viewer'
import { confirmButton } from './confirm-button'
import { shortTime } from './roster'
import { chatExportUrl } from './screen-actions'
import { closeSheet, presentMenu } from './touch-sheet'
import { deviceMedia, isMobileLayout, isPhoneDevice, onMobileLayoutChange, PHONE_QUERY, readArray } from './shared'
import { currentChatId, deleteChat, renameChat } from './sidebar'
import { renameValue } from './terminal-state'

type BotChat = { id: string; title: string; updatedAt: number; bot: string; owner?: string; group?: string }

const tag = <K extends keyof HTMLElementTagNameMap>(name: K, className: string, text?: string): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { className, ...(text === undefined ? {} : { textContent: text }) })
const icon = (id: string): string => `<svg aria-hidden="true"><use href="#${id}"/></svg>`

function menuRow<K extends 'button' | 'a'>(name: K, label: string, iconId: string): HTMLElementTagNameMap[K] {
  const row = tag(name, 'row')
  row.setAttribute('role', 'menuitem')
  row.innerHTML = icon(iconId)
  row.append(tag('span', '', label))
  return row
}

const splitsOff = (): boolean => isPhoneDevice() || isMobileLayout()

export function initBotChats(): void {
  const button = document.getElementById('chat-chats')
  if (button === null) return
  const host = button.parentElement as HTMLElement
  let chats: BotChat[] = []
  let menu: HTMLElement | null = null
  let rowMenu: { list: HTMLElement; more: HTMLButtonElement } | null = null
  let signature = ''
  let stale = false
  let dragging = false
  let pending: { chat: string; row: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null
  const pane = isPane()
  const deviceWidth = deviceMedia(PHONE_QUERY)
  const syncWidth = (): void => {
    const phone = deviceWidth?.matches === true || isMobileLayout()
    host.toggleAttribute('data-pane-history', pane && !phone)
    if (phone) close(false)
  }
  deviceWidth?.addEventListener('change', syncWidth)
  onMobileLayoutChange(syncWidth)
  syncWidth()

  const busy = (): boolean => dragging || pending !== null || rowMenu !== null || menu?.querySelector('.chats-rename') != null
  const settle = (): void => { if (stale) paint() }

  function closeRowMenu(refocus: boolean, flush = true): void {
    if (rowMenu === null) return
    const { list, more } = rowMenu
    rowMenu = null
    list.remove()
    more.setAttribute('aria-expanded', 'false')
    if (refocus && more.isConnected) more.focus()
    if (flush) settle()
  }

  function close(refocus: boolean): void {
    if (menu === null) return
    const shown = menu
    menu = null
    if (pending !== null) clearTimeout(pending.timer)
    pending = null
    closeRowMenu(false)
    const sheeted = shown.closest('.touch-sheet') !== null
    shown.remove()
    if (sheeted) closeSheet()
    stale = false
    signature = ''
    button!.setAttribute('aria-expanded', 'false')
    if (refocus) button!.focus()
  }

  function startRename(chat: BotChat, item: HTMLElement): void {
    const open = item.querySelector<HTMLElement>('.chats-open')!
    const input = Object.assign(tag('input', 'sb-rename chats-rename'), { value: chat.title, maxLength: 60 })
    input.setAttribute('aria-label', 'Chat name')
    open.replaceWith(input)
    closeRowMenu(false)
    let settled = false
    const finish = (save: boolean): void => {
      if (settled) return
      settled = true
      const title = save ? renameValue(chat.title, input.value) : null
      if (title !== null) {
        open.querySelector('.chats-title')!.textContent = title
        chats = chats.map(entry => entry.id === chat.id ? { ...entry, title } : entry)
        void renameChat(chat.id, title)
      }
      input.replaceWith(open)
      open.focus()
      settle()
    }
    input.onkeydown = (event) => {
      event.stopPropagation()
      if (event.key === 'Enter') { event.preventDefault(); finish(true) }
      else if (event.key === 'Escape') { event.preventDefault(); finish(false) }
    }
    input.onblur = () => finish(false)
    input.focus()
    input.select()
  }

  function finishBeside(result: OpenBesideResult | undefined, row: HTMLElement): void {
    if (pending !== null) clearTimeout(pending.timer)
    pending = null
    if (result !== 'full') { close(false); return }
    closeRowMenu(false, false)
    row.focus()
    settle()
  }

  function openBeside(chat: BotChat, row: HTMLElement): void {
    if (pending !== null || splitsOff()) return
    const source = chatDragSource(chat, document.getElementById('chat-head-name')?.textContent ?? '')
    if (pane && window.parent !== window) {
      pending = { chat: chat.id, row, timer: setTimeout(() => finishBeside(undefined, row), 2000) }
      window.parent.postMessage({ type: 'skd:pane-open', chat: chat.id, header: source.header }, location.origin)
      return
    }
    const request: OpenBeside = { source }
    dispatchEvent(new CustomEvent('quiet:open-beside', { detail: request }))
    finishBeside(request.result, row)
  }

  if (pane) addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.source !== window.parent || pending === null) return
    const message = event.data
    if (message?.type !== 'skd:pane-open-result' || message.chat !== pending.chat) return
    if (message.result === 'full' || message.result === 'focused' || message.result === 'added') finishBeside(message.result, pending.row)
  })

  function bindDrag(row: HTMLButtonElement, chat: BotChat): void {
    row.classList.add('chats-pane-source')
    let swallowClick = false
    row.addEventListener('click', (event) => {
      if (!swallowClick || event.detail === 0) return
      event.stopImmediatePropagation()
      event.preventDefault()
    }, true)
    row.addEventListener('pointerdown', (start) => {
      if (start.button !== 0 || start.pointerType === 'touch' || splitsOff()) return
      swallowClick = false
      const stop = (event?: Event): void => {
        if (event?.type === 'blur' && event.target !== window) return
        removeEventListener('pointermove', move, true)
        removeEventListener('pointerup', stop, true)
        removeEventListener('pointercancel', stop, true)
        removeEventListener('blur', stop, true)
      }
      const move = (event: PointerEvent): void => {
        if (event.pointerId !== start.pointerId || Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 5) return
        stop()
        swallowClick = true
        dragging = true
        const finish = startPaneDrag(row, chatDragSource(chat, document.getElementById('chat-head-name')?.textContent ?? ''), event, () => {
          removeEventListener('pointerup', release, true)
          dragging = false
          settle()
        })
        const release = (up: PointerEvent): void => { if (up.pointerId === start.pointerId) finish(up) }
        addEventListener('pointerup', release, true)
      }
      addEventListener('pointermove', move, true)
      addEventListener('pointerup', stop, true)
      addEventListener('pointercancel', stop, true)
      addEventListener('blur', stop, true)
    })
  }

  function actions(chat: BotChat, item: HTMLElement): HTMLElement {
    const list = tag('div', 'popover row-menu')
    list.setAttribute('role', 'menu')
    list.setAttribute('aria-label', chat.title)
    if (item.getAttribute('aria-current') !== 'true' && !splitsOff()) {
      const beside = Object.assign(menuRow('button', 'Open beside', 'open-icon'), { type: 'button' })
      beside.onclick = (event) => {
        event.stopPropagation()
        openBeside(chat, item.querySelector<HTMLElement>('.chats-open')!)
      }
      list.append(beside)
    }
    const rename = Object.assign(menuRow('button', 'Rename', 'pencil-icon'), { type: 'button' })
    rename.onclick = (event) => { event.stopPropagation(); startRename(chat, item) }
    const exported = Object.assign(menuRow('a', 'Export as Markdown', 'export-icon'), { href: chatExportUrl(chat.id) })
    const remove = Object.assign(menuRow('button', 'Delete chat', 'trash-icon'), { type: 'button' })
    remove.classList.add('danger')
    const refused = (flag: string): boolean => document.body.hasAttribute(flag)
    list.append(...(refused('data-chat-no-rename') ? [] : [rename]), exported, ...(refused('data-chat-no-delete') ? [] : [tag('div', 'divider'), remove]))
    confirmButton(remove, 'Delete chat', () => { close(false); void deleteChat(chat.id) })
    list.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeRowMenu(true)
    })
    return list
  }

  function item(chat: BotChat, current: boolean): HTMLElement {
    const wrap = tag('div', 'chats-item')
    wrap.dataset.id = chat.id
    if (current) wrap.setAttribute('aria-current', 'true')
    const open = Object.assign(tag('button', 'row chats-open'), { type: 'button' })
    open.setAttribute('role', 'menuitem')
    const text = tag('span', 'chats-text')
    text.append(tag('span', 'chats-title', chat.title), tag('small', 'chats-time', shortTime(chat.updatedAt, Date.now())))
    open.append(text)
    if (current) open.insertAdjacentHTML('beforeend', '<svg class="check" aria-hidden="true"><use href="#check-icon"/></svg>')
    if (!pane) bindDrag(open, chat)
    open.onclick = () => {
      if (pane) { openBeside(chat, open); return }
      close(false)
      if (!current) dispatchEvent(new CustomEvent('quiet:open-chat', { detail: chat.id }))
    }
    const more = Object.assign(tag('button', 'chats-more'), { type: 'button', innerHTML: icon('more-icon') })
    more.setAttribute('aria-label', `Actions for ${chat.title}`)
    more.setAttribute('aria-haspopup', 'menu')
    more.setAttribute('aria-expanded', 'false')
    more.onclick = (event) => {
      event.stopPropagation()
      const shown = rowMenu?.more === more
      closeRowMenu(false, shown)
      if (shown) return
      const list = actions(chat, wrap)
      rowMenu = { list, more }
      more.setAttribute('aria-expanded', 'true')
      if (menu?.closest('.touch-sheet')) {
        wrap.after(list)
        list.querySelector<HTMLElement>('.row')?.focus()
        return
      }
      const anchor = more.getBoundingClientRect()
      const box = host.getBoundingClientRect()
      list.style.top = `${anchor.bottom - box.top + 2}px`
      list.style.right = `${box.right - anchor.right}px`
      host.append(list)
      list.querySelector<HTMLElement>('.row')?.focus()
    }
    wrap.append(open, more)
    return wrap
  }

  function paint(): void {
    if (menu === null) return
    if (busy()) { stale = true; return }
    stale = false
    const bot = document.body.dataset.chatBot
    const group = document.body.dataset.chatGroup
    const openId = currentChatId()
    const owner = document.body.dataset.chatOwner
    const mine = chats.filter(chat => group !== undefined ? chat.group === group : chat.group === undefined && chat.bot === bot && (owner === undefined || chat.owner === undefined || chat.owner === owner)).sort((a, b) => b.updatedAt - a.updatedAt)
    const next = JSON.stringify([openId, mine])
    if (next === signature) return
    signature = next
    const active = document.activeElement
    const focused = active instanceof HTMLElement && menu.contains(active) ? { id: active.closest<HTMLElement>('.chats-item')?.dataset.id, more: active.classList.contains('chats-more') } : null
    menu.replaceChildren(...mine.map(chat => item(chat, chat.id === openId)))
    if (focused !== null) [...menu.querySelectorAll<HTMLElement>('.chats-item')].find(row => row.dataset.id === focused.id)?.querySelector<HTMLElement>(focused.more ? '.chats-more' : '.chats-open')?.focus()
  }

  function open(): void {
    menu = tag('div', 'popover chats-menu')
    menu.setAttribute('role', 'menu')
    const label = `Chats with ${document.getElementById('chat-head-name')?.textContent ?? 'this bot'}`
    menu.setAttribute('aria-label', label)
    menu.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); close(true) } })
    menu.addEventListener('scroll', () => closeRowMenu(false), { passive: true })
    const sheetAnchor = document.querySelector<HTMLElement>('.chat-head-more') ?? button!
    if (!presentMenu(menu, { title: label, anchor: sheetAnchor, onClose: () => close(false) })) host.append(menu)
    button!.setAttribute('aria-expanded', 'true')
    paint()
    menu.querySelector<HTMLElement>('.chats-open')?.focus()
  }

  button.addEventListener('click', () => { if (menu === null) open(); else close(true) })
  document.addEventListener('click', (event) => { if (menu !== null && pending === null && !dragging && !(event.target instanceof Element && (host.contains(event.target) || event.target.closest('.touch-sheet') !== null))) close(false) })
  addEventListener('quiet:history', (event) => {
    chats = readArray((event as CustomEvent<unknown>).detail).flatMap(entry => entry.kind === 'chat' && typeof entry.id === 'string' && typeof entry.bot === 'string'
      ? [{ id: entry.id, title: typeof entry.title === 'string' ? entry.title : '', updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0, bot: entry.bot, ...(typeof entry.owner === 'string' ? { owner: entry.owner } : {}), ...(typeof (entry.group as { id?: unknown } | undefined)?.id === 'string' ? { group: (entry.group as { id: string }).id } : {}) }]
      : [])
    paint()
  })
  for (const name of ['quiet:chat-open', 'quiet:new-chat', 'quiet:screen']) addEventListener(name, () => close(false))
}
