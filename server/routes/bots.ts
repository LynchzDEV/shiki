import { Elysia } from 'elysia'
import { z, ZodError } from 'zod'

import { gate, principalOf } from '../gate'
import { recentsKeyOf } from '../ownership'
import { NOT_SHARED_ROLE, duplicateName, engineStatus, failureBody, isFailure, testRoleOf, toolNotInPreset, usableNow, validateBotInput, type EngineStatus } from '../bot-validation'
import { DEFAULT_LIMITS, RECENT_BOTS_MAX, SHIKIDAN_BOT, createBotStore, readBotRecents, readRemovedBots, readRoster, recordRecentBot, resolveBot, resolveDraftBot, takesBotQuestions, updateRoster, toolSwitches, engineTools, type Bot, type Role, type Roster } from '../bots'
import { hiddenThread, type JobManager } from '../jobs'
import { askableBots, type BotAsks } from '../bot-asks'
import { configDir } from '../secrets'
import { engineSupportsResume, type EngineResolver } from '../jobs-engine-iface'
import { createProjectStore } from '../projects'
import { PolicyError, effectiveTools, powerTag, readPolicy, readProjectsSchema, setAccess, setReadProjects, type Access, type Policy } from '../tool-policy'
import { MAX_TERMINAL_PINS, TERMINAL_PIN_KEY, TOO_MANY_TERMINALS } from '../terminal-pin-key'
import { botChatStart } from './jobs'
import { BOT_ACCESS_LOCKED, BOTS_ASK_ONLY, BOTS_REMOVE_LOCKED, turnPrincipal } from '../turn-tokens'

const OWNER = 'owner'
const NOT_FOUND = 'bot not found'
const POLICY_SHAPE = 'Send role with tool and access, or role with readProjects.'
const TEST_BOT_ID = 'draft'
const PINNED_SHAPE = 'Send pinned as a list of bot ids.'
const TERMINALS_SHAPE = 'Send terminals as a list of terminal keys.'
const STAYS_PRESET = 'Bots were made from this preset, so it stays a preset.'
const unique = (ids: string[]): boolean => new Set(ids).size === ids.length
const uniqueList = (item: z.ZodString, max = 50) => z.array(item).max(max).refine(unique)
const terminalKeys = z.array(z.string().regex(TERMINAL_PIN_KEY)).refine(unique)
const rosterBody = z.object({ pinned: uniqueList(z.string()).optional(), terminals: uniqueList(z.string().regex(TERMINAL_PIN_KEY), MAX_TERMINAL_PINS).optional() })
  .refine(body => body.pinned !== undefined || body.terminals !== undefined)

function rosterError(body: unknown, issue: { path: PropertyKey[] } | undefined): string {
  const fields = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
  const terminals = fields.terminals
  const onlyTooMany = Array.isArray(terminals) && terminals.length > MAX_TERMINAL_PINS && terminalKeys.safeParse(terminals).success && rosterBody.safeParse({ ...fields, terminals: [] }).success
  if (onlyTooMany) return TOO_MANY_TERMINALS
  return issue?.path[0] === 'terminals' ? TERMINALS_SHAPE : PINNED_SHAPE
}

async function entryFor(bot: Bot, store: ReturnType<typeof createBotStore>, policy: Policy, status: EngineStatus, known: ReadonlySet<string>, role: Role) {
  const resolved = await resolveBot(store, bot.id)
  const unavailable = 'unavailable' in resolved ? resolved.unavailable : null
  const tools = 'unavailable' in resolved
    ? effectiveTools({ ...bot, preset: null, projectDetails: [] }, role, policy)
    : effectiveTools(resolved, role, policy)
  const usable = usableNow(resolved, status, role)
  const { botsCanAsk, ...shown } = 'unavailable' in resolved ? bot : { ...bot, engine: resolved.engine, model: resolved.model, tools: resolved.tools, projects: resolved.projects }
  const canAsk = bot.id === SHIKIDAN_BOT.id && !('unavailable' in resolved) ? { canAsk: (await askableBots(configDir(), resolved, role)).map(target => target.id).sort() } : {}
  const details = 'unavailable' in resolved ? [] : resolved.projectDetails
  return {
    ...shown, ...canAsk, ...(bot.kind === 'personal' ? {} : { botsCanAsk: takesBotQuestions({ kind: bot.kind, botsCanAsk }) }), power: powerTag(tools), usable, unavailable,
    projectNames: details.map(project => project.name), hasRepos: details.some(project => project.repos.length > 0), missingProjects: shown.projects.filter(id => !known.has(id)),
  }
}

const knownProjects = async (): Promise<Set<string>> => new Set((await createProjectStore().list()).map(project => project.id))

function botsWithChats(manager: JobManager): Set<string> {
  const roots = manager.listJobs().filter(job => job.purpose === 'chat' && job.threadRoot === job.id && job.deletedAt === undefined && !hiddenThread(job))
  return new Set(roots.map(root => root.bot ?? SHIKIDAN_BOT.id))
}

