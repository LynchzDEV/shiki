import { Elysia } from 'elysia'

import { auditAuth, type AuthEvent } from '../audit-log'
import { ChangeUnconfirmed, ENTER_A_NAME, Refused, fitsOnOneLine, type PublicUser } from '../auth-plugin'
import type { BotAsks } from '../bot-asks'
import { ROLES, botUsableBy, createBotStore, type Bot, type Role } from '../bots'
import { gate, principalOf } from '../gate'
import { hiddenThread, type JobManager } from '../jobs'
import { closeUser, revokeTerminal } from '../live-connections'
import { botOwnerOf, jobOwnership, ownerOf } from '../ownership'
import type { Team } from '../team'
import type { TerminalRegistry } from '../terminals'
import { threadRootOf } from '../threads'
import { mayOpenTerminal, readPolicy } from '../tool-policy'
import { forgetRemovedUser, readRemovedUsers, recordRemovedUser } from '../removed-users'
import { PEOPLE_LOCKED, turnPrincipal } from '../turn-tokens'
import { PLUGIN_FIRST, actorOf, writeFailure } from './auth'

export const OWNER_STAYS = 'The owner stays admin.'
export const NOT_YOURSELF = 'You can’t remove yourself.'
export const NO_PLUGIN_CALLS = 'Manage people with shiki users.'
export { readRemovedUsers, recordRemovedUser, USERS_REMOVED_FILE, type RemovedUser } from '../removed-users'

export type UsersDeps = {
  manager: Pick<JobManager, 'listJobs' | 'getJob' | 'killJob'>
  registry: Pick<TerminalRegistry, 'list' | 'remove'>
  asks?: Pick<BotAsks, 'endAsksTo'>
}

type Set = { status?: number | string }
const isRole = (value: unknown): value is Role => typeof value === 'string' && (ROLES as readonly string[]).includes(value)
const audit = (event: AuthEvent) => auditAuth(event).catch(error => console.error('Auth audit failed', error))

