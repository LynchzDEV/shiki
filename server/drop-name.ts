const UNIQUE_PREFIX = /^[0-9a-f]{8}-(?=.)/

export function shownDropName(path: string): string {
  const name = path.replace(/\/+$/, '').split('/').pop() || path
  return path.includes('/drops/') ? name.replace(UNIQUE_PREFIX, '') : name
}

export function shellQuote(path: string): string {
  if (/^[A-Za-z0-9_.\/~+=:@%,-]+$/.test(path)) return path
  return `'${path.replace(/'/g, "'\\''")}'`
}
