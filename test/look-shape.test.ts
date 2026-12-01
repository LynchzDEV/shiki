import { describe, expect, test } from 'bun:test'
import { checkPath, checkShape, shapeKind } from '../server/look-shape'

const CAT = {
  d: 'M50 30C72 30 86 46 86 66C86 84 70 92 50 92C30 92 14 84 14 66C14 46 28 30 50 30Z',
  f: [50, 64], e: 11, es: 1, spec: [36, 44],
  parts: [
    { d: 'M20 50L26 18L44 34Z', fill: 'base', behind: true },
    { d: 'M80 50L74 18L56 34Z', fill: 'base', behind: true },
    { d: 'M44 76Q50 80 56 76', fill: 'ink' },
  ],
}

const BUILT_IN_BODIES = [
  'M50 33C73 33 88 50 88 68C88 84 72 92 50 92C28 92 12 84 12 68C12 50 27 33 50 33Z',
  'M50 38C72 38 87 52 87 68C87 84 71 92 50 92C29 92 13 84 13 68C13 52 28 38 50 38Z',
  'M27 92C14 92 7 84 9 75C3 68 7 56 19 56C18 43 32 35 44 40C49 29 67 28 73 42C86 41 95 53 90 64C97 71 92 92 77 92Z',
  'M37 18H63Q72 18 72 27V81Q72 90 63 90H37Q28 90 28 81V27Q28 18 37 18Z',
  'M50 12Q61 41 88 52Q61 63 50 92Q39 63 12 52Q39 41 50 12Z',
  'M50 14C73 14 87 34 87 59C87 82 71 94 50 94C29 94 13 82 13 59C13 34 27 14 50 14Z',
  'M50 14C56 14 60 18 64 25L86 66C92 78 86 91 72 91H28C14 91 8 78 14 66L36 25C40 18 44 14 50 14Z',
  'M50 43C71 43 85 56 85 72C85 87 70 94 50 94C30 94 15 87 15 72C15 56 29 43 50 43Z',
  'M33 80q8.5 6 17 0q8.5 6 17 0',
]

describe('checkPath', () => {
  test.each(BUILT_IN_BODIES)('accepts the built-in path %s', d => {
    expect(checkPath(d)).toBeNull()
  })

  test.each([
    ['markup', '<script>alert(1)</script>'],
    ['a quote breaking out of an attribute', 'M10 10"><svg onload=alert(1)>'],
    ['javascript:', 'javascript:alert(1)'],
    ['url(', 'M10 10 url(#x)'],
    ['an arc', 'M10 10A5 5 0 0 1 20 20Z'],
    ['an exponent', 'M1e1 10L20 20'],
    ['NaN', 'M NaN 10'],
    ['Infinity', 'M Infinity 10'],
    ['a path not starting with M', 'L10 10L20 20'],
    ['an empty path', ''],
    ['a leftover number', 'M10 10L20'],
    ['a number after Z', 'M10 10L20 20Z 5'],
    ['an absolute point out of the box', 'M10 10L101 20'],
    ['a negative point', 'M10 10L-1 20'],
    ['relative steps that drift out', 'M90 50l6 0l6 0'],
    ['an H step out of the box', 'M10 10H120'],
    ['a relative v step out', 'M10 90v20'],
    ['an S reflection pushed out', 'M50 50C50 50 60 50 2 50S50 50 60 50'],
    ['a T reflection pushed out', 'M50 50Q50 50 2 50T60 50'],
    ['a relative step after Z from the subpath start', 'M95 95L90 90L95 90Zl10 0'],
    ['a control point out of the box', 'M10 10C200 10 50 50 60 60'],
  ])('refuses %s', (_why, d) => {
    expect(checkPath(d)).not.toBeNull()
  })

  test('implicit L after M and repeated commands are fine', () => {
    expect(checkPath('M10 10 20 20 30 10Z')).toBeNull()
    expect(checkPath('m10 10 5 5 5 -5z')).toBeNull()
    expect(checkPath('M10 10C10 20 20 20 20 10 30 0 40 0 40 10')).toBeNull()
  })

  test('relative after Z measures from the subpath start, so this stays inside', () => {
    expect(checkPath('M10 10L98 10L98 98Zl5 5')).toBeNull()
  })

  test('caps length and number count', () => {
    expect(checkPath('M10 10' + 'L20 20'.repeat(120))).not.toBeNull()
    expect(checkPath('M1 1' + ' 2 2'.repeat(80))).not.toBeNull()
  })
})

describe('checkShape', () => {
  test('accepts the mockup cat', () => {
    expect(checkShape(CAT)).toEqual(CAT as never)
  })

  test.each([
    ['extra keys', { ...CAT, onload: 'x' }],
    ['an extra part key', { ...CAT, parts: [{ ...CAT.parts[0], style: 'x' }] }],
    ['four parts', { ...CAT, parts: [...CAT.parts, CAT.parts[0]] }],
    ['an unknown fill', { ...CAT, parts: [{ d: 'M10 10L20 20Z', fill: 'url(#x)' }] }],
    ['a face out of range', { ...CAT, f: [10, 50] }],
    ['eyes too wide', { ...CAT, e: 30 }],
    ['an eye scale too big', { ...CAT, es: 3 }],
    ['a NaN number', { ...CAT, e: Number.NaN }],
    ['Infinity', { ...CAT, es: Number.POSITIVE_INFINITY }],
    ['a body with markup', { ...CAT, d: '<path/>' }],
    ['a part out of the box', { ...CAT, parts: [{ d: 'M10 10L200 20Z', fill: 'ink' }] }],
    ['not an object', 'M10 10'],
  ])('refuses %s', (_why, raw) => {
    expect(() => checkShape(raw)).toThrow()
  })

  test('shapeKind is c- and 16 hex characters, and key order does not change it', () => {
    const kind = shapeKind(checkShape(CAT))
    expect(kind).toMatch(/^c-[0-9a-f]{16}$/)
    const reordered = { parts: CAT.parts.map(({ fill, d, behind }) => ({ fill, ...(behind === undefined ? {} : { behind }), d })), spec: CAT.spec, es: CAT.es, e: CAT.e, f: CAT.f, d: CAT.d }
    expect(shapeKind(checkShape(reordered))).toBe(kind)
    expect(shapeKind(checkShape({ ...CAT, e: 12 }))).not.toBe(kind)
  })
})