export function usersRoutes(team: Team, deps: UsersDeps) {
  const firstAdmin = () => team.mode().firstAdmin
  const store = () => createBotStore()

  const chatRootsOf = (userId: string) => deps.manager.listJobs().filter(job =>
    job.purpose === 'chat' && threadRootOf(job) === job.id && !hiddenThread(job) && job.deletedAt === undefined && ownerOf(job, firstAdmin()) === userId)

  const personalBotsOf = async (userId: string): Promise<Bot[]> =>
    (await store().list()).filter(bot => bot.kind === 'personal' && botOwnerOf(bot, firstAdmin()) === userId)

  function endTerminalsOf(userId: string): void {
    for (const terminal of deps.registry.list()) {
      if (ownerOf(terminal, firstAdmin()) !== userId) continue
      revokeTerminal(terminal.id)
      deps.registry.remove(terminal.id)
    }
  }

  async function signOutEverywhere(userId: string, why: string, actor: string): Promise<void> {
    team.users.drop(userId)
    closeUser(userId)
    const count = await team.sessions.revokeUser(userId)
    await audit({ actor, action: 'sessions.revoked', target: userId, result: 'ok', detail: { count, why } })
  }

  async function afterRoleChange(userId: string, role: Role): Promise<void> {
    team.users.drop(userId)
    closeUser(userId)
    if (!mayOpenTerminal(role, await readPolicy())) endTerminalsOf(userId)
  }

  async function endEverythingOf(userId: string, actor: string): Promise<string[]> {
    const steps = [
      () => signOutEverywhere(userId, 'removed', actor),
      async () => endTerminalsOf(userId),
      () => Promise.all(deps.manager.listJobs()
        .filter(job => job.status === 'running' && jobOwnership(deps.manager.getJob, job, firstAdmin()).owner === userId)
        .map(job => deps.manager.killJob(job.id))),
    ]
    for (const step of steps) await step().catch((error: unknown) => console.error(`Ending ${userId}'s access failed`, error))
    const removedBots: string[] = []
    for (const bot of await personalBotsOf(userId).catch(() => [])) {
      try {
        await store().remove(bot.id)
        removedBots.push(bot.id)
      } catch (error) {
        console.error(`Removing ${bot.id} failed`, error)
        continue
      }
      await deps.asks?.endAsksTo(bot.id).catch((error: unknown) => console.error(`ending asks to ${bot.id} failed: ${error instanceof Error ? error.message : String(error)}`))
    }
    return removedBots
  }

  async function confirmed<T>(write: () => Promise<T>, applied: () => Promise<T | null>, recheck: (error: unknown) => boolean = error => error instanceof ChangeUnconfirmed): Promise<T> {
    try {
      return await write()
    } catch (error) {
      if (!recheck(error)) throw error
      const after = await applied().catch(() => null)
      if (after === null) throw error
      return after
    }
  }

  type Change = { request: Request; action: string; target: string }
  const auditRefused = (change: Change, error: unknown) =>
    audit({ actor: actorOf(principalOf(change.request)), action: change.action, target: change.target, result: 'refused', error: String(error) })

  async function guarded<T>(set: Set, work: () => Promise<T>, change?: Change): Promise<T | { error: string; field?: string }> {
    try {
      const result = await work()
      if (change !== undefined && Number(set.status ?? 200) >= 400) await auditRefused(change, (result as { error?: unknown }).error)
      return result
    } catch (error) {
      const refused = writeFailure(set as Parameters<typeof writeFailure>[0], error)
      if (change !== undefined) await auditRefused(change, refused.error)
      return refused
    }
  }

  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(async ({ request, route, set }) => {
      if (request.method === 'GET' && route !== '/api/users/password') return
      if (await turnPrincipal(request, deps.manager.getJob) === null) return
      set.status = 403
      return { error: PEOPLE_LOCKED }
    })
    .onBeforeHandle(async ({ set }) => {
      if (await team.installState() === 'ok') return
      set.status = 409
      return { error: PLUGIN_FIRST }
    })
    .get('/api/users', ({ set }) => guarded(set, async () => {
      const [users, removed] = await Promise.all([team.plugin().list(), readRemovedUsers(team.dir)])
      const active = team.sessions.lastActive()
      return {
        users: users.map(user => ({ ...user, chats: chatRootsOf(user.id).length, lastActive: active[user.id] ?? null })),
        removed: Object.entries(removed).filter(([id]) => !users.some(user => user.id === id)).map(([id, entry]) => ({ id, ...entry })),
      }
    }))
    .get('/api/users/password', ({ set }) => guarded(set, async () => ({ password: await team.plugin().generatePassword() })))
    .post('/api/users', ({ body, set, request }) => guarded(set, async () => {
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      const fields = { name: String(payload.name ?? ''), email: String(payload.email ?? ''), role: payload.role as Role, password: String(payload.password ?? '') }
      if (!fitsOnOneLine(fields.name)) { set.status = 400; return { error: ENTER_A_NAME, field: 'name' } }
      const user = await team.plugin().add(fields)
      await audit({ actor: actorOf(principalOf(request)), action: 'user.add', target: user.email, result: 'ok', detail: { role: user.role } })
      return { user }
    }, { request, action: 'user.add', target: String((body as Record<string, unknown> | null)?.email ?? '') }))
    .get('/api/users/:id/impact', async ({ params, query, set }) => {
      if (!isRole(query.role)) { set.status = 400; return { error: 'Pick a role.' } }
      const role = query.role
      const bots = await store().list()
      const presets = new Map(bots.map(bot => [bot.id, bot]))
      const stops = (await personalBotsOf(params.id)).flatMap(bot => {
        const preset = presets.get(bot.presetId ?? '') ?? null
        return preset !== null && botUsableBy({ ...preset, preset: null, projectDetails: [] }, role) ? [] : [{ id: bot.id, name: bot.name, preset: preset?.name ?? null }]
      })
      return { stops, chats: chatRootsOf(params.id).length }
    })
    .put('/api/users/:id/role', ({ params, body, set, request }) => guarded(set, async () => {
      const role = (typeof body === 'object' && body !== null ? (body as Record<string, unknown>).role : undefined) as Role
      if (params.id === firstAdmin() && role !== 'admin') { set.status = 409; return { error: OWNER_STAYS } }
      const before = await team.plugin().get(params.id)
      const user = await confirmed(() => team.plugin().setRole(params.id, role), async () => {
        const after = await team.plugin().get(params.id)
        return after !== null && after.role === role && before?.role !== role ? after : null
      })
      await afterRoleChange(params.id, user.role)
      await audit({ actor: actorOf(principalOf(request)), action: 'user.role', target: user.email, result: 'ok', detail: { from: before?.role ?? null, to: user.role } })
      return { user }
    }, { request, action: 'user.role', target: params.id }))
    .post('/api/users/:id/reset', ({ params, body, set, request }) => guarded(set, async () => {
      const chosen = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).password : undefined
      const password = typeof chosen === 'string' ? chosen : await team.plugin().generatePassword()
      const before = await team.plugin().get(params.id)
      const user = await confirmed(() => team.plugin().reset(params.id, password), async () => {
        const after = await team.plugin().get(params.id)
        return after !== null && before !== null && after.epoch > before.epoch ? after : null
      })
      const actor = actorOf(principalOf(request))
      await signOutEverywhere(params.id, 'reset', actor)
      await audit({ actor, action: 'user.reset', target: user.email, result: 'ok' })
      return typeof chosen === 'string' ? { user } : { user, password }
    }, { request, action: 'user.reset', target: params.id }))
    .delete('/api/users/:id', ({ params, set, request }) => guarded(set, async () => {
      const principal = principalOf(request)
      if (principal.userId === params.id && principal.via === 'session') { set.status = 409; return { error: NOT_YOURSELF } }
      if (params.id === firstAdmin()) { set.status = 409; return { error: OWNER_STAYS } }
      const keepName = (person: PublicUser) => recordRemovedUser(person.id, { name: person.name, email: person.email, role: person.role, removedAt: new Date(team.clock()).toISOString() }, team.dir)
        .catch((error: unknown) => console.error('Keeping a removed name failed', error))
      const before = await team.plugin().get(params.id)
      if (before !== null) await keepName(before)
      const gone = await confirmed<PublicUser | 'gone'>(
        () => team.plugin().remove(params.id),
        async () => (await team.plugin().get(params.id)) === null ? 'gone' : null,
        error => error instanceof ChangeUnconfirmed || (error instanceof Refused && error.code === 'not-found'),
      ).catch(async (error: unknown) => {
        if (before !== null && error instanceof Refused) await forgetRemovedUser(before.id, team.dir).catch(() => {})
        throw error
      })
      const removed = gone === 'gone' ? before : gone
      if (removed !== null && before === null) await keepName(removed)
      const actor = actorOf(principal)
      const removedBots = await endEverythingOf(params.id, actor)
      await audit({ actor, action: 'user.remove', target: removed?.email ?? params.id, result: 'ok', detail: { removedBots } })
      return { ok: true, removedBots }
    }, { request, action: 'user.remove', target: params.id }))
}
