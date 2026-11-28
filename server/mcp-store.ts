import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { clip } from './fence'
import { rememberSecrets } from './remembered-secrets'
import { configDir } from './secrets'
import { atomicJson } from './workflows'

export type ServerSpec = { transport: 'stdio'; command: string; args: string[] } | { transport: 'http' | 'sse'; url: string }
export type McpSecret = { kind: 'env' | 'header'; name: string; value: string; treatAs?: 'secret' | 'setting' }
export type ToolInfo = { name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean }
export type McpServer = {
  id: string; name: string; line: string; transport: ServerSpec['transport']; command?: string; args?: string[]; url?: string
  tools: ToolInfo[]; addedAt: number; addedBy: string | null; lastOk: number | null; lastError: string | null
}
export type McpServerView = McpServer & { secretNames: string[]; status: string }

export class McpError extends Error {}

const MAX_LINE = 1024
const RESERVED_IDS = new Set(['shiki', 'shiki-apps', 'slack', 'drive', 'clickup', 'github'])
const SERVER_ID = /^[a-z][a-z0-9-]{0,19}$/
const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/
const STATUS_ERROR_LENGTH = 40
const MAX_ERROR = 500
const SECRET_NAME = /(^|_)(key|secret|pass|password|token|auth|cred|creds|credential|credentials|session|cookie|dsn|pat|jwt|private|cert)(_|$)|_URL$|(PASSWORD|PASSWD|PASS|KEY|TOKEN|SECRET|PAT|DSN)$/i

export function parseServerLine(line: string): ServerSpec | { error: string } {
  const trimmed = line.trim()
  if (trimmed === '') return { error: 'Enter a command or a URL.' }
  if (trimmed.length > MAX_LINE) return { error: `That line is too long (${MAX_LINE} characters at most).` }
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL
    try { url = new URL(trimmed) } catch { return { error: 'That URL doesn’t parse.' } }
    return { transport: url.pathname.endsWith('/sse') ? 'sse' : 'http', url: trimmed }
  }
  const words = splitWords(trimmed)
  if (words === null) return { error: 'A quote in that line is never closed.' }
  const [command, ...args] = words
  return { transport: 'stdio', command: command!, args }
}

function splitWords(line: string): string[] | null {
  const words: string[] = []
  let word: string | null = null
  let quote: '"' | "'" | null = null
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    if (quote === "'") {
      if (char === "'") quote = null
      else word += char
    } else if (char === '\\') {
      index += 1
      word = (word ?? '') + (line[index] ?? '')
    } else if (quote === '"') {
      if (char === '"') quote = null
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      word ??= ''
    } else if (/\s/.test(char)) {
      if (word !== null) words.push(word)
      word = null
    } else {
      word = (word ?? '') + char
    }
  }
  if (quote !== null) return null
  if (word !== null) words.push(word)
  return words
}

function ipv4(host: string): number[] | null {
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (mapped) {
    const [high, low] = [parseInt(mapped[1]!, 16), parseInt(mapped[2]!, 16)]
    return [high >> 8, high & 255, low >> 8, low & 255]
  }
  const parts = host.split('.')
  return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part)) ? parts.map(Number) : null
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || ipv4(host)?.[0] === 127
}

function isSelfAddress(host: string): boolean {
  const octets = ipv4(host)
  return isLoopback(host) || host === '::' || octets?.every(octet => octet === 0) === true || (octets?.[0] === 169 && octets[1] === 254)
}

export function checkServerUrl(spec: ServerSpec, port: number, hasHeaderSecret: boolean): string | null {
  if (spec.transport === 'stdio') return null
  const url = new URL(spec.url)
  const host = hostOf(url)
  const urlPort = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port)
  if (urlPort === port && isSelfAddress(host)) return 'That address is Shikidan itself.'
  if (hasHeaderSecret && url.protocol === 'http:' && !isLoopback(host)) return 'Use https:// for a server that needs a token.'
  return null
}

