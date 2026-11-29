import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(import.meta.dir, '../public/quiet.css'), 'utf8')
const block = (selector: string) => css.slice(css.indexOf(selector), css.indexOf('}', css.indexOf(selector)))

test('a long dialog result, such as a server offering hundreds of tools, scrolls instead of growing the dialog', () => {
  expect(block('.ta-result {')).toContain('max-height: 168px')
  expect(block('.ta-result {')).toContain('overflow-y: auto')
})
