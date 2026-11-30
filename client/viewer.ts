export type Role = 'admin' | 'biz' | 'po' | 'dev'
export type Viewer = { teamMode: boolean; role: Role; user: { id: string; name: string; email: string } | null; terminal: boolean; listen: string }

export const ROLE_LABELS: Record<Role, string> = { admin: 'Admin', biz: 'Biz', po: 'PO', dev: 'Dev' }
export const ADMIN_SCREENS: ReadonlySet<string> = new Set(['studio', 'plugin', 'marketplace', 'queue', 'queue-review', 'tools-access', 'users'])
export const FOR_ADMINS = 'That page is for admins.'

const isRole = (value: unknown): value is Role => typeof value === 'string' && value in ROLE_LABELS
let cached: Viewer | null = null

export function readViewer(): Viewer {
  const open: Viewer = { teamMode: false, role: 'admin', user: null, terminal: true, listen: typeof location === 'undefined' ? '' : location.host }
  if (typeof document === 'undefined') return open
  try {
    const parsed = JSON.parse(document.getElementById('skd-viewer')?.textContent ?? '') as Partial<Viewer>
    if (!isRole(parsed.role)) return open
    return { teamMode: parsed.teamMode === true, role: parsed.role, user: parsed.user ?? null, terminal: parsed.terminal === true, listen: typeof parsed.listen === 'string' ? parsed.listen : open.listen }
  } catch {
    return open
  }
}

export function viewer(): Viewer {
  cached ??= readViewer()
  return cached
}

export const isAdmin = (): boolean => viewer().role === 'admin'
export const isPane = (): boolean => typeof location !== 'undefined' && new URLSearchParams(location.search).get('pane') === '1'
export const canOpenTerminal = (): boolean => viewer().terminal
export const roleLabel = (): string => ROLE_LABELS[viewer().role]

export function adminLink(url: URL, terminal: boolean): boolean {
  const params = url.searchParams
  if (ADMIN_SCREENS.has(params.get('screen') ?? '') || ADMIN_SCREENS.has(url.hash.slice(1)) || params.has('plugin') || params.has('job')) return true
  return !terminal && (params.has('terminal') || url.hash === '#terminal')
}
