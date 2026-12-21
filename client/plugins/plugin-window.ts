import { expose } from 'comlink'

import { createScreenApi } from './host-api'
import { openPluginLaunch } from './launch-dialog'
import { createFrameEndpoint } from './plugin-screen'
import { createWindowDock } from './plugin-window-dock'
import { clampSpot, spotUnder, windowWidth, type Spot } from './plugin-window-spot'
import type { InstalledPlugin, PluginBadge, ScreenApi, ScreenContext } from './types'

type WindowModule = { default: { mount(root: HTMLElement, mc: ScreenApi, context?: ScreenContext): void | Promise<void> } }

export type PluginWindow = { readonly open: boolean; toggle(button: HTMLElement): void; close(): void; remove(): void }

const icon = (id: string): string => `<svg aria-hidden="true"><use href="#${id}"/></svg>`

function roundButton(iconId: string, label: string, className: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `round ${className}`
  button.title = label
  button.setAttribute('aria-label', label)
  button.innerHTML = icon(iconId)
  return button
}

function botFace(): HTMLElement {
  const face = document.createElement('span')
  face.className = 'pw-face'
  const spirit = document.querySelector('#chat-head-tile shiki-spirit')?.cloneNode() as HTMLElement | undefined
  if (spirit !== undefined) {
    spirit.setAttribute('size', '24')
    spirit.removeAttribute('track')
    face.append(spirit)
  }
  return face
}

const viewport = (): { width: number; height: number } => ({ width: innerWidth, height: innerHeight })

