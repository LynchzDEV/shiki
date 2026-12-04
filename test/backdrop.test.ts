import { expect, test } from 'bun:test'

Object.assign(globalThis, { document: { getElementById: () => null } })
const { dotColor, dotPalette } = await import('../client/backdrop')
Reflect.deleteProperty(globalThis, 'document')

test('light dots start from the design dot colour (--studio-dots) and still light up to the accent', () => {
  expect(dotColor(0, false)).toBe('rgb(207, 213, 227)')
  expect(dotColor(1, false)).toBe('rgb(128, 98, 189)')
})

test('dark dots are unchanged', () => {
  expect(dotColor(0, true)).toBe('rgb(59, 64, 76)')
  expect(dotColor(1, true)).toBe('rgb(165, 139, 226)')
})

test('the palette steps evenly from the resting dot colour to the lit one, in both themes', () => {
  for (const dark of [false, true]) {
    const palette = dotPalette(dark)
    expect(palette.length).toBeGreaterThanOrEqual(32)
    expect([palette[0], palette.at(-1)]).toEqual([dotColor(0, dark), dotColor(1, dark)])
  }
})
