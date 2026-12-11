import { createHash } from 'node:crypto'
import { CUSTOM_KIND } from './look-shape'

import { duplicateName } from './bot-validation'
import { showHiddenChars } from './hidden-chars'
import { BOT_TOOLS, ROLE_NAMES, SHIKIDAN_BOT_ID, madeFromBlank, resolveDraftBot, takesBotQuestions, withEngines, type Bot, type ResolvedBot, type createBotStore } from './bots'
import { editCheckInput, mergeGroup, type Group, type GroupCheck, type GroupPatch, type GroupStore } from './groups'
import { groupPeople } from './ownership'
import { droppedReposLines, newReposLines, projectUsers, removeProjectEverywhere, removedProjectLines } from './project-access'
import type { Project, createProjectStore } from './projects'
import { DEFAULT_POLICY, effectiveTools, powerTag, readPolicy } from './tool-policy'

export type SettingsChange =
  | { action: 'bot-create'; bot: Bot }
  | { action: 'bot-edit'; bot: Bot }
  | { action: 'bot-remove'; id: string }
  | { action: 'project-edit'; project: Project }
  | { action: 'project-remove'; id: string }
  | { action: 'group-create'; group: Group }
  | { action: 'group-edit'; id: string; patch: GroupPatch; before: Group }
  | { action: 'group-remove'; id: string }

export type SettingsAction = SettingsChange['action']
export type Preview = { target: string; title: string; lines: string[]; affected: string[]; before: string; shown: string }
export type Gone = { gone: string }

export type ActionDeps = {
  base: string
  bots: ReturnType<typeof createBotStore>
  projects: ReturnType<typeof createProjectStore>
  groups: GroupStore
  personName: (id: string) => Promise<string | null>
  endAsksTo: (botId: string) => Promise<void>
  endGroup: (groupId: string) => Promise<void>
  endGroupPerson: (groupId: string, person: string) => Promise<void>
  checkGroup: GroupCheck
  checkProject: (project: Project, stored: Project) => Promise<string | null>
}

export type Step = (name: string) => Promise<void>

const POWER_LABEL = { talk: 'Talk only', read: 'Reads files', full: 'Full access' } as const
const KIND_LABEL = { preset: 'Preset', general: 'General', personal: 'Personal' } as const
const BOT_GONE = 'That bot no longer exists.'
const PROJECT_GONE = 'That project no longer exists.'
const GROUP_GONE = 'That group no longer exists.'

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().filter(key => (value as Record<string, unknown>)[key] !== undefined).map(key => [key, canonical((value as Record<string, unknown>)[key])]))
}

export const fingerprint = (value: unknown): string => createHash('sha256').update(JSON.stringify(canonical(value)) ?? 'undefined').digest('hex')
const withoutStamps = <T extends object>(record: T | null): unknown => {
  if (record === null) return null
  const { updatedAt: _updated, ...rest } = record as T & { updatedAt?: unknown }
  return rest
}

const listed = (names: readonly string[]): string => names.length === 0 ? 'none' : names.join(', ')
const engineLabel = (engine: string): string => engine === 'glm' ? 'GLM' : `${engine.charAt(0).toUpperCase()}${engine.slice(1)}`
const short = (text: string): string => text.trim() === '' ? 'none' : text.length > 60 ? `“${text.slice(0, 57).trim()}…”` : `“${text.trim()}”`

type Names = { bots: Map<string, string>; projects: Map<string, string> }

async function namesOf(deps: ActionDeps): Promise<Names> {
  const [bots, projects] = await Promise.all([deps.bots.list(), deps.projects.list()])
  return { bots: new Map(bots.map(bot => [bot.id, bot.name])), projects: new Map(projects.map(project => [project.id, project.name])) }
}

