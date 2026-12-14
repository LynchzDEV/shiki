import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { ApiError, segment } from '../client'
import { arg, countOpt, emit, expandHome, flag, listOpt, oneOf, records, stringOpt, textArg, UsageError, type Command, type Context, type OptionSpec } from '../command'
import { cell, keyValue, table } from '../format'
import { OWNER_OPTION, ownersOf, type Owners } from '../owners'
import { follow } from './jobs'
import { readEnv } from '../../server/env'
import { idsIn, namesIn, projectIdsFor, projectList } from './projects'

type Json = Record<string, unknown>

const KINDS = ['preset', 'general', 'personal'] as const
const SHARED_KINDS = ['preset', 'general'] as const
const TOOLS = ['read', 'edit', 'web'] as const
const ROLES = ['admin', 'biz', 'po', 'dev'] as const
const ACCESS = ['allowed', 'ask', 'off'] as const
const CUSTOM_KIND = /^c-[0-9a-f]{16}$/
export const CHARACTERS = ['mochi', 'kitsune', 'kumo', 'ofuda', 'hoshi', 'tama', 'daruma', 'onigiri', 'usagi'] as const
const COLOURS = ['sakura', 'lilac', 'sky', 'mint', 'peach', 'paper'] as const
const POLICY_TOOLS = ['read', 'edit', 'web', 'terminal', 'slack-read', 'slack-post', 'drive', 'clickup', 'github'] as const
const APPS = ['slack', 'drive', 'clickup', 'github'] as const
const MCP_APP = /^mcp:[a-z][a-z0-9-]{0,19}$/
const PLUGIN_APP = /^plugin:[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/
const MEMBER_ROLES = ['biz', 'po', 'dev'] as const
const POWER_LABEL: Record<string, string> = { talk: 'Talk only', read: 'Reads files', full: 'Full access' }
const ACCESS_LABEL: Record<string, string> = { allowed: 'allowed', ask: 'asks first', off: 'off' }
const SERVER_ONLY_FIELDS = ['power', 'usable', 'unavailable', 'missingProjects', 'projectNames', 'hasRepos']
const FROM_PRESET_FIELDS = ['model', 'engine', 'engines', 'projects', 'tools', 'apps']
const SETTINGS_FIELDS = ['description', 'kind', 'look', 'engine', 'engines', 'model', 'allowedModels', 'instructions', 'starters', 'tools', 'apps', 'projects', 'roles', 'botsCanAsk', 'canAsk', 'limits']
const DEFAULT_LOOK = { kind: 'mochi', palette: 'sky' }
const DEFAULT_LIMITS = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }
const TERMINAL_WARNING = "A Dev terminal can read everything on this machine: other people's chats, saved secrets and the API token. Re-run with --yes."

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const botId = (id: string): string => id === 'shiki' ? 'shikidan' : id
const botPath = (id: string): string => `/api/bots/${segment(botId(id))}`
const botOf = (value: unknown): Json => (isRecord(value) && isRecord(value.bot) ? value.bot : {})
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

