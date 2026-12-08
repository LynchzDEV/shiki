import type { Ask } from './ask-block'

export type QuestionCardHandle = { element: HTMLElement; setOpen(open: boolean): void }
export type QuestionCardOptions = {
  picked?: string
  send(text: string): Promise<boolean>
  canSend(): boolean
  onSettled(): void
  register(handle: QuestionCardHandle): void
}

const SEND_FAILED = 'Couldn’t send. Try again.'

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), { className, textContent: text })
}

function choiceButton(choice: string, picked: boolean): HTMLButtonElement {
  const button = element('button', picked ? 'question-choice picked' : 'question-choice', choice)
  button.type = 'button'
  if (picked) button.insertAdjacentHTML('afterbegin', '<svg aria-hidden="true"><use href="#check-icon"/></svg>')
  return button
}

function answerRow(hasChoices: boolean): { row: HTMLElement; box: HTMLInputElement; submit: HTMLButtonElement } {
  const row = element('div', 'question-other')
  const box = element('input', 'question-input')
  box.type = 'text'
  box.setAttribute('aria-label', 'Your answer')
  box.placeholder = hasChoices ? 'Something else…' : 'Type your answer…'
  const submit = element('button', 'pill question-send', 'Send')
  submit.type = 'button'
  row.append(box, submit)
  return { row, box, submit }
}

export function questionCard(ask: Ask, options: QuestionCardOptions): QuestionCardHandle {
  const answered = options.picked !== undefined
  const card = element('section', answered ? 'question-card answered' : 'question-card')
  card.setAttribute('aria-label', 'Question')
  card.append(element('p', 'question-text', ask.question))
  const buttons = ask.choices.map(choice => choiceButton(choice, choice === options.picked))
  if (buttons.length > 0) {
    const list = element('div', 'question-choices')
    list.append(...buttons)
    card.append(list)
  }
  const { row, box, submit } = answerRow(buttons.length > 0)
  card.append(row)
  if (answered && options.picked !== '' && !ask.choices.includes(options.picked!)) card.append(element('p', 'question-answer', `Answered: ${options.picked}`))
  const error = element('p', 'question-error', SEND_FAILED)
  error.hidden = true
  card.append(error)

  let open = false
  let sending = false
  const controls = [...buttons, box, submit]
  const paint = (): void => { for (const control of controls) control.disabled = answered || sending || !open }
  const answer = async (text: string): Promise<void> => {
    const trimmed = text.trim()
    if (trimmed === '' || answered || sending || !open || !options.canSend()) return
    sending = true
    error.hidden = true
    card.classList.add('sending')
    paint()
    const sent = await options.send(trimmed)
    sending = false
    card.classList.remove('sending')
    error.hidden = sent
    paint()
    options.onSettled()
  }
  buttons.forEach((button, index) => { button.onclick = () => void answer(ask.choices[index]!) })
  submit.onclick = () => void answer(box.value)
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
    event.preventDefault()
    void answer(box.value)
  })
  paint()
  return { element: card, setOpen: (next) => { open = next; paint() } }
}
