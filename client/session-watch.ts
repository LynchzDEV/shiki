import { isAdmin } from './viewer'

const WATCHED = Symbol.for('skd.session-watch')
const LEAVE_FOR = new Set(['signin', 'unavailable'])

type Watched = typeof globalThis & { [WATCHED]?: true }

export function shouldLeave(header: string | null, admin: boolean): boolean {
  return header !== null && (LEAVE_FOR.has(header) || (header === 'role' && admin))
}

const scope = globalThis as Watched
if (scope[WATCHED] !== true) {
  scope[WATCHED] = true
  const original = globalThis.fetch.bind(globalThis)
  let leaving = false
  globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const response = await original(...args)
    if (!leaving && shouldLeave(response.headers.get('x-skd-auth'), isAdmin())) {
      leaving = true
      location.replace('/')
    }
    return response
  }, original)
}
