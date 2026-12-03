import type { PaneDrag, PaneSource } from './chat-split'

const moveEvents = ['pointermove', 'touchmove']
const cancelEvents = ['pointercancel', 'touchcancel', 'blur']

export function panePointer(event?: Event): { x: number; y: number } {
  const point = event && 'touches' in event ? (event as TouchEvent).touches[0] : event as MouseEvent | undefined
  return { x: point?.clientX ?? 0, y: point?.clientY ?? 0 }
}

export function startPaneDrag(box: HTMLElement, source: PaneSource, start?: Event, onFinish?: () => void): (event?: PointerEvent) => boolean {
  let point = panePointer(start)
  let completed: boolean | undefined
  const handToStage = (drop: boolean, cancel?: true): boolean => !dispatchEvent(new CustomEvent<PaneDrag>('quiet:pane-drag', {
    cancelable: true, detail: { ...source, ...point, drop, ...(cancel ? { cancel } : {}) },
  }))
  const move = (event: Event): void => {
    point = panePointer(event)
    box.classList.toggle('sb-on-stage', handToStage(false))
  }
  const finish = (cancelled: boolean): boolean => {
    if (completed !== undefined) return completed
    for (const name of moveEvents) removeEventListener(name, move, true)
    for (const name of cancelEvents) removeEventListener(name, cancel, true)
    removeEventListener('keydown', escape, true)
    box.classList.remove('sb-on-stage')
    const handed = !cancelled && handToStage(false) && handToStage(true)
    if (!handed) handToStage(false, true)
    completed = cancelled || handed
    onFinish?.()
    return completed
  }
  const cancel = (event: Event): void => { if (event.type !== 'blur' || event.target === window) finish(true) }
  const escape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopImmediatePropagation()
    finish(true)
  }
  for (const name of moveEvents) addEventListener(name, move, true)
  for (const name of cancelEvents) addEventListener(name, cancel, true)
  addEventListener('keydown', escape, true)
  return (event) => {
    if (event) point = panePointer(event)
    return finish(false)
  }
}
