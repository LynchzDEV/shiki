import { currentTeam, principalOf } from './gate'

const controllers = new Map<string, AbortController>()
const closers = new Map<string, Set<() => void>>()
const userKey = (userId: string) => `user:${userId}`
const sessionKey = (sessionId: string) => `session:${sessionId}`
const groupKey = (groupId: string, userId: string) => `group:${groupId}:${userId}`
const OPEN_KEY = 'open'

function controllerOf(key: string): AbortController {
  let controller = controllers.get(key)
  if (controller === undefined) {
    controller = new AbortController()
    controllers.set(key, controller)
  }
  return controller
}

export function liveSignal(request: Request, groupId?: string): AbortSignal {
  const principal = principalOf(request)
  if (principal.via === 'open') return currentTeam()?.mode().on === true ? AbortSignal.abort() : AbortSignal.any([request.signal, controllerOf(OPEN_KEY).signal])
  if (principal.via !== 'session' || principal.userId === null) return request.signal
  const session = principal.sessionId === null ? [] : [controllerOf(sessionKey(principal.sessionId)).signal]
  const group = groupId === undefined ? [] : [controllerOf(groupKey(groupId, principal.userId)).signal]
  return AbortSignal.any([request.signal, controllerOf(userKey(principal.userId)).signal, ...session, ...group])
}

function onClosed(key: string, close: () => void): () => void {
  const set = closers.get(key) ?? new Set()
  set.add(close)
  closers.set(key, set)
  return () => { set.delete(close) }
}

function closeKey(key: string): void {
  controllers.get(key)?.abort()
  controllers.delete(key)
  const set = closers.get(key)
  closers.delete(key)
  for (const close of set ?? []) {
    try { close() } catch (error) { console.error('Closing a connection failed', error) }
  }
}

export const onUserClosed = (userId: string, close: () => void): (() => void) => onClosed(userKey(userId), close)
export const onSessionClosed = (sessionId: string, close: () => void): (() => void) => onClosed(sessionKey(sessionId), close)
export const onOpenClosed = (close: () => void): (() => void) => onClosed(OPEN_KEY, close)
export const closeUser = (userId: string): void => closeKey(userKey(userId))
export const closeSession = (sessionId: string): void => closeKey(sessionKey(sessionId))
export const closeOpen = (): void => closeKey(OPEN_KEY)
export const closeGroupPerson = (groupId: string, userId: string): void => closeKey(groupKey(groupId, userId))

export function closeGroup(groupId: string): void {
  for (const key of [...controllers.keys()]) if (key.startsWith(groupKey(groupId, ''))) closeKey(key)
}

export function closeAllUsers(): void {
  for (const key of new Set([...controllers.keys(), ...closers.keys()])) closeKey(key)
}

const terminalClosers = new Map<string, Set<() => void>>()

export function onTerminalRevoked(terminalId: string, close: () => void): () => void {
  const set = terminalClosers.get(terminalId) ?? new Set()
  set.add(close)
  terminalClosers.set(terminalId, set)
  return () => { set.delete(close) }
}

export function revokeTerminal(terminalId: string): void {
  const set = terminalClosers.get(terminalId)
  terminalClosers.delete(terminalId)
  for (const close of set ?? []) {
    try { close() } catch (error) { console.error('Closing a terminal socket failed', error) }
  }
}
