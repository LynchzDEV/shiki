import { Elysia } from 'elysia'

import { auditAuth, type AuthEvent } from '../audit-log'
import type { PublicUser } from '../auth-plugin'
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
import { readRemovedUsers, recordRemovedUser } from '../removed-users'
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
    const count = await team.sessions.revokeUser(userId)
    team.users.drop(userId)
    closeUser(userId)
    await audit({ actor, action: 'sessions.revoked', target: userId, result: 'ok', detail: { count, why } })
  }

  async function guarded<T>(set: Set, work: () => Promise<T>): Promise<T | { error: string; field?: string }> {
    try {
      return await work()
    } catch (error) {
      return writeFailure(set as Parameters<typeof writeFailure>[0], error)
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
        removed: Object.entries(removed).map(([id, entry]) => ({ id, ...entry })),
      }
    }))
    .get('/api/users/password', ({ set }) => guarded(set, async () => ({ password: await team.plugin().generatePassword() })))
    .post('/api/users', ({ body, set, request }) => guarded(set, async () => {
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      const fields = { name: String(payload.name ?? ''), email: String(payload.email ?? ''), role: payload.role as Role, password: String(payload.password ?? '') }
      const user = await team.plugin().add(fields)
      await audit({ actor: actorOf(principalOf(request)), action: 'user.add', target: user.email, result: 'ok', detail: { role: user.role } })
      return { user }
    }))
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
      const user = await team.plugin().setRole(params.id, role)
      team.users.drop(params.id)
      closeUser(params.id)
      if (!mayOpenTerminal(user.role, await readPolicy())) endTerminalsOf(params.id)
      await audit({ actor: actorOf(principalOf(request)), action: 'user.role', target: user.email, result: 'ok', detail: { from: before?.role ?? null, to: user.role } })
      return { user }
    }))
    .post('/api/users/:id/reset', ({ params, body, set, request }) => guarded(set, async () => {
      const chosen = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).password : undefined
      const password = typeof chosen === 'string' ? chosen : await team.plugin().generatePassword()
      const user = await team.plugin().reset(params.id, password)
      const actor = actorOf(principalOf(request))
      await signOutEverywhere(params.id, 'reset', actor)
      await audit({ actor, action: 'user.reset', target: user.email, result: 'ok' })
      return typeof chosen === 'string' ? { user } : { user, password }
    }))
    .delete('/api/users/:id', ({ params, set, request }) => guarded(set, async () => {
      const principal = principalOf(request)
      if (principal.userId === params.id && principal.via === 'session') { set.status = 409; return { error: NOT_YOURSELF } }
      if (params.id === firstAdmin()) { set.status = 409; return { error: OWNER_STAYS } }
      const user: PublicUser = await team.plugin().remove(params.id)
      await recordRemovedUser(user.id, { name: user.name, email: user.email, role: user.role, removedAt: new Date(team.clock()).toISOString() }, team.dir)
      const removedBots: string[] = []
      for (const bot of await personalBotsOf(user.id)) {
        await store().remove(bot.id)
        await deps.asks?.endAsksTo(bot.id).catch((error: unknown) => console.error(`ending asks to ${bot.id} failed: ${error instanceof Error ? error.message : String(error)}`))
        removedBots.push(bot.id)
      }
      const actor = actorOf(principal)
      await signOutEverywhere(user.id, 'removed', actor)
      endTerminalsOf(user.id)
      const running = deps.manager.listJobs().filter(job => job.status === 'running' && jobOwnership(deps.manager.getJob, job, firstAdmin()).owner === user.id)
      await Promise.all(running.map(job => deps.manager.killJob(job.id)))
      await audit({ actor, action: 'user.remove', target: user.email, result: 'ok', detail: { removedBots } })
      return { ok: true, removedBots }
    }))
}
