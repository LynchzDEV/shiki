import { getJson, readArray, readRecord } from './shared'
import { isAdmin } from './viewer'
export type QuotaWindow = { percent: number | null; reset: string | null; estimate: boolean }
export type ProviderUsage = { provider: string; fiveHour: QuotaWindow; weekly: QuotaWindow; reason: string; observedAt: string | null }
export const FRESH_MS = 3 * 60_000
export function ageLabel(observedAt: string | null, now: number = Date.now()): string | null {
  const at = observedAt === null ? NaN : Date.parse(observedAt)
  if (!Number.isFinite(at) || now - at < FRESH_MS) return null
  const minutes = Math.round((now - at) / 60_000)
  return minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`
}
const percent = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null
const reset = (value: unknown): string | null => typeof value === 'string' && value ? value : null
function usageReason(provider: string, data: Record<string, unknown>, estimated: boolean): string {
  const claude = provider === 'claude'
  const account = claude && typeof data.account === 'string' ? ` · active account: ${data.account}` : ''
  const observed = `Last observed ${typeof data.observedAt === 'string' ? new Date(data.observedAt).toLocaleString() : 'time unavailable'}`
  if (data.source === 'ccstatusline cache') return claude ? `Claude limit (ccstatusline cache, account not verified) · ${observed}${account}` : observed
  if (typeof data.reason === 'string') return data.reason
  if (!estimated) return ''
  return claude ? `Claude usage (ccusage, all accounts, estimated)${account}` : 'ccusage estimate'
}
export function normalizeUsage(provider: string, raw: unknown): ProviderUsage {
  const data = readRecord(raw), available = data.available === true
  const reported = available ? percent(data.fiveHourPct) : null
  const fallback = available && provider === 'claude' ? percent(data.blockPercent) : null
  return { provider, fiveHour: { percent: reported ?? fallback, estimate: reported === null && fallback !== null, reset: reset(data.fiveHourResetsAt) ?? (reported === null && fallback !== null ? reset(data.resetsAt) : null) }, weekly: { percent: available ? percent(data.weeklyPct) : null, reset: reset(data.weeklyResetsAt), estimate: false }, reason: usageReason(provider, data, reported === null && fallback !== null), observedAt: typeof data.observedAt === 'string' ? data.observedAt : null }
}
export const weeklyOnly = (provider: string): boolean => provider === 'codex' || provider === 'grok'
const BUILTIN_PROVIDERS = ['claude', 'glm', 'codex']
export function signedInProviders(raw: unknown): string[] | null {
  const list = readRecord(raw).providers
  return Array.isArray(list) ? readArray(list).flatMap(p => p.signedIn === true && typeof p.id === 'string' ? [p.id] : []) : null
}
export const usageValues = (providers: unknown, quota: unknown): ProviderUsage[] => (signedInProviders(providers) ?? BUILTIN_PROVIDERS).map(id => normalizeUsage(id, readRecord(quota)[id]))
function meter(window: QuotaWindow, label: string): HTMLElement {
  if (window.percent === null) { const track = document.createElement('span'); track.className = 'quota-track'; track.setAttribute('role', 'img'); track.setAttribute('aria-label', `${label}: unavailable`); return track }
  const result = document.createElement('meter'); result.min = 0; result.max = 100; result.value = window.percent
  result.setAttribute('aria-label', `${label}: ${window.percent}%${window.estimate ? ' estimate' : ''}`)
  result.title = window.reset ? `Resets ${window.reset}` : 'Reset unavailable'
  return result
}
export function renderUsage(host: HTMLElement, values: ProviderUsage[]): void {
  host.replaceChildren()
  for (const data of values) {
    const section = document.createElement('section'); section.className = 'provider-usage'; section.title = data.reason || (data.fiveHour.percent === null && data.weekly.percent === null ? 'Usage unavailable' : '')
    section.dataset.unavailable = String(data.fiveHour.percent === null && data.weekly.percent === null)
    const heading = document.createElement('div'); heading.className = 'quota-heading'
    const name = document.createElement('span'); name.className = 'quota-provider'; name.textContent = data.provider === 'glm' ? 'GLM' : data.provider[0]!.toUpperCase() + data.provider.slice(1)
    const single = weeklyOnly(data.provider), primary = single ? data.weekly : data.fiveHour
    const age = ageLabel(data.observedAt)
    section.dataset.stale = String(age !== null)
    const period = document.createElement('span'); period.className = 'quota-period'; period.textContent = `${single ? 'Weekly' : data.fiveHour.estimate ? '5h est.' : '5h'}${age ? ` · ${age}` : ''}`
    const value = document.createElement('strong'); value.textContent = primary.percent === null ? '—' : String(Math.round(primary.percent))
    if (primary.percent !== null) { const unit = document.createElement('small'); unit.textContent = '%'; value.append(unit) }
    heading.append(name, period, value)
    section.append(heading, meter(primary, `${name.textContent} ${single ? 'weekly' : '5-hour'} usage${primary.estimate ? ' (ccusage estimate)' : ''}`))
    if (single) { host.append(section); continue }
    const weekly = document.createElement('div'); weekly.className = 'quota-week'
    const label = document.createElement('span'); label.textContent = 'Weekly'
    const weekValue = document.createElement('span'); weekValue.className = 'week-value'; weekValue.textContent = data.weekly.percent === null ? '—' : `${Math.round(data.weekly.percent)}%`
    weekly.append(label, meter(data.weekly, `${name.textContent} weekly usage`), weekValue)
    section.append(weekly)
    host.append(section)
  }
}
async function refresh(): Promise<void> {
  const host = document.querySelector<HTMLElement>('#provider-summary')
  if (!host || document.hidden) return
  const [quota, providers] = await Promise.all([getJson('/api/quota'), getJson('/api/providers')])
  renderUsage(host, usageValues(providers.ok ? providers.data : null, quota.ok ? quota.data : null))
}
if (typeof document !== 'undefined' && isAdmin() && document.querySelector('#provider-summary')) { void refresh(); setInterval(() => void refresh(), 15000) }
