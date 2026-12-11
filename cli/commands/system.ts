import { resolve } from 'node:path'

import { terminalPinKey, type PinnableTerminal } from '../../client/roster'
import { TERMINAL_PIN_KEY, TOO_MANY_TERMINALS } from '../../server/terminal-pin-key'
import { showHiddenChars } from '../../server/hidden-chars'
import { ApiError, segment } from '../client'
import { arg, countOpt, emit, expandHome, flag, listOpt, records, stringOpt, UsageError, type Command, type Context } from '../command'
import { cell, keyValue, relativeAge, table } from '../format'
import { OWNER_OPTION, ownersOf, type Owners } from '../owners'

const ROLE_NAMES = ['plan', 'execute', 'review'] as const
const ROLE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const NOT_ROLES: readonly string[] = ['autoReview', 'fallback']
const FLOW_APPROVAL_VALUES: Record<string, boolean> = { on: true, true: true, off: false, false: false }
const DEFAULT_ENGINE = 'claude'
const USAGE_WINDOWS: Array<[string, string]> = [['fiveHourPct', '5h'], ['weeklyPct', 'week'], ['monthlyPct', 'month']]

type RoleAssignment = { engine: string; model: string | null }
type ConnectionDoc = { builtins: string[]; connections: Array<Record<string, unknown>>; presets: Array<Record<string, unknown>> }

function chatHomeText(value: unknown): string {
  if (!isRecord(value) || value.ok !== true) return 'Chat home: not set. Set it with: shiki chat-home set <folder>\n'
  return `Chat home: ${cell(value.path)} (${value.source === 'config' ? 'set by you' : 'worked out from your projects'})\n`
}

