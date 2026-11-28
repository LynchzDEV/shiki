import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(import.meta.dir, '../public/quiet.css'), 'utf8')
const block = (selector: string) => css.slice(css.indexOf(selector), css.indexOf('}', css.indexOf(selector)))

test("the ask card's header row keeps the design's 32px height instead of the chat's tall line height", () => {
  expect(block('.ask-row {')).toContain('line-height: normal')
})
