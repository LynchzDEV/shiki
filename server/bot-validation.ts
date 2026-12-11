import { createConnectionStore } from './agent-connections'
import { APP_ID, BOT_TOOLS, DEFAULT_LIMITS, ROLE_NAMES, SHIKIDAN_BOT_ID, botSchema, botUsableBy, createBotStore, engineTools, madeFromBlank, personalModel, resolveDraftBot, toolsWithout, withEngines, type Bot, type BotTool, type ResolvedBot, type Role } from './bots'
import { memberAccess } from './app-grant'
import { CATALOG } from './connectors/catalog'
import { readPolicy } from './tool-policy'
import { engineSignedIn } from './engine-availability'
import { bridgedEngine } from './jobs-engine-iface'
import { createProjectStore } from './projects'
import { BUILTIN_NAMES } from './providers'
import { readSecrets } from './secrets'
import { accountEngine, createClaudeAccounts, engineAccount } from './claude-accounts'
import { ENGINE_NAMES } from './engines'
import { CUSTOM_KIND, type Shape } from './look-shape'

export type Failure = { status: number; error: string; field?: 'name' }
export type BotIdentity = Pick<Bot, 'id' | 'ownerId'> & Partial<Pick<Bot, 'kind'>> & { role: Role }

export type EngineStatus = (engine: string) => { name: string; signedIn: boolean }

export async function engineStatus(): Promise<EngineStatus> {
  const [connections, secrets, accounts] = await Promise.all([createConnectionStore().list(), readSecrets(), createClaudeAccounts().list()])
  return (engine) => {
    const account = engineAccount(engine)
    if (account !== null) return { name: `${BUILTIN_NAMES.claude} · ${account}`, signedIn: accounts.some(entry => entry.name === account) && engineSignedIn('claude', undefined, secrets) }
    const connection = connections.find(entry => entry.id === engine)
    const name = (BUILTIN_NAMES as Record<string, string>)[engine] ?? connection?.name ?? engine
    return { name, signedIn: engineSignedIn(engine, connection, secrets) }
  }
}

export async function signedInEngines(): Promise<string[]> {
  const [connections, accounts, statusOf] = await Promise.all([createConnectionStore().list(), createClaudeAccounts().list(), engineStatus()])
  const builtIns = ENGINE_NAMES.flatMap(id => id === 'claude' ? [id, ...accounts.map(account => accountEngine(account.name))] : [id])
  const custom = connections.toSorted((left, right) => left.name.localeCompare(right.name)).map(connection => connection.id)
  return [...builtIns, ...custom].filter(engine => statusOf(engine).signedIn)
}

const bad = (error: string): Failure => ({ status: 400, error })
const NAME_MAX = 40

export type ShapeLookup = (kind: string) => Promise<Shape | null>
const noShapes: ShapeLookup = async () => null

async function completeLook(body: object, id: string, store: ReturnType<typeof createBotStore>, shapeOf: ShapeLookup): Promise<{ look?: Record<string, unknown> } | Failure> {
  const look = 'look' in body && typeof body.look === 'object' && body.look !== null ? body.look as Record<string, unknown> : null
  if (look === null || typeof look.kind !== 'string') return {}
  const { shape, ...rest } = look
  if (!CUSTOM_KIND.test(look.kind)) return { look: rest }
  if (shape !== undefined) return { look }
  const stored = await store.get(id)
  const kept = stored?.look.kind === look.kind ? stored.look.shape : undefined
  const found = kept ?? await shapeOf(look.kind)
  return found ? { look: { ...rest, shape: found } } : bad('Unknown character.')
}

export async function validateBotInput(input: unknown, identity: BotIdentity, store: ReturnType<typeof createBotStore>, shapeOf: ShapeLookup = noShapes): Promise<Bot | Failure> {
  const body = typeof input === 'object' && input !== null ? input : {}
  const { role, ...ids } = identity
  const sentApps = 'apps' in body && Array.isArray(body.apps) ? body.apps : []
  const unknownApp = sentApps.find(id => typeof id !== 'string' || !APP_ID.test(id))
  if (unknownApp !== undefined) return bad(`Unknown app: ${String(unknownApp)}.`)
  const look = await completeLook(body, ids.id, store, shapeOf)
  if ('error' in look) return look
  const parsed = botSchema.safeParse({ ...body, ...look, ...ids })
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? 'Invalid bot.')
  let bot = withEngines(parsed.data)
  if (bot.id === SHIKIDAN_BOT_ID) return bad('Shiki is built in.')
  if (bot.name.length > NAME_MAX) return { ...bad(`Names can be up to ${NAME_MAX} characters.`), field: 'name' }
  const known = new Set((await createProjectStore(store.base).list()).map(project => project.id))
  if (madeFromBlank(bot)) {
    const refused = role === 'admin' ? null : await pastRole(bot, role, store.base)
    if (refused) return refused
    const { toolsOff: _toolsOff, appsOff: _appsOff, ...own } = bot
    bot = { ...own, allowedModels: [], roles: [], limits: DEFAULT_LIMITS }
  } else if (bot.kind === 'personal') {
    const preset = bot.presetId && bot.presetId !== SHIKIDAN_BOT_ID ? await store.get(bot.presetId) : null
    if (!preset || preset.kind !== 'preset') return bad('Pick a preset to make this bot from.')
    if (!botUsableBy({ ...preset, preset: null, projectDetails: [] }, role)) return bad("This preset isn't shared with your role.")
    const presetTools = engineTools(preset).tools
    const toolsOff = BOT_TOOLS.filter(tool => presetTools[tool] ? !bot.tools[tool] : bot.toolsOff?.includes(tool))
    const sent = bot.apps
    const appsOff = Array.isArray((body as { apps?: unknown }).apps) ? preset.apps.filter(id => !sent.includes(id)) : bot.appsOff ?? []
    const apps = preset.apps.filter(id => !appsOff.includes(id))
    bot = { ...bot, model: personalModel(bot.model, preset), tools: toolsWithout(presetTools, toolsOff), toolsOff, apps, appsOff, projects: preset.projects.filter(id => known.has(id)), engine: preset.engine, engines: preset.engines, roles: [] }
  }
  const statusOf = await engineStatus()
  for (const engine of bot.engines) {
    const status = statusOf(engine)
    if (!status.signedIn) return bad(`${status.name} isn't signed in on this server.`)
    if (!bridgedEngine(engine) && !bot.tools.edit) return bad(`${status.name} bots need Full access.`)
  }
  if (bot.tools.edit && bot.roles.some(role => role !== 'admin')) return bad('Full access bots can only be shared with Admin.')
  if (bot.kind === 'general' && bot.botsCanAsk === false && !bot.tools.edit && bot.roles.every(role => role === 'admin')) return bad('Pick at least one.')
  const projects = [...new Set(bot.projects)]
  const unknown = projects.find(id => !known.has(id))
  if (unknown !== undefined) return bad(`Unknown project ${unknown}.`)
  const { botsCanAsk, ...rest } = bot
  return bot.kind !== 'personal' && botsCanAsk !== undefined ? { ...rest, projects, botsCanAsk } : { ...rest, projects }
}

