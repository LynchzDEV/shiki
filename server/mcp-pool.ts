import { homedir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { McpError } from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation/types.js'
import { z } from 'zod'
import { externalText } from './connectors/catalog'
import { clip } from './fence'
import { MIN_REDACTED_SECRET_LENGTH } from './jobs'
import { checkServerUrl, secretParts, serverSpec, type McpSecret, type McpStore, type ServerSpec, type ToolInfo } from './mcp-store'
import { listenTarget } from './secrets'

const INHERITED_ENV = ['HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER'] as const
const MAX_DESCRIPTION = 1024
const MAX_TOOL_NAME = 64
const TOOL_NAME = /^[A-Za-z0-9_.-]+$/
const LOG_LINES = 200
const MAX_TOOL_PAGES = 20
const MAX_LOG_LINE = 4096
const MAX_TOOLS = 200
const MAX_SCHEMA_BYTES = 65_536
const CHECKS_PER_TURN = 25

export type McpPoolOptions = { store: McpStore; idleMs?: number; startMs?: number; callMs?: number; listMs?: number; port?: number }
type Redact = (text: string) => string
type Live = { client: Promise<Client>; ready: Client | null; closed: boolean; abort: AbortController; redact: Redact; idle: ReturnType<typeof setTimeout> | null; busy: number }

export function serverEnv(base: NodeJS.ProcessEnv, secrets: readonly McpSecret[]): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of INHERITED_ENV) if (base[key] !== undefined) env[key] = base[key]
  for (const secret of secrets) if (secret.kind === 'env') env[secret.name] = secret.value
  return env
}

const firstLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]!.trim().replace(/^(MCP error -?\d+: )\1+/, '$1')

const noRedirectFetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
  try {
    return await fetch(url, { ...init, redirect: 'error' })
  } catch (error) {
    if (/redirect/i.test(firstLine(error))) throw new Error('The server answered with a redirect, which Shikidan doesn’t follow.')
    throw error
  }
}

function redactor(secrets: readonly McpSecret[]): Redact {
  const values = secrets.flatMap(secretParts).filter(value => value.length >= MIN_REDACTED_SECRET_LENGTH).sort((a, b) => b.length - a.length)
  return line => values.reduce((text, value) => text.replaceAll(value, '[secret]'), line)
}

function redactDeep(value: unknown, redact: Redact): unknown {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map(item => redactDeep(item, redact))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), redactDeep(item, redact)]))
}

type ListedTool = { name?: unknown; description?: unknown; inputSchema?: unknown; annotations?: { readOnlyHint?: unknown } }

const toolList = z.object({ tools: z.array(z.unknown()), nextCursor: z.string().nullish() })
const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve))

class SlowListing extends Error {}

function toolProblem(tool: ListedTool): string | null {
  if (typeof tool !== 'object' || tool === null || Array.isArray(tool)) return 'it isn’t a tool'
  const schema = tool.inputSchema as { type?: unknown } | undefined
  if (typeof tool.name !== 'string' || tool.name === '') return 'it has no name'
  if (tool.name.length > MAX_TOOL_NAME) return `its name is over ${MAX_TOOL_NAME} characters`
  if (!TOOL_NAME.test(tool.name)) return 'its name has characters other than letters, digits, _, . and -'
  if (typeof schema !== 'object' || schema === null || schema.type !== 'object') return 'its input schema isn’t an object schema'
  let json: string
  try { json = JSON.stringify(schema) } catch { return 'its input schema can’t be serialised' }
  if (Buffer.byteLength(json) > MAX_SCHEMA_BYTES) return 'its input schema is over 64 KB'
  try { new AjvJsonSchemaValidator().getValidator(schema as JsonSchemaType) } catch (error) { return `its input schema isn’t valid: ${firstLine(error)}` }
  return null
}

