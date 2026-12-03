import { access, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { getSetting } from '../plugins/settings'
import { rememberSecrets } from '../remembered-secrets'
import { configDir } from '../secrets'
import { AUTH_FILE } from '../team-mode'
import { atomicJson } from '../workflows'
import { CLICKUP_PLUGIN, checkClickupToken, type PluginCaller } from './clickup'
import { OWNER_SLOT, migrateOwnerSlot, personalRecord, retireSecrets, writePersonal } from './people-store'

const MARKER = 'connectors-migrations.json'
const COPIED = 'Copied from the ClickUp plugin'

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

async function readMarker(dir: string): Promise<Record<string, number>> {
  try { return JSON.parse(await readFile(join(dir, MARKER), 'utf8')) as Record<string, number> } catch { return {} }
}

async function copyOwnerClickup(dir: string): Promise<void> {
  const marker = await readMarker(dir)
  if (marker.clickupOwnerCopy !== undefined) return
  const token = await getSetting(CLICKUP_PLUGIN, 'token')
  const neverTeam = !(await exists(join(dir, AUTH_FILE)))
  if (token !== null && neverTeam && (await personalRecord(OWNER_SLOT, 'clickup', dir)) === undefined) {
    rememberSecrets(dir, [token])
    await writePersonal(OWNER_SLOT, 'clickup', { token, as: '', what: COPIED, by: 'migration', connectedAt: Date.now() }, dir)
  }
  await mkdir(dir, { recursive: true })
  await atomicJson(join(dir, MARKER), { ...marker, clickupOwnerCopy: Date.now() })
}

export async function migrateConnectors(firstAdmin: string | null, dir = configDir()): Promise<void> {
  await migrateOwnerSlot(firstAdmin, dir)
  await copyOwnerClickup(dir)
}

export async function claimClickup(runtime: PluginCaller, by: string | null, dir = configDir()): Promise<{ as: string; what: string } | { error: string }> {
  const token = await getSetting(CLICKUP_PLUGIN, 'token')
  if (token === null) return { error: 'The ClickUp plugin has no token to claim.' }
  await retireSecrets([token], dir)
  const checked = await checkClickupToken(runtime, token)
  if ('error' in checked) return checked
  await writePersonal(OWNER_SLOT, 'clickup', { token, ...checked, by, connectedAt: Date.now() }, dir)
  return checked
}
