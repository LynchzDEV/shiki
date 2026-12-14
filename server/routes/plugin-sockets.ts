import { Elysia } from 'elysia'

import type { GuardContext } from '../auth'
import { SIGN_IN_UNAVAILABLE } from '../auth-plugin'
import { LOCAL_ONLY, currentTeam, gateSocket, openNow, principalOf, type Principal } from '../gate'
import { onOpenClosed, onSessionClosed, onUserClosed } from '../live-connections'
import { sameOrigin } from '../local-access'
import { redactProviderText } from '../redact-text'
import { errorMessage } from '../plugins/errors'
import { PLUGIN_SOCKET_NAME } from '../plugins/manifest'
import { onPluginSocketsClosed } from '../plugins/socket-registry'
import { defaultRuntimes, type Runtimes } from '../plugins/runtimes'
import type { SocketPeer, SocketSession } from '../plugins/runtime-trusted'
import { getInstalled, type InstalledPlugin } from '../plugins/store'
import { sentTurnToken } from '../turn-tokens'
import { PLUGIN_TOOLS_ONLY, whoOf } from './plugins'
import { CLOSE_SIGNED_OUT } from './terminals'
import { NO_PLUGIN_CALLS } from './users'

export const CLOSE_NORMAL = 1000
export const CLOSE_PLUGIN_FAILED = 1011
export const CLOSE_NO_SOCKET = 4404
const PLUGIN_OFF_REASON = 'plugin turned off'
export const MAX_CLOSE_REASON_BYTES = 123

type SocketParams = { id: string; name: string }

type Connection = { session: Promise<SocketSession | null>; end(code: number, reason?: string): void; ended(): boolean; finish(): void }

const targets = new WeakMap<Request, InstalledPlugin | null>()

const opensSocket = (installed: InstalledPlugin | null, name: string): installed is InstalledPlugin =>
  installed !== null && installed.enabled && installed.runtime === 'trusted' && PLUGIN_SOCKET_NAME.test(name) && (installed.sockets ?? []).includes(name)

export function closeReason(reason = ''): string {
  const bytes = new TextEncoder().encode(reason)
  if (bytes.length <= MAX_CLOSE_REASON_BYTES) return reason
  return new TextDecoder().decode(bytes.slice(0, MAX_CLOSE_REASON_BYTES)).replace(/�+$/, '')
}

function frameOf(message: unknown): string | Uint8Array {
  if (message instanceof Uint8Array) return new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
  if (message instanceof ArrayBuffer) return new Uint8Array(message)
  if (typeof message === 'string') return message
  // Elysia parses JSON-looking and numeric text frames before any hook sees them, so they reach the plugin re-serialized.
  return JSON.stringify(message)
}

function watchSignOut(principal: Principal, signedOut: () => void): () => void {
  const { via, userId, sessionId } = principal
  const stops = [
    via === 'session' && userId !== null ? onUserClosed(userId, signedOut) : () => {},
    via === 'session' && sessionId !== null ? onSessionClosed(sessionId, signedOut) : () => {},
    via === 'open' ? onOpenClosed(signedOut) : () => {},
  ]
  return () => { for (const stop of stops) stop() }
}

const failed = (id: string, name: string, error: unknown): void => {
  console.error(`[plugin ${id}] socket ${name} failed:`, redactProviderText(errorMessage(error)))
}

async function startSession(runtimes: Promise<Runtimes>, installed: InstalledPlugin, name: string, peer: SocketPeer, request: Request): Promise<SocketSession | null> {
  const runtime = await (await runtimes).getRuntime(installed)
  if (!runtime.ok) throw new Error(runtime.error)
  if (runtime.runtime.openSocket === undefined) return null
  return runtime.runtime.openSocket(name, peer, await whoOf(request, currentTeam()?.mode().on === true))
}

export function pluginSockets(deps: { runtimes?: Runtimes } = {}) {
  const runtimes = deps.runtimes === undefined ? defaultRuntimes() : Promise.resolve(deps.runtimes)
  const connections = new Map<string, Connection>()

  return new Elysia().ws('/ws/plugin/:id/:name', {
    async beforeHandle(context) {
      const { request, set } = context
      const refused = await gateSocket(context as unknown as GuardContext)
      if (refused !== undefined) return refused
      if (sentTurnToken(request)) { set.status = 403; return PLUGIN_TOOLS_ONLY }
      if (!sameOrigin(request)) { set.status = 403; return LOCAL_ONLY }
      const { id, name } = context.params as SocketParams
      const mode = currentTeam()?.mode()
      if (mode?.broken === true && principalOf(request).via !== 'token') { set.status = 503; return SIGN_IN_UNAVAILABLE }
      if (mode !== undefined && id === mode.plugin) { set.status = 403; return NO_PLUGIN_CALLS }
      const installed = await getInstalled(id)
      targets.set(request, opensSocket(installed, name) ? installed : null)
    },
    open(ws) {
      const { request } = ws.data
      const { id, name } = ws.data.params as SocketParams
      const principal = principalOf(request)
      let closed = false
      const end = (code: number, reason?: string): void => {
        if (closed) return
        closed = true
        ws.close(code, closeReason(reason))
      }
      if (principal.via === 'open' && !openNow(principal)) return end(CLOSE_SIGNED_OUT, 'signed out')
      const installed = targets.get(request) ?? null
      if (installed === null) return end(CLOSE_NO_SOCKET, 'not found')
      const peer: SocketPeer = {
        send: data => { if (!closed) ws.raw.send(data) },
        close: (code = CLOSE_NORMAL, reason) => end(code, reason),
      }
      const session = startSession(runtimes, installed, name, peer, request).then(
        opened => {
          if (opened === null) end(CLOSE_NO_SOCKET, 'not found')
          return opened
        },
        error => {
          failed(id, name, error)
          end(CLOSE_PLUGIN_FAILED, 'The plugin failed')
          return null
        },
      )
      const stopSignOut = watchSignOut(principal, () => end(CLOSE_SIGNED_OUT, 'signed out'))
      const stopPlugin = onPluginSocketsClosed(id, () => end(CLOSE_NO_SOCKET, PLUGIN_OFF_REASON))
      const stopWatching = () => { stopSignOut(); stopPlugin() }
      connections.set(ws.id, { session, end, ended: () => closed, finish: () => { closed = true; stopWatching() } })
    },
    message(ws, message) {
      const connection = connections.get(ws.id)
      if (connection === undefined) return
      const frame = frameOf(message)
      void connection.session.then(session => {
        if (session === null || connection.ended()) return
        try {
          session.message(frame)
        } catch (error) {
          failed(ws.data.params.id, ws.data.params.name, error)
          connection.end(CLOSE_PLUGIN_FAILED, 'The plugin failed')
        }
      })
    },
    close(ws) {
      const connection = connections.get(ws.id)
      if (connection === undefined) return
      connections.delete(ws.id)
      connection.finish()
      void connection.session.then(session => {
        try {
          session?.close()
        } catch (error) {
          failed(ws.data.params.id, ws.data.params.name, error)
        }
      })
    },
  })
}
