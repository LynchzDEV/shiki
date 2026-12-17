import { composerPieces } from './chat-view'
import type { SpiritLook } from './spirit-shapes'

export type Mentionable = { insert: string; bot?: { look: SpiritLook } }
type Sources = () => { mentions: readonly Mentionable[]; commands: readonly string[] }

function spirit(look: SpiritLook): HTMLElement {
  const face = document.createElement('shiki-spirit')
  for (const [name, value] of Object.entries({ kind: look.kind, palette: look.palette, size: '18', state: 'idle', 'aria-hidden': 'true' })) face.setAttribute(name, value)
  return face
}

function mark(text: string, mention: Mentionable | undefined, faces: Map<string, HTMLElement[]>): HTMLElement {
  const span = document.createElement('span')
  span.className = mention === undefined ? 'mark mark-command' : 'mark mark-mention'
  const look = mention?.bot?.look
  if (look !== undefined) span.style.setProperty('--tone', `var(--tone-${look.palette})`)
  if (look === undefined) {
    span.textContent = text
    return span
  }
  const at = document.createElement('span')
  at.className = 'mark-at'
  at.append('@', faces.get(`${look.kind}:${look.palette}`)?.shift() ?? spirit(look))
  span.append(at, text.slice(1))
  return span
}

export function markedText(text: string, mentions: readonly Mentionable[], commands: readonly string[]): Array<string | HTMLElement> {
  return composerPieces(text, mentions, commands, false).map(piece => piece.mention === undefined && piece.command !== true ? piece.text : mark(piece.text, piece.mention, new Map()))
}

export function markComposer(message: HTMLTextAreaElement, marks: HTMLElement, sources: Sources): () => void {
  const field = marks.parentElement!
  let owner = Object.getPrototypeOf(message) as object
  while (Object.getOwnPropertyDescriptor(owner, 'value')?.set === undefined) owner = Object.getPrototypeOf(owner) as object
  const nativeValue = Object.getOwnPropertyDescriptor(owner, 'value')!
  const paint = (): void => {
    const { mentions, commands } = sources()
    const pieces = composerPieces(message.value, mentions, commands)
    const marked = pieces.some(piece => piece.mention !== undefined || piece.command === true)
    field.classList.toggle('marked', marked)
    const faces = new Map<string, HTMLElement[]>()
    for (const face of marks.querySelectorAll('shiki-spirit')) {
      const key = `${face.getAttribute('kind')}:${face.getAttribute('palette')}`
      faces.set(key, [...faces.get(key) ?? [], face as HTMLElement])
    }
    marks.replaceChildren(...(marked ? pieces.map(piece => piece.mention === undefined && piece.command !== true ? piece.text : mark(piece.text, piece.mention, faces)) : []), '\n')
    marks.style.right = `${message.offsetWidth - message.clientWidth}px`
    marks.scrollTop = message.scrollTop
  }
  Object.defineProperty(message, 'value', {
    configurable: true,
    get: () => nativeValue.get!.call(message),
    set: (text: string) => { nativeValue.set!.call(message, text); paint() },
  })
  message.addEventListener('input', paint)
  message.addEventListener('scroll', () => { marks.scrollTop = message.scrollTop })
  return paint
}