function describeBot(bot: ResolvedBot, names: Names, ownerName = bot.ownerId): Record<string, string> {
  const tools = effectiveTools(bot, 'admin', DEFAULT_POLICY)
  const shared = bot.kind === 'personal' ? {} : { 'Shared with': listed(bot.roles.map(role => ROLE_NAMES[role])), 'Other bots can ask it': takesBotQuestions(bot) ? 'yes' : 'no' }
  return {
    Name: bot.name,
    Kind: KIND_LABEL[bot.kind],
    ...(bot.kind === 'personal' ? { 'Made from': madeFromBlank(bot) ? 'Blank' : names.bots.get(bot.presetId ?? '') ?? 'a removed preset' } : {}),
    AI: `${withEngines(bot).engines.map(engineLabel).join(', ')} ${bot.model ?? 'default model'}`,
    ...(bot.kind === 'preset' || bot.allowedModels.length > 0 ? { 'Models people can pick': listed(bot.allowedModels) } : {}),
    Tools: `${POWER_LABEL[powerTag(tools)]}${tools.web === 'off' ? ', no web search' : ', web search'}`,
    'Tool switches': listed(BOT_TOOLS.filter(tool => bot.tools[tool])),
    Owner: ownerName,
    Apps: listed(bot.apps),
    Projects: listed(bot.projects.map(id => names.projects.get(id) ?? id)),
    ...shared,
    'Can ask': bot.canAsk.length === 0 ? 'no bots' : `${bot.canAsk.length} ${bot.canAsk.length === 1 ? 'bot' : 'bots'} (${bot.canAsk.map(id => names.bots.get(id) ?? id).join(', ')})`,
    'Time limits': `${bot.limits.maxRunMinutes} min a run, ${bot.limits.answersPerDay} answers a day, ${bot.limits.generalAsks} asks`,
    Description: short(bot.description),
    Instructions: short(bot.instructions),
    Look: `${CUSTOM_KIND.test(bot.look.kind) ? 'custom character' : bot.look.kind}, ${bot.look.palette}`,
    'Starter prompts': listed(bot.starters),
  }
}

const FREE_FIELDS = new Set(['Name', 'Description', 'Instructions', 'Look', 'Starter prompts'])
const TRACKED_BOT_FIELDS = ['kind', 'ownerId', 'presetId', 'engine', 'engines', 'model', 'allowedModels', 'tools', 'toolsOff', 'apps', 'appsOff', 'projects', 'roles', 'canAsk', 'botsCanAsk', 'limits', 'name', 'description', 'look', 'instructions', 'starters'] as const
const rawValue = (value: unknown): string => value === undefined ? 'none' : JSON.stringify(value)

function diffLines(was: Record<string, string> | null, now: Record<string, string>): string[] {
  if (was === null) return Object.keys(now).filter(field => !FREE_FIELDS.has(field)).map(field => `${field}: ${now[field]}`)
  const fields = [...new Set([...Object.keys(was), ...Object.keys(now)])]
  return fields.filter(field => was[field] !== now[field]).map(field => `${field}: ${was[field] ?? 'none'} → ${now[field] ?? 'none'}`)
}

const resolvedCore = (bot: ResolvedBot): unknown => {
  const { preset: _preset, projectDetails, ...rest } = bot
  return { ...(withoutStamps(rest) as object), projectDetails: projectDetails.map(project => ({ id: project.id, repos: project.repos })) }
}

async function resolvedOrNull(store: ActionDeps['bots'], bot: Bot): Promise<ResolvedBot | null> {
  const resolved = await resolveDraftBot(store, bot)
  return 'unavailable' in resolved ? null : resolved
}

async function personalEffects(deps: ActionDeps, preset: Bot, next: Bot | null, names: Names): Promise<{ lines: string[]; states: unknown[] }> {
  if (preset.kind !== 'preset') return { lines: [], states: [] }
  const made = (await deps.bots.list()).filter(bot => bot.kind === 'personal' && bot.presetId === preset.id)
  const nextStore = { ...deps.bots, get: async (id: string) => id === preset.id ? next : deps.bots.get(id) }
  const effects = await Promise.all(made.map(async bot => {
    const owner = await deps.personName(bot.ownerId) ?? bot.ownerId
    const was = await resolvedOrNull(deps.bots, bot)
    const now = await resolvedOrNull(nextStore, bot)
    const state = { id: bot.id, was: was && resolvedCore(was), now: now && resolvedCore(now) }
    if (now === null) return { line: `${bot.name} (${owner}'s) stops working.`, state }
    const changes = diffLines(was === null ? null : describeBot(was, names), describeBot(now, names)).filter(line => !line.startsWith('Name:'))
    return { line: was === null || changes.length === 0 ? '' : `${bot.name} (${owner}'s): ${changes.join('; ')}`, state }
  }))
  return { lines: effects.map(effect => effect.line).filter(line => line !== ''), states: effects.map(effect => effect.state) }
}

async function whoUses(deps: ActionDeps, bots: Array<Bot | null>): Promise<string[]> {
  const people = await Promise.all(bots.filter((bot): bot is Bot => bot?.kind === 'personal').map(async bot => await deps.personName(bot.ownerId) ?? bot.ownerId))
  const roles = [...new Set(bots.flatMap(bot => bot === null || bot.kind === 'personal' ? [] : bot.roles))].map(role => ROLE_NAMES[role])
  return [...(roles.length === 0 ? [] : [`Roles that use it: ${roles.join(', ')}`]), ...[...new Set(people)].map(name => `Owner: ${name}`)]
}

