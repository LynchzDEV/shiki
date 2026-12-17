export function nextUntriedAi(allowed: string[], tried: string[], from: string): string | null {
  const start = allowed.indexOf(from) + 1
  for (let step = 0; step < allowed.length; step++) {
    const candidate = allowed[(start + step) % allowed.length]!
    if (!tried.includes(candidate)) return candidate
  }
  return null
}
