import { spirit, tag } from './bot-picker'
import { errorText, postJson, readRecord, type JsonRecord } from './shared'
import { readShape, type SpiritShape } from './spirit-shapes'

export type MadeLook = { kind: string; shape: SpiritShape; prompt: string }
type Options = { botId: string | null; palette: string; onUse: (look: MadeLook, bot: JsonRecord | null) => void }

const DESCRIPTION_MAX = 200
const EXAMPLES = ['a sleepy cat', 'a frog with a leaf hat', 'a little round ghost']
const SIZES: Array<[string, number]> = [['Big', 88], ['Chat', 32], ['Sidebar', 22]]

function part<K extends keyof HTMLElementTagNameMap>(name: K, className: string, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const element = tag(name, className)
  element.append(...children)
  return element
}

function action(className: string, label: string, run: () => void): HTMLButtonElement {
  const element = part('button', className, label)
  element.type = 'button'
  element.onclick = run
  return element
}

type Parts = { dialog: HTMLDialogElement; words: HTMLTextAreaElement; failure: HTMLParagraphElement; previews: HTMLDivElement; make: HTMLButtonElement; use: HTMLButtonElement }

function makerParts(run: () => void, keep: () => void): Parts {
  const dialog = Object.assign(part('dialog', 'cfg-confirm look-maker'), { id: 'look-maker' })
  dialog.setAttribute('aria-labelledby', 'look-maker-head')
  const words = Object.assign(tag('textarea', 'cfg-text look-maker-words'), { rows: 2, maxLength: DESCRIPTION_MAX, placeholder: 'Describe it in a few words' })
  words.setAttribute('aria-label', 'Describe your character')
  const failure = Object.assign(part('p', 'cfg-error look-maker-error'), { hidden: true })
  failure.setAttribute('role', 'alert')
  const previews = Object.assign(part('div', 'look-maker-previews'), { hidden: true })
  const make = action('cfg-confirm-primary', 'Make it', run)
  const use = Object.assign(action('cfg-confirm-primary', 'Use this', keep), { hidden: true })
  const chips = part('div', 'look-maker-chips', ...EXAMPLES.map(example => action('look-maker-chip', example, () => { words.value = example; words.focus() })))
  dialog.append(
    Object.assign(part('strong', 'cfg-confirm-head', 'Make one with AI'), { id: 'look-maker-head' }),
    part('p', 'cfg-confirm-body', 'Describe it in a few words. You can change its colour after.'),
    words, chips, failure, previews,
    part('div', 'cfg-confirm-actions', action('', 'Cancel', () => dialog.close()), make, use),
  )
  words.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); run() } })
  dialog.addEventListener('close', () => dialog.remove())
  return { dialog, words, failure, previews, make, use }
}

export function openLookMaker({ botId, palette, onUse }: Options): HTMLDialogElement {
  const { dialog, words, failure, previews, make, use } = makerParts(() => void run(), () => void keep())
  const forBot = botId === null ? {} : { botId }
  const showError = (message: string): void => { failure.textContent = message; failure.hidden = false }
  let made: MadeLook | null = null

  async function run(): Promise<void> {
    if (make.disabled) return
    const description = words.value.trim()
    if (description === '') { showError('Describe it in a few words.'); words.focus(); return }
    failure.hidden = true
    Object.assign(make, { disabled: true, textContent: 'Making…' })
    use.disabled = true
    make.setAttribute('aria-busy', 'true')
    const result = await postJson('/api/looks/make', { description, ...forBot })
    make.disabled = false
    use.disabled = false
    make.removeAttribute('aria-busy')
    const shape = readShape(result.data.shape)
    if (!result.ok || shape === null || typeof result.data.kind !== 'string') { make.textContent = made ? 'Try again' : 'Make it'; showError(errorText(result)); return }
    made = { kind: result.data.kind, shape, prompt: description }
    make.textContent = 'Try again'
    use.hidden = false
    previews.hidden = false
    previews.replaceChildren(...SIZES.map(([label, size]) => part('figure', 'look-maker-preview', spirit({ kind: made!.kind, palette, shape }, size, { state: 'listening', track: '1' }), part('figcaption', '', label))))
  }

  async function keep(): Promise<void> {
    const chosen = made
    if (chosen === null) return
    use.disabled = make.disabled = true
    const result = await postJson('/api/looks', { shape: chosen.shape, prompt: chosen.prompt, ...forBot })
    use.disabled = make.disabled = false
    if (!result.ok) { showError(errorText(result)); return }
    const bot = readRecord(result.data.bot)
    onUse(chosen, typeof bot.id === 'string' ? bot : null)
    dialog.close()
  }

  document.body.append(dialog)
  dialog.showModal()
  words.focus()
  return dialog
}
