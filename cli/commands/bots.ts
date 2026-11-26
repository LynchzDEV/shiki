import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { segment } from '../client'
import { arg, emit, expandHome, flag, listOpt, oneOf, records, stringOpt, textArg, UsageError, type Command, type Context, type OptionSpec } from '../command'
import { cell, keyValue, table } from '../format'
import { follow } from './jobs'

type Json = Record<string, unknown>

const KINDS = ['preset', 'general', 'personal'] as const
const TOOLS = ['read', 'edit', 'web'] as const
const ROLES = ['admin', 'biz', 'po', 'dev'] as const
const ACCESS = ['allowed', 'ask', 'off'] as const
const CHARACTERS = ['mochi', 'kitsune', 'kumo', 'ofuda', 'hoshi', 'tama'] as const
const COLOURS = ['sakura', 'lilac', 'sky', 'mint', 'peach', 'paper'] as const
const POLICY_TOOLS = ['read', 'edit', 'web', 'terminal', 'slack', 'drive', 'clickup', 'github', 'mcp'] as const
const MEMBER_ROLES = ['biz', 'po', 'dev'] as const
const POWER_LABEL: Record<string, string> = { talk: 'Talk only', read: 'Reads files', full: 'Full access' }
const ACCESS_LABEL: Record<string, string> = { allowed: 'allowed', ask: 'asks first', off: 'off' }
const SERVER_ONLY_FIELDS = ['power', 'usable', 'unavailable']
const DEFAULT_LOOK = { kind: 'mochi', palette: 'sky' }
const DEFAULT_LIMITS = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }
const TERMINAL_WARNING = "A Dev terminal can read everything on this machine: other people's chats, saved secrets and the API token. Re-run with --yes."

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const botPath = (id: string): string => `/api/bots/${segment(id)}`
const botOf = (value: unknown): Json => (isRecord(value) && isRecord(value.bot) ? value.bot : {})
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

const BOT_OPTIONS: Record<string, OptionSpec> = {
  engine: { type: 'string', description: 'AI the bot runs on (default: claude)', placeholder: 'ID' },
  model: { type: 'string', description: 'model for that AI', placeholder: 'MODEL' },
  tools: { type: 'string', description: 'tools the bot may use: read,edit,web (default: none)', placeholder: 'LIST' },
  project: { type: 'string', multiple: true, description: 'project folder the bot works in', placeholder: 'PATH' },
  role: { type: 'string', multiple: true, description: 'role that may use the bot', placeholder: 'ROLE' },
  instructions: { type: 'string', description: 'the bot instructions', placeholder: 'TEXT' },
  'instructions-file': { type: 'string', description: 'file with the bot instructions', placeholder: 'FILE' },
  character: { type: 'string', description: 'mochi, kitsune, kumo, ofuda, hoshi or tama', placeholder: 'KIND' },
  colour: { type: 'string', description: 'sakura, lilac, sky, mint, peach or paper', placeholder: 'COLOUR' },
  description: { type: 'string', description: 'one-line description', placeholder: 'TEXT' },
}

function toolsOpt(ctx: Context): Json | undefined {
  const raw = stringOpt(ctx, 'tools')
  if (raw === undefined) return undefined
  const wanted = raw.split(',').map((tool) => tool.trim()).filter((tool) => tool !== '').map((tool) => oneOf(tool, TOOLS, 'a tool'))
  return Object.fromEntries(TOOLS.map((tool) => [tool, wanted.includes(tool)]))
}

function lookOpt(ctx: Context, saved: unknown): Json | undefined {
  const kind = stringOpt(ctx, 'character')
  const palette = stringOpt(ctx, 'colour')
  if (kind === undefined && palette === undefined) return undefined
  return {
    ...(isRecord(saved) ? saved : DEFAULT_LOOK),
    ...(kind === undefined ? {} : { kind: oneOf(kind, CHARACTERS, '--character') }),
    ...(palette === undefined ? {} : { palette: oneOf(palette, COLOURS, '--colour') }),
  }
}

