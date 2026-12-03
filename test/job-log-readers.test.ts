import { expect, test } from 'bun:test'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const RAW_READERS = ['jobs.ts', 'log-redaction.ts']

async function serverFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const nested = await Promise.all(entries.map(entry => entry.isDirectory() ? serverFiles(join(dir, entry.name)) : Promise.resolve(entry.name.endsWith('.ts') ? [join(dir, entry.name)] : [])))
  return nested.flat()
}

test('job output that leaves the server is read through the redacting reader', async () => {
  const root = join(import.meta.dir, '..', 'server')
  const offenders: string[] = []
  for (const file of await serverFiles(root)) {
    if (RAW_READERS.includes(file.slice(root.length + 1))) continue
    if ((await readFile(file, 'utf8')).includes('readLogFile(')) offenders.push(file.slice(root.length + 1))
  }
  expect(offenders, 'use readRedactedLog from server/log-redaction.ts so account codes never reach people, prompts or files').toEqual([])
})
