import { mkdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import { PLUGIN_ID_PATTERN } from './plugins/manifest'
import { DIR_MODE, configDir } from './secrets'
import { atomicJson } from './workflows'

export const AUTH_FILE = 'auth.json'
export const DEFAULT_AUTH_PLUGIN = 'auth'

export type TeamMode = { on: boolean; plugin: string | null; firstAdmin: string | null; broken: boolean }

const fileSchema = z.object({
  on: z.boolean(),
  plugin: z.string().regex(PLUGIN_ID_PATTERN),
  firstAdmin: z.string().min(1).max(200).nullable(),
  changedAt: z.string().min(1),
  changedBy: z.string().min(1).max(200),
})

const LENIENT_FIRST_ADMIN = /"firstAdmin"\s*:\s*"(u-[0-9a-f]{12})"/

const brokenMode = (raw: string): TeamMode => ({ on: true, plugin: null, firstAdmin: LENIENT_FIRST_ADMIN.exec(raw)?.[1] ?? null, broken: true })

export async function readTeamMode(dir = configDir()): Promise<TeamMode> {
  let raw: string
  try {
    raw = await readFile(join(dir, AUTH_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { on: false, plugin: DEFAULT_AUTH_PLUGIN, firstAdmin: null, broken: false }
    return brokenMode('')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return brokenMode(raw)
  }
  const file = fileSchema.safeParse(parsed)
  if (!file.success) return brokenMode(raw)
  return { on: file.data.on, plugin: file.data.plugin, firstAdmin: file.data.firstAdmin, broken: false }
}

export async function writeTeamMode(next: { on: boolean; plugin: string; firstAdmin: string | null }, actor: string, dir = configDir()): Promise<TeamMode> {
  const file = fileSchema.parse({ on: next.on, plugin: next.plugin, firstAdmin: next.firstAdmin, changedAt: new Date().toISOString(), changedBy: actor })
  await mkdir(dir, { recursive: true, mode: DIR_MODE })
  await atomicJson(join(dir, AUTH_FILE), file)
  return { on: file.on, plugin: file.plugin, firstAdmin: file.firstAdmin, broken: false }
}

export async function setAsideBrokenTeamMode(dir = configDir(), now = Date.now()): Promise<string | null> {
  if (!(await readTeamMode(dir)).broken) return null
  const aside = join(dir, `${AUTH_FILE}.bad-${now}`)
  await rename(join(dir, AUTH_FILE), aside)
  return aside
}
