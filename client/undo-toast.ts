export const UNDO_MS = 8000

export type UndoToast = { show: (text: string, onUndo: () => void) => void; hide: () => void }

export function createUndoToast(toast: HTMLElement, ms = UNDO_MS): UndoToast {
  let timer = 0
  let left = 0
  let started = 0
  const holds = new Set<string>()

  function hide(): void {
    clearTimeout(timer)
    holds.clear()
    toast.hidden = true
  }

  function run(wait: number): void {
    clearTimeout(timer)
    left = wait
    started = Date.now()
    if (holds.size === 0) timer = window.setTimeout(hide, wait)
  }

  function hold(reason: 'hover' | 'focus', held: boolean): void {
    if (toast.hidden) return
    if (held && holds.size === 0) {
      clearTimeout(timer)
      left = Math.max(0, left - (Date.now() - started))
    }
    if (held) holds.add(reason)
    else if (holds.delete(reason) && holds.size === 0) run(left)
  }

  toast.addEventListener('pointerenter', () => hold('hover', true))
  toast.addEventListener('pointerleave', () => hold('hover', false))
  toast.addEventListener('focusin', () => hold('focus', true))
  toast.addEventListener('focusout', () => hold('focus', false))

  return {
    hide,
    show(text, onUndo) {
      toast.querySelector('span')!.textContent = text
      toast.hidden = false
      run(ms)
      toast.querySelector('button')!.onclick = () => { hide(); onUndo() }
    },
  }
}