export function mcpServerId(name: string): string | { error: string } {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20).replace(/-+$/, '')
  if (RESERVED_IDS.has(id)) return { error: 'That name is taken by Shikidan.' }
  if (!SERVER_ID.test(id)) return { error: 'Start the name with a letter.' }
  return id
}

export function statusLabel(server: Pick<McpServer, 'lastError'>): string {
  return server.lastError === null ? 'Running' : `Failing · ${clip(server.lastError, STATUS_ERROR_LENGTH)}`
}

const toolSchema = z.object({ name: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()), readOnly: z.boolean() })
const serverSchema = z.object({
  id: z.string().regex(SERVER_ID), name: z.string(), line: z.string(), transport: z.enum(['stdio', 'http', 'sse']),
  command: z.string().optional(), args: z.array(z.string()).optional(), url: z.string().optional(),
  tools: z.array(toolSchema), addedAt: z.number(), addedBy: z.string().nullable(), lastOk: z.number().nullable(), lastError: z.string().nullable(),
})
const secretSchema = z.object({ kind: z.enum(['env', 'header']), name: z.string(), value: z.string(), treatAs: z.enum(['secret', 'setting']).optional() })
const fileSchema = z.object({ servers: z.array(serverSchema), secrets: z.record(z.string(), z.array(secretSchema)) })
type McpFile = z.infer<typeof fileSchema>

function specFields(line: string): Pick<McpServer, 'transport' | 'command' | 'args' | 'url'> {
  const spec = parseServerLine(line)
  if ('error' in spec) throw new McpError(spec.error)
  return spec.transport === 'stdio' ? { transport: 'stdio', command: spec.command, args: spec.args } : { transport: spec.transport, url: spec.url }
}

export function checkSecret(secret: McpSecret): void {
  if (secret.kind === 'env' && !ENV_NAME.test(secret.name)) throw new McpError('Secret names for commands use A-Z, 0-9 and _.')
  if (secret.kind === 'header' && !HEADER_NAME.test(secret.name)) throw new McpError('Header names use letters, digits and -.')
}

export const isSecretValue = (secret: McpSecret): boolean => (secret.treatAs ?? (secret.kind === 'header' || SECRET_NAME.test(secret.name) ? 'secret' : 'setting')) === 'secret'

const SCHEME_TOKEN = /^[A-Za-z][\w.+-]*\s+(\S.*)$/s

export function secretParts(secret: McpSecret): string[] {
  if (!isSecretValue(secret)) return []
  const token = secret.kind === 'header' ? SCHEME_TOKEN.exec(secret.value.trim())?.[1]?.trim() : undefined
  return token === undefined ? [secret.value] : [secret.value, token]
}

const secretValuesOf = (file: McpFile): string[] => Object.values(file.secrets).flat().flatMap(secretParts)

const withSecret = (secrets: McpSecret[], secret: McpSecret): McpSecret[] =>
  [...secrets.filter(stored => stored.name !== secret.name), { ...secret, treatAs: isSecretValue(secret) ? 'secret' : 'setting' }]

export function serverSpec(server: McpServer): ServerSpec {
  return server.transport === 'stdio' ? { transport: 'stdio', command: server.command!, args: server.args ?? [] } : { transport: server.transport, url: server.url! }
}

