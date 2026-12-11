export function nextEngine(allowed: string[], current: string): string | null {
  const at = allowed.indexOf(current)
  const next = at === -1 ? allowed[0] : allowed[(at + 1) % allowed.length]
  return next === undefined || next === current ? null : next
}
