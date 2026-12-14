import { access, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z, ZodError } from 'zod'
import { atomicJson, identifier } from './workflows'
import { configDir } from './secrets'
import { resolveProjects, type Project } from './projects'
import { MAX_TERMINAL_PINS, TERMINAL_PIN_KEY } from './terminal-pin-key'
import { bridgedEngine } from './jobs-engine-iface'
import { engineAccount } from './claude-account-name'
import { settingsWrite } from './settings-lock'
import { CUSTOM_KIND, shapeKind, shapeSchema } from './look-shape'

export const ROLES = ['admin', 'biz', 'po', 'dev'] as const
export const ROLE_NAMES = { admin: 'Admin', biz: 'Biz', po: 'PO', dev: 'Dev' } as const
export type Role = typeof ROLES[number]
export const BOT_TOOLS = ['read', 'edit', 'web'] as const
export type BotTool = typeof BOT_TOOLS[number]
type Tools = Record<BotTool, boolean>
export const APP_ID = /^(slack|drive|clickup|github|mcp:[a-z][a-z0-9-]{0,19}|plugin:[a-z0-9][a-z0-9-]{1,38}[a-z0-9])$/
export type AppId = 'slack' | 'drive' | 'clickup' | 'github' | `mcp:${string}`
const appIds = z.array(z.string().regex(APP_ID)).max(40)

const MISSING_BOT = 'This bot is no longer available'
export const BOT_CHARACTERS = [['kitsune', 'peach'], ['mochi', 'sakura'], ['kumo', 'sky'], ['ofuda', 'paper'], ['hoshi', 'lilac'], ['tama', 'lilac'], ['daruma', 'sakura'], ['onigiri', 'paper'], ['usagi', 'lilac']] as const
export const BOT_COLOURS = ['sakura', 'lilac', 'sky', 'mint', 'peach', 'paper'] as const
const characterNames = BOT_CHARACTERS.map(([kind]) => kind) as [typeof BOT_CHARACTERS[number][0], ...Array<typeof BOT_CHARACTERS[number][0]>]
const botLookSchema = z.object({
  kind: z.union([z.enum(characterNames), z.string().regex(CUSTOM_KIND)]),
  palette: z.enum(BOT_COLOURS),
  shape: shapeSchema.optional(),
}).refine(look => CUSTOM_KIND.test(look.kind) ? look.shape !== undefined && shapeKind(look.shape) === look.kind : look.shape === undefined, 'A custom character needs its own matching shape.')

export const botSchema = z.object({
  id: identifier,
  name: z.string().trim().min(1).max(100),
  description: z.string().max(80),
  kind: z.enum(['preset', 'general', 'personal']),
  ownerId: z.string().min(1).max(200),
  presetId: identifier.nullable(),
  look: botLookSchema,
  engine: z.string().min(1).max(100),
  engines: z.array(z.string().min(1).max(100)).min(1).max(8).refine(list => new Set(list).size === list.length, 'Each AI can be listed once.').optional(),
  model: z.string().min(1).max(200).nullable(),
  allowedModels: z.array(z.string().min(1).max(200)).max(100),
  instructions: z.string().max(4000),
  starters: z.array(z.string().max(200)).max(4),
  tools: z.object({ read: z.boolean(), edit: z.boolean(), web: z.boolean() }),
  toolsOff: z.array(z.enum(BOT_TOOLS)).max(BOT_TOOLS.length).optional(),
  apps: appIds.default([]),
  appsOff: appIds.optional(),
  projects: z.array(z.string().min(1).max(1024)).max(100),
  roles: z.array(z.enum(ROLES)),
  canAsk: z.array(identifier).max(100),
  botsCanAsk: z.boolean().optional(),
  limits: z.object({
    maxRunMinutes: z.number().int().min(1).max(30),
    answersPerDay: z.number().int().min(0),
    generalAsks: z.number().int().min(0),
  }),
  updatedAt: z.string().max(40).optional(),
})
export type Bot = Omit<z.infer<typeof botSchema>, 'engines'> & { engines: string[] }

export const withEngines = <T extends { engine: string; engines?: string[] }>(bot: T): T & { engines: string[] } =>
  bot.engines === undefined ? { ...bot, engines: [bot.engine] } : { ...bot, engine: bot.engines[0]!, engines: bot.engines }
export type ResolvedBot = Bot & { preset: Bot | null; projectDetails: Project[] }

export const toolsWithout = (tools: Tools, off: readonly BotTool[] = []): Tools =>
  Object.fromEntries(BOT_TOOLS.map(tool => [tool, tools[tool] && !off.includes(tool)])) as Tools

const ALL_TOOLS: Tools = { read: true, edit: true, web: true }

export const toolSwitches = (bot: Bot): Tools => toolsWithout(ALL_TOOLS, bot.toolsOff)

export const engineTools = <T extends { engine: string; tools: Tools }>(bot: T): T => bridgedEngine(bot.engine) ? bot : { ...bot, tools: ALL_TOOLS }

