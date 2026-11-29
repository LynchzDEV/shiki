import { describe, expect, test } from 'bun:test'

import { hasHiddenChars, showHiddenChars } from '../server/hidden-chars'

describe('hidden characters', () => {
  test('controls, DEL, C1, bidi, format and line separators print as code points; newlines and tabs stay', () => {
    const text = 'a\rb\u001b[8mc\u007fd\u0085e‮f⁦g​h i j\nk\tl'
    expect(showHiddenChars(text)).toBe('a\\u{000D}b\\u{001B}[8mc\\u{007F}d\\u{0085}e\\u{202E}f\\u{2066}g\\u{200B}h\\u{2028}i\\u{2029}j\nk\tl')
    expect(hasHiddenChars(text)).toBe(true)
    expect(hasHiddenChars('Line one\n\tLine two, café 🚀')).toBe(false)
    expect(showHiddenChars('Line one\n\tLine two, café 🚀')).toBe('Line one\n\tLine two, café 🚀')
  })
})
