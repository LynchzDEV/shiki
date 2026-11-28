const FENCE_TAG = /<(?=\/?(external|message|answer))/gi
const ATTR_UNSAFE = /["<>&\r\n]/g
const MAX_ATTR = 120

export function fenceText(body: string): string {
  return body.replace(FENCE_TAG, '<\\')
}

export function fenceAttr(value: string): string {
  return value.replace(ATTR_UNSAFE, '_').slice(0, MAX_ATTR)
}
