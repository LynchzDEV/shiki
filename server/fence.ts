const FENCE_TAG = /<(?=\s*\/\s*(?:external|message|answer)|\s*(?:external|message|answer)(?:[\s>\/]|$))/gi
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu
const ATTR_UNSAFE = /["<>&\r\n]/g
const HIGH_SURROGATE = /[\uD800-\uDBFF]$/
const MAX_ATTR = 120

const visible = (text: string) => text.normalize('NFKC').replace(INVISIBLE, '')
const has = (pattern: RegExp, text: string) => text.search(pattern) !== -1

export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  return HIGH_SURROGATE.test(cut) ? cut.slice(0, -1) : cut
}

function escapeLookAlikes(text: string, unsafe: RegExp, replacement: string): string {
  const escaped = text.toWellFormed().replace(unsafe, replacement)
  return has(unsafe, visible(escaped)) ? visible(escaped).replace(unsafe, replacement) : escaped
}

export function fenceText(body: string): string {
  return escapeLookAlikes(body, FENCE_TAG, '<\\')
}

export function fenceAttr(value: string): string {
  return clip(escapeLookAlikes(value, ATTR_UNSAFE, '_'), MAX_ATTR)
}
