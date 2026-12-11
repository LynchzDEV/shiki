import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const TRANSCRIPT_SUFFIX = '.jsonl'

export async function liveClaudeSession(projectDir: string, since: number, taken: ReadonlySet<string>): Promise<string | null> {
  const names = await readdir(projectDir).catch(() => [])
  const found = await Promise.all(names.filter(name => name.endsWith(TRANSCRIPT_SUFFIX) && !taken.has(name.slice(0, -TRANSCRIPT_SUFFIX.length))).map(async (name) => {
    const info = await stat(join(projectDir, name)).catch(() => null)
    return info === null ? null : { id: name.slice(0, -TRANSCRIPT_SUFFIX.length), at: info.mtimeMs }
  }))
  const newest = found.filter((entry): entry is { id: string; at: number } => entry !== null && entry.at >= since).sort((a, b) => b.at - a.at)[0]
  return newest?.id ?? null
}
