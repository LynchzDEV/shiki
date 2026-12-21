import { isTouchLayout } from './shared'

const MAX_HEIGHT = 138
const ONE_LINE = 40
const COPIED = ['boxSizing', 'font', 'letterSpacing', 'lineHeight', 'padding', 'borderWidth', 'borderStyle', 'whiteSpace', 'wordBreak', 'overflowWrap', 'tabSize'] as const

let mirror: HTMLTextAreaElement | null = null

export type ComposerSpace = { current: number; spare: number; overflow: number }

export const composerRoom = (space: ComposerSpace): number =>
  Math.max(ONE_LINE, Math.min(MAX_HEIGHT, space.current + space.spare - space.overflow))

const sizesItself = (box: HTMLTextAreaElement): boolean =>
  (getComputedStyle(box) as CSSStyleDeclaration & { fieldSizing?: string }).fieldSizing === 'content'

function measuredHeight(box: HTMLTextAreaElement, text = box.value): number {
  mirror ??= Object.assign(document.createElement('textarea'), { rows: 1, tabIndex: -1 })
  mirror.setAttribute('aria-hidden', 'true')
  if (!mirror.isConnected) document.body.append(mirror)
  const style = getComputedStyle(box)
  for (const property of COPIED) mirror.style[property] = style[property]
  Object.assign(mirror.style, { position: 'fixed', top: '-10000px', left: '0', visibility: 'hidden', overflow: 'hidden', width: `${box.offsetWidth}px`, height: '0px' })
  mirror.value = text
  return mirror.scrollHeight
}

function spaceAround(box: HTMLTextAreaElement): ComposerSpace {
  const stage = box.closest('.chat-container')?.querySelector<HTMLElement>(':scope > .stage')
  const area = box.closest('.composer-area')
  const canvas = box.closest('.canvas')
  if (!stage || !area || !canvas) return { current: MAX_HEIGHT, spare: 0, overflow: 0 }
  const style = getComputedStyle(stage)
  return {
    current: box.offsetHeight,
    spare: Math.max(0, stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)),
    overflow: Math.max(0, area.getBoundingClientRect().bottom - canvas.getBoundingClientRect().bottom),
  }
}

function keepCaretInView(box: HTMLTextAreaElement): void {
  if (document.activeElement !== box || box.scrollHeight <= box.clientHeight) return
  const style = getComputedStyle(box)
  const caretBottom = measuredHeight(box, box.value.slice(0, box.selectionEnd)) - parseFloat(style.paddingBottom)
  const lowest = caretBottom - box.clientHeight + parseFloat(style.paddingBottom)
  const highest = caretBottom - parseFloat(style.lineHeight) - parseFloat(style.paddingTop)
  box.scrollTop = Math.min(Math.max(box.scrollTop, lowest), Math.max(lowest, highest))
}

const setStyle = (box: HTMLTextAreaElement, property: 'height' | 'maxHeight', value: string): void => {
  if (box.style[property] !== value) box.style[property] = value
}

export function growComposer(box: HTMLTextAreaElement): void {
  const native = sizesItself(box)
  if (!native && !isTouchLayout()) {
    setStyle(box, 'maxHeight', '')
    box.style.height = ''
    box.style.height = `${Math.min(MAX_HEIGHT, box.scrollHeight)}px`
    return
  }
  const room = composerRoom(spaceAround(box))
  setStyle(box, 'maxHeight', `${room}px`)
  setStyle(box, 'height', native ? '' : `${Math.min(room, measuredHeight(box))}px`)
  keepCaretInView(box)
}