function chatModeText(value: unknown): string {
  const config = isRecord(value) ? value : {}
  return `Command prompts: ${cell(config.mode)}\nClaude settings mode: ${cell(config.settingsMode)}\n`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function settle(promise: Promise<unknown>): Promise<unknown> {
  try {
    return await promise
  } catch (error) {
    if (error instanceof ApiError) return { error: error.message }
    throw error
  }
}

function usageLine(name: string, quota: unknown): string {
  if (!isRecord(quota)) return `  ${name}: -`
  if (quota.available !== true) return `  ${name}: unavailable${typeof quota.reason === 'string' ? ` (${quota.reason})` : ''}`
  const windows = USAGE_WINDOWS.filter(([key]) => typeof quota[key] === 'number').map(([key, label]) => `${label} ${quota[key]}%`)
  return `  ${name}: ${windows.length === 0 ? 'available' : windows.join(', ')}${name === 'claude' ? claudeSource(quota) : ''}`
}

function claudeSource(quota: Record<string, unknown>): string {
  if (quota.source === 'ccstatusline cache') return ' (ccstatusline cache, account not verified)'
  return typeof quota.blockPercent === 'number' ? ' (ccusage, all accounts, estimated)' : ''
}

function claudeAccountLine(quota: Record<string, unknown>): string[] {
  if (!isRecord(quota.claude) || !('account' in quota.claude)) return []
  return [`  claude account: ${typeof quota.claude.account === 'string' ? quota.claude.account : 'main'}`]
}

function roleLine(name: string, role: unknown): string {
  const assignment = isRecord(role) ? role : {}
  return `  ${name.padEnd(8)}${cell(assignment.engine)}${typeof assignment.model === 'string' ? ` (${assignment.model})` : ''}`
}

function statusText(url: string, doc: { quota: unknown; roles: unknown }): string {
  const quota = isRecord(doc.quota) ? doc.quota : {}
  const usage = 'error' in quota ? [`  ${cell(quota.error)}`] : Object.keys(quota).filter((key) => key !== 'peak').map((key) => usageLine(key, quota[key]))
  const roles = isRecord(doc.roles) ? doc.roles : {}
  const roleLines = 'error' in roles ? [`  ${cell(roles.error)}`] : roleNames(roles).map((name) => roleLine(name, roles[name]))
  const fallback = 'fallback' in roles ? [roles.fallback === null ? '  fallback off' : roleLine('fallback', roles.fallback)] : []
  return [`Shikidan: up at ${url}`, 'Usage:', ...usage, ...claudeAccountLine(quota), 'Roles:', ...roleLines, ...fallback, ...(typeof roles.autoReview === 'boolean' ? [`  auto-review ${roles.autoReview ? 'on' : 'off'}`] : [])].join('\n') + '\n'
}

function roleAssignment(value: unknown): RoleAssignment {
  const record = isRecord(value) ? value : {}
  return { engine: typeof record.engine === 'string' ? record.engine : '', model: typeof record.model === 'string' ? record.model : null }
}

function roleNames(roles: Record<string, unknown>): string[] {
  return [...ROLE_NAMES, ...Object.keys(roles).filter((name) => !(ROLE_NAMES as readonly string[]).includes(name) && !NOT_ROLES.includes(name) && isRecord(roles[name]))]
}

async function connectionDoc(ctx: Context): Promise<ConnectionDoc> {
  const doc = await ctx.client.get('/api/studio/connections')
  const builtins = isRecord(doc) && Array.isArray(doc.builtins) ? doc.builtins.filter((id): id is string => typeof id === 'string') : []
  return { builtins, connections: records(doc, 'connections'), presets: records(doc, 'presets') }
}

async function setRole(ctx: Context): Promise<void> {
  const role = arg(ctx, 'role')
  if (!ROLE_NAME.test(role) || NOT_ROLES.includes(role)) throw new UsageError('role must be plan, execute, review or a name of letters, digits, - and _')
  const engine = arg(ctx, 'connection')
  const doc = await connectionDoc(ctx).catch((error: unknown) => { if (error instanceof ApiError && error.status === 403) return null; throw error })
  const ids = doc && [...doc.builtins, ...doc.connections.map((connection) => String(connection.id))]
  if (ids && !ids.includes(engine)) throw new UsageError(`unknown AI "${engine}": use one of ${ids.join(', ')}, or add one with shiki connection add <preset>`)
  const current = await ctx.client.get('/api/roles')
  const roles = Object.fromEntries(roleNames(isRecord(current) ? current : {}).map((name) => [name, roleAssignment(isRecord(current) ? current[name] : undefined)]))
  const next = { ...roles, [role]: { engine, model: stringOpt(ctx, 'model') ?? null } }
  emit(ctx, await ctx.client.post('/api/roles', next), keyValue)
}

function listWithLimit(key: string, limit: number | undefined) {
  return (value: unknown): unknown => {
    if (limit === undefined || !isRecord(value) || !Array.isArray(value[key])) return value
    return { ...value, [key]: value[key].slice(0, limit) }
  }
}

function attentionText(value: unknown): string {
  const items = records(value, 'items')
  if (items.length === 0) return 'Nothing is waiting on you.\n'
  return table(items, [
    { header: 'KEY', value: (item) => cell(item.key) },
    { header: 'KIND', value: (item) => cell(item.kind) },
    { header: 'AGE', value: (item) => relativeAge(item.createdAt) },
    { header: 'TITLE', value: (item) => cell(showHiddenChars(String(item.title ?? ''))) },
  ])
}

const textList = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

function terminalsText(value: unknown, owners: Owners): string {
  const sessions = records(value, 'sessions')
  if (sessions.length === 0) return 'No live terminals.\n'
  const pinned = textList(isRecord(value) ? value.pinned : [])
  const pinMark = (row: Record<string, unknown>): string => {
    const at = pinned.indexOf(terminalPinKey({ kind: 'terminal', id: String(row.id), sessionId: typeof row.sessionId === 'string' ? row.sessionId : null }))
    return at < 0 ? '' : ` (pinned ${at + 1})`
  }
  return table(sessions, [
    { header: 'ID', value: (row) => cell(row.id) },
    { header: 'ENGINE', value: (row) => cell(row.engine) },
    { header: 'AGE', value: (row) => relativeAge(row.createdAt) },
    { header: 'TITLE', value: (row) => `${row.private === true ? 'Private terminal' : cell(row.title)}${pinMark(row)}` },
    ...owners.column,
    { header: 'CWD', value: (row) => cell(row.cwd) },
  ])
}

async function listTerminals(ctx: Context): Promise<void> {
  const [terminals, roster] = await Promise.all([ctx.client.get('/api/terminals'), ctx.client.get('/api/roster')])
  const owners = await ownersOf(ctx, records(terminals, 'sessions'))
  emit(ctx, { ...(isRecord(terminals) ? terminals : {}), sessions: owners.keep(records(terminals, 'sessions')), pinned: textList(isRecord(roster) ? roster.terminals : []) }, (shown) => terminalsText(shown, owners))
}

async function terminalRows(ctx: Context): Promise<PinnableTerminal[]> {
  return records(await ctx.client.get('/api/history'), 'items').flatMap((item) => (item.kind === 'terminal' || item.kind === 'claude-history') && typeof item.id === 'string'
    ? [{ kind: item.kind, id: item.id, sessionId: typeof item.sessionId === 'string' ? item.sessionId : null }]
    : [])
}

function pinKeyOf(rows: PinnableTerminal[], id: string): string {
  const row = rows.find((entry) => entry.id === id) ?? rows.find((entry) => entry.sessionId === id)
  if (row === undefined) throw new UsageError(`No terminal or session ${id}.`)
  return terminalPinKey(row)
}

async function pinnedTerminals(ctx: Context): Promise<string[]> {
  const roster = await ctx.client.get('/api/roster')
  return textList(isRecord(roster) ? roster.terminals : [])
}

async function saveTerminalPins(ctx: Context, terminals: string[], done: string): Promise<void> {
  emit(ctx, await ctx.client.put('/api/roster', { terminals }), () => `${done}\n`)
}

async function pinTerminal(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const key = pinKeyOf(await terminalRows(ctx), id)
  const pinned = await pinnedTerminals(ctx)
  try {
    await saveTerminalPins(ctx, pinned.includes(key) ? pinned : [...pinned, key], `Terminal ${id} pinned.`)
  } catch (error) {
    if (!(error instanceof ApiError) || error.message !== TOO_MANY_TERMINALS) throw error
    throw new ApiError(error.status, `${error.message} Run \`shiki terminals --json\` to see the pinned keys, then \`shiki terminal unpin <key>\`.`, error.body)
  }
}

async function closedTerminalKey(ctx: Context, id: string): Promise<string | null> {
  const row = (await terminalRows(ctx)).find((entry) => entry.kind === 'terminal' && entry.id === id)
  if (row !== undefined) return terminalPinKey(row)
  const session = records(await ctx.client.get('/api/terminals'), 'sessions').find((entry) => entry.id === id)
  return session === undefined ? null : terminalPinKey({ kind: 'terminal', id, sessionId: typeof session.sessionId === 'string' ? session.sessionId : null })
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

async function closeTerminal(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const lookup = await closedTerminalKey(ctx, id).then((key) => ({ key }), (error: unknown) => ({ error }))
  emit(ctx, await ctx.client.del(`/api/terminals/${segment(id)}`), keyValue)
  if ('error' in lookup) return ctx.err(`Warning: terminal ${id} is closed, but its pin could not be checked (${errorText(lookup.error)}). Run \`shiki terminals --json\` to see the pinned keys, then \`shiki terminal unpin <key>\`.\n`)
  const { key } = lookup
  if (key === null) return
  try {
    const pinned = await pinnedTerminals(ctx)
    if (pinned.includes(key)) await ctx.client.put('/api/roster', { terminals: pinned.filter((pinnedKey) => pinnedKey !== key) })
  } catch (error) {
    ctx.err(`Warning: terminal ${id} is closed, but its pin could not be removed (${errorText(error)}). Run \`shiki terminal unpin ${key}\`.\n`)
  }
}

async function unpinTerminal(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const key = TERMINAL_PIN_KEY.test(id) ? id : pinKeyOf(await terminalRows(ctx), id)
  await saveTerminalPins(ctx, (await pinnedTerminals(ctx)).filter((pinnedKey) => pinnedKey !== key), `Terminal ${id} unpinned.`)
}

async function orderTerminals(ctx: Context): Promise<void> {
  const rows = ctx.rest.length === 0 ? [] : await terminalRows(ctx)
  await saveTerminalPins(ctx, [...new Set(ctx.rest.map((id) => pinKeyOf(rows, id)))], ctx.rest.length === 0 ? 'No terminals are pinned.' : `Pinned: ${ctx.rest.join(', ')}.`)
}

function modelsText(models: unknown, state: unknown): string {
  const record = isRecord(state) ? state : {}
  const names = Array.isArray(models) ? models.filter((model): model is string => typeof model === 'string') : []
  const lines = [`models: ${names.length ? names.join(', ') : '(none)'}`]
  if (typeof record.current === 'string') lines.push(`current: ${record.current}`)
  lines.push(`checked: ${typeof record.checkedAt === 'number' ? `${relativeAge(record.checkedAt)} ago` : 'never'}`)
  if (typeof record.error === 'string') lines.push(`error: ${record.error}`)
  return `${lines.join('\n')}\n`
}

async function connectionModels(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  if (flag(ctx, 'refresh')) {
    const state = await ctx.client.post(`/api/studio/connections/${segment(id)}/models/refresh`)
    emit(ctx, state, (value) => modelsText(isRecord(value) ? value.models : [], value))
    return
  }
  const doc = await ctx.client.get('/api/studio/connections')
  const record = isRecord(doc) ? doc : {}
  if (!records(record, 'connections').some((connection) => connection.id === id)) throw new ApiError(404, `Connection "${id}" is not configured`)
  const state = isRecord(record.discovery) ? record.discovery[id] ?? null : null
  emit(ctx, state, (value) => modelsText(isRecord(record.models) ? record.models[id] : [], value))
}

function connectionChanges(ctx: Context): Record<string, unknown> {
  const command = stringOpt(ctx, 'command')
  const args = listOpt(ctx, 'arg')
  const models = listOpt(ctx, 'model')
  return { ...(command === undefined ? {} : { command }), ...(args.length ? { args } : {}), ...(models.length ? { models } : {}) }
}

async function saveConnection(ctx: Context, body: Record<string, unknown>): Promise<void> {
  const probe = flag(ctx, 'probe')
  if (probe && body.adapter === 'cli') throw new UsageError('CLI connections have no capability probe; drop --probe')
  const saved = await ctx.client.post('/api/studio/connections', body)
  if (!probe) return emit(ctx, saved, keyValue)
  emit(ctx, { connection: saved, probe: await ctx.client.post(`/api/studio/connections/${segment(String(body.id))}/probe`) }, keyValue)
}

async function addConnection(ctx: Context): Promise<void> {
  const name = arg(ctx, 'preset')
  const doc = await connectionDoc(ctx)
  const preset = doc.presets.find((candidate) => candidate.id === name)
  if (!preset) throw new UsageError(`unknown preset "${name}": use one of ${doc.presets.map((candidate) => String(candidate.id)).join(', ')}`)
  const id = stringOpt(ctx, 'id') ?? name
  if (doc.builtins.includes(id)) throw new UsageError(`"${id}" is a built-in AI`)
  if (doc.connections.some((connection) => connection.id === id)) throw new UsageError(`connection "${id}" already exists: use shiki connection set ${id}`)
  await saveConnection(ctx, { ...preset, id, ...connectionChanges(ctx) })
}

async function setConnection(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const changes = connectionChanges(ctx)
  if (Object.keys(changes).length === 0) throw new UsageError('nothing to change: pass --command, --arg or --model')
  const current = (await connectionDoc(ctx)).connections.find((connection) => connection.id === id)
  if (!current) throw new ApiError(404, `Connection "${id}" is not configured`)
  await saveConnection(ctx, { ...current, ...changes })
}

const CONNECTION_OPTIONS = {
  command: { type: 'string', description: 'command that starts the AI', placeholder: 'CMD' },
  arg: { type: 'string', multiple: true, description: 'one argument (replaces the saved list)', placeholder: 'ARG' },
  model: { type: 'string', multiple: true, description: 'one model id (replaces the saved list)', placeholder: 'M' },
  probe: { type: 'boolean', description: 'check the connection after saving' },
} as const

const MODEL_OPTION = { model: { type: 'string', description: 'model id', placeholder: 'M' } } as const

export const systemCommands: Command[] = [
  {
    path: ['status'],
    summary: 'Is Shikidan up, usage per provider, and who plays each role',
    run: async (ctx) => {
      const health = await ctx.client.get('/api/health')
      const [quota, roles] = await Promise.all([settle(ctx.client.get('/api/quota')), settle(ctx.client.get('/api/roles'))])
      emit(ctx, { health, quota, roles }, (doc) => statusText(ctx.client.url, doc as { quota: unknown; roles: unknown }))
    },
  },
  { path: ['roles'], summary: 'Show which engine plays each role, and the fallback AI', run: async (ctx) => emit(ctx, await ctx.client.get('/api/roles'), keyValue) },
  {
    path: ['roles', 'set'],
    args: ['role', 'connection'],
    options: MODEL_OPTION,
    summary: 'Give plan, execute, review or a named role to a built-in or connected AI (see shiki connections)',
    run: setRole,
  },
  { path: ['models'], summary: 'List the models each engine offers', run: async (ctx) => emit(ctx, await ctx.client.get('/api/models'), keyValue) },
  { path: ['providers'], summary: 'List connected AI providers', run: async (ctx) => emit(ctx, await ctx.client.get('/api/providers'), keyValue) },
  {
    path: ['history'],
    options: { limit: { type: 'string', description: 'show only the first N items', placeholder: 'N' } },
    summary: 'Recent chats, jobs, terminals and sessions (reply previews in JSON)',
    run: async (ctx) => {
      const history = await ctx.client.get('/api/history')
      emit(ctx, listWithLimit('items', countOpt(ctx, 'limit'))(history), keyValue)
    },
  },
  {
    path: ['outcomes'],
    options: {
      chat: { type: 'string', description: 'chat id', placeholder: 'ID' },
      terminal: { type: 'string', description: 'terminal id', placeholder: 'ID' },
      after: { type: 'string', description: 'skip the first N outcomes', placeholder: 'N' },
      limit: { type: 'string', description: 'at most N outcomes', placeholder: 'N' },
    },
    summary: 'Outcome ledger of one chat or terminal (pass exactly one of --chat/--terminal)',
    run: async (ctx) => {
      const chat = stringOpt(ctx, 'chat')
      const terminal = stringOpt(ctx, 'terminal')
      if ((chat === undefined) === (terminal === undefined)) throw new UsageError('pass exactly one of --chat or --terminal')
      const after = countOpt(ctx, 'after')
      const limit = countOpt(ctx, 'limit')
      const query = { chat, terminal, after: after === undefined ? undefined : String(after), limit: limit === undefined ? undefined : String(limit) }
      emit(ctx, await ctx.client.get('/api/outcomes', query), keyValue)
    },
  },
  { path: ['attention'], summary: 'What is waiting on you', run: async (ctx) => emit(ctx, await ctx.client.get('/api/attention'), attentionText) },
  {
    path: ['attention', 'dismiss'],
    args: ['key'],
    summary: 'Dismiss one waiting item (not permission requests)',
    run: async (ctx) => emit(ctx, await ctx.client.post(`/api/attention/${segment(arg(ctx, 'key'))}/dismiss`), keyValue),
  },
  { path: ['terminals'], options: OWNER_OPTION, summary: 'List live terminals, marking the ones pinned in the sidebar', run: listTerminals },
  {
    path: ['terminal', 'new'],
    options: {
      engine: { type: 'string', description: `engine to run (default ${DEFAULT_ENGINE})`, placeholder: 'E' },
      cwd: { type: 'string', description: 'folder to open in (default: current folder)', placeholder: 'DIR' },
      ...MODEL_OPTION,
      title: { type: 'string', description: 'terminal name', placeholder: 'T' },
      resume: { type: 'string', description: 'session id to resume', placeholder: 'SID' },
      workflow: { type: 'string', description: 'workflow id to pin', placeholder: 'ID' },
      revision: { type: 'string', description: 'workflow revision to pin', placeholder: 'REV' },
    },
    summary: 'Open a new terminal',
    run: async (ctx) => {
      const optional: Array<[string, string]> = [['model', 'model'], ['title', 'title'], ['resume', 'resumeSessionId'], ['workflow', 'workflowId'], ['revision', 'revision']]
      const body: Record<string, unknown> = { engine: stringOpt(ctx, 'engine') ?? DEFAULT_ENGINE, cwd: stringOpt(ctx, 'cwd') ?? ctx.cwd }
      for (const [option, field] of optional) {
        const value = stringOpt(ctx, option)
        if (value !== undefined) body[field] = value
      }
      emit(ctx, await ctx.client.post('/api/terminals', body), keyValue)
    },
  },
  {
    path: ['terminal', 'rename'],
    args: ['id', 'name'],
    summary: 'Rename a terminal',
    run: async (ctx) => emit(ctx, await ctx.client.patch(`/api/terminals/${segment(arg(ctx, 'id'))}`, { title: arg(ctx, 'name') }), keyValue),
  },
  {
    path: ['terminal', 'account'],
    args: ['id', 'name'],
    summary: 'Restart a Claude terminal on another Claude account (main is this machine’s login) and continue its conversation',
    run: async (ctx) => {
      const id = arg(ctx, 'id')
      const name = arg(ctx, 'name')
      emit(ctx, await ctx.client.post(`/api/terminals/${segment(id)}/account`, { account: name === 'main' ? null : name }), (record) => {
        const account = (record as { account?: unknown }).account
        return `Terminal ${id} now runs on Claude ${typeof account === 'string' ? `· ${account}` : '(main)'}.\n`
      })
    },
  },
  {
    path: ['terminal', 'close'],
    args: ['id'],
    summary: 'End a terminal, and unpin it from the sidebar',
    run: closeTerminal,
  },
  { path: ['terminal', 'pin'], args: ['id'], summary: 'Pin a terminal or Claude session to the top of the Terminals list, after the ones already pinned', run: pinTerminal },
  { path: ['terminal', 'unpin'], args: ['id'], summary: 'Unpin a terminal or Claude session', run: unpinTerminal },
  { path: ['terminal', 'order'], args: ['id...'], summary: 'Set the pinned terminals, in this order; no id unpins them all', run: orderTerminals },
  {
    path: ['terminal', 'thread'],
    args: ['id'],
    summary: 'Transcript of a terminal session',
    run: async (ctx) => emit(ctx, await ctx.client.get(`/api/terminals/${segment(arg(ctx, 'id'))}/thread`), keyValue),
  },
  {
    path: ['terminal', 'sessions'],
    options: { cwd: { type: 'string', description: 'folder to list sessions for (default: current folder)', placeholder: 'DIR' } },
    summary: 'Past sessions that a terminal could resume in a folder',
    run: async (ctx) => emit(ctx, await ctx.client.get('/api/terminals/sessions', { cwd: stringOpt(ctx, 'cwd') ?? ctx.cwd }), keyValue),
  },
  { path: ['connections'], summary: 'Built-in and connected AI agents', run: async (ctx) => emit(ctx, await ctx.client.get('/api/studio/connections'), keyValue) },
  {
    path: ['connection', 'add'],
    args: ['preset'],
    options: { id: { type: 'string', description: 'connection id (default: the preset name)', placeholder: 'ID' }, ...CONNECTION_OPTIONS },
    summary: 'Connect an AI from a preset: grok, qwen, opencode, custom-agent or custom-cli',
    run: addConnection,
  },
  {
    path: ['connection', 'set'],
    args: ['id'],
    options: CONNECTION_OPTIONS,
    summary: 'Change the command, arguments or models of a connected AI',
    run: setConnection,
  },
  {
    path: ['connection', 'remove'],
    args: ['id'],
    summary: 'Remove a connected AI (refused while a role uses it)',
    run: async (ctx) => emit(ctx, await ctx.client.del(`/api/studio/connections/${segment(arg(ctx, 'id'))}`), keyValue),
  },
  {
    path: ['connection', 'probe'],
    args: ['id'],
    summary: 'Ask a connected agent what it can do',
    run: async (ctx) => emit(ctx, await ctx.client.post(`/api/studio/connections/${segment(arg(ctx, 'id'))}/probe`), keyValue),
  },
  {
    path: ['connection', 'models'],
    args: ['id'],
    options: { refresh: { type: 'boolean', description: 'ask the agent for its models now' } },
    summary: 'Models a connected agent reports, when they were checked and any error',
    run: connectionModels,
  },
  { path: ['flow-approval'], summary: 'Whether flows started by an AI wait for your approval', run: async (ctx) => emit(ctx, await ctx.client.get('/api/flow-approval'), keyValue) },
  {
    path: ['flow-approval', 'set'],
    args: ['value'],
    summary: 'Turn flow approval on or off (on|off|true|false)',
    run: async (ctx) => {
      const word = arg(ctx, 'value')
      const value = Object.hasOwn(FLOW_APPROVAL_VALUES, word) ? FLOW_APPROVAL_VALUES[word] : undefined
      if (value === undefined) throw new UsageError('value must be one of on, off, true, false')
      emit(ctx, await ctx.client.put('/api/flow-approval', { flowApproval: value }), keyValue)
    },
  },
  { path: ['chat-home'], summary: 'The folder chats with Shiki and with bots without a project run in', run: async (ctx) => emit(ctx, await ctx.client.get('/api/chat/home'), chatHomeText) },
  {
    path: ['chat-home', 'set'],
    args: ['folder'],
    summary: 'Set Chat home to a folder under your home folder',
    run: async (ctx) => emit(ctx, await ctx.client.put('/api/chat/home', { path: resolve(ctx.cwd, expandHome(arg(ctx, 'folder'))) }), (saved) => `Chat home set to ${cell(isRecord(saved) ? saved.path : '')}.\n`),
  },
  { path: ['chat-mode'], summary: 'Show command prompts and the Claude settings mode', run: async (ctx) => emit(ctx, await ctx.client.get('/api/chat/command-prompts'), chatModeText) },
  {
    path: ['chat-mode', 'set'],
    args: ['mode'],
    summary: 'Set command prompts to settings or never-ask',
    run: async (ctx) => {
      const mode = arg(ctx, 'mode')
      if (mode !== 'settings' && mode !== 'never-ask') throw new UsageError('mode must be settings or never-ask')
      emit(ctx, await ctx.client.put('/api/chat/command-prompts', { mode }), chatModeText)
    },
  },
]