function toolInfo(tool: ListedTool, redact: Redact): ToolInfo {
  const description = typeof tool.description === 'string' ? tool.description : ''
  return {
    name: redact(String(tool.name)), description: clip(redact(description), MAX_DESCRIPTION),
    inputSchema: redactDeep(tool.inputSchema, redact) as Record<string, unknown>, readOnly: tool.annotations?.readOnlyHint === true,
  }
}

const UNREADABLE_RESULT = 'The server sent a result Shikidan can’t read.'
const SESSION_GONE = 404

const isUnreadableResult = (error: unknown) => error instanceof SyntaxError || Array.isArray((error as { issues?: unknown } | null)?.issues)

function httpStatusOf(error: unknown): number | null {
  if (error instanceof StreamableHTTPError) return error.code ?? null
  const posted = /^Error POSTing to endpoint \(HTTP (\d+)\)/.exec(firstLine(error))
  return posted ? Number(posted[1]) : null
}

function failsOnlyTheCall(error: unknown): boolean {
  const status = httpStatusOf(error)
  return error instanceof McpError || error instanceof SlowListing || isUnreadableResult(error) || (status !== null && status !== SESSION_GONE)
}

function settleWithin<T>(work: Promise<T>, ms: number, late: Error, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stopped = () => reject(new Error('It was stopped before it started.'))
    if (signal?.aborted) return stopped()
    const timer = setTimeout(() => reject(late), ms)
    signal?.addEventListener('abort', stopped, { once: true })
    work.then(resolve, reject).finally(() => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stopped)
    })
  })
}

export type ToolImage = { data: string; mimeType: string }
export const MAX_IMAGE_BYTES = 5_000_000
export const MAX_IMAGES = 4

const isToolImage = (item: unknown): item is ToolImage => {
  const image = item as { data?: unknown; mimeType?: unknown } | null
  return typeof image?.data === 'string' && typeof image.mimeType === 'string' && image.mimeType.startsWith('image/')
}

const isImage = (item: unknown): item is { type: 'image' } & ToolImage => (item as { type?: unknown } | null)?.type === 'image' && isToolImage(item)

function resultText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content.filter(item => !isImage(item)).map(item => item?.type === 'text' ? String(item.text) : `[${String(item?.type)}]`).join('\n')
}

const resultImages = (content: unknown): ToolImage[] | string => checkedImages(Array.isArray(content) ? content.filter(isImage) : [])

export function checkedImages(images: readonly unknown[]): ToolImage[] | string {
  if (!images.every(isToolImage)) return 'The tool returned an image Shikidan can’t read, so none were passed on.'
  if (images.length > MAX_IMAGES) return `The tool returned too many images (more than ${MAX_IMAGES}), so none were passed on.`
  if (images.some(image => image.data.length * 3 / 4 > MAX_IMAGE_BYTES)) return `The tool returned an image that is too large (over ${MAX_IMAGE_BYTES / 1_000_000} MB), so it was not passed on.`
  return images.map(({ data, mimeType }) => ({ data, mimeType }))
}

export const MCP_START_MS = 20_000
export const MCP_CALL_MS = 120_000

