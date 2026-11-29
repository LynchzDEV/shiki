const UNIQUE_PREFIX = /^[0-9a-f]{8}-(?=.)/

export function shownDropName(path: string): string {
  const name = path.replace(/\/+$/, '').split('/').pop() || path
  return path.includes('/drops/') ? name.replace(UNIQUE_PREFIX, '') : name
}