export function createMcpStore(dir = configDir()) {
  const file = join(dir, 'mcp-servers.json')
  let writes: Promise<unknown> = Promise.resolve()

  async function read(): Promise<McpFile> {
    let raw: string
    try { raw = await readFile(file, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { servers: [], secrets: {} }
      throw error
    }
    return fileSchema.parse(JSON.parse(raw))
  }

  function change<T>(edit: (current: McpFile) => { next: McpFile; result: T }): Promise<T> {
    const run = writes.then(async () => {
      const current = await read()
      rememberSecrets(dir, secretValuesOf(current))
      const { next, result } = edit(current)
      await mkdir(dir, { recursive: true })
      await atomicJson(file, next)
      return result
    })
    writes = run.catch(() => undefined)
    return run
  }

  function existing(current: McpFile, id: string): McpServer {
    const server = current.servers.find(candidate => candidate.id === id)
    if (server === undefined) throw new McpError(`There’s no server called ${id}.`)
    return server
  }

  const replace = (current: McpFile, server: McpServer): McpFile => ({ ...current, servers: current.servers.map(stored => stored.id === server.id ? server : stored) })

  return {
    list: async (): Promise<McpServer[]> => (await read()).servers,
    get: async (id: string): Promise<McpServer | null> => (await read()).servers.find(server => server.id === id) ?? null,
    secrets: async (id: string): Promise<McpSecret[]> => (await read()).secrets[id] ?? [],
    secretValues: async (): Promise<string[]> => secretValuesOf(await read()),

    add(input: { name: string; line: string; tools: ToolInfo[]; by: string | null; secrets: McpSecret[] }): Promise<McpServer> {
      return change(current => {
        const id = mcpServerId(input.name)
        if (typeof id !== 'string') throw new McpError(id.error)
        if (current.servers.some(server => server.id === id)) throw new McpError(`There’s already a server called ${input.name.trim()}.`)
        input.secrets.forEach(checkSecret)
        const server: McpServer = { id, name: input.name.trim(), line: input.line.trim(), ...specFields(input.line), tools: input.tools, addedAt: Date.now(), addedBy: input.by, lastOk: null, lastError: null }
        const secrets = input.secrets.reduce(withSecret, [] as McpSecret[])
        return { next: { servers: [...current.servers, server], secrets: { ...current.secrets, [id]: secrets } }, result: server }
      })
    },

    update(id: string, patch: { name?: string; line?: string; tools?: ToolInfo[] }): Promise<McpServer> {
      return change(current => {
        const { command: _command, args: _args, url: _url, ...stored } = existing(current, id)
        const line = patch.line?.trim() ?? stored.line
        const server: McpServer = { ...stored, ...specFields(line), line, name: patch.name?.trim() ?? stored.name, tools: patch.tools ?? stored.tools }
        return { next: replace(current, server), result: server }
      })
    },

    remove(id: string): Promise<void> {
      return change(current => {
        const { [id]: _removed, ...secrets } = current.secrets
        return { next: { servers: current.servers.filter(server => server.id !== id), secrets }, result: undefined }
      })
    },

    setSecret(id: string, secret: McpSecret): Promise<void> {
      return change(current => {
        existing(current, id)
        checkSecret(secret)
        return { next: { ...current, secrets: { ...current.secrets, [id]: withSecret(current.secrets[id] ?? [], secret) } }, result: undefined }
      })
    },

    unsetSecret(id: string, name: string): Promise<void> {
      return change(current => {
        existing(current, id)
        return { next: { ...current, secrets: { ...current.secrets, [id]: (current.secrets[id] ?? []).filter(secret => secret.name !== name) } }, result: undefined }
      })
    },

    recordOk(id: string, tools?: ToolInfo[]): Promise<void> {
      return change(current => {
        const server = current.servers.find(candidate => candidate.id === id)
        if (server === undefined) return { next: current, result: undefined }
        return { next: replace(current, { ...server, tools: tools ?? server.tools, lastOk: Date.now(), lastError: null }), result: undefined }
      })
    },

    recordError(id: string, message: string): Promise<void> {
      return change(current => {
        const server = current.servers.find(candidate => candidate.id === id)
        if (server === undefined) return { next: current, result: undefined }
        return { next: replace(current, { ...server, lastError: clip(message.split('\n')[0]!.trim(), MAX_ERROR) }), result: undefined }
      })
    },
  }
}

export type McpStore = ReturnType<typeof createMcpStore>

export async function mcpViews(store: McpStore): Promise<McpServerView[]> {
  const servers = await store.list()
  return Promise.all(servers.map(async server => ({ ...server, secretNames: (await store.secrets(server.id)).map(secret => secret.name), status: statusLabel(server) })))
}
