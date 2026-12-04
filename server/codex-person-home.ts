import { lstat, mkdir, symlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { configDir } from './secrets'

const SHARED_ITEMS = ['auth.json', 'config.toml', 'AGENTS.md', 'skills'] as const
const SAFE_PERSON = /^[A-Za-z0-9_-]+$/

export type CodexFolders = { shared: string; people: string }

export function codexFolders(): CodexFolders {
  return { shared: resolve(process.env.CODEX_HOME || join(process.env.HOME || homedir(), '.codex')), people: resolve(configDir(), 'codex-people') }
}

export function codexPersonFor(userId: string | null, serverOwner: string | null): string | null {
  return userId !== null && userId !== serverOwner ? userId : null
}

const present = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false)

export async function ensurePersonCodexHome(person: string, folders: CodexFolders = codexFolders()): Promise<string | null> {
  if (!SAFE_PERSON.test(person)) return null
  const home = join(folders.people, person)
  await mkdir(home, { recursive: true, mode: 0o700 })
  for (const name of SHARED_ITEMS) {
    const source = join(folders.shared, name)
    if (!await present(source) || await present(join(home, name))) continue
    await symlink(source, join(home, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
  }
  return home
}