async function instructionsOpt(ctx: Context): Promise<string | undefined> {
  const text = stringOpt(ctx, 'instructions')
  const file = stringOpt(ctx, 'instructions-file')
  if (text !== undefined && file !== undefined) throw new UsageError('give --instructions or --instructions-file, not both')
  return file === undefined ? text : readFile(resolve(ctx.cwd, expandHome(file)), 'utf8')
}

async function optionFields(ctx: Context, savedLook?: unknown): Promise<Json> {
  const tools = toolsOpt(ctx)
  const projects = listOpt(ctx, 'project')
  const roles = listOpt(ctx, 'role')
  const fields: Json = {
    engine: stringOpt(ctx, 'engine'),
    model: stringOpt(ctx, 'model'),
    description: stringOpt(ctx, 'description'),
    tools,
    projects: projects.length === 0 ? undefined : projects.map(expandHome),
    roles: roles.length === 0 ? undefined : roles.map((role) => oneOf(role, ROLES, 'a role')),
    instructions: await instructionsOpt(ctx),
    look: lookOpt(ctx, savedLook),
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

function limitsText(limits: unknown): string {
  const { maxRunMinutes, answersPerDay, generalAsks } = isRecord(limits) ? limits : ({} as Json)
  return `${cell(maxRunMinutes)} min · ${answersPerDay === 0 ? 'no daily cap' : `${cell(answersPerDay)} answers a day`} · ${cell(generalAsks)} asks`
}

function readable(bot: Json): Json {
  const tools = TOOLS.filter((tool) => isRecord(bot.tools) && bot.tools[tool] === true)
  const look = isRecord(bot.look) ? bot.look : {}
  const list = (value: unknown): string => strings(value).join(', ') || 'none'
  return {
    ...bot,
    tools: tools.join(', ') || 'none',
    look: `${cell(look.kind)} · ${cell(look.palette)}`,
    roles: list(bot.roles), projects: list(bot.projects), starters: list(bot.starters),
    allowedModels: list(bot.allowedModels), canAsk: list(bot.canAsk),
    limits: limitsText(bot.limits),
  }
}

function botRows(value: unknown): string {
  const recent = new Set(strings(isRecord(value) ? value.recent : []))
  const pinned = strings(isRecord(value) ? value.pinned : [])
  const pinMark = (bot: Json): string => pinned.includes(String(bot.id)) ? ` (pinned ${pinned.indexOf(String(bot.id)) + 1})` : ''
  return table(records(value, 'bots'), [
    { header: 'ID', value: (bot) => `${cell(bot.id)}${recent.has(String(bot.id)) ? ' *' : ''}` },
    { header: 'NAME', value: (bot) => `${cell(bot.name)}${pinMark(bot)}${bot.unavailable ? ' (no longer available)' : ''}` },
    { header: 'KIND', value: (bot) => cell(bot.kind) },
    { header: 'AI', value: (bot) => `${cell(bot.engine)}${bot.model ? ` · ${String(bot.model)}` : ''}` },
    { header: 'POWER', value: (bot) => POWER_LABEL[String(bot.power)] ?? cell(bot.power) },
    { header: 'ROLES', value: (bot) => strings(bot.roles).join(',') },
  ])
}

async function listBots(ctx: Context): Promise<void> {
  const [bots, roster] = await Promise.all([ctx.client.get('/api/bots'), ctx.client.get('/api/roster')])
  emit(ctx, { ...(isRecord(bots) ? bots : {}), pinned: strings(isRecord(roster) ? roster.pinned : []) }, botRows)
}

async function pinnedNow(ctx: Context): Promise<string[]> {
  const roster = await ctx.client.get('/api/roster')
  return strings(isRecord(roster) ? roster.pinned : [])
}

async function savePinned(ctx: Context, pinned: string[], done: string): Promise<void> {
  emit(ctx, await ctx.client.put('/api/roster', { pinned }), () => `${done}\n`)
}

async function pinBot(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const pinned = await pinnedNow(ctx)
  await savePinned(ctx, pinned.includes(id) ? pinned : [...pinned, id], `Bot ${id} pinned.`)
}

async function unpinBot(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  await savePinned(ctx, (await pinnedNow(ctx)).filter((pinnedId) => pinnedId !== id), `Bot ${id} unpinned.`)
}

async function orderBots(ctx: Context): Promise<void> {
  await savePinned(ctx, ctx.rest, ctx.rest.length === 0 ? 'No bots are pinned.' : `Pinned: ${ctx.rest.join(', ')}.`)
}

async function addBot(ctx: Context): Promise<void> {
  const kind = oneOf(stringOpt(ctx, 'kind') ?? '', KINDS, '--kind')
  const from = stringOpt(ctx, 'from')
  if (kind === 'personal' && from === undefined) throw new UsageError('--from <presetId> is required for a personal bot')
  const body = {
    name: arg(ctx, 'name'), description: '', kind, presetId: from ?? null, look: DEFAULT_LOOK,
    engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [],
    tools: { read: false, edit: false, web: false }, projects: [], roles: [], canAsk: [], limits: DEFAULT_LIMITS,
    ...(await optionFields(ctx)),
  }
  const saved = await ctx.client.post('/api/bots', body)
  emit(ctx, saved, () => `Bot ${cell(botOf(saved).id)} added.\n`)
}

async function savedBot(ctx: Context, id: string): Promise<Json> {
  const bot = botOf(await ctx.client.get(botPath(id)))
  return Object.fromEntries(Object.entries(bot).filter(([key]) => !SERVER_ONLY_FIELDS.includes(key)))
}

async function editBot(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const bot = await savedBot(ctx, id)
  const saved = await ctx.client.put(botPath(id), { ...bot, ...(await optionFields(ctx, bot.look)) })
  emit(ctx, saved, () => `Bot ${id} saved.\n`)
}

async function removeBot(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  if (!flag(ctx, 'yes')) throw new UsageError(`This deletes bot ${id}; chats with it become read-only. Re-run with --yes.`)
  const result = await ctx.client.del(botPath(id))
  emit(ctx, result, () => `Bot ${id} removed.\n`)
}

async function chatWithBot(ctx: Context): Promise<number> {
  const id = arg(ctx, 'id')
  const prompt = await textArg(ctx, 'prompt')
  const bot = await savedBot(ctx, id)
  const job = await ctx.client.post('/api/jobs', { purpose: 'chat', bot: id, engine: bot.engine, cwd: stringOpt(ctx, 'cwd') ?? ctx.cwd, prompt })
  const chatId = String(isRecord(job) ? job.id : '')
  if (!flag(ctx, 'follow')) {
    emit(ctx, job, () => `Chat ${chatId} started with ${id}. Follow it with: shiki job follow ${chatId}\n`)
    return 0
  }
  if (ctx.json) ctx.out(`${JSON.stringify({ type: 'job', job })}\n`)
  else ctx.err(`Started chat ${chatId}\n`)
  return follow(ctx, chatId, true)
}

async function testBot(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const message = await textArg(ctx, 'message')
  const draft = await savedBot(ctx, id)
  const started = await ctx.client.post('/api/bots/test', { draft: { ...draft, id }, message, cwd: stringOpt(ctx, 'cwd') ?? ctx.cwd })
  const chatId = cell(isRecord(started) ? started.id : undefined)
  emit(ctx, started, () => `Test chat ${chatId} started (not saved to history). Follow it with: shiki job follow ${chatId}\n`)
}

function policyText(value: unknown): string {
  const policy = isRecord(value) && isRecord(value.policy) ? value.policy : {}
  const member = (role: string): Json => (isRecord(policy[role]) ? policy[role] : {})
  const cellFor = (role: string, tool: string): string => {
    if (tool === 'terminal') return role === 'dev' ? ACCESS_LABEL[String(member('dev').terminal)] ?? 'off' : '—'
    const access = member(role)[tool]
    return typeof access === 'string' ? ACCESS_LABEL[access] ?? access : 'off'
  }
  const matrix = table([...POLICY_TOOLS], [
    { header: 'TOOL', value: (tool) => tool },
    { header: 'ADMIN', value: () => 'allowed' },
    ...MEMBER_ROLES.map((role) => ({ header: role.toUpperCase(), value: (tool: string) => cellFor(role, tool) })),
  ])
  const projects = MEMBER_ROLES.map((role) => {
    const paths = strings(member(role).readProjects)
    return `Read projects (${role}): ${paths.length === 0 ? 'none' : paths.join(', ')}\n`
  })
  return `${matrix}\n${projects.join('')}`
}

async function showPolicy(ctx: Context): Promise<void> {
  emit(ctx, await ctx.client.get('/api/policy'), policyText)
}

async function setPolicy(ctx: Context): Promise<void> {
  const role = arg(ctx, 'role')
  const tool = arg(ctx, 'tool')
  const access = oneOf(arg(ctx, 'access'), ACCESS, '<access>')
  if (role === 'dev' && tool === 'terminal' && access !== 'off' && !flag(ctx, 'yes')) throw new UsageError(TERMINAL_WARNING)
  const result = await ctx.client.put('/api/policy', { role, tool, access })
  emit(ctx, result, policyText)
}

async function setReadProjects(ctx: Context): Promise<void> {
  const readProjects = ctx.rest.slice(1).map(expandHome)
  const result = await ctx.client.put('/api/policy', { role: arg(ctx, 'role'), readProjects })
  emit(ctx, result, policyText)
}

const CWD_OPTION: Record<string, OptionSpec> = { cwd: { type: 'string', description: 'folder to chat in (default: current folder)', placeholder: 'DIR' } }
const YES_OPTION: Record<string, OptionSpec> = { yes: { type: 'boolean', description: 'confirm' } }

export const botCommands: Command[] = [
  { path: ['bots'], summary: 'List the bots', run: listBots },
  { path: ['bots', 'list'], summary: 'List the bots (* = recently used)', run: listBots },
  { path: ['bots', 'pin'], args: ['id'], summary: 'Pin a bot to the top of the bot list, after the bots already pinned', run: pinBot },
  { path: ['bots', 'unpin'], args: ['id'], summary: 'Unpin a bot', run: unpinBot },
  { path: ['bots', 'order'], args: ['id...'], summary: 'Set the pinned bots, in this order; no id unpins them all', run: orderBots },
  { path: ['bots', 'show'], args: ['id'], summary: 'Show one bot', run: async (ctx) => emit(ctx, await ctx.client.get(botPath(arg(ctx, 'id'))), (value) => keyValue(readable(botOf(value)))) },
  {
    path: ['bots', 'add'], args: ['name'], summary: 'Create a bot',
    options: { kind: { type: 'string', description: 'preset, general or personal', placeholder: 'KIND' }, from: { type: 'string', description: 'preset a personal bot starts from', placeholder: 'PRESET' }, ...BOT_OPTIONS },
    run: addBot,
  },
  { path: ['bots', 'edit'], args: ['id'], summary: 'Change a bot; only the options you give change', options: BOT_OPTIONS, run: editBot },
  { path: ['bots', 'remove'], args: ['id'], summary: 'Delete a bot (needs --yes)', options: YES_OPTION, run: removeBot },
  {
    path: ['bots', 'chat'], args: ['id', 'prompt'], summary: 'Start a chat with a bot (- reads stdin)',
    options: { ...CWD_OPTION, follow: { type: 'boolean', description: 'stream the reply until the chat ends' } },
    run: chatWithBot,
  },
  { path: ['bots', 'test'], args: ['id', 'message'], summary: 'Try the saved bot in a chat that is not kept in history', options: CWD_OPTION, run: testBot },
  { path: ['access'], summary: 'Show what each role may let bots use', run: showPolicy },
  { path: ['access', 'show'], summary: 'Show what each role may let bots use', run: showPolicy },
  {
    path: ['access', 'set'], args: ['role', 'tool', 'access'], summary: 'Set a role\'s access to a tool: allowed, ask or off',
    options: { yes: { type: 'boolean', description: 'confirm giving a Dev terminal' } },
    run: setPolicy,
  },
  { path: ['access', 'projects'], args: ['role', 'path...'], summary: 'Set the projects a role may read; none clears them', run: setReadProjects },
]
