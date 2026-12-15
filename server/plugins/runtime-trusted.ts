import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Role } from '../bots'
import { redactProviderText } from '../redact-text'
import { DIR_MODE, configDir } from '../secrets'
import { errorMessage } from './errors'
import { readPluginSetting, setServerSetting } from './settings'
import { pluginFolder, type InstalledPlugin } from './store'

export const RPC_TIMEOUT_MS = 30000

export const PLUGIN_TOOL_TIMEOUT_MS = 600000

export const TOOL_METHOD_PREFIX = 'tool:'

export type Who = { userId: string | null; role: Role; team: boolean; via: 'screen' | 'cli' | 'bot' }

export const NOBODY: Who = { userId: null, role: 'biz', team: true, via: 'cli' }

export const callTimeoutMs = (method: string, deps: TrustedRuntimeDeps): number =>
  method.startsWith(TOOL_METHOD_PREFIX) ? deps.toolTimeoutMs ?? PLUGIN_TOOL_TIMEOUT_MS : deps.rpcTimeoutMs ?? RPC_TIMEOUT_MS

export type ServerContext = {
  settings: {
    get(key: string): Promise<string | null>
    set(key: string, value: string | null): Promise<void>
  }
  data: string
  log(message: string): void
  who: Who
}

export type CallOutcome = { ok: true; result: unknown } | { ok: false; status: number; error: string }

export type SocketPeer = { send(data: string | Uint8Array): void; close(code?: number, reason?: string): void }

export type SocketSession = { message(data: string | Uint8Array): void; close(): void }

export type SocketHandler = (peer: SocketPeer, who: Who, ctx: ServerContext) => SocketSession | Promise<SocketSession>

export type TrustedRuntime = {
  call(method: string, params: unknown, who?: Who): Promise<CallOutcome>
  openSocket?(name: string, peer: SocketPeer, who: Who): Promise<SocketSession | null>
  dispose(): Promise<void>
}

export type TrustedRuntimeDeps = { rpcTimeoutMs?: number; toolTimeoutMs?: number }

export function createServerContext(installed: InstalledPlugin): Omit<ServerContext, 'who'> {
  return {
    settings: {
      get: key => readPluginSetting(installed, key),
      set: (key, value) => setServerSetting(installed.id, key, value),
    },
    data: join(configDir(), 'plugin-data', installed.id, 'files'),
    log: message => console.log(`[plugin ${installed.id}]`, redactProviderText(String(message))),
  }
}

type PluginMethod = (params: unknown, ctx: ServerContext) => unknown

type ServerPart = { methods: Record<string, PluginMethod>; sockets: Record<string, SocketHandler> }

// Never cleared: a trusted module is loaded once per process; updates take effect only after a restart.
const retainedParts = new Map<string, ServerPart>()

async function serverPartFor(installed: InstalledPlugin): Promise<ServerPart> {
  const retained = retainedParts.get(installed.id)
  if (retained !== undefined) return retained
  if (installed.server === undefined) throw new Error('The plugin has no server part')
  const mod = await import(pathToFileURL(join(pluginFolder(installed.id), installed.server)).href)
  const exported = (mod as { default?: { methods?: unknown; sockets?: unknown } }).default
  if (typeof exported?.methods !== 'object' || exported.methods === null) throw new Error('The plugin server part exports no methods')
  const sockets = typeof exported.sockets === 'object' && exported.sockets !== null ? exported.sockets : {}
  const part = { methods: exported.methods as ServerPart['methods'], sockets: sockets as ServerPart['sockets'] }
  retainedParts.set(installed.id, part)
  return part
}

const ownFunction = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) && typeof record[key] === 'function' ? record[key] : undefined

function refusalStatus(error: unknown): number {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500 ? status : 500
}

type SettledCall = { kind: 'value'; value: unknown } | { kind: 'error'; error: unknown } | { kind: 'timeout' }

const TIMED_OUT: SettledCall = { kind: 'timeout' }

async function raceCall(invoke: () => unknown, timeoutMs: number): Promise<SettledCall> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<SettledCall>(resolve => {
    timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs)
  })
  const outcome = await Promise.race([
    Promise.resolve()
      .then(invoke)
      .then(
        value => ({ kind: 'value', value }) as SettledCall,
        error => ({ kind: 'error', error }) as SettledCall,
      ),
    deadline,
  ])
  if (timer !== undefined) clearTimeout(timer)
  return outcome
}

export async function createTrustedRuntime(
  installed: InstalledPlugin,
  ctxFactory: (installed: InstalledPlugin) => Omit<ServerContext, 'who'> = createServerContext,
  deps: TrustedRuntimeDeps = {},
): Promise<TrustedRuntime> {
  const part = await serverPartFor(installed)

  async function contextFor(who: Who): Promise<ServerContext> {
    const ctx = { ...ctxFactory(installed), who }
    await mkdir(ctx.data, { recursive: true, mode: DIR_MODE })
    return ctx
  }

  async function call(method: string, params: unknown, who: Who = NOBODY): Promise<CallOutcome> {
    const handler = ownFunction(part.methods, method)
    if (handler === undefined) return { ok: false, status: 404, error: `No method ${method}` }
    const ctx = await contextFor(who)
    const outcome = await raceCall(() => handler(params, ctx), callTimeoutMs(method, deps))
    if (outcome.kind === 'timeout') return { ok: false, status: 504, error: 'The plugin did not answer' }
    if (outcome.kind === 'error') return { ok: false, status: refusalStatus(outcome.error), error: redactProviderText(errorMessage(outcome.error)) }
    return { ok: true, result: outcome.value }
  }

  async function openSocket(name: string, peer: SocketPeer, who: Who): Promise<SocketSession | null> {
    const handler = ownFunction(part.sockets, name)
    if (handler === undefined) return null
    return handler(peer, who, await contextFor(who))
  }

  return { call, openSocket, dispose: async () => {} }
}