export const isFailure = (value: Bot | Failure): value is Failure => 'error' in value

const TOOL_LABELS: Record<BotTool, string> = { read: 'Read projects', edit: 'Edit projects and run commands', web: 'Web search and pages' }

async function pastRole(bot: Bot, role: Exclude<Role, 'admin'>, base: string): Promise<Failure | null> {
  const policy = (await readPolicy(base))[role]
  const roleName = ROLE_NAMES[role]
  const statusOf = await engineStatus()
  for (const engine of bot.engines) {
    if (engineAccount(engine) !== null) return bad('Named Claude accounts are for admins.')
    if (!bridgedEngine(engine)) return bad(`${statusOf(engine).name} bots always edit projects and run commands, which is for admins.`)
  }
  if (bot.tools.edit) return bad(`${TOOL_LABELS.edit} is for admins.`)
  const offTool = (['read', 'web'] as const).find(tool => bot.tools[tool] && policy[tool] === 'off')
  if (offTool) return bad(`${TOOL_LABELS[offTool]} is off for ${roleName} in Tools and access.`)
  const unreadable = bot.projects.find(id => !policy.readProjects.includes(id))
  if (unreadable !== undefined) return bad(`${roleName} can't read one of this bot's projects.`)
  const offApp = bot.apps.find(id => { const access = memberAccess(id, policy.apps); return access.read === 'off' && access.write === 'off' })
  if (offApp !== undefined) return bad(`${CATALOG.find(entry => entry.id === offApp)?.name ?? offApp} is off for ${roleName} in Tools and access.`)
  return null
}

export function toolNotInPreset(body: unknown, preset: Bot): Failure | null {
  const asked = typeof body === 'object' && body !== null && 'tools' in body && typeof body.tools === 'object' && body.tools !== null ? body.tools as Record<string, unknown> : {}
  const added = BOT_TOOLS.find(tool => asked[tool] === true && !preset.tools[tool] && !(tool === 'read' && preset.tools.edit))
  return added === undefined ? null : bad(`${TOOL_LABELS[added]} isn't in the preset this bot was made from.`)
}

export const failureBody = (failure: Failure) => ({ error: failure.error, ...(failure.field === undefined ? {} : { field: failure.field }) })

export const testRoleOf = (role: unknown, draft: Bot): Role | null =>
  role === undefined || role === 'admin' ? 'admin' : draft.roles.find(shared => shared === role) ?? null

export const NOT_SHARED_ROLE = 'Pick a role this bot is shared with.'

export const usableNow = (resolved: ResolvedBot | { unavailable: string }, status: EngineStatus, role: Role): resolved is ResolvedBot =>
  !('unavailable' in resolved) && botUsableBy(resolved, role) && status(resolved.engine).signedIn

export async function duplicateName(bot: Bot, store: ReturnType<typeof createBotStore>, role: Role): Promise<(Failure & { field: 'name' }) | null> {
  const name = bot.name.toLowerCase()
  const rivals = (other: Bot): boolean => bot.kind === 'personal' ? other.kind === 'personal' && other.ownerId === bot.ownerId : other.kind !== 'personal'
  const status = await engineStatus()
  const named = (await store.list()).filter(other => other.id !== bot.id && rivals(other) && other.name.trim().toLowerCase() === name)
  const visible = await Promise.all(named.map(async other => usableNow(await resolveDraftBot(store, other), status, role)))
  const clash = named.find((_, index) => visible[index])
  if (clash === undefined) return null
  const error = bot.kind === 'personal' ? `You already have a bot called ${bot.name}.` : `A ${clash.kind === 'general' ? 'general bot' : 'preset'} called ${bot.name} already exists.`
  return { status: 400, error, field: 'name' }
}

