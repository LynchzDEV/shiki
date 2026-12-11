import { Elysia } from 'elysia'
import { z, ZodError } from 'zod'

import { ADMINS_ONLY, gate, openNow, principalOf, type Principal } from '../gate'
import { botOwnerOf, firstAdminNow, isMember, ownsBot, recentsKeyOf, requestReader, seesBot } from '../ownership'
import { BOT_UNAVAILABLE } from '../bot-turn'
import { admittedActor } from '../connectors/actor'
import { NOT_SHARED_ROLE, type ShapeLookup, duplicateName, engineStatus, failureBody, isFailure, signedInEngines, testRoleOf, toolNotInPreset, usableNow, validateBotInput, type EngineStatus } from '../bot-validation'
import { DEFAULT_LIMITS, RECENT_BOTS_MAX, SHIKIDAN_BOT, botUsableBy, createBotStore, readBotRecents, readRemovedBots, readRoster, recordRecentBot, resolveBot, resolveDraftBot, takesBotQuestions, updateRoster, toolSwitches, engineTools, madeFromBlank, type Bot, type Role, type Roster } from '../bots'
import { hiddenThread, type JobManager } from '../jobs'
import { askableAmong, type BotAsks } from '../bot-asks'
import { engineSupportsResume, type EngineResolver } from '../jobs-engine-iface'
import { createProjectStore } from '../projects'
import { PolicyError, effectiveTools, powerTag, readPolicy, readProjectsSchema, setAccess, setReadProjects, type Access, type Policy } from '../tool-policy'
import { MAX_TERMINAL_PINS, TERMINAL_PIN_KEY, TOO_MANY_TERMINALS } from '../terminal-pin-key'
import { botChatStart } from './jobs'
import { engineAccount } from '../claude-accounts'
import { chatEngines } from '../turn-engine'
import { BOT_ACCESS_LOCKED, BOTS_ASK_ONLY, BOTS_REMOVE_LOCKED, turnPrincipal } from '../turn-tokens'
import { askCard, cardFieldsChanged, hasPowers, settingsCaller } from '../settings-cards'
import type { SettingsApprovals } from '../settings-approvals'
import { settingsScope, withSettingsLock } from '../settings-lock'
import { createLooksStore } from '../looks-store'
import { UPDATING, updateHeld } from '../self-update'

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

async function entryFor(bot: Bot, store: ReturnType<typeof createBotStore>, policy: Policy, status: EngineStatus, known: ReadonlySet<string>, role: Role, everyBot: readonly Bot[]) {
  const resolved = await resolveBot(store, bot.id)
  const unavailable = 'unavailable' in resolved ? resolved.unavailable : null
  const tools = 'unavailable' in resolved
    ? effectiveTools({ ...bot, preset: null, projectDetails: [] }, role, policy)
    : effectiveTools(resolved, role, policy)
  const usable = usableNow(resolved, status, role)
  const { botsCanAsk, ...shown } = 'unavailable' in resolved ? bot : { ...bot, engine: resolved.engine, engines: resolved.engines, model: resolved.model, tools: resolved.tools, apps: resolved.apps, projects: resolved.projects }
  const askable = 'unavailable' in resolved ? [] : askableAmong(everyBot, resolved, role).map(target => target.id)
  const canAsk = bot.id === SHIKIDAN_BOT.id ? { canAsk: askable.toSorted() } : {}
  const readable = (id: string): boolean => role === 'admin' || !madeFromBlank(bot) || policy[role].readProjects.includes(id)
  const details = 'unavailable' in resolved ? [] : resolved.projectDetails.filter(project => readable(project.id))
  return {
    ...shown, ...canAsk, askable, ...(bot.kind === 'personal' ? {} : { botsCanAsk: takesBotQuestions({ kind: bot.kind, botsCanAsk }) }), power: powerTag(tools), usable, unavailable,
    projectNames: details.map(project => project.name), hasRepos: details.some(project => project.repos.length > 0), missingProjects: shown.projects.filter(id => !known.has(id)),
  }
}

const knownProjects = async (): Promise<Set<string>> => new Set((await createProjectStore().list()).map(project => project.id))

function botsWithChats(manager: JobManager, reads: (job: JobRecord) => boolean): Set<string> {
  const roots = manager.listJobs().filter(job => job.purpose === 'chat' && job.threadRoot === job.id && job.deletedAt === undefined && !hiddenThread(job) && reads(job))
  return new Set(roots.map(root => root.bot ?? SHIKIDAN_BOT.id))
}


function newBotId(): string {
  return `bot-${crypto.randomUUID().slice(0, 8)}`
}

