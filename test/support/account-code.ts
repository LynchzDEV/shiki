import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createClaudeAccounts } from '../../server/claude-accounts'
import type { InstalledPlugin } from '../../server/plugins/store'
import { pluginSource } from '../../server/queue-source'

export async function withAccountCode<T>(code: string, work: () => Promise<T>): Promise<T> {
  return withConfigDir(dir => createClaudeAccounts(dir).add('palm', code), work)
}

export const ACCOUNTS_FILE = 'claude-accounts.json'

export async function withUnreadableAccounts<T>(work: (dir: string) => Promise<T>): Promise<T> {
  let made = ''
  return withConfigDir(async dir => { made = dir; await writeFile(join(dir, ACCOUNTS_FILE), '{not json') }, () => work(made))
}

async function withConfigDir<T>(setup: (dir: string) => Promise<unknown>, work: () => Promise<T>): Promise<T> {
  const prior = process.env.SKD_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), 'skd-account-code-'))
  process.env.SKD_CONFIG_DIR = dir
  try {
    await setup(dir)
    return await work()
  } finally {
    if (prior === undefined) delete process.env.SKD_CONFIG_DIR
    else process.env.SKD_CONFIG_DIR = prior
    await rm(dir, { recursive: true, force: true })
  }
}

export const codeAcrossCut = (max: number, code: string): string => `${'w'.repeat(max - 21)} ${code} tail`

export function leakedRun(text: string, code: string, length = 12): string | undefined {
  for (let at = 0; at + length <= code.length; at += 1) {
    const run = code.slice(at, at + length)
    if (text.includes(run)) return run
  }
  return undefined
}

export function fakeClickUp(result: Record<string, string> = { commentId: 'c1', ref: 'ref-1' }) {
  const sent: Array<{ method: string; params: unknown }> = []
  const source = pluginSource('clickup-board', {
    installed: async () => ({ id: 'clickup-board', enabled: true }) as InstalledPlugin,
    runtimes: async () => ({
      getRuntime: async () => ({ ok: true, runtime: { call: async (method: string, params: unknown) => { sent.push({ method, params }); return { ok: true, result } }, dispose: async () => {} } }),
    }),
  })
  return { source, sent }
}