const sorted = (items: readonly string[]): string[] => [...items].sort()
const accessOf = (bot: Bot): string => JSON.stringify(bot.kind === 'personal'
  ? [bot.kind, bot.presetId, sorted(bot.toolsOff ?? []), sorted(bot.canAsk), bot.limits]
  : [bot.kind, takesBotQuestions(bot), sorted(bot.canAsk), sorted(bot.roles), engineTools(bot).tools, sorted(bot.projects), bot.engine, bot.limits])
const NO_ACCESS = { tools: { read: false, edit: false, web: false }, toolsOff: undefined, roles: [], canAsk: [], botsCanAsk: false, projects: [], limits: DEFAULT_LIMITS }
const PERSONAL_DEFAULTS = { tools: { read: true, edit: true, web: true }, toolsOff: undefined, roles: [], canAsk: [], projects: [], limits: DEFAULT_LIMITS }

function newBotId(): string {
  return `bot-${crypto.randomUUID().slice(0, 8)}`
}

export function botsRoutes(manager: JobManager, resolver: EngineResolver, knownDirectories: () => string[] = () => [], asks?: Pick<BotAsks, 'endAsksTo'>): Elysia {
  const endAsksTo = (id: string) => asks?.endAsksTo(id).catch((error: unknown) => console.error(`ending asks to ${id} failed: ${error instanceof Error ? error.message : String(error)}`))
  const store = () => createBotStore()
  const shownRoster = async ({ pinned, terminals }: Roster): Promise<Roster> => {
    const [bots, removed] = await Promise.all([store().list(), readRemovedBots()])
    const stored = new Set(bots.map(bot => bot.id))
    const chatting = botsWithChats(manager)
    return { pinned: pinned.filter(id => stored.has(id) || (Object.hasOwn(removed, id) && chatting.has(id))), terminals }
  }
  async function entries(bots: Bot[], role: Role) {
    const [policy, status, known] = await Promise.all([readPolicy(), engineStatus(), knownProjects()])
    return Promise.all(bots.map(bot => entryFor(bot, store(), policy, status, known, role)))
  }
  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/bots', async ({ request }) => {
      const all = await entries(await store().list(), principalOf(request).role)
      const usable = new Set(all.filter(bot => bot.usable).map(bot => bot.id))
      const recents = await readBotRecents(recentsKeyOf(request))
      const stored = new Set(all.map(bot => bot.id))
      return {
        bots: all,
        removed: Object.entries(await readRemovedBots()).filter(([id]) => !stored.has(id)).map(([id, bot]) => ({ id, ...bot })),
        recent: recents.recent.filter(id => usable.has(id)).slice(0, RECENT_BOTS_MAX),
        lastBotId: recents.lastBotId !== null && usable.has(recents.lastBotId) ? recents.lastBotId : null,
      }
    })
    .get('/api/bots/:id', async ({ params, set, request }) => {
      const bot = await store().get(params.id)
      if (bot === null) { set.status = 404; return { error: NOT_FOUND } }
      return { bot: (await entries([bot], principalOf(request).role))[0] }
    })
    .post('/api/bots', async ({ body, set, request }) => {
      const fields = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      const byBot = (await turnPrincipal(request, manager.getJob)) !== null
      if (byBot && fields.kind === 'general') { set.status = 403; return { error: BOT_ACCESS_LOCKED } }
      const { role } = principalOf(request)
      const bot = await validateBotInput(byBot ? { ...fields, ...(fields.kind === 'personal' ? PERSONAL_DEFAULTS : NO_ACCESS) } : body, { id: newBotId(), ownerId: OWNER, role }, store())
      if (isFailure(bot)) { set.status = bot.status; return failureBody(bot) }
      const taken = await duplicateName(bot, store(), role)
      if (taken) { set.status = taken.status; return { error: taken.error, field: taken.field } }
      const saved = await store().save({ ...bot, updatedAt: new Date().toISOString() })
      if (saved.kind === 'personal') await recordRecentBot(recentsKeyOf(request), saved.id).catch((error: unknown) => console.error(`recent bots not saved: ${error instanceof Error ? error.message : String(error)}`))
      return { bot: (await entries([saved], role))[0] }
    })
    .put('/api/bots/:id', async ({ params, body, set, request }) => {
      const stored = await store().get(params.id)
      if (stored === null) { set.status = 404; return { error: NOT_FOUND } }
      const merged: Record<string, unknown> = { ...stored, ...(stored.kind === 'personal' ? { tools: toolSwitches(stored) } : {}), ...(typeof body === 'object' && body !== null ? body : {}) }
      const kind = stored.kind !== 'personal' && (merged.kind === 'preset' || merged.kind === 'general') ? merged.kind : stored.kind
      if (stored.kind === 'preset' && kind === 'general' && (await store().list()).some(other => other.kind === 'personal' && other.presetId === stored.id)) { set.status = 400; return { error: STAYS_PRESET } }
      const { role } = principalOf(request)
      const bot = await validateBotInput(merged, { id: stored.id, kind, ownerId: stored.ownerId, role }, store())
      if (isFailure(bot)) { set.status = bot.status; return failureBody(bot) }
      if (accessOf(bot) !== accessOf(stored) && (await turnPrincipal(request, manager.getJob)) !== null) { set.status = 403; return { error: BOT_ACCESS_LOCKED } }
      const preset = bot.kind === 'personal' && bot.presetId ? await store().get(bot.presetId) : null
      const notInPreset = preset ? toolNotInPreset(body, engineTools(preset)) : null
      if (notInPreset) { set.status = notInPreset.status; return failureBody(notInPreset) }
      const renamed = bot.name.toLowerCase() !== stored.name.trim().toLowerCase()
      const taken = renamed ? await duplicateName(bot, store(), role) : null
      if (taken) { set.status = taken.status; return { error: taken.error, field: taken.field } }
      const saved = await store().save({ ...bot, updatedAt: new Date().toISOString() })
      await endAsksTo(saved.id)
      return { bot: (await entries([saved], role))[0] }
    })
    .delete('/api/bots/:id', async ({ params, request, set }) => {
      if ((await turnPrincipal(request, manager.getJob)) !== null) { set.status = 403; return { error: BOTS_REMOVE_LOCKED } }
      if (params.id === SHIKIDAN_BOT.id) { set.status = 400; return { error: 'Shiki is built in.' } }
      if (!(await store().stored(params.id))) { set.status = 404; return { error: NOT_FOUND } }
      await store().remove(params.id)
      await endAsksTo(params.id)
      return { ok: true }
    })
    .get('/api/roster', async ({ request }) => shownRoster(await readRoster(undefined, recentsKeyOf(request))))
    .put('/api/roster', async ({ body, set, request }) => {
      const parsed = rosterBody.safeParse(body)
      if (!parsed.success) { set.status = 400; return { error: rosterError(body, parsed.error.issues[0]) } }
      const [bots, removed] = await Promise.all([store().list(), readRemovedBots()])
      const known = new Set([...bots.map(bot => bot.id), ...Object.keys(removed)])
      const unknown = parsed.data.pinned?.find(id => !known.has(id))
      if (unknown !== undefined) { set.status = 400; return { error: `Unknown bot ${unknown}.` } }
      return shownRoster(await updateRoster(parsed.data, undefined, recentsKeyOf(request)))
    })
    .get('/api/policy', async () => ({ policy: await readPolicy() }))
    .put('/api/policy', async ({ body, set, request }) => {
      if ((await turnPrincipal(request, manager.getJob)) !== null) { set.status = 403; return { error: BOT_ACCESS_LOCKED } }
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      try {
        if (typeof payload.role !== 'string') throw new PolicyError(POLICY_SHAPE)
        const role = payload.role as Parameters<typeof setAccess>[0]
        if (typeof payload.tool === 'string' && typeof payload.access === 'string') return { policy: await setAccess(role, payload.tool, payload.access as Access) }
        if (Array.isArray(payload.readProjects) && payload.readProjects.every(entry => typeof entry === 'string')) {
          const ids = readProjectsSchema.parse(payload.readProjects)
          const known = await knownProjects()
          const unknown = ids.find(id => !known.has(id))
          if (unknown !== undefined) throw new PolicyError(`Unknown project ${unknown}.`)
          return { policy: await setReadProjects(role, ids) }
        }
        throw new PolicyError(POLICY_SHAPE)
      } catch (error) {
        if (!(error instanceof PolicyError) && !(error instanceof ZodError)) throw error
        set.status = 400
        return { error: error instanceof ZodError ? error.issues[0]?.message ?? POLICY_SHAPE : error.message }
      }
    })
    .post('/api/bots/test', async ({ body, set, request }) => {
      if ((await turnPrincipal(request, manager.getJob)) !== null) { set.status = 403; return { error: BOTS_ASK_ONLY } }
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      if (typeof payload.message !== 'string' || payload.message.trim() === '') { set.status = 400; return { error: 'message is required' } }
      const principal = principalOf(request)
      const draft = await validateBotInput(payload.draft, { id: TEST_BOT_ID, ownerId: OWNER, role: principal.role }, store())
      if (isFailure(draft)) { set.status = draft.status; return { error: draft.error } }
      if (!engineSupportsResume(draft.engine)) { set.status = 400; return { error: 'chat needs an AI that can resume a conversation' } }
      const role = testRoleOf(payload.role, draft)
      if (role === null) { set.status = 400; return { error: NOT_SHARED_ROLE } }
      const resolved = await resolveDraftBot(store(), draft)
      if ('unavailable' in resolved) { set.status = 409; return { error: resolved.unavailable } }
      const start = await botChatStart(resolved, role, payload.cwd, knownDirectories)
      if ('error' in start) { set.status = start.status; return { error: start.error } }
      const result = await manager.createJob({
        purpose: 'chat',
        engine: draft.engine,
        cwd: start.cwd,
        ...(start.project === undefined ? {} : { project: start.project }),
        prompt: payload.message,
        label: 'Test chat',
        ephemeral: true,
        bot: TEST_BOT_ID,
        draftBot: draft,
        testRole: role,
        ...(principal.userId === null ? {} : { owner: principal.userId }),
      }, resolver)
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return { id: result.job.id }
    })
}

