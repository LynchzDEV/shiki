import { Elysia } from 'elysia'
import { ZodError } from 'zod'

import { requireLocal } from '../auth'
import { engineStatus, isFailure, validateBotInput } from '../bot-validation'
import { PHASE1_ROLE, SHIKIDAN_BOT, botUsableBy, createBotStore, readBotRecents, resolveBot, resolveDraftBot, type Bot } from '../bots'
import type { JobManager } from '../jobs'
import { engineSupportsResume, type EngineResolver } from '../jobs-engine-iface'
import { PolicyError, effectiveProjects, effectiveTools, powerTag, readPolicy, setAccess, setReadProjects, type Access, type Policy } from '../tool-policy'
import { realHome } from './jobs'

const OWNER = 'owner'
const NOT_FOUND = 'bot not found'
const POLICY_SHAPE = 'Send role with tool and access, or role with readProjects.'
const TEST_BOT_ID = 'draft'

async function entryFor(bot: Bot, store: ReturnType<typeof createBotStore>, policy: Policy, status: Awaited<ReturnType<typeof engineStatus>>) {
  const resolved = await resolveBot(store, bot.id)
  const unavailable = 'unavailable' in resolved ? resolved.unavailable : null
  const tools = 'unavailable' in resolved
    ? effectiveTools({ ...bot, preset: null }, PHASE1_ROLE, policy)
    : effectiveTools(resolved, PHASE1_ROLE, policy)
  const usable = !('unavailable' in resolved) && botUsableBy(resolved, PHASE1_ROLE) && status(resolved.engine).signedIn
  const shown = 'unavailable' in resolved ? bot : { ...bot, engine: resolved.engine, model: resolved.model, tools: resolved.tools, projects: resolved.projects }
  return { ...shown, power: powerTag(tools), usable, unavailable }
}

function newBotId(): string {
  return `bot-${crypto.randomUUID().slice(0, 8)}`
}

export function botsRoutes(manager: JobManager, resolver: EngineResolver): Elysia {
  const store = () => createBotStore()
  async function entries(bots: Bot[]) {
    const [policy, status] = await Promise.all([readPolicy(), engineStatus()])
    return Promise.all(bots.map(bot => entryFor(bot, store(), policy, status)))
  }
  return new Elysia()
    .onBeforeHandle(requireLocal)
    .get('/api/bots', async () => {
      const all = await entries(await store().list())
      const usable = new Set(all.filter(bot => bot.usable).map(bot => bot.id))
      const recents = await readBotRecents(PHASE1_ROLE)
      return {
        bots: all,
        recent: recents.recent.filter(id => usable.has(id)),
        lastBotId: recents.lastBotId !== null && usable.has(recents.lastBotId) ? recents.lastBotId : null,
      }
    })
    .get('/api/bots/:id', async ({ params, set }) => {
      const bot = await store().get(params.id)
      if (bot === null) { set.status = 404; return { error: NOT_FOUND } }
      return { bot: (await entries([bot]))[0] }
    })
    .post('/api/bots', async ({ body, set }) => {
      const bot = await validateBotInput(body, { id: newBotId(), ownerId: OWNER }, store(), realHome)
      if (isFailure(bot)) { set.status = bot.status; return { error: bot.error } }
      const saved = await store().save(bot)
      return { bot: (await entries([saved]))[0] }
    })
    .put('/api/bots/:id', async ({ params, body, set }) => {
      const stored = await store().get(params.id)
      if (stored === null) { set.status = 404; return { error: NOT_FOUND } }
      const bot = await validateBotInput(body, { id: stored.id, kind: stored.kind, ownerId: stored.ownerId }, store(), realHome)
      if (isFailure(bot)) { set.status = bot.status; return { error: bot.error } }
      const saved = await store().save(bot)
      return { bot: (await entries([saved]))[0] }
    })
    .delete('/api/bots/:id', async ({ params, set }) => {
      if (params.id === SHIKIDAN_BOT.id) { set.status = 400; return { error: 'The Shikidan bot is built in.' } }
      if (await store().get(params.id) === null) { set.status = 404; return { error: NOT_FOUND } }
      await store().remove(params.id)
      return { ok: true }
    })
    .get('/api/policy', async () => ({ policy: await readPolicy() }))
    .put('/api/policy', async ({ body, set }) => {
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      try {
        if (typeof payload.role !== 'string') throw new PolicyError(POLICY_SHAPE)
        const role = payload.role as Parameters<typeof setAccess>[0]
        if (typeof payload.tool === 'string' && typeof payload.access === 'string') return { policy: await setAccess(role, payload.tool, payload.access as Access) }
        if (Array.isArray(payload.readProjects) && payload.readProjects.every(entry => typeof entry === 'string')) return { policy: await setReadProjects(role, payload.readProjects as string[]) }
        throw new PolicyError(POLICY_SHAPE)
      } catch (error) {
        if (!(error instanceof PolicyError) && !(error instanceof ZodError)) throw error
        set.status = 400
        return { error: error instanceof ZodError ? error.issues[0]?.message ?? POLICY_SHAPE : error.message }
      }
    })
    .post('/api/bots/test', async ({ body, set }) => {
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      if (typeof payload.message !== 'string' || payload.message.trim() === '') { set.status = 400; return { error: 'message is required' } }
      const draft = await validateBotInput(payload.draft, { id: TEST_BOT_ID, ownerId: OWNER }, store(), realHome)
      if (isFailure(draft)) { set.status = draft.status; return { error: draft.error } }
      if (!engineSupportsResume(draft.engine)) { set.status = 400; return { error: 'chat needs an AI that can resume a conversation' } }
      const resolved = await resolveDraftBot(store(), draft)
      if ('unavailable' in resolved) { set.status = 409; return { error: resolved.unavailable } }
      const project = effectiveProjects(resolved, PHASE1_ROLE, await readPolicy())[0]
      const result = await manager.createJob({
        purpose: 'chat',
        engine: draft.engine,
        cwd: project ?? (typeof payload.cwd === 'string' ? payload.cwd : ''),
        ...(project === undefined ? {} : { project }),
        prompt: payload.message,
        label: 'Test chat',
        ephemeral: true,
        bot: TEST_BOT_ID,
        draftBot: draft,
      }, resolver)
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return { id: result.job.id }
    })
}