function preview(target: string, rawTitle: string, rawLines: string[], rawAffected: string[], before: unknown, basis: unknown): Preview {
  const [title, lines, affected] = [showHiddenChars(rawTitle), rawLines.map(showHiddenChars), rawAffected.map(showHiddenChars)]
  return { target, title, lines, affected, before: fingerprint(before), shown: fingerprint({ title, lines, affected, basis }) }
}

type Describe = (bot: Bot) => Promise<string[] | null>

async function hiddenChanges(storedBot: Bot, sentBot: Bot, described: readonly string[], describe: Describe): Promise<string[]> {
  const [stored, bot] = [withEngines(storedBot), withEngines(sentBot)]
  const changed = TRACKED_BOT_FIELDS.filter(field => fingerprint(stored[field]) !== fingerprint(bot[field]))
  const undoing = (field: typeof changed[number]): Bot =>
    field === 'engine' || field === 'engines' ? { ...bot, engine: stored.engine, engines: stored.engines } : { ...bot, [field]: stored[field] }
  const undone = await Promise.all(changed.map(field => describe(undoing(field))))
  return changed.filter((_, index) => undone[index] === null || fingerprint(undone[index]) === fingerprint(described)).map(field => `${field}: ${rawValue(stored[field])} → ${rawValue(bot[field])}`)
}

async function botChangePreview(deps: ActionDeps, bot: Bot, stored: Bot | null): Promise<Preview | Gone> {
  const names = await namesOf(deps)
  const now = await resolveDraftBot(deps.bots, bot)
  if ('unavailable' in now) return { gone: now.unavailable }
  const renamed = stored === null || bot.name.toLowerCase() !== stored.name.trim().toLowerCase()
  const taken = renamed ? await duplicateName(bot, deps.bots, 'admin') : null
  if (taken !== null) return { gone: taken.error }
  const was = stored === null ? null : await resolvedOrNull(deps.bots, stored)
  const effects = stored === null ? { lines: [], states: [] } : await personalEffects(deps, stored, bot, names)
  const ownerName = async (record: Bot) => await deps.personName(record.ownerId) ?? record.ownerId
  const wasShown = was === null || stored === null ? null : describeBot(was, names, await ownerName(stored))
  const describe: Describe = async probe => {
    const resolved = await resolvedOrNull(deps.bots, probe)
    return resolved === null ? null : diffLines(wasShown, describeBot(resolved, names, await ownerName(probe)))
  }
  const described = diffLines(wasShown, describeBot(now, names, await ownerName(bot)))
  const lines = stored === null ? described : [...described, ...await hiddenChanges(stored, bot, described, describe)]
  const affected = [...await whoUses(deps, [stored, bot]), ...effects.lines]
  const title = stored === null ? `Make ${bot.name}` : `Change ${stored.name}`
  return preview(bot.id, title, lines, affected, withoutStamps(stored), { now: resolvedCore(now), personal: effects.states })
}

async function botRemovePreview(deps: ActionDeps, id: string): Promise<Preview | Gone> {
  const stored = id === SHIKIDAN_BOT_ID ? null : await deps.bots.get(id)
  if (stored === null) return { gone: BOT_GONE }
  const effects = await personalEffects(deps, stored, null, await namesOf(deps))
  const affected = [...await whoUses(deps, [stored]), ...effects.lines]
  return preview(id, `Remove ${stored.name}`, [`${stored.name} and its settings go away. Its chats stay.`], affected, withoutStamps(stored), effects.states)
}

async function projectPreview(deps: ActionDeps, change: { project: Project } | { id: string }): Promise<Preview | Gone> {
  const id = 'project' in change ? change.project.id : change.id
  const stored = await deps.projects.get(id)
  if (stored === null) return { gone: PROJECT_GONE }
  const users = projectUsers(id, await deps.bots.list(), await readPolicy(deps.base))
  if (!('project' in change)) return preview(id, `Remove project ${stored.name}`, [`Project ${stored.name} goes away.`], removedProjectLines(users), withoutStamps(stored), users)
  const next = change.project
  const refused = await deps.checkProject(next, stored)
  if (refused !== null) return { gone: refused }
  const added = next.repos.filter(repo => !stored.repos.includes(repo))
  const dropped = stored.repos.filter(repo => !next.repos.includes(repo))
  const lines = [
    ...(next.name === stored.name ? [] : [`Name: ${stored.name} → ${next.name}`]),
    ...(next.description === stored.description ? [] : [`Description: ${short(stored.description)} → ${short(next.description)}`]),
    ...added.map(repo => `Adds repo ${repo}`),
    ...dropped.map(repo => `Removes repo ${repo}`),
  ]
  const affected = [...(added.length > 0 ? newReposLines(users) : []), ...(dropped.length > 0 ? droppedReposLines(users) : [])]
  return preview(id, `Change project ${stored.name}`, lines, affected, withoutStamps(stored), { users, next: withoutStamps(next) })
}

