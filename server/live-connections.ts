import { principalOf } from './gate'

const controllers = new Map<string, AbortController>()
const closers = new Map<string, Set<() => void>>()

function controllerOf(userId: string): AbortController {
  let controller = controllers.get(userId)
  if (controller === undefined) {
    controller = new AbortController()
    controllers.set(userId, controller)
  }
  return controller
}

export function liveSignal(request: Request): AbortSignal {
  const principal = principalOf(request)
  if (principal.via !== 'session' || principal.userId === null) return request.signal
  return AbortSignal.any([request.signal, controllerOf(principal.userId).signal])
}

export function onUserClosed(userId: string, close: () => void): () => void {
  const set = closers.get(userId) ?? new Set()
  set.add(close)
  closers.set(userId, set)
  return () => { set.delete(close) }
}

export function closeUser(userId: string): void {
  controllers.get(userId)?.abort()
  controllers.delete(userId)
  const set = closers.get(userId)
  closers.delete(userId)
  for (const close of set ?? []) {
    try { close() } catch (error) { console.error('Closing a connection failed', error) }
  }
}

export function closeAllUsers(): void {
  for (const userId of new Set([...controllers.keys(), ...closers.keys()])) closeUser(userId)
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
