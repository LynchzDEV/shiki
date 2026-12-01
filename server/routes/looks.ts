import { Elysia } from 'elysia'
import { ADMINS_ONLY, gate, principalOf } from '../gate'
import { isFailure, validateBotInput } from '../bot-validation'
import { SHIKIDAN_BOT_ID, createBotStore, type Bot } from '../bots'
import type { JobManager } from '../jobs'
import { LookMakerError, PLAN_ENGINE_NEEDED, type LookMaker } from '../look-maker'
import { checkShape, shapeKind, type Shape } from '../look-shape'
import { LooksFullError, MY_LOOKS_MAX, PROMPT_MAX, createLooksStore } from '../looks-store'
import { isMember, ownsBot, recentsKeyOf, seesBot } from '../ownership'
import { settingsScope, withSettingsLock } from '../settings-lock'
import { turnPrincipal } from '../turn-tokens'
import { editMerge } from './bots'

export const MAKES_PER_HOUR = 20
const HOUR_MS = 60 * 60 * 1000
const NOT_FOUND = 'bot not found'
const SHIKI_LOOK = 'Shiki’s look can’t be changed.'
const CHOOSE_BOT = 'Choose the bot this character is for.'
const PEOPLE_ONLY = 'Only people make characters.'
const TOO_MANY = `You’ve made ${MAKES_PER_HOUR} characters this hour. Try again later.`
const BUSY = 'Already making one. Wait for it to finish.'
const DESCRIBE = 'Describe it in a few words.'
const BAD_SHAPE = 'That character can’t be drawn.'
const LIST_NOT_SAVED = 'Saved on the bot, but not added to My characters.'
const NOT_IN_LIST = 'That character isn’t in My characters.'

type Refusal = { status: number; error: string }

// shortcut: in memory, so it resets when the server restarts; move to a file if that ever matters.
export function createMakeLimit(perHour = MAKES_PER_HOUR, now: () => number = Date.now) {
  const made = new Map<string, number[]>()
  const recent = (key: string): number[] => (made.get(key) ?? []).filter(at => now() - at < HOUR_MS)
  return {
    take(key: string): boolean {
      const times = recent(key)
      if (times.length >= perHour) return false
      made.set(key, [...times, now()])
      return true
    },
    count: (key: string): number => recent(key).length,
  }
}
export type MakeLimit = ReturnType<typeof createMakeLimit>

const record = (body: unknown): Record<string, unknown> => typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}

export function looksRoutes(deps: { manager: JobManager; maker: LookMaker; limit?: MakeLimit }): Elysia {
  const limit = deps.limit ?? createMakeLimit()
  const making = new Set<string>()
  const bots = () => createBotStore()
  const looks = () => createLooksStore()

  async function editableBot(request: Request, botId: unknown): Promise<Bot | Refusal | null> {
    const principal = principalOf(request)
    if (botId === undefined) return isMember(principal) ? { status: 400, error: CHOOSE_BOT } : null
    if (botId === SHIKIDAN_BOT_ID) return { status: 403, error: SHIKI_LOOK }
    const bot = typeof botId === 'string' ? await bots().get(botId) : null
    if (bot === null || !seesBot(principal, bot)) return { status: 404, error: NOT_FOUND }
    if (isMember(principal) && !ownsBot(principal, bot)) return { status: 403, error: ADMINS_ONLY }
    return bot
  }

  async function personOnly(request: Request): Promise<Refusal | null> {
    return (await turnPrincipal(request, deps.manager.getJob)) === null ? null : { status: 403, error: PEOPLE_ONLY }
  }

  async function saveOnBot(request: Request, stored: Bot, shape: Shape): Promise<Bot | Refusal> {
    const edit = await editMerge(stored, { look: { kind: shapeKind(shape), palette: stored.look.palette, shape } }, bots())
    if ('error' in edit) return edit
    const bot = await validateBotInput(edit.merged, { id: stored.id, kind: edit.kind, ownerId: stored.ownerId, role: principalOf(request).role }, bots())
    if (isFailure(bot)) return { status: bot.status, error: bot.error }
    return bots().save({ ...bot, updatedAt: new Date().toISOString() })
  }

  async function make(request: Request, body: unknown): Promise<Refusal | { kind: string; shape: Shape }> {
    const fields = record(body)
    const description = typeof fields.description === 'string' ? fields.description.trim() : ''
    if (description === '' || description.length > PROMPT_MAX) return { status: 400, error: DESCRIBE }
    const target = await editableBot(request, fields.botId)
    if (target !== null && 'error' in target) return target
    if (await deps.maker.planEngine() === null) return { status: 409, error: PLAN_ENGINE_NEEDED }
    const key = recentsKeyOf(request)
    if (making.has(key)) return { status: 409, error: BUSY }
    if (!limit.take(key)) return { status: 429, error: TOO_MANY }
    making.add(key)
    try {
      const shape = await deps.maker.make(description)
      return { kind: shapeKind(shape), shape }
    } catch (error) {
      if (error instanceof LookMakerError) return { status: error.status, error: error.message }
      throw error
    } finally { making.delete(key) }
  }

  async function keep(request: Request, body: unknown): Promise<Refusal | { kind: string; bot?: Bot }> {
    const fields = record(body)
    let shape: Shape
    try { shape = checkShape(fields.shape) } catch { return { status: 400, error: BAD_SHAPE } }
    const kind = shapeKind(shape)
    const key = recentsKeyOf(request)
    const mine = await looks().list(key)
    if (!mine.some(entry => entry.kind === kind) && mine.length >= MY_LOOKS_MAX) return { status: 409, error: new LooksFullError().message }
    const target = await editableBot(request, fields.botId)
    if (target !== null && 'error' in target) return target
    const saved = target === null ? undefined : await saveOnBot(request, target, shape)
    if (saved !== undefined && 'error' in saved) return saved
    const prompt = typeof fields.prompt === 'string' ? fields.prompt : ''
    try { await looks().add(key, shape, prompt) } catch (error) {
      if (error instanceof LooksFullError && saved === undefined) return { status: 409, error: error.message }
      console.error(`My characters not saved: ${error instanceof Error ? error.message : String(error)}`)
      return { status: 500, error: LIST_NOT_SAVED }
    }
    return { kind, ...(saved === undefined ? {} : { bot: saved }) }
  }

  const answer = <T extends object>(set: { status?: number | string }, result: T | Refusal): T | { error: string } => {
    if (!('error' in result)) return result
    set.status = result.status
    return { error: result.error }
  }

  return new Elysia()
    .use(settingsScope)
    .onBeforeHandle(gate)
    .get('/api/looks', async ({ request, set }) => {
      const refused = await personOnly(request)
      return refused === null ? { looks: await looks().list(recentsKeyOf(request)) } : answer(set, refused)
    })
    .post('/api/looks/make', async ({ request, body, set }) => answer(set, await personOnly(request) ?? await make(request, body)))
    .post('/api/looks', async ({ request, body, set }) => answer(set, await personOnly(request) ?? await withSettingsLock(() => keep(request, body))))
    .delete('/api/looks/:kind', async ({ request, params, set }) => {
      const refused = await personOnly(request)
      if (refused !== null) return answer(set, refused)
      return await looks().remove(recentsKeyOf(request), params.kind) ? { ok: true } : answer(set, { status: 404, error: NOT_IN_LIST })
    })
}