export function createPluginWindow(installed: InstalledPlugin, onBadge: (badge: PluginBadge | null) => void, onToggle: (open: boolean) => void): PluginWindow {
  const frame = document.createElement('section')
  frame.className = 'plugin-window'
  frame.hidden = true
  frame.setAttribute('role', 'dialog')
  frame.setAttribute('aria-label', installed.name)
  const head = document.createElement('header')
  head.className = 'pw-head'
  const title = Object.assign(document.createElement('strong'), { className: 'pw-title', textContent: `${installed.name}'s screen` })
  const toolbar = document.createElement('span')
  toolbar.className = 'pw-tools'
  const full = roundButton('expand-icon', 'Full screen', 'pw-full')
  const close = roundButton('close-icon', 'Close', 'pw-close')
  head.append(botFace(), title, toolbar, Object.assign(document.createElement('span'), { className: 'pw-sep' }), full, close)
  const body = document.createElement('div')
  body.className = 'pw-body'
  const grip = Object.assign(document.createElement('span'), { className: 'pw-grip', title: 'Drag to resize' })
  frame.append(head, body, grip)
  document.body.append(frame)

  let spot: Spot | null = null
  let opener: HTMLElement | null = null
  const place = (next: Spot): void => {
    spot = clampSpot(next, { width: frame.offsetWidth, height: frame.offsetHeight }, viewport())
    frame.style.left = `${spot.left}px`
    frame.style.top = `${spot.top}px`
  }
  const floatUnder = (button: HTMLElement): void => {
    const head = document.getElementById('chat-head')?.getBoundingClientRect().bottom ?? 0
    place(spotUnder(button.getBoundingClientRect(), head, { width: frame.offsetWidth, height: frame.offsetHeight }, viewport()))
  }
  const relayout = (): boolean => {
    const state = dock.sync()
    if (state === 'released' && opener !== null) floatUnder(opener)
    return state !== 'floating'
  }
  const dock = createWindowDock(frame, relayout, () => setOpen(false))
  const docked = (): boolean => frame.hasAttribute('data-docked')
  const setOpen = (open: boolean): void => {
    frame.hidden = !open
    if (!open) dock.release()
    onToggle(open)
  }

  full.onclick = () => {
    if (document.fullscreenElement === frame) void document.exitFullscreen()
    else void frame.requestFullscreen?.().catch(() => {})
  }
  document.addEventListener('fullscreenchange', () => {
    const on = document.fullscreenElement === frame
    frame.toggleAttribute('data-full', on)
    full.title = on ? 'Leave full screen' : 'Full screen'
    full.setAttribute('aria-label', full.title)
    if (!frame.hidden) relayout()
  })
  close.onclick = () => {
    if (document.fullscreenElement === frame) void document.exitFullscreen()
    setOpen(false)
  }

  const sizeKey = `skd-pw-width:${installed.id}`
  const resizeTo = (wanted: number): void => {
    const right = frame.offsetLeft + frame.offsetWidth
    frame.style.width = `${windowWidth(Math.min(wanted, right - 8), viewport())}px`
    if (spot !== null) place({ left: right - frame.offsetWidth, top: spot.top })
  }
  const saved = Number(localStorage.getItem(sizeKey))
  if (saved > 0) resizeTo(saved)
  let sizing: { x: number; width: number } | null = null
  const startSizing = (event: PointerEvent, target: HTMLElement): void => {
    sizing = { x: event.clientX, width: frame.offsetWidth }
    target.setPointerCapture(event.pointerId)
    frame.toggleAttribute('data-resizing', true)
  }
  const stopSizing = (): void => {
    if (sizing === null) return
    sizing = null
    frame.removeAttribute('data-resizing')
    localStorage.setItem(sizeKey, String(frame.offsetWidth))
  }
  grip.addEventListener('pointerdown', (event) => { if (!frame.hasAttribute('data-full') && !docked() && event.button === 0) startSizing(event, grip) })
  for (const target of [grip, head]) {
    target.addEventListener('pointermove', (event) => { if (sizing !== null) resizeTo(sizing.width + sizing.x - event.clientX) })
    target.addEventListener('pointerup', stopSizing)
    target.addEventListener('pointercancel', stopSizing)
  }
  head.addEventListener('contextmenu', (event) => event.preventDefault())

  let drag: { dx: number; dy: number } | null = null
  head.addEventListener('pointerdown', (event) => {
    if (frame.hasAttribute('data-full') || docked() || (event.target as Element).closest('button, a, input, select, label') !== null) return
    if (event.button === 2) return startSizing(event, head)
    drag = { dx: event.clientX - frame.offsetLeft, dy: event.clientY - frame.offsetTop }
    head.setPointerCapture(event.pointerId)
    frame.toggleAttribute('data-dragging', true)
  })
  head.addEventListener('pointermove', (event) => { if (drag !== null) place({ left: event.clientX - drag.dx, top: event.clientY - drag.dy }) })
  const drop = (): void => { drag = null; frame.removeAttribute('data-dragging') }
  head.addEventListener('pointerup', drop)
  head.addEventListener('pointercancel', drop)
  const stopResize = new AbortController()
  addEventListener('resize', () => {
    if (frame.hidden || relayout() || spot === null) return
    frame.style.width = `${windowWidth(frame.offsetWidth, viewport())}px`
    place(spot)
  }, { signal: stopResize.signal })

  const context: ScreenContext = { toolbar, setBadge: onBadge }
  void (async () => {
    const mc = createScreenApi(installed, openPluginLaunch)
    if (installed.runtime === 'trusted') {
      const mod = await import(`/plugin-module/${encodeURIComponent(installed.id)}/screen.js`) as WindowModule
      await mod.default.mount(body, mc, context)
      return
    }
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    iframe.src = `/plugin-frame/${encodeURIComponent(installed.id)}/`
    iframe.className = 'pw-frame'
    body.append(iframe)
    expose(mc, createFrameEndpoint(iframe).endpoint)
  })()

  return {
    get open() { return !frame.hidden },
    toggle(button: HTMLElement) {
      if (!frame.hidden) return setOpen(false)
      setOpen(true)
      opener = button
      if (dock.sync() !== 'docked') floatUnder(button)
    },
    close() {
      if (document.fullscreenElement === frame) void document.exitFullscreen()
      if (!frame.hidden) setOpen(false)
    },
    remove() {
      this.close()
      dock.dispose()
      stopResize.abort()
      frame.remove()
    },
  }
}
