import { nextEngine } from '../server/next-engine'
import type { ChatAi } from './chat-ai-pick'

export type Limit = { resetsAt?: number }

export function limitText(limit: Limit, now = new Date()): string {
  if (limit.resetsAt === undefined) return 'Claude hit its usage limit.'
  const at = new Date(limit.resetsAt)
  const when = at.toDateString() === now.toDateString()
    ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : at.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  return `Claude hit its usage limit. Resets ${when}.`
}

const option = (value: string, text: string): HTMLOptionElement => Object.assign(document.createElement('option'), { value, textContent: text })

export function continueControls(ais: ChatAi[], ranOn: string, continueOn: (engine: string) => Promise<unknown>): HTMLElement[] {
  const next = ais.find(ai => ai.engine === nextEngine(ais.map(entry => entry.engine), ranOn))
  if (next === undefined) return []
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'continue-button', textContent: `Continue on ${next.name}` })
  const pick = Object.assign(document.createElement('select'), { className: 'continue-pick' })
  pick.setAttribute('aria-label', 'Pick another AI')
  const prompt = Object.assign(option('', 'Pick another AI'), { disabled: true, hidden: true, selected: true })
  pick.append(prompt, ...ais.filter(ai => ai.engine !== ranOn).map(ai => option(ai.engine, ai.name)))
  const go = (engine: string): void => {
    button.disabled = pick.disabled = true
    void continueOn(engine).finally(() => { button.disabled = pick.disabled = false; prompt.selected = true })
  }
  button.onclick = () => go(next.engine)
  pick.onchange = () => go(pick.value)
  return [button, pick]
}