export async function personalBotRefusal(principal: Principal, draft: unknown, store: ReturnType<typeof createBotStore>): Promise<{ status: number; error: string } | null> {
  const fields = typeof draft === 'object' && draft !== null ? draft as Record<string, unknown> : {}
  if (isMember(principal) && fields.kind !== 'personal') return { status: 403, error: ADMINS_ONLY }
  const source = typeof fields.id === 'string' ? await store.get(fields.id) : null
  if (!openNow(principal) && source?.kind === 'personal' && botOwnerOf(source, firstAdminNow()) !== principal.userId) return { status: 409, error: BOT_UNAVAILABLE }
  return null
}

export const myShapes = (request: Request): ShapeLookup => kind => createLooksStore().shapeOf(recentsKeyOf(request), kind)

const fromPresetSwitches = (stored: Bot): Partial<Bot> => stored.kind === 'personal' && !madeFromBlank(stored) ? { tools: toolSwitches(stored), apps: undefined } : {}

export async function editMerge(stored: Bot, body: unknown, store: ReturnType<typeof createBotStore>): Promise<{ merged: Record<string, unknown>; kind: Bot['kind'] } | { status: number; error: string }> {
  const sent: Record<string, unknown> = typeof body === 'object' && body !== null ? body : {}
  const keepList = typeof sent.engine === 'string' && sent.engines === undefined ? { engines: [sent.engine, ...stored.engines.filter(engine => engine !== sent.engine)] } : {}
  const given: Record<string, unknown> = { ...stored, ...fromPresetSwitches(stored), ...sent, ...keepList }
  const merged = madeFromBlank(stored) || given.presetId === null ? { ...given, presetId: stored.presetId } : given
  const kind = stored.kind !== 'personal' && (merged.kind === 'preset' || merged.kind === 'general') ? merged.kind : stored.kind
  if (stored.kind === 'preset' && kind === 'general' && (await store.list()).some(other => other.kind === 'personal' && other.presetId === stored.id)) return { status: 400, error: STAYS_PRESET }
  return { merged, kind }
}

