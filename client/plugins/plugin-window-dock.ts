import { DUO_OPEN_QUERY, PHONE_TERMINAL_QUERY, deviceMedia, isTouchLayout } from '../shared'
import { dockedSize } from './plugin-window-spot'

export type DockState = 'docked' | 'released' | 'floating'
export type WindowDock = { sync(): DockState; release(): void; dispose(): void }

const SIDE = 8
const NARROWEST = 280

const slotOf = (): HTMLElement | null => document.getElementById('pw-dock')

function fittedWidth(frame: HTMLElement, room: number, height: number): number {
  frame.style.width = `${room}px`
  for (let pass = 0; pass < 2 && frame.offsetHeight > height; pass++) {
    frame.style.width = `${Math.max(NARROWEST, Math.floor(frame.offsetWidth * height / frame.offsetHeight))}px`
  }
  return Math.min(room, frame.offsetWidth)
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

export function createWindowDock(frame: HTMLElement, onLayout: () => void): WindowDock {
  const stop = new AbortController()
  let floatingWidth = ''
  const docked = (): boolean => frame.hasAttribute('data-docked')
  const relayIfDocked = (): void => { if (docked()) onLayout() }

  window.visualViewport?.addEventListener('resize', relayIfDocked, { signal: stop.signal })
  window.visualViewport?.addEventListener('scroll', relayIfDocked, { signal: stop.signal })
  for (const query of [PHONE_TERMINAL_QUERY, DUO_OPEN_QUERY]) deviceMedia(query)?.addEventListener('change', () => { if (!frame.hidden) onLayout() }, { signal: stop.signal })
  const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(relayIfDocked) : null
  const watchFrame = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const slot = slotOf()
    if (docked() && slot !== null) sizeSlot(frame, slot)
  }) : null

  function release(): void {
    if (!docked()) return
    frame.removeAttribute('data-docked')
    Object.assign(frame.style, { width: floatingWidth, maxHeight: '', left: '', top: '' })
    const slot = slotOf()
    if (slot !== null) {
      slot.hidden = true
      slot.style.height = ''
    }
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
    slot.hidden = false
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
