export { shellQuote } from '../server/drop-name'
import { isPane } from './viewer'
import { baseEngine, engineAccount } from '../server/claude-account-name'

export type JsonRecord = Record<string, unknown>

export type ApiResult = {
  ok: boolean
  status: number
  data: JsonRecord
}

async function parse(response: Response): Promise<JsonRecord> {
  try {
    const parsed: unknown = await response.json()
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as JsonRecord
  } catch {
    return {}
  }
}

export async function getJson(url: string): Promise<ApiResult> {
  try {
    const response = await fetch(url, { headers: { accept: 'application/json' } })
    return { ok: response.ok, status: response.status, data: await parse(response) }
  } catch {
    return { ok: false, status: 0, data: {} }
  }
}

async function sendJson(method: 'POST' | 'PUT' | 'DELETE', url: string, body: JsonRecord): Promise<ApiResult> {
  try {
    const response = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { ok: response.ok, status: response.status, data: await parse(response) }
  } catch {
    return { ok: false, status: 0, data: {} }
  }
}

export const stored = (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } }
export const store = (key: string, value: string | null): void => { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key) } catch {} }
export const postJson = (url: string, body: JsonRecord): Promise<ApiResult> => sendJson('POST', url, body)
export const putJson = (url: string, body: JsonRecord): Promise<ApiResult> => sendJson('PUT', url, body)
export const deleteJson = (url: string): Promise<ApiResult> => sendJson('DELETE', url, {})

export function openChatHome(): void {
  ;(document.getElementById('settings') as HTMLDialogElement).showModal()
  document.getElementById('access-home')!.focus()
}

export function errorText(result: ApiResult): string {
  const message = result.data.error
  const misses = Array.isArray(result.data.misses) ? result.data.misses.filter((miss): miss is string => typeof miss === 'string') : []
  if (typeof message === 'string' && message !== '') return misses.length ? [message, ...misses.map(miss => `- ${miss}`)].join('\n') : message
  return result.status === 0 ? 'server unreachable' : `request failed (${result.status})`
}

export function streamJobLog(
  id: string,
  onLine: (line: string) => void,
  onEnd: () => void,
): EventSource {
  const stream = new EventSource(`/api/jobs/${id}/stream`)
  stream.onmessage = (event: MessageEvent) => onLine(String(event.data))
  stream.onerror = () => {
    onEnd()
    stream.close()
  }
  return stream
}

export function markFixture(source: string, on: boolean): void {
  document.querySelectorAll<HTMLElement>(`.fixture[data-src="${source}"]`).forEach((tag) => {
    tag.classList.toggle('on', on)
  })
}

export function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function readRecord(value: unknown): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as JsonRecord
}

export function readArray(value: unknown): JsonRecord[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is JsonRecord => readRecord(entry) === entry)
}

export type AnimeParams = Record<string, unknown>

export type Animation = { pause?: () => void; revert?: () => void }

export type Anime = {
  animate(targets: unknown, params: AnimeParams): Animation
  stagger(value: number, options?: Record<string, unknown>): unknown
}

export function anime(): Anime | null {
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return null
  const found = (window as unknown as { anime?: Anime }).anime
  return found !== undefined && typeof found.animate === 'function' ? found : null
}

export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

export function text(selector: string, value: string): void {
  const element = document.querySelector<HTMLElement>(selector)
  if (element !== null) element.textContent = value
}

const COPY_FLASH_MS = 1500

export function copyButton(text: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'text-button copy-button'
  button.insertAdjacentHTML('afterbegin', '<svg><use href="#file-icon"/></svg>')
  const label = document.createTextNode('Copy')
  button.append(label)
  let timer = 0
  const flash = (note: string): void => {
    label.data = note
    button.classList.add('copied')
    clearTimeout(timer)
    timer = window.setTimeout(() => { label.data = 'Copy'; button.classList.remove('copied') }, COPY_FLASH_MS)
  }
  button.onclick = () => {
    try {
      void navigator.clipboard.writeText(text).then(() => flash('Copied'), () => flash('Copy failed'))
    } catch {
      flash('Copy failed')
    }
  }
  return button
}

export function pathsFromUriList(text: string): string[] {
  const paths: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#') || !trimmed.startsWith('file://')) continue
    try {
      paths.push(decodeURIComponent(new URL(trimmed).pathname))
    } catch {
      continue
    }
  }
  return paths
}