const BOT_OPTIONS: Record<string, OptionSpec> = {
  engine: { type: 'string', description: 'AI the bot runs on (default: claude)', placeholder: 'ID' },
  engines: { type: 'string', description: 'AIs the bot can use, the first is its default', placeholder: 'IDS' },
  model: { type: 'string', description: 'model for that AI; default for no model of its own', placeholder: 'MODEL' },
  tools: { type: 'string', description: 'tools the bot may use: read,edit,web (default: none; a personal bot gets every tool its preset allows)', placeholder: 'LIST' },
  apps: { type: 'string', description: 'connectors, MCP servers and plugin tools the bot may use: slack,drive,clickup,github,mcp:<id>,plugin:<id>; empty for none', placeholder: 'LIST' },
  project: { type: 'string', multiple: true, description: 'project the bot works on, by name; an empty value clears them', placeholder: 'NAME' },
  role: { type: 'string', multiple: true, description: 'role that may use the bot; an empty value clears them', placeholder: 'ROLE' },
  instructions: { type: 'string', description: 'the bot instructions', placeholder: 'TEXT' },
  'instructions-file': { type: 'string', description: 'file with the bot instructions', placeholder: 'FILE' },
  character: { type: 'string', description: 'mochi, kitsune, kumo, ofuda, hoshi, tama, daruma, onigiri, usagi, or a c- kind from shiki looks', placeholder: 'KIND' },
  colour: { type: 'string', description: 'sakura, lilac, sky, mint, peach or paper', placeholder: 'COLOUR' },
  description: { type: 'string', description: 'one-line description', placeholder: 'TEXT' },
  starter: { type: 'string', multiple: true, description: 'starter prompt shown on New chat, up to 4; an empty value clears them', placeholder: 'TEXT' },
  'allowed-model': { type: 'string', multiple: true, description: 'model people may switch to; an empty value clears them', placeholder: 'MODEL' },
  'can-ask': { type: 'string', multiple: true, description: 'bot it may ask mid-chat (a preset or general bot with Bots on); an empty value clears them', placeholder: 'ID' },
  bots: { type: 'boolean', description: 'preset or general bot: other bots may ask it (it starts on)' },
  'no-bots': { type: 'boolean', description: 'preset or general bot: no bot may ask it' },
  'max-minutes': { type: 'string', description: 'longest answer time, 1 to 30 minutes', placeholder: 'N' },
  'answers-per-day': { type: 'string', description: 'answers per person per day, 0 for no limit', placeholder: 'N' },
  'general-asks': { type: 'string', description: 'questions to other bots per answer, 0 to 10', placeholder: 'N' },
}
const LIMIT_OPTIONS: Array<[string, keyof typeof DEFAULT_LIMITS, number, number]> = [
  ['max-minutes', 'maxRunMinutes', 1, 30], ['answers-per-day', 'answersPerDay', 0, Number.MAX_SAFE_INTEGER], ['general-asks', 'generalAsks', 0, 10],
]

function toolsOpt(ctx: Context): Json | undefined {
  const raw = stringOpt(ctx, 'tools')
  if (raw === undefined) return undefined
  const wanted = raw.split(',').map((tool) => tool.trim()).filter((tool) => tool !== '').map((tool) => oneOf(tool, TOOLS, 'a tool'))
  return Object.fromEntries(TOOLS.map((tool) => [tool, wanted.includes(tool)]))
}

function appsOpt(ctx: Context): string[] | undefined {
  const raw = stringOpt(ctx, 'apps')
  if (raw === undefined) return undefined
  const apps = raw.split(',').map((app) => app.trim()).filter((app) => app !== '')
  const unknown = apps.find((app) => !(APPS as readonly string[]).includes(app) && !MCP_APP.test(app) && !PLUGIN_APP.test(app))
  if (unknown !== undefined) throw new UsageError(`an app must be one of ${APPS.join(', ')}, mcp:<id>, plugin:<id>; got ${unknown}`)
  return apps
}

function lookOpt(ctx: Context, saved: unknown): Json | undefined {
  const kind = stringOpt(ctx, 'character')
  const palette = stringOpt(ctx, 'colour')
  if (kind === undefined && palette === undefined) return undefined
  const current = isRecord(saved) ? saved : DEFAULT_LOOK
  const base = kind === undefined ? current : { kind: characterOpt(kind), palette: current.palette }
  return { ...base, ...(palette === undefined ? {} : { palette: oneOf(palette, COLOURS, '--colour') }) }
}

function characterOpt(kind: string): string {
  return CUSTOM_KIND.test(kind) ? kind : oneOf(kind, CHARACTERS, '--character')
}

async function instructionsOpt(ctx: Context): Promise<string | undefined> {
  const text = stringOpt(ctx, 'instructions')
  const file = stringOpt(ctx, 'instructions-file')
  if (text !== undefined && file !== undefined) throw new UsageError('give --instructions or --instructions-file, not both')
  return file === undefined ? text : readFile(resolve(ctx.cwd, expandHome(file)), 'utf8')
}

const clearableList = (ctx: Context, name: string): string[] | undefined =>
  ctx.values[name] === undefined ? undefined : listOpt(ctx, name).filter((entry) => entry !== '')

