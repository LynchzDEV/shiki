import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { safeRepoPath } from './projects'
import { isPlainRepoName } from './repo-names'

export const DISCOVERY_DEPTH = 3
export const DISCOVERY_MAX_REPOS = 200
export const DISCOVERY_MAX_FOLDERS = 2000
export const DISCOVERY_BUDGET_MS = 3000

export type FoundRepo = { name: string; path: string }
export type DiscoveryOptions = { home?: string; depth?: number; maxRepos?: number; maxFolders?: number; budgetMs?: number; now?: () => number }

const SKIPPED = new Set(['node_modules', 'vendor'])

const isRepo = (dir: string): Promise<boolean> => lstat(join(dir, '.git')).then(() => true, () => false)

export async function discoverRepos(root: string, options: DiscoveryOptions = {}): Promise<{ repos: FoundRepo[]; truncated: boolean }> {
  const { home = homedir(), depth = DISCOVERY_DEPTH, maxRepos = DISCOVERY_MAX_REPOS, maxFolders = DISCOVERY_MAX_FOLDERS, budgetMs = DISCOVERY_BUDGET_MS, now = Date.now } = options
  const realHome = await realpath(home).catch(() => home)
  const top = await realpath(root).catch(() => null)
  if (top === null) return { repos: [], truncated: false }
  const start = now()
  let visited = 1
  const offered = (repos: FoundRepo[]) => repos.filter(repo => safeRepoPath(repo.path, realHome)).sort((a, b) => a.name.localeCompare(b.name))
  if (await isRepo(top)) return { repos: offered([{ name: basename(top), path: top }]), truncated: false }
  const found: FoundRepo[] = []
  const queue = [{ dir: top, level: 0 }]
  const outOfRoom = () => visited >= maxFolders || now() - start > budgetMs
  let truncated = false
  walk: while (queue.length > 0) {
    const { dir, level } = queue.shift()!
    if (outOfRoom()) { truncated = true; break }
    visited++
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || SKIPPED.has(entry.name) || !isPlainRepoName(entry.name)) continue
      if (outOfRoom()) { truncated = true; break walk }
      const path = join(dir, entry.name)
      visited++
      if (!(await isRepo(path))) {
        if (level + 1 < depth) queue.push({ dir: path, level: level + 1 })
        continue
      }
      if (found.length >= maxRepos) { truncated = true; break walk }
      found.push({ name: path.slice(top.length + 1), path })
    }
  }
  return { repos: offered(found), truncated }
}
