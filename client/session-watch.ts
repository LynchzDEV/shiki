import { isAdmin, isPane, readViewer } from './viewer'

const WATCHED = Symbol.for('skd.session-watch')
const LEAVE_FOR = new Set(['signin', 'unavailable'])
const VIEWER_CHECK_MS = 15_000

type Watched = typeof globalThis & { [WATCHED]?: true }
type Seen = { teamMode?: unknown; role?: unknown; user?: { id?: unknown } | null; terminal?: unknown }

const shouldLeave = (header: string | null, admin: boolean): boolean => header !== null && (LEAVE_FOR.has(header) || (header === 'role' && admin))

const scope = globalThis as Watched
if (scope[WATCHED] !== true) {
  scope[WATCHED] = true
  const original = globalThis.fetch.bind(globalThis)
  let leaving = false
  let reloading = false
  const signedInAs = async (): Promise<Seen | null> => {
    try {
      const me = await original('/api/auth/me')
      return me.ok ? await me.json() as Seen : null
    } catch {
      return null
    }
  }
  const stillSignedIn = async (): Promise<boolean> => {
    const seen = await signedInAs()
    return typeof seen?.user === 'object' && seen.user !== null
  }
  const reloadIfViewerChanged = async (): Promise<void> => {
    if (leaving || reloading) return
    const seen = await signedInAs()
    if (seen === null) return
    const shown = readViewer()
    if (seen.teamMode === shown.teamMode && seen.role === shown.role && (seen.user?.id ?? null) === (shown.user?.id ?? null) && seen.terminal === shown.terminal) return
    reloading = true
    location.reload()
  }
  globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>): Promise<Response> => {
    let response = await original(...args)
    const auth = response.headers.get('x-skd-auth')
    if (auth === 'signin' && await stillSignedIn()) response = await original(...args)
    if (!leaving && shouldLeave(response.headers.get('x-skd-auth'), isAdmin())) {
      leaving = true
      location.replace('/')
    } else if (auth === 'role') void reloadIfViewerChanged()
    return response
  }, original)
  if (typeof addEventListener === 'function') addEventListener('focus', () => void reloadIfViewerChanged())
  if (readViewer().teamMode && !isPane()) setInterval(() => { if (document.visibilityState === 'visible') void reloadIfViewerChanged() }, VIEWER_CHECK_MS)
}
