import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, resolve, sep } from 'node:path'
import { currentTeam } from './gate'

export async function realHome(): Promise<string> {
  return realpath(homedir()).catch(() => homedir())
}

export type ChatHomeStatus =
  | { ok: true; path: string; source: 'config' | 'derived' }
  | { ok: false; reason: 'none' }

export function sharedRoot(paths: readonly string[]): string | null {
  const absolute = paths.filter(path => path.startsWith('/')).map(path => resolve(path).split(sep).filter(Boolean))
  if (absolute.length === 0) return null
  const shared: string[] = []
  for (let index = 0; index < absolute[0]!.length; index += 1) {
    const part = absolute[0]![index]
    if (!absolute.every(parts => parts[index] === part)) break
    shared.push(part!)
  }
  return `/${shared.join('/')}`
}

export function underHome(path: string, home: string): boolean {
  const normalized = resolve(path)
  return normalized !== resolve(home) && normalized.startsWith(`${resolve(home)}/`)
}

function biggestGroup(paths: readonly string[], home: string): string[] {
  const groups = new Map<string, string[]>()
  for (const path of paths) {
    const top = resolve(path).slice(resolve(home).length + 1).split(sep)[0]!
    groups.set(top, [...groups.get(top) ?? [], path])
  }
  const [, biggest] = [...groups].sort(([a, left], [b, right]) => right.length - left.length || a.localeCompare(b))[0]!
  return biggest
}

export function chatHome(config: { chatHome: string | null }, known: readonly string[], home: string, team = currentTeam()?.mode().on === true): ChatHomeStatus {
  if (config.chatHome !== null && underHome(config.chatHome, home)) return { ok: true, path: resolve(config.chatHome), source: 'config' }
  if (team) return { ok: false, reason: 'none' }
  const candidates = [...new Set(known.filter(path => isAbsolute(path) && underHome(path, home)))]
  if (candidates.length === 0) return { ok: false, reason: 'none' }
  const derived = sharedRoot(candidates)
  return { ok: true, path: derived !== null && underHome(derived, home) ? derived : sharedRoot(biggestGroup(candidates, home))!, source: 'derived' }
}