export function createMcpPool(opts: McpPoolOptions) {
  const { store } = opts
  const idleMs = opts.idleMs ?? 600_000
  const startMs = opts.startMs ?? MCP_START_MS
  const callMs = opts.callMs ?? MCP_CALL_MS
  const listMs = opts.listMs ?? 30_000
  const port = opts.port ?? listenTarget().port
  const live = new Map<string, Live>()
  const logs = new Map<string, string[]>()

  async function connect(spec: ServerSpec, secrets: readonly McpSecret[], onLine?: (line: string) => void, signal?: AbortSignal): Promise<Client> {
    const refusal = checkServerUrl(spec, port, secrets.some(secret => secret.kind === 'header'))
    if (refusal !== null) throw new Error(refusal)
    const headers = Object.fromEntries(secrets.filter(secret => secret.kind === 'header').map(secret => [secret.name, secret.value]))
    let transport: Transport
    if (spec.transport === 'stdio') {
      const stdio = new StdioClientTransport({ command: spec.command, args: spec.args, env: serverEnv(process.env, secrets), cwd: homedir(), stderr: onLine === undefined ? 'ignore' : 'pipe' })
      if (onLine !== undefined) {
        const redact = redactor(secrets)
        const unfinishedSecret = Math.max(0, ...secrets.map(secret => secret.value.length))
        let partial = ''
        stdio.stderr?.on('data', (chunk: Buffer) => {
          const lines = (partial + chunk.toString('utf8')).split('\n')
          partial = redact(lines.pop()!)
          lines.forEach(line => onLine(redact(line)))
          while (partial.length > MAX_LOG_LINE + unfinishedSecret) {
            const head = clip(partial, MAX_LOG_LINE)
            onLine(head)
            partial = partial.slice(head.length)
          }
        })
        stdio.stderr?.on('end', () => { if (partial !== '') onLine(redact(partial)) })
      }
      transport = stdio
    } else {
      const options = { requestInit: { headers }, fetch: noRedirectFetch }
      transport = spec.transport === 'sse' ? new SSEClientTransport(new URL(spec.url), options) : new StreamableHTTPClientTransport(new URL(spec.url), options)
    }
    const client = new Client({ name: 'shikidan', version: '1.0.0' })
    try {
      await settleWithin(client.connect(transport, { timeout: startMs }), startMs, new Error(`It didn’t start within ${startMs / 1000} s.`), signal)
    } catch (error) {
      await Promise.all([client.close(), transport.close()].map(closing => closing.catch(() => undefined)))
      throw error
    }
    return client
  }

  async function listTools(client: Client, label: string, redact: Redact): Promise<ToolInfo[]> {
    const deadline = Date.now() + listMs
    const late = new SlowListing(`Listing its tools took longer than ${listMs / 1000} s.`)
    const inTime = () => { if (Date.now() >= deadline) throw late }
    const listing = async () => {
      const tools: ToolInfo[] = []
      let cursor: string | undefined
      for (let page = 0; page < MAX_TOOL_PAGES && tools.length < MAX_TOOLS; page += 1) {
        const result = await client.request({ method: 'tools/list', params: cursor === undefined ? {} : { cursor } }, toolList, { timeout: startMs })
        for (const [index, tool] of (result.tools as ListedTool[]).entries()) {
          if (tools.length === MAX_TOOLS) break
          if (index % CHECKS_PER_TURN === CHECKS_PER_TURN - 1) await nextTurn()
          inTime()
          const problem = toolProblem(tool)
          if (problem === null) tools.push(toolInfo(tool, redact))
          else console.warn(`MCP server ${label}: dropped tool ${JSON.stringify(clip(redact(String((tool as ListedTool | null)?.name)), 120))}: ${redact(problem)}.`)
        }
        cursor = result.nextCursor ?? undefined
        if (cursor === undefined) break
        inTime()
      }
      return tools
    }
    return settleWithin(listing(), listMs, late)
  }

  function keepLine(id: string, line: string): void {
    const kept = [...(logs.get(id) ?? []), clip(line, MAX_LOG_LINE)]
    logs.set(id, kept.slice(-LOG_LINES))
  }

  function touch(id: string, entry: Live): void {
    if (entry.idle !== null) clearTimeout(entry.idle)
    entry.idle = setTimeout(() => { if (entry.busy === 0 && live.get(id) === entry) void stopEntry(id, entry) }, idleMs)
    entry.idle.unref?.()
  }

  async function start(id: string, entry: Omit<Live, 'client'>): Promise<Client> {
    const server = await store.get(id)
    if (server === null) throw new Error(`There’s no server called ${id}.`)
    const secrets = await store.secrets(id)
    entry.redact = redactor(secrets)
    const client = await connect(serverSpec(server), secrets, line => keepLine(id, line), entry.abort.signal)
    await store.recordOk(id)
    return client
  }

  async function use<T>(id: string, run: (client: Client, redact: Redact) => Promise<T>): Promise<T> {
    const entry = live.get(id) ?? spawn(id)
    const failure = (error: unknown) => new Error(entry.redact(isUnreadableResult(error) ? UNREADABLE_RESULT : firstLine(error)))
    entry.busy += 1
    try {
      let client: Client
      try {
        client = await entry.client
      } catch (error) {
        if (!entry.abort.signal.aborted) await store.recordError(id, failure(error).message)
        throw failure(error)
      }
      try {
        return await run(client, entry.redact)
      } catch (error) {
        if (entry.abort.signal.aborted || (!entry.closed && failsOnlyTheCall(error))) throw failure(error)
        await store.recordError(id, failure(error).message)
        await stopEntry(id, entry)
        throw failure(error)
      }
    } finally {
      entry.busy -= 1
      if (live.get(id) === entry) touch(id, entry)
    }
  }

  function spawn(id: string): Live {
    const starting: Omit<Live, 'client'> = { ready: null, closed: false, abort: new AbortController(), redact: text => text, idle: null, busy: 0 }
    const entry: Live = Object.assign(starting, { client: start(id, starting) })
    live.set(id, entry)
    entry.client.then(client => {
      entry.ready = client
      client.onclose = () => {
        entry.closed = true
        dropLive(id, entry)
      }
    }, () => dropLive(id, entry))
    return entry
  }

  function dropLive(id: string, entry: Live): void {
    if (entry.idle !== null) clearTimeout(entry.idle)
    if (live.get(id) === entry) live.delete(id)
  }

  async function stopEntry(id: string, entry: Live): Promise<void> {
    dropLive(id, entry)
    entry.abort.abort()
    if (entry.ready !== null) return entry.ready.close().catch(() => undefined)
    void entry.client.then(client => client.close(), () => undefined).catch(() => undefined)
  }

  async function stop(id: string): Promise<void> {
    const entry = live.get(id)
    if (entry !== undefined) await stopEntry(id, entry)
  }

  return {
    async test(spec: ServerSpec, secrets: McpSecret[]): Promise<{ ok: true; tools: ToolInfo[] } | { ok: false; error: string }> {
      let client: Client | null = null
      try {
        client = await connect(spec, secrets)
        return { ok: true, tools: await listTools(client, spec.transport === 'stdio' ? spec.command : spec.url, redactor(secrets)) }
      } catch (error) {
        return { ok: false, error: redactor(secrets)(isUnreadableResult(error) ? UNREADABLE_RESULT : firstLine(error)) }
      } finally {
        await client?.close().catch(() => undefined)
      }
    },

    async tools(id: string): Promise<ToolInfo[]> {
      const tools = await use(id, (client, redact) => listTools(client, id, redact))
      await store.recordOk(id, tools)
      return tools
    },

    async call(id: string, tool: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean; images: ToolImage[] }> {
      const redact = redactor(await store.secrets(id))
      const fenced = (text: string, isError: boolean, images: ToolImage[] = []) => ({ text: externalText(`mcp:${id}`, tool, redact(text)), isError, images })
      try {
        const result = await use(id, client => client.callTool({ name: tool, arguments: args }, undefined, { timeout: callMs }))
        await store.recordOk(id)
        const images = resultImages(result.content)
        if (typeof images === 'string') return fenced(images, true)
        return fenced(resultText(result.content), result.isError === true, images)
      } catch (error) {
        return fenced(firstLine(error), true)
      }
    },

    async restart(id: string): Promise<void> {
      await stop(id)
      await use(id, async () => undefined)
    },

    stop,
    async stopAll(): Promise<void> { await Promise.all([...live.keys()].map(stop)) },
    log: (id: string): string[] => [...(logs.get(id) ?? [])],
    running: (id: string): boolean => live.has(id),
  }
}

export type McpPool = ReturnType<typeof createMcpPool>
