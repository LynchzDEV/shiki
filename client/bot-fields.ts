import { takesQuestions, type BotLook, type BotTools } from './bot-picker'
import { readLook } from './spirit-shapes'
import { readRecord, type JsonRecord } from './shared'
import { baseEngine } from '../server/claude-account-name'

export type Section = 'identity' | 'instructions' | 'ai' | 'tools' | 'roles' | 'ask' | 'limits'
export type Limits = { maxRunMinutes: number; answersPerDay: number; generalAsks: number }
export type Fields = { name: string; description: string; kind: string; look: BotLook; engine: string; engines: string[]; model: string | null; allowedModels: string[]; instructions: string; starters: string[]; tools: BotTools; apps: string[]; projects: string[]; roles: string[]; botsCanAsk: boolean; canAsk: string[]; limits: Limits }
type Access = 'allowed' | 'ask' | 'off'
export type RolePolicy = { read: Access; edit: Access; web: Access; readProjects: string[]; apps?: Record<string, Access> }
export type Provider = { id: string; name: string; models: string[]; live: boolean }
export type Tool = keyof BotTools

export const SECTIONS: Array<[Section, string]> = [['identity', 'Identity'], ['instructions', 'Instructions'], ['ai', 'AI and model'], ['tools', 'Tools'], ['roles', 'Who can use it'], ['ask', 'Can ask'], ['limits', 'Limits']]
const SECTION_FIELDS: Record<Section, Array<keyof Fields>> = { identity: ['name', 'description', 'kind', 'look'], instructions: ['instructions', 'starters'], ai: ['engine', 'engines', 'model', 'allowedModels'], tools: ['tools', 'apps', 'projects'], roles: ['roles', 'botsCanAsk'], ask: ['canAsk'], limits: ['limits'] }
const FIELD_KEYS = Object.values(SECTION_FIELDS).flat()
export const REACHING: Array<keyof Fields> = ['engine', 'engines', 'model', 'allowedModels', 'tools', 'apps', 'projects', 'roles']
export const PERSONAL_FIELDS: Array<keyof Fields> = ['name', 'description', 'look', 'instructions', 'starters', 'tools', 'apps', 'canAsk']
export const MEMBER_ROLES = ['biz', 'po', 'dev']
export const ROLE_NAMES: Record<string, string> = { admin: 'Admin', biz: 'Biz', po: 'PO', dev: 'Dev' }
export const CHARACTERS = ['mochi', 'kitsune', 'kumo', 'ofuda', 'hoshi', 'tama', 'daruma', 'onigiri', 'usagi']
export const COLOURS = ['sakura', 'lilac', 'sky', 'mint', 'peach', 'paper']
const BRIDGE_ENGINES = ['claude', 'glm']
export const DEFAULT_LIMITS: Limits = { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }
export const NAME_MAX = 40
export const DESCRIPTION_MAX = 80
export const INSTRUCTIONS_MAX = 4000
export const STARTERS_MAX = 4
export const STARTER_MAX = 60
export const LIMIT_ROWS: Array<{ key: keyof Limits; name: string; desc: string; min: number; max: number; unit: string }> = [
  { key: 'maxRunMinutes', name: 'Longest answer time', desc: 'Stops a run that takes longer. 1 to 30 minutes.', min: 1, max: 30, unit: 'min' },
  { key: 'answersPerDay', name: 'Answers per person per day', desc: 'Counts every reply. Set to 0 for no limit.', min: 0, max: Number.MAX_SAFE_INTEGER, unit: '' },
  { key: 'generalAsks', name: 'Questions to other bots', desc: 'Per answer, across all bots it asks.', min: 0, max: 10, unit: '' },
]

export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`
export const listed = (names: string[]): string => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
export const clone = (fields: Fields): Fields => structuredClone(fields)
export const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
export const text = (value: unknown): string => typeof value === 'string' ? value : ''
export const alwaysFull = (engine: string): boolean => !BRIDGE_ENGINES.includes(baseEngine(engine))
export const withSlash = (path: string): string => path.endsWith('/') ? path : `${path}/`
export const roleNames = (roles: string[]): string => listed(roles.map(role => ROLE_NAMES[role] ?? role))

export function fieldsOf(raw: JsonRecord): Fields {
  const look = readRecord(raw.look)
  const tools = readRecord(raw.tools)
  const limits = readRecord(raw.limits)
  const number = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return {
    name: text(raw.name), description: text(raw.description), kind: text(raw.kind) || 'preset',
    look: readLook({ kind: text(look.kind) || 'mochi', palette: text(look.palette) || 'sky', shape: look.shape })!,
    engine: text(raw.engine) || 'claude', engines: strings(raw.engines).length > 0 ? strings(raw.engines) : [text(raw.engine) || 'claude'], model: typeof raw.model === 'string' ? raw.model : null, allowedModels: strings(raw.allowedModels),
    instructions: text(raw.instructions), starters: strings(raw.starters),
    tools: { read: tools.read === true, edit: tools.edit === true, web: tools.web === true }, apps: strings(raw.apps),
    projects: strings(raw.projects), roles: strings(raw.roles), botsCanAsk: takesQuestions(text(raw.kind) || 'preset', raw.botsCanAsk), canAsk: strings(raw.canAsk),
    limits: { maxRunMinutes: number(limits.maxRunMinutes, DEFAULT_LIMITS.maxRunMinutes), answersPerDay: number(limits.answersPerDay, DEFAULT_LIMITS.answersPerDay), generalAsks: number(limits.generalAsks, DEFAULT_LIMITS.generalAsks) },
  }
}

export function changedKeys(from: Fields, to: Fields): Array<keyof Fields> {
  return FIELD_KEYS.flatMap(key => {
    if (key === 'tools' || key === 'limits') return Object.keys(from[key]).filter(sub => !same((from[key] as Record<string, unknown>)[sub], (to[key] as Record<string, unknown>)[sub])).map(() => key)
    return same(from[key], to[key]) ? [] : [key]
  })
}

export const sectionsOf = (keys: Array<keyof Fields>): Section[] => SECTIONS.map(([id]) => id).filter(id => SECTION_FIELDS[id].some(key => keys.includes(key)))
export const sectionLabel = (id: Section): string => SECTIONS.find(([key]) => key === id)![1]

const bare = (model: string): string => model.replace(/\[[^\]]*\]$/, '')

export const offers = (models: readonly string[], model: string): boolean =>
  models.some(entry => bare(entry) === bare(model) || (/^[a-z]+$/.test(entry) && bare(model).startsWith('claude-') && bare(model).split('-').includes(entry)))

export const personalModels = (preset: { allowedModels: readonly string[] }, known: readonly string[]): string[] =>
  preset.allowedModels.filter(model => known.length === 0 || offers(known, model))