export function botsRoutes(manager: JobManager, resolver: EngineResolver, knownDirectories: () => string[] = () => [], asks?: Pick<BotAsks, 'endAsksTo'>, endDevTerminals: () => Promise<void> = async () => {}, approvals?: SettingsApprovals): Elysia {
  const endAsksTo = (id: string) => asks?.endAsksTo(id).catch((error: unknown) => console.error(`ending asks to ${id} failed: ${error instanceof Error ? error.message : String(error)}`))
  const store = () => createBotStore()
  const shownRoster = async ({ pinned, terminals }: Roster, request: Request): Promise<Roster> => {
    const principal = principalOf(request)
    const [bots, removed] = await Promise.all([store().list(), readRemovedBots()])
    const stored = new Set(bots.filter(bot => seesBot(principal, bot)).map(bot => bot.id))
    const reader = await requestReader(request)
    const chatting = botsWithChats(manager, job => reader === null || reader.job(job))
    return { pinned: pinned.filter(id => stored.has(id) || (!isMember(principal) && Object.hasOwn(removed, id) && chatting.has(id))), terminals }
  }
  async function entries(bots: Bot[], principal: Principal) {
    const [policy, status, known, everyBot] = await Promise.all([readPolicy(), engineStatus(), knownProjects(), store().list()])
    const firstAdmin = firstAdminNow()
    return Promise.all(bots.map(async bot => {
      const entry = await entryFor(bot, store(), policy, status, known, principal.role, everyBot)
      if (principal.via === 'open') return { ...entry, mine: true }
      const owner = botOwnerOf(bot, firstAdmin)
      return { ...entry, owner, mine: owner === principal.userId }
    }))
  }
  const visibleBot = async (request: Request, id: string): Promise<Bot | null> => {
    const bot = await store().get(id)
    return bot !== null && seesBot(principalOf(request), bot) ? bot : null
  }
  const editedFrom = async (stored: Bot, role: Role): Promise<Bot> => {
    const baseline = await validateBotInput({ ...stored, ...fromPresetSwitches(stored) }, { id: stored.id, kind: stored.kind, ownerId: stored.ownerId, role }, store())
    return isFailure(baseline) ? stored : baseline
  }
  return new Elysia()
    .use(settingsScope)
    .onBeforeHandle(gate)
    .get('/api/bots', async ({ request }) => {
      const principal = principalOf(request)
      const all = await entries((await store().list()).filter(bot => seesBot(principal, bot)), principal)
      const usable = new Set(all.filter(bot => bot.usable).map(bot => bot.id))
      const recents = await readBotRecents(recentsKeyOf(request))
      const stored = new Set(all.map(bot => bot.id))
      return {
        bots: all,
        removed: isMember(principal) ? [] : Object.entries(await readRemovedBots()).filter(([id]) => !stored.has(id)).map(([id, bot]) => ({ id, ...bot })),
        recent: recents.recent.filter(id => usable.has(id)).slice(0, RECENT_BOTS_MAX),
        lastBotId: recents.lastBotId !== null && usable.has(recents.lastBotId) ? recents.lastBotId : null,
      }
    })
    .get('/api/bots/:id', async ({ params, set, request }) => {
      const bot = await visibleBot(request, params.id)
      if (bot === null) { set.status = 404; return { error: NOT_FOUND } }
      return { bot: (await entries([bot], principalOf(request)))[0] }
    })
    .get('/api/bots/:id/ais', async ({ params, set, request }) => {
      const { role } = principalOf(request)
      const bot = await visibleBot(request, params.id)
      const resolved = bot === null ? null : await resolveDraftBot(store(), bot)
      if (resolved === null || 'unavailable' in resolved || !botUsableBy(resolved, role)) { set.status = 404; return { error: NOT_FOUND } }
      const [engines, statusOf] = await Promise.all([chatEngines(resolved, role, resolved.id === SHIKIDAN_BOT.id ? await signedInEngines() : []), engineStatus()])
      return { ais: engines.map(engine => ({ engine, name: statusOf(engine).name, isDefault: engine === engines[0] })) }
    })
    .post('/api/bots', ({ body, set, request }) => withSettingsLock(async () => {
      const fields = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      const caller = await settingsCaller(request, manager.getJob)
      if (caller.kind === 'bot' && fields.kind !== 'personal' && typeof fields.engine === 'string' && engineAccount(fields.engine) !== null) { set.status = 403; return { error: BOT_ACCESS_LOCKED } }
      const principal = principalOf(request)
      const { role } = principal
      const input = isMember(principal) ? { ...fields, kind: 'personal' } : body
      const bot = await validateBotInput(input, { id: newBotId(), ownerId: principal.userId ?? OWNER, role }, store(), myShapes(request))
      if (isFailure(bot)) { set.status = bot.status; return failureBody(bot) }
      const taken = await duplicateName(bot, store(), role)
      if (taken) { set.status = taken.status; return { error: taken.error, field: taken.field } }
      if (caller.kind === 'bot') {
        const resolved = await resolveDraftBot(store(), bot)
        if ('unavailable' in resolved) { set.status = 409; return { error: resolved.unavailable } }
        if (hasPowers(resolved)) {
          if (!caller.eligible || approvals === undefined) { set.status = 403; return { error: BOT_ACCESS_LOCKED } }
          return askCard(set, approvals, caller, { action: 'bot-create', bot })
        }
      }
      const saved = await store().save({ ...bot, updatedAt: new Date().toISOString() })
      if (saved.kind === 'personal') await recordRecentBot(recentsKeyOf(request), saved.id).catch((error: unknown) => console.error(`recent bots not saved: ${error instanceof Error ? error.message : String(error)}`))
      return { bot: (await entries([saved], principal))[0] }
    }))
    .put('/api/bots/:id', ({ params, body, set, request }) => withSettingsLock(async () => {
      const stored = await visibleBot(request, params.id)
      if (stored === null) { set.status = 404; return { error: NOT_FOUND } }
      if (isMember(principalOf(request)) && !ownsBot(principalOf(request), stored)) { set.status = 403; return { error: ADMINS_ONLY } }
      const edit = await editMerge(stored, body, store())
      if ('error' in edit) { set.status = edit.status; return { error: edit.error } }
      const { merged, kind } = edit
      const { role } = principalOf(request)
      const bot = await validateBotInput(merged, { id: stored.id, kind, ownerId: stored.ownerId, role }, store(), myShapes(request))
      if (isFailure(bot)) { set.status = bot.status; return failureBody(bot) }
      const caller = await settingsCaller(request, manager.getJob)
      const needsCard = caller.kind === 'bot' && cardFieldsChanged(await editedFrom(stored, role), bot).length > 0
      if (needsCard && (!caller.eligible || approvals === undefined)) { set.status = 403; return { error: BOT_ACCESS_LOCKED } }
      const preset = bot.kind === 'personal' && bot.presetId ? await store().get(bot.presetId) : null
      const notInPreset = preset ? toolNotInPreset(body, engineTools(preset)) : null
      if (notInPreset) { set.status = notInPreset.status; return failureBody(notInPreset) }
      const renamed = bot.name.toLowerCase() !== stored.name.trim().toLowerCase()
      const taken = renamed ? await duplicateName(bot, store(), role) : null
      if (taken) { set.status = taken.status; return { error: taken.error, field: taken.field } }
      if (needsCard && caller.kind === 'bot' && caller.eligible && approvals !== undefined) return askCard(set, approvals, caller, { action: 'bot-edit', bot })
      const saved = await store().save({ ...bot, updatedAt: new Date().toISOString() })
      await endAsksTo(saved.id)
      return { bot: (await entries([saved], principalOf(request)))[0] }
    }))
    .delete('/api/bots/:id', ({ params, request, set }) => withSettingsLock(async () => {
      const caller = await settingsCaller(request, manager.getJob)
      if (caller.kind === 'bot' && (!caller.eligible || approvals === undefined)) { set.status = 403; return { error: BOTS_REMOVE_LOCKED } }
      if (params.id === SHIKIDAN_BOT.id) { set.status = 400; return { error: 'Shiki is built in.' } }
      if (!(await store().stored(params.id))) { set.status = 404; return { error: NOT_FOUND } }
      if (isMember(principalOf(request))) {
        const target = await visibleBot(request, params.id)
        if (target === null) { set.status = 404; return { error: NOT_FOUND } }
        if (!ownsBot(principalOf(request), target)) { set.status = 403; return { error: ADMINS_ONLY } }
      }
      if (caller.kind === 'bot' && caller.eligible && approvals !== undefined) return askCard(set, approvals, caller, { action: 'bot-remove', id: params.id })
      await store().remove(params.id)
      await endAsksTo(params.id)
      return { ok: true }
    }))
    .get('/api/roster', async ({ request }) => shownRoster(await readRoster(undefined, recentsKeyOf(request)), request))
    .put('/api/roster', async ({ body, set, request }) => {
      const parsed = rosterBody.safeParse(body)
      if (!parsed.success) { set.status = 400; return { error: rosterError(body, parsed.error.issues[0]) } }
      const [bots, removed] = await Promise.all([store().list(), readRemovedBots()])
      const known = new Set([...bots.map(bot => bot.id), ...Object.keys(removed)])
      const unknown = parsed.data.pinned?.find(id => !known.has(id))
      if (unknown !== undefined) { set.status = 400; return { error: `Unknown bot ${unknown}.` } }
      const principal = principalOf(request)
      const visible = new Set(bots.filter(bot => seesBot(principal, bot)).map(bot => bot.id))
      const change = parsed.data.pinned === undefined || !isMember(principal) ? parsed.data : { ...parsed.data, pinned: parsed.data.pinned.filter(id => visible.has(id)) }
      return shownRoster(await updateRoster(change, undefined, recentsKeyOf(request)), request)
    })
    .get('/api/policy', async ({ request }) => {
      const policy = await readPolicy()
      const principal = principalOf(request)
      return { policy: isMember(principal) && principal.role !== 'admin' ? { [principal.role]: policy[principal.role] } : policy }
    })
    .put('/api/policy', ({ body, set, request }) => withSettingsLock(async () => {
      if ((await turnPrincipal(request, manager.getJob)) !== null) { set.status = 403; return { error: BOT_ACCESS_LOCKED } }
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      try {
        if (typeof payload.role !== 'string') throw new PolicyError(POLICY_SHAPE)
        const role = payload.role as Parameters<typeof setAccess>[0]
        if (typeof payload.tool === 'string' && typeof payload.access === 'string') {
          const policy = await setAccess(role, payload.tool, payload.access as Access)
          if (policy.dev.terminal !== 'allowed') await endDevTerminals()
          return { policy }
        }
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
    }))
    .post('/api/bots/test', async ({ body, set, request }) => {
      if ((await turnPrincipal(request, manager.getJob)) !== null) { set.status = 403; return { error: BOTS_ASK_ONLY } }
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      if (typeof payload.message !== 'string' || payload.message.trim() === '') { set.status = 400; return { error: 'message is required' } }
      const principal = principalOf(request)
      const refused = await personalBotRefusal(principal, payload.draft, store())
      if (refused !== null) { set.status = refused.status; return { error: refused.error } }
      const draft = await validateBotInput(payload.draft, { id: TEST_BOT_ID, ownerId: principal.userId ?? OWNER, role: principal.role }, store(), myShapes(request))
      if (isFailure(draft)) { set.status = draft.status; return { error: draft.error } }
      if (!engineSupportsResume(draft.engine)) { set.status = 400; return { error: 'chat needs an AI that can resume a conversation' } }
      const role = isMember(principal) ? principal.role : testRoleOf(payload.role, draft)
      if (role === null) { set.status = 400; return { error: NOT_SHARED_ROLE } }
      const resolved = await resolveDraftBot(store(), draft)
      if ('unavailable' in resolved) { set.status = 409; return { error: resolved.unavailable } }
      if (updateHeld()) { set.status = 503; return { error: UPDATING } }
      const start = await botChatStart(resolved, role, isMember(principal) ? undefined : payload.cwd, knownDirectories)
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
        ...admittedActor(principal.via !== 'open', principal.userId, firstAdminNow()),
      }, resolver)
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return { id: result.job.id }
    })
}

