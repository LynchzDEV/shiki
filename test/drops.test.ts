import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import * as crypto from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { shownDropName } from '../server/drop-name'

import {
  MAX_DROP_BYTES,
  MTIME_TOLERANCE_MS,
  checkDropSize,
  findOriginalFile,
  safeDropName,
  saveDroppedCopy,
  spotlightQuery,
} from '../server/drops'
import type { DroppedFileMeta } from '../server/drops'

const META = { name: 'report.txt', size: 10, lastModified: 1_700_000_000_000 }

function statByPath(entries: Record<string, { size: number; mtimeMs: number } | null>) {
  return async (path: string) => entries[path] ?? null
}

describe('findOriginalFile', () => {
  test('returns null off darwin without touching mdfind', async () => {
    const result = await findOriginalFile(META, {
      platform: 'linux',
      runMdfind: async () => {
        throw new Error('must not run')
      },
    })
    expect(result).toBeNull()
  })

  test('returns the single exact match', async () => {
    const result = await findOriginalFile(META, {
      platform: 'darwin',
      runMdfind: async () => ['/Users/x/report.txt'],
      statSize: statByPath({ '/Users/x/report.txt': { size: 10, mtimeMs: META.lastModified } }),
    })
    expect(result).toBe('/Users/x/report.txt')
  })

  test('passes the full meta to the mdfind runner', async () => {
    const seen: DroppedFileMeta[] = []
    const result = await findOriginalFile(META, {
      platform: 'darwin',
      runMdfind: async (meta) => {
        seen.push(meta)
        return []
      },
    })
    expect(result).toBeNull()
    expect(seen).toHaveLength(1)
    expect(seen[0]?.name).toBe(META.name)
    expect(seen[0]?.size).toBe(META.size)
  })

  test('returns null when two candidates survive', async () => {
    const entry = { size: 10, mtimeMs: META.lastModified }
    const result = await findOriginalFile(META, {
      platform: 'darwin',
      runMdfind: async () => ['/Users/x/report.txt', '/Users/y/report.txt'],
      statSize: statByPath({ '/Users/x/report.txt': entry, '/Users/y/report.txt': entry }),
    })
    expect(result).toBeNull()
  })

  test('returns null on a basename mismatch', async () => {
    const result = await findOriginalFile(META, {
      platform: 'darwin',
      runMdfind: async () => ['/Users/x/other.txt'],
      statSize: statByPath({ '/Users/x/other.txt': { size: 10, mtimeMs: META.lastModified } }),
    })
    expect(result).toBeNull()
  })

  test('returns null on a size mismatch', async () => {
    const result = await findOriginalFile(META, {
      platform: 'darwin',
      runMdfind: async () => ['/Users/x/report.txt'],
      statSize: statByPath({ '/Users/x/report.txt': { size: 11, mtimeMs: META.lastModified } }),
    })
    expect(result).toBeNull()
  })

  test('returns null when mtime drifts beyond tolerance', async () => {
    const result = await findOriginalFile(META, {
      platform: 'darwin',
      runMdfind: async () => ['/Users/x/report.txt'],
      statSize: statByPath({
        '/Users/x/report.txt': { size: 10, mtimeMs: META.lastModified + MTIME_TOLERANCE_MS + 1 },
      }),
    })
    expect(result).toBeNull()
  })

  test('returns null when mdfind rejects', async () => {
    const result = await findOriginalFile(META, {
      platform: 'darwin',
      runMdfind: async () => {
        throw new Error('mdfind exploded')
      },
    })
    expect(result).toBeNull()
  })
})

describe('spotlightQuery', () => {
  test('escapes backslashes and quotes into a size-scoped query', () => {
    expect(spotlightQuery({ name: 'it\'s "x" \\ y.txt', size: 3, lastModified: 0 })).toBe(
      'kMDItemFSName == "it\'s \\"x\\" \\\\ y.txt" && kMDItemFSSize == 3',
    )
  })
})

describe('checkDropSize', () => {
  test('allows at and under the limit, rejects over', () => {
    expect(checkDropSize(0)).toBe(true)
    expect(checkDropSize(MAX_DROP_BYTES)).toBe(true)
    expect(checkDropSize(MAX_DROP_BYTES + 1)).toBe(false)
  })
})

describe('safeDropName', () => {
  test('strips path components and control characters', () => {
    expect(safeDropName('../../x')).toBe('x')
    expect(safeDropName('a/b.txt')).toBe('b.txt')
    expect(safeDropName('re\x00port.txt')).toBe('report.txt')
    expect(safeDropName('')).toBe('drop')
    expect(safeDropName('..')).toBe('drop')
    expect(safeDropName('  ')).toBe('drop')
  })
})