async function groupLines(deps: ActionDeps, group: Group): Promise<Record<string, string>> {
  const names = await namesOf(deps)
  const people = await Promise.all(group.people.map(async id => await deps.personName(id) ?? id))
  return {
    Name: group.name,
    Bots: group.bots.map(id => names.bots.get(id) ?? id).join(', '),
    Lead: names.bots.get(group.lead) ?? group.lead,
    Role: ROLE_NAMES[group.role],
    People: listed(people),
  }
}

async function groupPreview(deps: ActionDeps, change: Extract<SettingsChange, { action: `group-${string}` }>): Promise<Preview | Gone> {
  if (change.action === 'group-create') {
    const refused = await deps.checkGroup(change.group)
    if (refused !== null) return { gone: refused }
    const shown = await groupLines(deps, change.group)
    return preview(change.group.id, `Make group ${change.group.name}`, Object.entries(shown).map(([field, value]) => `${field}: ${value}`), [`People in it: ${shown.People}`], await deps.groups.getAny(change.group.id), change.group)
  }
  const stored = await deps.groups.get(change.id)
  if (stored === null) return { gone: GROUP_GONE }
  const was = await groupLines(deps, stored)
  if (change.action === 'group-remove') return preview(stored.id, `Remove group ${stored.name}`, [`Group ${stored.name} goes away and its chats end.`], [`People in it lose it: ${was.People}`], withoutStamps(stored), null)
  const edit = editCheckInput(stored, change.patch)
  const refused = await deps.checkGroup(edit.group, edit.kept)
  if (refused !== null) return { gone: refused }
  const next = mergeGroup(stored, change.patch)
  const now = await groupLines(deps, next)
  const leaving = stored.people.filter(id => !next.people.includes(id))
  const lines = diffLines(was, now)
  const affected = leaving.length === 0 ? [] : [`Leave the group and its chats: ${(await Promise.all(leaving.map(async id => await deps.personName(id) ?? id))).join(', ')}`]
  return preview(stored.id, `Change group ${stored.name}`, lines, affected, withoutStamps(stored), withoutStamps(next))
}

export async function previewChange(change: SettingsChange, deps: ActionDeps): Promise<Preview | Gone> {
  switch (change.action) {
    case 'bot-create': return botChangePreview(deps, change.bot, null)
    case 'bot-edit': {
      const stored = await deps.bots.get(change.bot.id)
      return stored === null || stored.id === SHIKIDAN_BOT_ID ? { gone: BOT_GONE } : botChangePreview(deps, change.bot, stored)
    }
    case 'bot-remove': return botRemovePreview(deps, change.id)
    case 'project-edit': return projectPreview(deps, change)
    case 'project-remove': return projectPreview(deps, change)
    default: return groupPreview(deps, change)
  }
}

async function applyGroupEdit(change: Extract<SettingsChange, { action: 'group-edit' }>, deps: ActionDeps, step: Step): Promise<void> {
  const updated = (await deps.groups.get(change.id)) === null ? null : await deps.groups.update(change.id, change.patch)
  await step('group saved')
  if (updated === null) return
  const kept = groupPeople(updated)
  for (const person of groupPeople(change.before).filter(id => !kept.includes(id))) await deps.endGroupPerson(change.id, person)
}

export async function applyChange(change: SettingsChange, deps: ActionDeps, step: Step = async () => {}): Promise<void> {
  const stamped = <T extends object>(record: T) => ({ ...record, updatedAt: new Date().toISOString() })
  switch (change.action) {
    case 'bot-create': {
      if ((await deps.bots.get(change.bot.id)) === null) await deps.bots.save(stamped(change.bot))
      return
    }
    case 'bot-edit':
      await deps.bots.save(stamped(change.bot))
      await step('bot saved')
      return deps.endAsksTo(change.bot.id)
    case 'bot-remove':
      if (await deps.bots.stored(change.id)) await deps.bots.remove(change.id)
      await step('bot removed')
      return deps.endAsksTo(change.id)
    case 'project-edit':
      await deps.projects.save(stamped(change.project))
      return
    case 'project-remove':
      await removeProjectEverywhere(change.id, deps.base, step)
      return
    case 'group-create':
      await deps.groups.insert(change.group)
      return
    case 'group-edit': return applyGroupEdit(change, deps, step)
    case 'group-remove':
      await deps.groups.remove(change.id)
      await step('group removed')
      return deps.endGroup(change.id)
  }
}