function limitsOpt(ctx: Context, saved: unknown): Json | undefined {
  const given = LIMIT_OPTIONS.flatMap(([name, field, min, max]) => {
    const value = countOpt(ctx, name)
    if (value === undefined) return []
    if (value < min || value > max) throw new UsageError(`--${name} must be ${min} to ${max}`)
    return [[field, value]]
  })
  return given.length === 0 ? undefined : { ...(isRecord(saved) ? saved : DEFAULT_LIMITS), ...Object.fromEntries(given) }
}

function botsCanAskOpt(ctx: Context, kind: unknown): boolean | undefined {
  const [on, off] = [flag(ctx, 'bots'), flag(ctx, 'no-bots')]
  if (on && off) throw new UsageError('give --bots or --no-bots, not both')
  if ((on || off) && kind !== 'general' && kind !== 'preset') throw new UsageError('--bots and --no-bots are for preset and general bots')
  return on ? true : off ? false : undefined
}

async function projectsOpt(ctx: Context): Promise<string[] | undefined> {
  const names = clearableList(ctx, 'project')
  return names === undefined ? undefined : projectIdsFor(ctx, names)
}

function enginesOpt(ctx: Context, saved: Json): string[] | undefined {
  const listed = stringOpt(ctx, 'engines')
  if (listed !== undefined) return listed.split(',').map((id) => id.trim()).filter((id) => id !== '')
  const first = stringOpt(ctx, 'engine')
  return first === undefined ? undefined : [first, ...strings(saved.engines).filter((id) => id !== first)]
}