describe('saveDroppedCopy', () => {
  const tempDirs: string[] = []

  function makeDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), 'mc-drops-')).then((dir) => {
      tempDirs.push(dir)
      return join(dir, 'drops')
    })
  }

  afterAll(async () => {
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
  })

  test('writes the bytes and returns a path inside the given dir', async () => {
    const dir = await makeDir()
    const bytes = new TextEncoder().encode('drop payload')
    const path = await saveDroppedCopy('note.txt', bytes, dir)
    expect(path.startsWith(dir + '/')).toBe(true)
    expect(basename(path)).toMatch(/^[0-9a-f]{8}-note\.txt$/)
    expect(await readFile(path, 'utf8')).toBe('drop payload')
  })

  test('two copies with the same name are both kept, and both show that name', async () => {
    const dir = await makeDir()
    const bytes = new TextEncoder().encode('drop payload')
    const first = await saveDroppedCopy('note.txt', bytes, dir)
    const second = await saveDroppedCopy('note.txt', bytes, dir)
    expect(second).not.toBe(first)
    expect([first, second].map(path => shownDropName(path))).toEqual(['note.txt', 'note.txt'])
    expect(await readFile(first, 'utf8')).toBe('drop payload')
  })

  test('a copy never overwrites a file already there, even if the random prefix repeats', async () => {
    const dir = await makeDir()
    const repeat = spyOn(crypto, 'randomBytes').mockImplementation(() => Buffer.from('0a1b2c3d', 'hex'))
    try {
      const first = await saveDroppedCopy('shot.png', new TextEncoder().encode('old'), dir)
      await expect(saveDroppedCopy('shot.png', new TextEncoder().encode('new'), dir)).rejects.toThrow()
      expect(await readFile(first, 'utf8')).toBe('old')
    } finally {
      repeat.mockRestore()
    }
  })

  test('a name freed by deleting a copy is not given to the next copy', async () => {
    const dir = await makeDir()
    const first = await saveDroppedCopy('shot.png', new TextEncoder().encode('old'), dir)
    await rm(first)
    expect(await saveDroppedCopy('shot.png', new TextEncoder().encode('new'), dir)).not.toBe(first)
  })

  test('writes the copy with mode 0o600', async () => {
    const dir = await makeDir()
    const path = await saveDroppedCopy('note.txt', new TextEncoder().encode('x'), dir)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  test('sanitizes hostile names', async () => {
    const dir = await makeDir()
    const path = await saveDroppedCopy('../evil/name\x01.txt', new TextEncoder().encode('x'), dir)
    expect(dirname(path)).toBe(dir)
    expect(shownDropName(path)).toBe('name.txt')
  })

  test('a long name is shortened under the file-name limit and keeps its extension, even on a collision', async () => {
    const dir = await makeDir()
    for (const name of [`${'x'.repeat(300)}.pdf`, `${'ก'.repeat(120)}.pdf`]) {
      const first = await saveDroppedCopy(name, new TextEncoder().encode('x'), dir)
      const second = await saveDroppedCopy(name, new TextEncoder().encode('x'), dir)
      expect(second).not.toBe(first)
      for (const path of [first, second]) {
        expect(Buffer.byteLength(basename(path))).toBeLessThanOrEqual(255)
        expect(path.endsWith('.pdf')).toBe(true)
      }
    }
  })

  test('a file with no name is saved as drop', async () => {
    const dir = await makeDir()
    const path = await saveDroppedCopy(undefined, new TextEncoder().encode('x'), dir)
    expect(dirname(path)).toBe(dir)
    expect(shownDropName(path)).toBe('drop')
  })
})

describe('shownDropName', () => {
  test('drops the unique prefix of a stored drop and leaves every other name alone', () => {
    expect(shownDropName('/c/drops/u-2/0a1b2c3d-Q3 report.pdf')).toBe('Q3 report.pdf')
    expect(shownDropName('/c/drops/0a1b2c3d-shot.png')).toBe('shot.png')
    expect(shownDropName('/c/drops/u-2/notes.pdf')).toBe('notes.pdf')
    expect(shownDropName('/home/a/Desktop/0a1b2c3d-shot.png')).toBe('0a1b2c3d-shot.png')
    expect(shownDropName('0a1b2c3d-shot.png')).toBe('0a1b2c3d-shot.png')
    expect(shownDropName('/home/a/project/')).toBe('project')
  })
})
