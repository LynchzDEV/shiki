import { DUO_OPEN_QUERY, PHONE_TERMINAL_QUERY, deviceMedia, isTouchLayout } from '../shared'
import { dockedSize } from './plugin-window-spot'

export type DockState = 'docked' | 'released' | 'floating'
export type WindowDock = { sync(): DockState; release(): void; dispose(): void }

const SIDE = 8
const NARROWEST = 280

const slotOf = (): HTMLElement | null => document.getElementById('pw-dock')
let holder: { frame: HTMLElement; evict: () => void } | null = null

function fittedWidth(frame: HTMLElement, room: number, height: number): number {
  const fits = (width: number): boolean => {
    frame.style.width = `${width}px`
    return frame.offsetHeight <= height
  }
  if (room <= NARROWEST || fits(room)) return room
  let [narrow, wide] = [NARROWEST, room]
  while (wide - narrow > 8) {
    const middle = Math.floor((narrow + wide) / 2)
    if (fits(middle)) narrow = middle
    else wide = middle
  }
  return narrow
}

function controlsRow(frame: HTMLElement): number {
  const style = getComputedStyle(frame)
  const head = frame.querySelector('.pw-head')?.getBoundingClientRect().height ?? 0
  return head + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) + SIDE
}

function sizeSlot(frame: HTMLElement, slot: HTMLElement): void {
  slot.style.height = frame.dataset.docked === 'overlay' ? '0px' : `${frame.offsetHeight + SIDE}px`
}

function fit(frame: HTMLElement, slot: HTMLElement): void {
  const canvas = (slot.closest('.canvas') ?? document.body).getBoundingClientRect()
  const column = slot.getBoundingClientRect()
  const composer = document.querySelector('.composer-area')?.getBoundingClientRect().height ?? 0
  const size = dockedSize({ visible: canvas.height, header: column.top - canvas.top, composer, controls: controlsRow(frame) })
  frame.dataset.docked = size.mode
  frame.style.maxHeight = ''
  const room = column.width - 2 * SIDE
  const width = size.mode === 'screen' ? fittedWidth(frame, room, size.height) : room
  frame.style.width = `${width}px`
  frame.style.maxHeight = size.mode === 'screen' ? `${size.height}px` : ''
  frame.style.left = `${column.left + (column.width - width) / 2}px`
  frame.style.top = `${size.mode === 'overlay' ? canvas.top + SIDE : column.top}px`
  sizeSlot(frame, slot)
}

function takeSlot(frame: HTMLElement, slot: HTMLElement, evict: () => void): void {
  if (holder !== null && holder.frame !== frame) holder.evict()
  holder = { frame, evict }
  slot.hidden = false
}

function vacateSlot(frame: HTMLElement): void {
  const slot = slotOf()
  if (slot === null || holder?.frame !== frame) return
  holder = null
  slot.hidden = true
  slot.style.height = ''
}

function listenForLayout(onViewport: () => void, onMedia: () => void, signal: AbortSignal): void {
  window.visualViewport?.addEventListener('resize', onViewport, { signal })
  window.visualViewport?.addEventListener('scroll', onViewport, { signal })
  for (const query of [PHONE_TERMINAL_QUERY, DUO_OPEN_QUERY]) deviceMedia(query)?.addEventListener('change', onMedia, { signal })
}

export function createWindowDock(frame: HTMLElement, onLayout: () => void, onEvicted: () => void): WindowDock {
  const stop = new AbortController()
  let floatingWidth = ''
  const docked = (): boolean => frame.hasAttribute('data-docked')
  const relayIfDocked = (): void => { if (docked()) onLayout() }
  listenForLayout(relayIfDocked, () => { if (!frame.hidden) onLayout() }, stop.signal)
  const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(relayIfDocked) : null
  const watchFrame = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { const slot = slotOf(); if (docked() && slot !== null) sizeSlot(frame, slot) }) : null

  function release(): void {
    if (!docked()) return
    frame.removeAttribute('data-docked')
    Object.assign(frame.style, { width: floatingWidth, maxHeight: '', left: '', top: '' })
    vacateSlot(frame)
    watcher?.disconnect()
    watchFrame?.disconnect()
  }

  function sync(): DockState {
    const slot = slotOf()
    if (frame.hidden || slot === null || !isTouchLayout() || frame.hasAttribute('data-full')) {
      const was = docked()
      release()
      return was ? 'released' : 'floating'
    }
    if (!docked()) {
      floatingWidth = frame.style.width
      for (const target of [document.getElementById('chat-head'), document.querySelector('.composer-area')]) if (target !== null) watcher?.observe(target)
      watchFrame?.observe(frame)
    }
    takeSlot(frame, slot, onEvicted)
    fit(frame, slot)
    return 'docked'
  }

  return {
    sync,
    release,
    dispose() {
      release()
      stop.abort()
    },
  }
}
