const FENCE_TAG = /<(?=\s*\/?\s*(?:external|message|answer))/gi
const INVISIBLE = /[­᠎​-‏⁠-⁤﻿]/g
const ATTR_UNSAFE = /["<>&\r\n]/g
const HIGH_SURROGATE = /[\uD800-\uDBFF]$/
const MAX_ATTR = 120

const visible = (text: string) => text.toWellFormed().normalize('NFKC').replace(INVISIBLE, '')

export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  return HIGH_SURROGATE.test(cut) ? cut.slice(0, -1) : cut
}

export function fenceText(body: string): string {
  return visible(body).replace(FENCE_TAG, '<\\')
}

export function fenceAttr(value: string): string {
  return clip(visible(value).replace(ATTR_UNSAFE, '_'), MAX_ATTR)
}