export function providerName(engine: string): string {
  const account = engineAccount(engine)
  if (account !== null) return `Claude · ${account}`
  return ({claude:'Claude',codex:'Codex',glm:'GLM'} as Record<string,string>)[engine] ?? engine
}

export const providerIcon = (engine: string): string => `/providers/${baseEngine(engine)}.svg`

export function showInBackground(screen: string): void {
  dispatchEvent(Object.assign(new CustomEvent('quiet:show', { detail: screen }), { background: true }))
}

export const isBackground = (event: Event): boolean => (event as Event & { background?: boolean }).background === true

export const terminalEngineName = (engine: string): string => engine === 'claude' ? 'Claude Code' : providerName(engine)

async function postDrop(route: string, file: File): Promise<string> {
  const form = new FormData()
  form.append('file', file)
  form.append('lastModified', String(file.lastModified))
  const response = await fetch(route, { method: 'POST', body: form })
  const payload = (await response.json().catch(() => ({}))) as { error?: string; path?: string }
  if (!response.ok || typeof payload.path !== 'string') throw new Error(payload.error ?? `Upload failed (${response.status})`)
  return payload.path
}

export const uploadDrop = (file: File): Promise<string> => postDrop('/api/terminals/drops', file)
export const uploadChatFile = (file: File): Promise<string> => postDrop('/api/chat/drops', file)

export const PHONE_QUERY = '(max-width: 899px)'
export const PHONE_TERMINAL_QUERY = '(max-width: 899px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)'
export const DUO_OPEN_QUERY = '(min-width: 900px) and (max-width: 1100px) and (pointer: coarse) and (orientation: landscape)'
export const MOBILE_QUERY = '(max-width: 1100px) and (pointer: coarse)'

const matches = (query: string): boolean => typeof matchMedia === 'function' && matchMedia(query).matches
export const deviceMedia = (query: string): MediaQueryList | null => {
  if (isPane() && window.top !== null && window.top !== window) return window.top.matchMedia(query)
  return typeof matchMedia === 'function' ? matchMedia(query) : null
}
const deviceMatches = (query: string): boolean => deviceMedia(query)?.matches ?? false
export const isPhoneDevice = (): boolean => deviceMatches(PHONE_QUERY)
export const isPhone = (): boolean => matches(PHONE_QUERY)
export const isTouchLayout = (): boolean => deviceMatches(PHONE_TERMINAL_QUERY) || deviceMatches(DUO_OPEN_QUERY)
export const isMobileLayout = (): boolean => deviceMatches(MOBILE_QUERY)
export const isPhoneVersion = (): boolean => matches(PHONE_QUERY) || isMobileLayout()
export const onMobileLayoutChange = (listener: () => void): void => { deviceMedia(MOBILE_QUERY)?.addEventListener('change', listener) }
export function onPhoneVersionChange(listener: () => void): void {
  if (typeof matchMedia === 'function') matchMedia(PHONE_QUERY).addEventListener('change', listener)
  deviceMedia(MOBILE_QUERY)?.addEventListener('change', listener)
}
export const layoutClassScript = (): string => `(()=>{const w=(()=>{try{return new URLSearchParams(location.search).get('pane')==='1'&&window.top!==window&&window.top.matchMedia?window.top:window}catch{return window}})();const c=document.documentElement.classList;const s=()=>{c.toggle('mobile',w.matchMedia(${JSON.stringify(MOBILE_QUERY)}).matches);c.toggle('duo',w.matchMedia(${JSON.stringify(DUO_OPEN_QUERY)}).matches)};s();w.addEventListener('resize',s);for(const q of [${JSON.stringify(MOBILE_QUERY)},${JSON.stringify(DUO_OPEN_QUERY)}])w.matchMedia(q).addEventListener('change',s)})()`
export const isDrawerLayout = (): boolean => matches(PHONE_TERMINAL_QUERY) && !matches(DUO_OPEN_QUERY)
export function onDrawerLayoutChange(listener: () => void): void {
  if (typeof matchMedia !== 'function') return
  for (const query of [PHONE_TERMINAL_QUERY, DUO_OPEN_QUERY]) matchMedia(query).addEventListener('change', listener)
}

export type EnterIntent = 'pick' | 'send' | 'newline' | 'none'

export function enterIntent(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'isComposing'>, highlighted: boolean): EnterIntent {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return 'none'
  if (highlighted) return 'pick'
  return isTouchLayout() ? 'newline' : 'send'
}
