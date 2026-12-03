import { redactProviderText } from '../log-redaction'
import { configDir } from '../secrets'
import { chatCredential, type CredentialOwner, type TeamMode } from './actor'
import { CATALOG, type CatalogEntry } from './catalog'
import { UPDATE_CLICKUP, personalTokenSupported, type PluginCaller } from './clickup'
import type { PersonalRecord } from './people-store'
import type { ConnectorView } from './token-store'

type AnyRecord = PersonalRecord[keyof PersonalRecord]

function whatOf(entry: CatalogEntry, record: AnyRecord): string {
  if ('url' in record) return record.url
  if ('drives' in record) return `Shared drives: ${record.drives.map(drive => drive.name).join(', ')}`
  return 'what' in record ? record.what : entry.name
}

async function viewOf(entry: CatalogEntry, who: CredentialOwner | null, mode: TeamMode, runtime: PluginCaller, dir: string): Promise<ConnectorView> {
  const base = { id: entry.id, name: entry.name, mono: entry.mono, tone: entry.tone, personal: true as const, failedAt: null, failure: null }
  const off: ConnectorView = { ...base, status: 'not-connected', as: null, what: '', source: 'none' }
  if (who === null) return off
  const credential = await chatCredential(who, entry.id, mode, dir)
  if (!('record' in credential)) return off
  if (entry.id === 'clickup' && !personalTokenSupported(runtime)) return { ...off, what: UPDATE_CLICKUP }
  const { record } = credential
  const source = credential.source === 'shared-fallback' ? 'shared-fallback' as const : 'personal' as const
  const shown = { as: redactProviderText(record.as), what: redactProviderText(whatOf(entry, record)), source, connectedAt: new Date(record.connectedAt).toISOString() }
  if (record.failure === undefined) return { ...base, status: 'connected', ...shown }
  return { ...base, status: 'signed-out', ...shown, failedAt: record.failure.at, failure: redactProviderText(record.failure.message) }
}

export function personalViews(who: CredentialOwner | null, mode: TeamMode, runtime: PluginCaller, dir = configDir()): Promise<ConnectorView[]> {
  return Promise.all(CATALOG.map(entry => viewOf(entry, who, mode, runtime, dir)))
}
