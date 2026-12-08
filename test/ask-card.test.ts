import { afterAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('')
Object.assign(globalThis, { window, document: window.document, KeyboardEvent: window.KeyboardEvent })
const { questionCard } = await import('../client/ask-card')
afterAll(() => { window.close(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document'); Reflect.deleteProperty(globalThis, 'KeyboardEvent') })

type Sent = { texts: string[]; settled: number; answer: (ok: boolean) => void }
const flush = async (): Promise<void> => { for (let index = 0; index < 4; index++) await new Promise(resolve => setTimeout(resolve, 0)) }

function build(choices: string[], options: { picked?: string; canSend?: () => boolean } = {}) {
  const sent: Sent = { texts: [], settled: 0, answer: () => {} }
  const handle = questionCard({ question: 'Which colour?', choices }, {
    ...(options.picked === undefined ? {} : { picked: options.picked }),
    send: (text) => { sent.texts.push(text); return new Promise<boolean>(resolve => { sent.answer = resolve }) },
    canSend: options.canSend ?? (() => true),
    onSettled: () => { sent.settled += 1 },
    register: () => {},
  })
  document.body.replaceChildren(handle.element)
  const card = handle.element
  return {
    handle, sent, card,
    buttons: () => [...card.querySelectorAll<HTMLButtonElement>('.question-choice')],
    box: () => card.querySelector<HTMLInputElement>('.question-other input')!,
    sendButton: () => card.querySelector<HTMLButtonElement>('.question-other button')!,
    controls: () => [...card.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')],
  }
}

const enter = (input: HTMLInputElement): void => { input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) }

describe('question card', () => {
  test('shows the question, one button per choice and a labelled text box last', () => {
    const { card, buttons, box } = build(['Red', 'Blue'])
    expect(card.querySelector('.question-text')!.textContent).toBe('Which colour?')
    expect(buttons().map(button => button.textContent)).toEqual(['Red', 'Blue'])
    expect(buttons().every(button => button.type === 'button')).toBe(true)
    expect(box().getAttribute('aria-label')).toBe('Your answer')
    expect(box().placeholder).toBe('Something else…')
    expect(card.lastElementChild!.matches('.question-error')).toBe(true)
    expect(card.querySelector('.question-other')!.previousElementSibling!.matches('.question-choices')).toBe(true)
  })

  test('without choices only the text box shows', () => {
    const { card, buttons, box } = build([])
    expect(buttons()).toEqual([])
    expect(card.querySelector('.question-choices')).toBeNull()
    expect(box().placeholder).toBe('Type your answer…')
  })

  test('is built closed and opens with setOpen(true)', () => {
    const { handle, controls } = build(['Red'])
    expect(controls().every(control => control.disabled)).toBe(true)
    handle.setOpen(true)
    expect(controls().every(control => !control.disabled)).toBe(true)
    handle.setOpen(false)
    expect(controls().every(control => control.disabled)).toBe(true)
  })

  test('a choice click sends its exact text once and disables everything while sending', async () => {
    const { handle, sent, card, buttons, controls } = build(['Red', 'Blue'])
    handle.setOpen(true)
    buttons()[1]!.click()
    buttons()[1]!.click()
    expect(sent.texts).toEqual(['Blue'])
    expect(card.classList.contains('sending')).toBe(true)
    expect(controls().every(control => control.disabled)).toBe(true)
    handle.setOpen(true)
    expect(controls().every(control => control.disabled)).toBe(true)
    sent.answer(true)
    await flush()
    expect(card.classList.contains('sending')).toBe(false)
    expect(sent.settled).toBe(1)
  })

  test('a failed send keeps the typed text, shows an error and lets the sync reopen it', async () => {
    const { handle, sent, card, box, controls } = build(['Red'])
    handle.setOpen(true)
    box().value = 'Green please'
    enter(box())
    expect(sent.texts).toEqual(['Green please'])
    handle.setOpen(false)
    sent.answer(false)
    await flush()
    expect(sent.settled).toBe(1)
    expect(box().value).toBe('Green please')
    const error = card.querySelector<HTMLElement>('.question-error')!
    expect(error.hidden).toBe(false)
    expect(error.textContent).toBe('Couldn’t send. Try again.')
    expect(controls().every(control => control.disabled)).toBe(true)
    handle.setOpen(true)
    expect(controls().every(control => !control.disabled)).toBe(true)
  })

  test('Enter and Send post the typed text; empty or blank text does not', () => {
    const { handle, sent, box, sendButton } = build([])
    handle.setOpen(true)
    box().value = '   '
    enter(box())
    sendButton().click()
    expect(sent.texts).toEqual([])
    box().value = ' Bob '
    sendButton().click()
    expect(sent.texts).toEqual(['Bob'])
  })

  test('nothing is posted when canSend says no', () => {
    const { handle, sent, buttons } = build(['Red'], { canSend: () => false })
    handle.setOpen(true)
    buttons()[0]!.click()
    expect(sent.texts).toEqual([])
  })

  test('an answered card highlights the picked choice and stays closed', () => {
    const { handle, card, buttons, controls } = build(['Red', 'Blue'], { picked: 'Blue' })
    expect(card.classList.contains('answered')).toBe(true)
    expect(buttons().map(button => button.classList.contains('picked'))).toEqual([false, true])
    expect(buttons()[1]!.querySelector('svg')).not.toBeNull()
    expect(card.querySelector('.question-answer')).toBeNull()
    handle.setOpen(true)
    expect(controls().every(control => control.disabled)).toBe(true)
  })

  test('an answer that is not a choice shows as Answered: text', () => {
    const { card, buttons } = build(['Red'], { picked: '<b>Purple</b>' })
    expect(buttons()[0]!.classList.contains('picked')).toBe(false)
    expect(card.querySelector('.question-answer')!.textContent).toBe('Answered: <b>Purple</b>')
    expect(card.querySelector('b')).toBeNull()
  })

  test('an earlier question with an empty pick shows no highlight and no answer line', () => {
    const { card, buttons } = build(['Red'], { picked: '' })
    expect(card.classList.contains('answered')).toBe(true)
    expect(buttons()[0]!.classList.contains('picked')).toBe(false)
    expect(card.querySelector('.question-answer')).toBeNull()
  })
})