async function optionFields(ctx: Context, saved: Json = {}): Promise<Json> {
  const model = stringOpt(ctx, 'model')
  const engines = enginesOpt(ctx, saved)
  const fields: Json = {
    name: stringOpt(ctx, 'name'),
    ...(engines === undefined ? {} : { engine: engines[0], engines }),
    model: model === 'default' ? null : model,
    description: stringOpt(ctx, 'description'),
    tools: toolsOpt(ctx),
    apps: appsOpt(ctx),
    projects: await projectsOpt(ctx),
    roles: clearableList(ctx, 'role')?.map((role) => oneOf(role, ROLES, 'a role')),
    instructions: await instructionsOpt(ctx),
    look: lookOpt(ctx, saved.look),
    starters: clearableList(ctx, 'starter'),
    allowedModels: clearableList(ctx, 'allowed-model'),
    canAsk: clearableList(ctx, 'can-ask'),
    botsCanAsk: botsCanAskOpt(ctx, stringOpt(ctx, 'kind') ?? saved.kind),
    limits: limitsOpt(ctx, saved.limits),
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

function limitsText(limits: unknown): string {
  const { maxRunMinutes, answersPerDay, generalAsks } = isRecord(limits) ? limits : ({} as Json)
  return `${cell(maxRunMinutes)} min · ${answersPerDay === 0 ? 'no daily cap' : `${cell(answersPerDay)} answers a day`} · ${cell(generalAsks)} asks`
}

function readable({ missingProjects, projectNames, hasRepos: _hasRepos, toolsOff, appsOff: _appsOff, botsCanAsk, askable, ...bot }: Json): Json {
  const tools = TOOLS.filter((tool) => isRecord(bot.tools) && bot.tools[tool] === true)
  const look = isRecord(bot.look) ? bot.look : {}
  const list = (value: unknown): string => strings(value).join(', ') || 'none'
  return {
    ...bot,
    tools: tools.join(', ') || 'none',
    look: `${CUSTOM_KIND.test(String(look.kind)) ? `custom character (${cell(look.kind)})` : cell(look.kind)} · ${cell(look.palette)}`,
    ...(Array.isArray(bot.engines) ? { engines: list(bot.engines) } : {}),
    apps: list(bot.apps), roles: list(bot.roles), projects: list(projectNames), starters: list(bot.starters),
    allowedModels: list(bot.allowedModels), canAsk: list(bot.canAsk),
    limits: limitsText(bot.limits),
    ...(typeof botsCanAsk === 'boolean' ? { 'bots can ask': botsCanAsk ? 'yes' : 'no' } : {}),
    ...(Array.isArray(askable) ? { 'can ask now': list(askable) } : {}),
    ...(strings(missingProjects).length > 0 ? { 'no longer exists': list(missingProjects) } : {}),
  }
}

function botRows(value: unknown, owners: Owners): string {
  const recent = new Set(strings(isRecord(value) ? value.recent : []))
  const pinned = strings(isRecord(value) ? value.pinned : [])
  const pinMark = (bot: Json): string => pinned.includes(String(bot.id)) ? ` (pinned ${pinned.indexOf(String(bot.id)) + 1})` : ''
  return table(records(value, 'bots'), [
    { header: 'ID', value: (bot) => `${cell(bot.id)}${recent.has(String(bot.id)) ? ' *' : ''}` },
    { header: 'NAME', value: (bot) => `${cell(bot.name)}${pinMark(bot)}${bot.unavailable ? ' (no longer available)' : ''}` },
    { header: 'KIND', value: (bot) => cell(bot.kind) },
    { header: 'AI', value: (bot) => `${(Array.isArray(bot.engines) ? strings(bot.engines) : [cell(bot.engine)]).join(', ')}${bot.model ? ` · ${String(bot.model)}` : ''}` },
    { header: 'POWER', value: (bot) => POWER_LABEL[String(bot.power)] ?? cell(bot.power) },
    { header: 'ROLES', value: (bot) => strings(bot.roles).join(',') },
    ...owners.column,
  ])
}

async function listBots(ctx: Context): Promise<void> {
  const [bots, roster] = await Promise.all([ctx.client.get('/api/bots'), ctx.client.get('/api/roster')])
  const owners = await ownersOf(ctx, records(bots, 'bots'))
  emit(ctx, { ...(isRecord(bots) ? bots : {}), bots: owners.keep(records(bots, 'bots')), pinned: strings(isRecord(roster) ? roster.pinned : []) }, (shown) => botRows(shown, owners))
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
  const body = {
    name: arg(ctx, 'name'), description: '', kind, presetId: from ?? null, look: DEFAULT_LOOK,
    engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [],
    tools: Object.fromEntries(TOOLS.map((tool) => [tool, kind === 'personal' && from !== undefined])), projects: [], roles: [], canAsk: [], limits: DEFAULT_LIMITS,
    ...(await optionFields(ctx)),
  }
  const saved = await ctx.client.post('/api/bots', body)
  emit(ctx, saved, () => `Bot ${cell(botOf(saved).id)} added.\n`)
}

async function savedBot(ctx: Context, id: string): Promise<Json> {
  const bot = botOf(await ctx.client.get(botPath(id)))
  return Object.fromEntries(Object.entries(bot).filter(([key]) => !SERVER_ONLY_FIELDS.includes(key)))
}

const asCustomBot = (bot: Json): Json => isRecord(bot.tools) && bot.tools.edit === true && Array.isArray(bot.roles) ? { ...bot, roles: bot.roles.filter(role => role === 'admin') } : bot

async function editBot(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const shown = await savedBot(ctx, id)
  const bot = shown.kind === 'personal' ? Object.fromEntries(Object.entries(shown).filter(([key]) => !FROM_PRESET_FIELDS.includes(key))) : shown
  const kind = stringOpt(ctx, 'kind')
  const saved = await ctx.client.put(botPath(id), { ...bot, ...(await optionFields(ctx, bot)), ...(kind === undefined ? {} : { kind: oneOf(kind, SHARED_KINDS, '--kind') }) })
  emit(ctx, saved, () => `Bot ${id} saved.\n`)
}

function copyOf(bot: Json, name: string): Json {
  if (bot.kind !== 'personal' || bot.presetId === null) return { name, ...Object.fromEntries(SETTINGS_FIELDS.map((key) => [key, bot[key]])), presetId: null }
  return {
    name, description: '', kind: 'personal', presetId: bot.presetId, look: bot.look, engine: bot.engine, engines: bot.engines, model: bot.model,
    allowedModels: [], instructions: bot.instructions, starters: [], tools: Object.fromEntries(TOOLS.map((tool) => [tool, true])), projects: [], roles: [], canAsk: bot.canAsk, limits: DEFAULT_LIMITS,
  }
}

async function duplicateBot(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const saved = await ctx.client.post('/api/bots', copyOf(asCustomBot(await savedBot(ctx, id)), arg(ctx, 'name')))
  emit(ctx, saved, () => `Bot ${cell(botOf(saved).id)} added as a copy of ${id}.\n`)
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
  const job = await ctx.client.post('/api/jobs', { purpose: 'chat', bot: botId(id), engine: bot.engine, prompt })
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
  const draft = { ...asCustomBot(await savedBot(ctx, id)), id }
  const as = stringOpt(ctx, 'as')
  const role = as === undefined ? {} : { role: oneOf(as, ROLES, '--as') }
  const thread = stringOpt(ctx, 'chat')
  if (thread !== undefined) {
    const reply = await ctx.client.post(`/api/jobs/${segment(thread)}/reply`, { message, draft, ...role })
    const replyId = cell(isRecord(reply) ? reply.id : undefined)
    emit(ctx, reply, () => isRecord(reply) && reply.queued === true
      ? `Message queued in test chat ${thread}; it sends when the current reply finishes.\n`
      : `Reply ${replyId} started in test chat ${thread}. Follow it with: shiki job follow ${replyId}\n`)
    return
  }
  const started = await ctx.client.post('/api/bots/test', { draft, message, ...role })
  const chatId = cell(isRecord(started) ? started.id : undefined)
  emit(ctx, started, () => `Test chat ${chatId} started (not saved to history). Follow it with: shiki job follow ${chatId}\n`)
}

const chatOf = (ctx: Context): string | undefined => stringOpt(ctx, 'chat') ?? readEnv('CHAT_ID', ctx.env)

async function waitForAnswer(ctx: Context, turn: string): Promise<number> {
  for (;;) {
    const status = await ctx.client.get(`/api/bots/asks/${segment(turn)}`)
    const ask = isRecord(status) ? status : {}
    if (ask.status !== 'running') {
      if (ctx.json) ctx.out(`${JSON.stringify(status)}\n`)
      const name = cell(ask.name)
      if (ask.status === 'done') {
        if (!ctx.json) ctx.out(`${String(ask.answer ?? '')}\n`)
        return 0
      }
      if (ask.status === 'failed') ctx.err(`${name} couldn't answer: ${String(ask.error ?? '')}\n`)
      else ctx.err(ask.limit === true ? `${name} ran past its longest answer time and was stopped.\n` : `${name} was stopped before it answered.\n`)
      return 1
    }
    await Bun.sleep(ctx.pollMs)
  }
}

async function askBot(ctx: Context): Promise<number> {
  const turn = stringOpt(ctx, 'turn')
  if (turn !== undefined) return waitForAnswer(ctx, turn)
  const bot = arg(ctx, 'bot')
  const question = await textArg(ctx, 'question')
  const chat = chatOf(ctx)
  const started = await ctx.client.post('/api/bots/ask', { bot: botId(bot), question, ...(chat === undefined ? {} : { chat }) })
  const ids = isRecord(started) ? started : {}
  if (flag(ctx, 'no-wait')) {
    emit(ctx, started, () => `Asked ${bot}. Thread ${cell(ids.thread)}, turn ${cell(ids.turn)}.\n`)
    return 0
  }
  ctx.err(`Turn ${cell(ids.turn)}\nAsking ${bot}…\n`)
  return waitForAnswer(ctx, String(ids.turn ?? ''))
}

async function listAis(ctx: Context): Promise<void> {
  emit(ctx, await ctx.client.get(`${botPath(arg(ctx, 'id'))}/ais`), (value) => table(records(value, 'ais'), [
    { header: 'ENGINE', value: (ai) => cell(ai.engine) },
    { header: 'NAME', value: (ai) => cell(ai.name) },
    { header: '', value: (ai) => ai.isDefault === true ? 'default' : '' },
  ]))
}

async function listAsks(ctx: Context): Promise<void> {
  const chat = chatOf(ctx)
  if (chat === undefined) throw new UsageError('give --chat or set SKD_CHAT_ID')
  emit(ctx, await ctx.client.get(`/api/bots/asks?chat=${encodeURIComponent(chat)}`), (value) => table(records(value, 'asks'), [
    { header: 'THREAD', value: (ask) => cell(ask.thread) },
    { header: 'BOT', value: (ask) => cell(ask.bot) },
    { header: 'ASKED IN', value: (ask) => cell(ask.askedIn) },
    { header: 'STATUS', value: (ask) => cell(ask.status) },
    { header: 'QUESTION', value: (ask) => cell(ask.question) },
  ]))
}

function policyText(value: unknown, names: Map<string, string>, servers: string[], plugins: string[]): string {
  const policy = isRecord(value) && isRecord(value.policy) ? value.policy : {}
  const member = (role: string): Json => (isRecord(policy[role]) ? policy[role] : {})
  const label = (access: unknown): string => typeof access === 'string' ? ACCESS_LABEL[access] ?? access : 'off'
  const cellFor = (role: string, tool: string): string => {
    if (tool === 'terminal') return role === 'dev' ? ACCESS_LABEL[String(member('dev').terminal)] ?? 'off' : '—'
    const apps = member(role).apps
    return label(TOOLS.includes(tool as typeof TOOLS[number]) ? member(role)[tool] : isRecord(apps) ? apps[tool] : undefined)
  }
  const matrix = table([...POLICY_TOOLS, ...servers.map((id) => `mcp:${id}`), ...plugins], [
    { header: 'TOOL', value: (tool) => tool },
    { header: 'ADMIN', value: (tool) => (tool === 'slack-post' ? ACCESS_LABEL.ask! : 'allowed') },
    ...MEMBER_ROLES.map((role) => ({ header: role.toUpperCase(), value: (tool: string) => cellFor(role, tool) })),
  ])
  const projects = MEMBER_ROLES.map((role) => {
    const ids = strings(member(role).readProjects)
    return `Read projects (${role}): ${ids.length === 0 ? 'none' : ids.map((id) => names.get(id) ?? id).join(', ')}\n`
  })
  return `${matrix}\n${projects.join('')}`
}

function appRowsIn(value: unknown, pattern: RegExp): string[] {
  const policy = isRecord(value) && isRecord(value.policy) ? value.policy : {}
  const rows = MEMBER_ROLES.flatMap((role) => isRecord(policy[role]) && isRecord(policy[role].apps) ? Object.keys(policy[role].apps) : [])
  return [...new Set(rows.filter((row) => pattern.test(row)))]
}

const unlessRefused = (error: unknown): null => {
  if (error instanceof ApiError && error.status === 403) return null
  throw error
}

async function emitPolicy(ctx: Context, policy: unknown, projects?: Json[]): Promise<void> {
  const [list, mcp, installed] = await Promise.all([projects ?? projectList(ctx), ctx.client.get('/api/mcp').catch(unlessRefused), ctx.client.get('/api/plugins').catch(unlessRefused)])
  const servers = mcp === null ? appRowsIn(policy, MCP_APP).map((row) => row.slice(4)) : records(mcp, 'servers').map((server) => String(server.id))
  const offering = installed === null ? [] : records(installed, 'plugins').filter((plugin) => plugin.enabled === true && Array.isArray(plugin.tools) && plugin.tools.length > 0).map((plugin) => `plugin:${String(plugin.id)}`)
  const plugins = [...new Set([...offering, ...appRowsIn(policy, PLUGIN_APP)])]
  emit(ctx, policy, (value) => policyText(value, namesIn(list), servers, plugins))
}

async function showPolicy(ctx: Context): Promise<void> {
  await emitPolicy(ctx, await ctx.client.get('/api/policy'))
}

async function setPolicy(ctx: Context): Promise<void> {
  const role = arg(ctx, 'role')
  const tool = arg(ctx, 'tool')
  const access = oneOf(arg(ctx, 'access'), ACCESS, '<access>')
  if (role === 'dev' && tool === 'terminal' && access !== 'off' && !flag(ctx, 'yes')) throw new UsageError(TERMINAL_WARNING)
  await emitPolicy(ctx, await ctx.client.put('/api/policy', { role, tool, access }))
}

async function setReadProjects(ctx: Context): Promise<void> {
  const projects = await projectList(ctx)
  const readProjects = idsIn(projects, ctx.rest.slice(1))
  await emitPolicy(ctx, await ctx.client.put('/api/policy', { role: arg(ctx, 'role'), readProjects }), projects)
}

const YES_OPTION: Record<string, OptionSpec> = { yes: { type: 'boolean', description: 'confirm' } }

export const botCommands: Command[] = [
  { path: ['bots'], options: OWNER_OPTION, summary: 'List the bots', run: listBots },
  { path: ['bots', 'list'], options: OWNER_OPTION, summary: 'List the bots (* = recently used)', run: listBots },
  { path: ['bots', 'pin'], args: ['id'], summary: 'Pin a bot to the top of the bot list, after the bots already pinned', run: pinBot },
  { path: ['bots', 'unpin'], args: ['id'], summary: 'Unpin a bot', run: unpinBot },
  { path: ['bots', 'order'], args: ['id...'], summary: 'Set the pinned bots, in this order; no id unpins them all', run: orderBots },
  { path: ['bots', 'show'], args: ['id'], summary: 'Show one bot', run: async (ctx) => emit(ctx, await ctx.client.get(botPath(arg(ctx, 'id'))), (value) => keyValue(readable(botOf(value)))) },
  { path: ['bots', 'ais'], args: ['id'], summary: 'The AIs a one-bot chat with this bot can switch to', run: listAis },
  {
    path: ['bots', 'add'], args: ['name'], summary: 'Create a bot',
    options: { kind: { type: 'string', description: 'preset, general or personal', placeholder: 'KIND' }, from: { type: 'string', description: 'preset a personal bot starts from', placeholder: 'PRESET' }, ...BOT_OPTIONS },
    run: addBot,
  },
  { path: ['bots', 'edit'], args: ['id'], summary: 'Change a bot; only the options you give change', options: { name: { type: 'string', description: 'new name', placeholder: 'NAME' }, kind: { type: 'string', description: 'preset or general; a personal bot keeps its kind', placeholder: 'KIND' }, ...BOT_OPTIONS }, run: editBot },
  { path: ['bots', 'duplicate'], args: ['id', 'name'], summary: 'Make a new bot from a copy of a bot, with a new name', run: duplicateBot },
  { path: ['bots', 'remove'], args: ['id'], summary: 'Delete a bot (needs --yes)', options: YES_OPTION, run: removeBot },
  {
    path: ['bots', 'chat'], args: ['id', 'prompt'], summary: 'Start a chat with a bot (- reads stdin)',
    options: { follow: { type: 'boolean', description: 'stream the reply until the chat ends' } },
    run: chatWithBot,
  },
  {
    path: ['bots', 'test'], args: ['id', 'message'], summary: 'Try the saved bot in a chat that is not kept in history',
    options: {
      as: { type: 'string', description: 'role to test as: admin, or a role the bot is shared with (default: admin)', placeholder: 'ROLE' },
      chat: { type: 'string', description: 'test chat to continue, with the bot as saved now', placeholder: 'ID' },
    },
    run: testBot,
  },
  {
    path: ['bots', 'ask'], args: ['bot?', 'question?'], summary: "Ask another bot for a chat and print its answer (- reads stdin); the chat's bot counts as the asker",
    options: {
      chat: { type: 'string', description: 'chat the question is for (default: SKD_CHAT_ID; inside a bot turn the chat comes from its token)', placeholder: 'ID' },
      'no-wait': { type: 'boolean', description: 'print the thread and turn ids instead of waiting' },
      turn: { type: 'string', description: 'wait for an ask that already started', placeholder: 'ID' },
    },
    run: askBot,
  },
  {
    path: ['bots', 'asks'], summary: "The questions a chat's bot asked other bots",
    options: { chat: { type: 'string', description: 'chat to list (default: SKD_CHAT_ID)', placeholder: 'ID' } },
    run: listAsks,
  },
  { path: ['access'], summary: 'Show what each role may let bots use', run: showPolicy },
  { path: ['access', 'show'], summary: 'Show what each role may let bots use', run: showPolicy },
  {
    path: ['access', 'set'], args: ['role', 'tool', 'access'], summary: 'Set a role\'s access to a tool: allowed, ask or off',
    options: { yes: { type: 'boolean', description: 'confirm giving a Dev terminal' } },
    run: setPolicy,
  },
  { path: ['access', 'projects'], args: ['role', 'name...'], summary: 'Set the projects a role may read, by name; none clears them', run: setReadProjects },
]