export const DEFAULT_LIMITS: Bot['limits'] = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }

export const SHIKIDAN_BOT_ID = 'shikidan'
export const SHIKI_ALIAS = 'shiki'
export const SHIKIDAN_BOT: Bot = {
  id: SHIKIDAN_BOT_ID, name: 'Shiki', description: 'Knows all of Shikidan. Makes bots, finds problems, explains anything.', kind: 'general', ownerId: 'system', presetId: null,
  look: { kind: 'mochi', palette: 'lilac' }, engine: 'claude', engines: ['claude'], model: null, allowedModels: [], instructions: '', starters: [],
  tools: { read: true, edit: true, web: true }, apps: [], projects: [], roles: [...ROLES], canAsk: [], botsCanAsk: true,
  limits: DEFAULT_LIMITS,
}

export function createBotStore(base = configDir()) {
  const root = join(base, 'bots')
  async function get(id: string): Promise<Bot | null> {
    if (id === SHIKIDAN_BOT_ID) return SHIKIDAN_BOT
    if (!identifier.safeParse(id).success) return null
    const file = join(root, `${id}.json`)
    try { return withEngines(botSchema.parse(JSON.parse(await readFile(file, 'utf8')))) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`skipped bot file ${file}: ${error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
  async function stored(id: string): Promise<boolean> {
    return identifier.safeParse(id).success && access(join(root, `${id}.json`)).then(() => true, () => false)
  }
  async function list(): Promise<Bot[]> {
    const files = await readdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
    const saved = await Promise.all(files.filter(file => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.json$/.test(file)).map(file => get(file.slice(0, -5))))
    return [SHIKIDAN_BOT, ...saved.filter((bot): bot is Bot => bot !== null)]
  }
  function save(input: unknown): Promise<Bot> {
    return settingsWrite(base, async () => {
      const bot = withEngines(botSchema.parse(input))
      if (bot.id === SHIKIDAN_BOT_ID) throw new Error('Shiki is built in and can’t be changed')
      await mkdir(root, { recursive: true, mode: 0o700 })
      await atomicJson(join(root, `${bot.id}.json`), bot)
      return bot
    })
  }
  function remove(id: string): Promise<void> {
    return settingsWrite(base, async () => {
      if (id === SHIKIDAN_BOT_ID) throw new Error('Shiki is built in and can’t be removed')
      const file = join(root, `${identifier.parse(id)}.json`)
      const bot = await get(id).catch(() => null)
      if (bot) await recordRemovedBot(base, bot.id, { name: bot.name, look: bot.look, removedAt: new Date().toISOString() })
      await rm(file, { force: true })
    })
  }
  return { base, get, stored, list, save, remove }
}

const removedBotSchema = botSchema.pick({ name: true, look: true }).extend({ removedAt: z.string().optional() })
export type RemovedBot = z.infer<typeof removedBotSchema>
const removedFile = (base: string) => join(base, 'bots-removed.json')

export async function readRemovedBots(base = configDir()): Promise<Record<string, RemovedBot>> {
  const parsed = await readJson(removedFile(base))
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
  return Object.fromEntries(Object.entries(parsed).flatMap(([id, entry]) => {
    const removed = removedBotSchema.safeParse(entry)
    return removed.success ? [[id, removed.data]] : []
  }))
}

let removedWrites: Promise<unknown> = Promise.resolve()

function recordRemovedBot(base: string, id: string, entry: RemovedBot): Promise<void> {
  const write = removedWrites.then(async () => {
    const file = removedFile(base)
    const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
    const stored = raw === null ? {} : parsedObject(raw)
    if (stored === null) {
      const aside = `${file}.bad-${Date.now()}`
      await rename(file, aside)
      console.error(`${file} could not be read, so it was moved to ${aside}`)
    }
    await atomicJson(file, { ...stored, [id]: entry })
  })
  removedWrites = write.catch(() => undefined)
  return write
}

function parsedObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch { return null }
}

export type Roster = { pinned: string[]; terminals: string[] }
const rosterList = z.array(z.string())
const rosterFile = (base: string) => join(base, 'roster.json')
const LEGACY_KEY = 'admin'
let rosterWrites: Promise<unknown> = Promise.resolve()

function rosterOf(stored: unknown): Roster {
  const value = (name: keyof Roster): unknown => typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>)[name] : undefined
  const pinned = rosterList.safeParse(value('pinned'))
  const terminals = value('terminals')
  const keys = Array.isArray(terminals) ? terminals.filter((key): key is string => typeof key === 'string' && TERMINAL_PIN_KEY.test(key)) : []
  return { pinned: pinned.success ? pinned.data : [], terminals: [...new Set(keys)].slice(0, MAX_TERMINAL_PINS) }
}

function byUserOf(stored: unknown): Record<string, unknown> {
  const byUser = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>).byUser : undefined
  return typeof byUser === 'object' && byUser !== null && !Array.isArray(byUser) ? byUser as Record<string, unknown> : {}
}

export async function readRoster(base = configDir(), key = LEGACY_KEY): Promise<Roster> {
  const stored = await readJson(rosterFile(base))
  return rosterOf(key === LEGACY_KEY ? stored : byUserOf(stored)[key])
}

export function updateRoster(change: Partial<Roster>, base = configDir(), key = LEGACY_KEY): Promise<Roster> {
  const write = rosterWrites.then(async () => {
    const stored = await readJson(rosterFile(base))
    const next = { ...rosterOf(key === LEGACY_KEY ? stored : byUserOf(stored)[key]), ...change }
    const others = byUserOf(stored)
    const kept = Object.keys(others).length === 0 ? {} : { byUser: others }
    const file = key === LEGACY_KEY ? { ...next, ...kept } : { ...rosterOf(stored), byUser: { ...others, [key]: next } }
    await mkdir(base, { recursive: true, mode: 0o700 })
    await atomicJson(rosterFile(base), file)
    return next
  })
  rosterWrites = write.catch(() => undefined)
  return write
}

async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return null }
}

export const personalModel = (model: string | null, preset: Bot): string | null => model !== null && preset.allowedModels.includes(model) ? model : null

export const madeFromBlank = (bot: Pick<Bot, 'kind' | 'presetId'>): boolean => bot.kind === 'personal' && bot.presetId === null

export const memberMayRun = (engine: string): boolean => bridgedEngine(engine) && engineAccount(engine) === null

export async function resolveDraftBot(store: ReturnType<typeof createBotStore>, draft: Bot, engine?: string): Promise<ResolvedBot | { unavailable: string }> {
  const bot = withEngines(draft)
  const toolsFor = <T extends { engine: string; tools: Tools }>(resolved: T): T => ({ ...resolved, tools: engineTools({ ...resolved, engine: engine ?? resolved.engine }).tools })
  if (madeFromBlank(bot)) return toolsFor({ ...bot, limits: DEFAULT_LIMITS, preset: null, projectDetails: await resolveProjects(bot.projects, store.base) })
  if (bot.kind !== 'personal') return toolsFor({ ...bot, preset: null, projectDetails: await resolveProjects(bot.projects, store.base) })
  const preset = bot.presetId ? await store.get(bot.presetId) : null
  if (!preset || preset.kind !== 'preset') return { unavailable: MISSING_BOT }
  const instructions = bot.instructions.trim() === '' ? preset.instructions : bot.instructions
  const projectDetails = await resolveProjects(preset.projects, store.base)
  const apps = preset.apps.filter(id => !(bot.appsOff ?? []).includes(id))
  return toolsFor({ ...bot, tools: toolsWithout(preset.tools, bot.toolsOff), apps, projects: preset.projects, projectDetails, engine: preset.engine, engines: preset.engines, model: personalModel(bot.model, preset) ?? preset.model, instructions, preset })
}

export async function resolveBot(store: ReturnType<typeof createBotStore>, id: string, engine?: string): Promise<ResolvedBot | { unavailable: string }> {
  const bot = await store.get(id)
  return bot ? resolveDraftBot(store, bot, engine) : { unavailable: MISSING_BOT }
}

export function takesBotQuestions(bot: Pick<Bot, 'kind' | 'botsCanAsk'>): boolean {
  return bot.kind !== 'personal' && bot.botsCanAsk !== false
}

export function botUsableBy(bot: ResolvedBot, role: Role): boolean {
  if (role === 'admin') return true
  if (madeFromBlank(bot)) return memberMayRun(bot.engine)
  if (bot.kind === 'personal') return bot.preset !== null && bot.preset.roles.includes(role)
  return bot.roles.includes(role)
}

export const RECENT_BOTS_MAX = 4
const RECENT_BOTS_STORED = 12
type Recents = { lastBotId: string | null; recent: string[] }
const recentsFile = (base: string) => join(base, 'bot-recents.json')

function isRecents(entry: unknown): entry is Recents {
  if (typeof entry !== 'object' || entry === null) return false
  const { lastBotId, recent } = entry as Record<string, unknown>
  return (lastBotId === null || typeof lastBotId === 'string') && Array.isArray(recent) && recent.every(id => typeof id === 'string')
}

async function readRecentsFile(base: string): Promise<Record<string, Recents>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(recentsFile(base), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([, entry]) => isRecents(entry))) as Record<string, Recents>
  } catch {
    return {}
  }
}

export async function readBotRecents(key: string, base = configDir()): Promise<Recents> {
  return (await readRecentsFile(base))[key] ?? { lastBotId: null, recent: [] }
}

export async function recordRecentBot(key: string, botId: string, base = configDir()): Promise<void> {
  const all = await readRecentsFile(base)
  const recent = [botId, ...(all[key]?.recent ?? []).filter(id => id !== botId)].slice(0, RECENT_BOTS_STORED)
  await mkdir(base, { recursive: true, mode: 0o700 })
  await atomicJson(recentsFile(base), { ...all, [key]: { lastBotId: botId, recent } })
}
