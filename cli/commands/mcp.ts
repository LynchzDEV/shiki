import { segment } from '../client'
import { arg, emit, flag, listOpt, records, stringOpt, UsageError, type Command, type Context, type OptionSpec } from '../command'
import { cell, table } from '../format'
import { shortSecretWarning } from '../../server/log-redaction'
import { isSecretValue, type McpSecret } from '../../server/mcp-store'

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const serverPath = (id: string): string => `/api/mcp/${segment(id)}`
const serverOf = (value: unknown): Json => (isRecord(value) && isRecord(value.server) ? value.server : {})
const toolNames = (server: Json): string[] => records(server, 'tools').map((tool) => String(tool.name).replaceAll(/[_-]+/g, ' '))
const firstFew = (names: string[], count: number): string => [...names.slice(0, count), ...(names.length > count ? ['…'] : [])].join(', ')
const toolCount = (count: number): string => `${count} tool${count === 1 ? '' : 's'}`

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/
const URL_WORD = /^https?:\/\/\S+$/i
const quoted = (word: string): string => SAFE_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`

function lineOf(words: readonly string[]): string {
  if (words.length === 0) throw new UsageError('put the command or URL after --, for example: -- npx @kumo/army-db-mcp')
  return words.length === 1 && URL_WORD.test(words[0]!) ? words[0]! : words.map(quoted).join(' ')
}

async function secretsOpt(ctx: Context): Promise<McpSecret[]> {
  const env = listOpt(ctx, 'env')
  const header = listOpt(ctx, 'header')
  if (env.length > 0 && header.length > 0) throw new UsageError('give --env names (for a command) or --header names (for a URL), not both')
  const names = env.length > 0 ? env : header
  if (names.length === 0) return []
  const values = (await ctx.stdin()).split(/\r?\n/).filter((value) => value !== '')
  if (values.length < names.length) throw new Error(`Expected ${names.length} values on stdin, one line per name; got ${values.length}.`)
  const kind = env.length > 0 ? 'env' : 'header'
  const treatAs = flag(ctx, 'setting') ? { treatAs: 'setting' as const } : {}
  return names.map((name, index) => ({ kind, name, value: values[index]!, ...treatAs }))
}

function warnShort(ctx: Context, secrets: readonly McpSecret[]): void {
  for (const secret of secrets) {
    const warning = isSecretValue(secret) ? shortSecretWarning(secret.value) : null
    if (warning !== null) ctx.err(`${warning}\n`)
  }
}

const withSecrets = (secrets: McpSecret[]): Json => (secrets.length === 0 ? {} : { secrets })

const serversText = (value: unknown): string => table(records(value, 'servers'), [
  { header: 'ID', value: (server) => cell(server.id) },
  { header: 'STATUS', value: (server) => cell(server.status) },
  { header: 'TOOLS', value: (server) => String(records(server, 'tools').length) },
  { header: 'LINE', value: (server) => cell(server.line) },
])

function serverText(server: Json): string {
  const title = server.name === server.id ? cell(server.id) : `${cell(server.name)} (${cell(server.id)})`
  const secrets = Array.isArray(server.secretNames) ? server.secretNames.map(String) : []
  return `${title}\nLine: ${String(server.line)}\nStatus: ${cell(server.status)}\nTools: ${toolNames(server).join(', ') || 'none'}\nSecrets: ${secrets.join(', ') || 'none'}\n`
}

async function showServer(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const server = records(await ctx.client.get('/api/mcp'), 'servers').find((entry) => entry.id === id)
  if (server === undefined) throw new Error(`There’s no server called ${id}.`)
  emit(ctx, server, () => serverText(server))
}

async function testServer(ctx: Context): Promise<number> {
  const line = lineOf(ctx.rest)
  const secrets = await secretsOpt(ctx)
  warnShort(ctx, secrets)
  const result = await ctx.client.post('/api/mcp/test', { line, ...withSecrets(secrets) })
  const answer = isRecord(result) ? result : {}
  if (answer.ok !== true) {
    if (ctx.json) ctx.out(`${JSON.stringify(result)}\n`)
    ctx.err(`Can’t start or reach it: ${cell(answer.error)}\n`)
    return 1
  }
  const names = toolNames(answer)
  emit(ctx, result, () => `Connected. Offers ${toolCount(names.length)}: ${firstFew(names, 3)}\n`)
  return 0
}

async function addServer(ctx: Context): Promise<void> {
  const [name, ...words] = ctx.rest
  const line = lineOf(words)
  const secrets = await secretsOpt(ctx)
  warnShort(ctx, secrets)
  const saved = await ctx.client.post('/api/mcp', { name, line, ...withSecrets(secrets) })
  const server = serverOf(saved)
  const names = toolNames(server)
  emit(ctx, saved, () => `Added ${cell(server.id)}: ${toolCount(names.length)} (${firstFew(names, 2)}).\n`)
}

async function editServer(ctx: Context): Promise<void> {
  const [id, ...words] = ctx.rest
  const name = stringOpt(ctx, 'name')
  if (name === undefined && words.length === 0) throw new UsageError('give --name or a new command or URL after --')
  const body = { ...(name === undefined ? {} : { name }), ...(words.length === 0 ? {} : { line: lineOf(words) }) }
  emit(ctx, await ctx.client.put(serverPath(id!), body), () => `Saved ${id}.\n`)
}

async function removeServer(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  if (!flag(ctx, 'yes')) throw new Error(`Add --yes to remove ${id}.`)
  emit(ctx, await ctx.client.del(serverPath(id)), () => `Removed ${id}.\n`)
}

async function restartServer(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const result = await ctx.client.post(`${serverPath(id)}/restart`)
  emit(ctx, result, () => `${id}: ${cell(isRecord(result) ? result.status : undefined)}\n`)
}

async function serverLog(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const result = await ctx.client.get(`${serverPath(id)}/log`)
  const lines = isRecord(result) && Array.isArray(result.lines) ? result.lines.map(String) : []
  emit(ctx, result, () => (lines.length === 0 ? `${id} has no log lines yet.\n` : `${lines.join('\n')}\n`))
}

async function setSecret(ctx: Context): Promise<void> {
  const [id, name] = [arg(ctx, 'id'), arg(ctx, 'name')]
  const value = (await ctx.stdin()).split(/\r?\n/)[0] ?? ''
  if (value === '') throw new Error('Put the value on stdin.')
  const body = { kind: flag(ctx, 'header') ? 'header' as const : 'env' as const, value, ...(flag(ctx, 'setting') ? { treatAs: 'setting' as const } : {}) }
  warnShort(ctx, [{ ...body, name }])
  emit(ctx, await ctx.client.put(`${serverPath(id)}/secrets/${segment(name)}`, body), () => `Saved ${name} for ${id}.\n`)
}

async function unsetSecret(ctx: Context): Promise<void> {
  const [id, name] = [arg(ctx, 'id'), arg(ctx, 'name')]
  emit(ctx, await ctx.client.del(`${serverPath(id)}/secrets/${segment(name)}`), () => `Removed ${name} from ${id}.\n`)
}

const SETTING_OPTION: Record<string, OptionSpec> = { setting: { type: 'boolean', description: 'the values are settings, not secrets: shown in logs and to bots' } }
const SECRET_OPTIONS: Record<string, OptionSpec> = {
  env: { type: 'string', multiple: true, description: 'env variable the command needs; its value is one stdin line, in order', placeholder: 'NAME' },
  header: { type: 'string', multiple: true, description: 'header the URL needs; its value is one stdin line, in order', placeholder: 'NAME' },
  ...SETTING_OPTION,
}

export const mcpCommands: Command[] = [
  { path: ['mcp'], summary: 'List MCP servers, their tools and status', run: async (ctx) => emit(ctx, await ctx.client.get('/api/mcp'), serversText) },
  { path: ['mcp', 'show'], args: ['id'], summary: 'Show one MCP server', run: showServer },
  { path: ['mcp', 'test'], args: ['line...'], summary: 'Start a server (or reach a URL) given after -- and list its tools, without saving it', options: SECRET_OPTIONS, run: testServer },
  { path: ['mcp', 'add'], args: ['name', 'line...'], summary: 'Test, then add a server given after --, with its secrets from stdin', options: SECRET_OPTIONS, run: addServer },
  { path: ['mcp', 'edit'], args: ['id', 'line...'], summary: 'Rename a server, or give a new command or URL after -- (tested first)', options: { name: { type: 'string', description: 'new name', placeholder: 'NAME' } }, run: editServer },
  { path: ['mcp', 'remove'], args: ['id'], summary: 'Remove a server, its role rows and bot switches (needs --yes)', options: { yes: { type: 'boolean', description: 'confirm' } }, run: removeServer },
  { path: ['mcp', 'restart'], args: ['id'], summary: 'Restart a server', run: restartServer },
  { path: ['mcp', 'log'], args: ['id'], summary: "Print a server's last log lines, secrets hidden", run: serverLog },
  {
    path: ['mcp', 'secret', 'set'], args: ['id', 'name'], summary: 'Set a server secret from stdin: env for a command, --header for a URL',
    options: { header: { type: 'boolean', description: 'a header for a URL server (default: an env variable)' }, ...SETTING_OPTION },
    run: setSecret,
  },
  { path: ['mcp', 'secret', 'unset'], args: ['id', 'name'], summary: 'Remove a server secret', run: unsetSecret },
]
