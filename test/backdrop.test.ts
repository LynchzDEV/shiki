import { expect, test } from 'bun:test'

Object.assign(globalThis, { document: { getElementById: () => null } })
const { dotColor } = await import('../client/backdrop')
Reflect.deleteProperty(globalThis, 'document')

test('light dots start from the design dot colour (--studio-dots) and still light up to the accent', () => {
  expect(dotColor(0, false)).toBe('rgb(207, 213, 227)')
  expect(dotColor(1, false)).toBe('rgb(128, 98, 189)')
})

test('dark dots are unchanged', () => {
  expect(dotColor(0, true)).toBe('rgb(59, 64, 76)')
  expect(dotColor(1, true)).toBe('rgb(165, 139, 226)')
})
