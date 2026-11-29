const HIDDEN = '(?![\\n\\t])[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]'
const anyHidden = new RegExp(HIDDEN, 'u')
const everyHidden = new RegExp(HIDDEN, 'gu')

export const hasHiddenChars = (text: string): boolean => anyHidden.test(text)

export const showHiddenChars = (text: string): string =>
  text.replace(everyHidden, char => `\\u{${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`)
