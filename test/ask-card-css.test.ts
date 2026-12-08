import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(import.meta.dir, '../public/quiet.css'), 'utf8')
const block = (selector: string) => css.slice(css.indexOf(selector), css.indexOf('}', css.indexOf(selector)))

test("the ask card's header row keeps the design's 32px height instead of the chat's tall line height", () => {
  expect(block('.ask-row {')).toContain('line-height: normal')
})

test('the chat question card has its own classes, apart from the bot-ask card', () => {
  for (const selector of ['.question-card {', '.question-choice {', '.question-other {', '.question-card.sending {', '.question-card.answered .question-other {', '.question-choice.picked {', '.question-error {']) expect(css).toContain(selector)
})
