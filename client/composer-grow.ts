import { isTouchLayout } from './shared'

const MAX_HEIGHT = 138
const COPIED = ['boxSizing', 'font', 'letterSpacing', 'lineHeight', 'padding', 'borderWidth', 'borderStyle', 'whiteSpace', 'wordBreak', 'overflowWrap', 'tabSize'] as const

let mirror: HTMLTextAreaElement | null = null

const sizesItself = (box: HTMLTextAreaElement): boolean =>
  (getComputedStyle(box) as CSSStyleDeclaration & { fieldSizing?: string }).fieldSizing === 'content'

function measuredHeight(box: HTMLTextAreaElement): number {
  mirror ??= Object.assign(document.createElement('textarea'), { rows: 1, tabIndex: -1 })
  mirror.setAttribute('aria-hidden', 'true')
  if (!mirror.isConnected) document.body.append(mirror)
  const style = getComputedStyle(box)
  for (const property of COPIED) mirror.style[property] = style[property]
  Object.assign(mirror.style, { position: 'fixed', top: '-10000px', left: '0', visibility: 'hidden', overflow: 'hidden', width: `${box.offsetWidth}px`, height: '0px' })
  mirror.value = box.value
  return mirror.scrollHeight
}

export function growComposer(box: HTMLTextAreaElement): void {
  if (sizesItself(box)) {
    if (box.style.height !== '') box.style.height = ''
    return
  }
  if (isTouchLayout()) {
    const height = `${Math.min(MAX_HEIGHT, measuredHeight(box))}px`
    if (box.style.height !== height) box.style.height = height
    return
  }
  box.style.height = ''
  box.style.height = `${Math.min(MAX_HEIGHT, box.scrollHeight)}px`
}
