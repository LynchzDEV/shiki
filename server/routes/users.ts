import { Elysia } from 'elysia'
import { removePerson } from '../connectors/people-store'

import { auditAuth, type AuthEvent } from '../audit-log'
import { CHANGE_UNCONFIRMED, ChangeUnconfirmed, ENTER_A_NAME, PluginDown, Refused, isPersonName, type PublicUser } from '../auth-plugin'
import type { BotAsks } from '../bot-asks'
import type { ChatQueue } from '../chat-queue'
import type { GroupStore } from '../groups'
import { ROLE_NAMES, ROLES, botUsableBy, createBotStore, madeFromBlank, type Bot, type Role } from '../bots'
import { gate, principalOf } from '../gate'
import type { JobManager, JobRecord } from '../jobs'
import { appLink, type Mailer } from '../mail'
import type { ResetLinks } from '../reset-links'
import { closeUser, revokeTerminal } from '../live-connections'
import { botOwnerOf, chatOwnersOf, chatTerminals, jobOwnership, jobSource, ownerOf, runSource, type RunLink } from '../ownership'
import type { Team } from '../team'
import type { TerminalRegistry } from '../terminals'
import { groupAsker, groupRootOf } from '../threads'
import { dropQueuedOf, endAskedBy, groupRootsOf } from '../group-flush'
import { mayOpenTerminal, readPolicy } from '../tool-policy'
import { clearResetUnconfirmed, confirmRemovedUser, forgetRemovedUser, markResetUnconfirmed, readRemovedUsers, readUnconfirmedResets, recordRemovedUser } from '../removed-users'
import { PEOPLE_LOCKED, turnPrincipal } from '../turn-tokens'
import { withSettingsLock } from '../settings-lock'
import { PLUGIN_FIRST, actorOf, writeFailure } from './auth'

export const OWNER_STAYS = 'The owner stays admin.'
export const NOT_YOURSELF = 'You can’t remove yourself.'
export const NO_PLUGIN_CALLS = 'Manage people with shiki users.'
const PICK_A_ROLE = 'Pick a role.'
const WEAK_PASSWORD = 'At least 10 characters.'
const MIN_PASSWORD = 10
const MAX_PASSWORD = 200
export { readRemovedUsers, recordRemovedUser, USERS_REMOVED_FILE, type RemovedUser } from '../removed-users'

export type UsersDeps = {
  manager: Pick<JobManager, 'listJobs' | 'getJob' | 'killJob' | 'updateJob'>
  registry: Pick<TerminalRegistry, 'list' | 'remove'>
  asks?: Pick<BotAsks, 'endAsksTo'>
  queue?: Pick<ChatQueue, 'list' | 'remove'>
  groups?: Pick<GroupStore, 'get'>
  mail?: { mailer: Mailer; links: ResetLinks }
  runs?: { matching(match: (run: StoppableRun) => boolean): StoppableRun[]; stop(id: string): Promise<unknown> }
}

type StoppableRun = RunLink & { id: string; status: string }
const STOPPABLE_RUNS = new Set(['running', 'paused', 'awaiting-approval'])


type Invite = { invite: 'sent' | 'off' } | { invite: 'failed'; inviteError: string }

export const inviteMail = (user: Pick<PublicUser, 'name' | 'email' | 'role'>, inviter: string, token: string) => ({
  to: user.email,
  subject: 'You’re invited to Shikidan',
  text: `Hi ${user.name},\n\n${inviter} added you to Shikidan as ${ROLE_NAMES[user.role]}. Choose your password here:\n\n${appLink(`/reset?token=${token}`)}\n\nThe link works once, for 7 days. Then sign in at ${appLink('/')} with ${user.email}.`,
})

type Set = { status?: number | string }
const isRole = (value: unknown): value is Role => typeof value === 'string' && (ROLES as readonly string[]).includes(value)
const audit = (event: AuthEvent) => auditAuth(event).catch(error => console.error('Auth audit failed', error))

export function usersRoutes(team: Team, deps: UsersDeps) {
  const firstAdmin = () => team.mode().firstAdmin
  const store = () => createBotStore()

  const personalBotsOf = async (userId: string): Promise<Bot[]> =>
    (await store().list()).filter(bot => bot.kind === 'personal' && botOwnerOf(bot, firstAdmin()) === userId)

  const terminalsOf = (userId: string) => deps.registry.list().filter(terminal => ownerOf(terminal, firstAdmin()) === userId)

  function endTerminalsOf(userId: string): number {
    const ended = terminalsOf(userId).filter(terminal => {
      revokeTerminal(terminal.id)
      return deps.registry.remove(terminal.id)
    })
    return ended.length
  }

  function answersTo(job: JobRecord, userId: string): boolean {
    const head = groupRootOf(job, deps.manager.getJob)
    if (head !== undefined) return groupAsker(job, head, deps.manager.getJob) === userId
    return chatOwnersOf(jobSource(job, deps.manager.getJob), firstAdmin()).includes(userId)
  }

  function runningWorkOf(userId: string): { jobs: JobRecord[]; runs: StoppableRun[]; terminals: number } {
    const jobs = deps.manager.listJobs().filter(job => job.status === 'running' && answersTo(job, userId))
    const runs = deps.runs?.matching(run => STOPPABLE_RUNS.has(run.status) && chatOwnersOf(runSource(run, deps.manager.getJob), firstAdmin()).includes(userId)) ?? []
    return { jobs, runs, terminals: terminalsOf(userId).length }
  }

  async function endTurnsOf(userId: string): Promise<void> {
    await dropQueuedOf(userId, groupRootsOf(deps.manager.listJobs()), deps)
    await Promise.all(deps.manager.listJobs().filter(job => job.status === 'running' && answersTo(job, userId)).map(job => deps.manager.killJob(job.id)))
  }

  async function dropLostGroupsOf(userId: string, role: Role): Promise<void> {
    if (role === 'admin') return
    const roots = groupRootsOf(deps.manager.listJobs())
    const roles = await Promise.all(roots.map(async root => (await deps.groups?.get(root.group!))?.role))
    await endAskedBy(userId, roots.filter((_, index) => roles[index] !== undefined && roles[index] !== role), deps)
  }

  async function signOutEverywhere(userId: string, why: string, actor: string): Promise<void> {
    team.users.drop(userId)
    closeUser(userId)
    const count = await team.sessions.revokeUser(userId)
    await audit({ actor, action: 'sessions.revoked', target: userId, result: 'ok', detail: { count, why } })
  }

  const stopTurnsOf = (userId: string) => Promise.all(deps.manager.listJobs()
    .filter(job => job.status === 'running' && groupRootOf(job, deps.manager.getJob) === undefined && jobOwnership(deps.manager.getJob, job, null).owner === userId)
    .map(job => deps.manager.killJob(job.id)))

  async function afterRoleChange(userId: string, role: Role): Promise<void> {
    team.users.drop(userId)
    closeUser(userId)
    for (const terminal of chatTerminals()) revokeTerminal(terminal)
    if (!mayOpenTerminal(role, await readPolicy())) endTerminalsOf(userId)
    await stopTurnsOf(userId).catch((error: unknown) => console.error(`Stopping ${userId}'s turns failed`, error))
    await dropLostGroupsOf(userId, role).catch((error: unknown) => console.error(`Ending ${userId}'s lost groups failed`, error))
  }

  async function revokeAccessOf(userId: string, actor: string): Promise<void> {
    const steps = [
      () => signOutEverywhere(userId, 'removed', actor),
      async () => endTerminalsOf(userId),
      () => endTurnsOf(userId),
    ]
    for (const step of steps) await step().catch((error: unknown) => console.error(`Ending ${userId}'s access failed`, error))
  }

  async function endEverythingOf(userId: string, actor: string): Promise<string[]> {
    await revokeAccessOf(userId, actor)
    await clearResetUnconfirmed(userId, team.dir).catch((error: unknown) => console.error('Clearing a reset mark failed', error))
    await removePerson(userId, team.dir).catch((error: unknown) => console.error(`Forgetting ${userId}'s connections failed`, error))
    const removedBots: string[] = []
    for (const bot of await withSettingsLock(() => personalBotsOf(userId)).catch(() => [])) {
      try {
        await withSettingsLock(async () => { if (await store().stored(bot.id)) await store().remove(bot.id) })
        removedBots.push(bot.id)
      } catch (error) {
        console.error(`Removing ${bot.id} failed`, error)
        continue
      }
      await deps.asks?.endAsksTo(bot.id).catch((error: unknown) => console.error(`ending asks to ${bot.id} failed: ${error instanceof Error ? error.message : String(error)}`))
    }
    return removedBots
  }

  async function confirmed<T>(write: () => Promise<T>, applied: () => Promise<T | null>, recheck: (error: unknown) => boolean = error => error instanceof ChangeUnconfirmed): Promise<T | null> {
    try {
      return await write()
    } catch (error) {
      if (!recheck(error)) throw error
      return await applied().catch(() => null)
    }
  }

  const UNSENT = Symbol('unsent')
  const unsent = (error: unknown): typeof UNSENT => {
    if (error instanceof PluginDown) return UNSENT
    throw error
  }

  async function invite(user: PublicUser, inviter: string, actor: string): Promise<Invite> {
    if (deps.mail === undefined || !(await deps.mail.mailer.ready())) return { invite: 'off' }
    try {
      const token = await deps.mail.links.issue(user.id, user.epoch, 'invite')
      await deps.mail.mailer.send(inviteMail(user, inviter, token))
      await audit({ actor, action: 'user.invite', target: user.email, result: 'ok' })
      return { invite: 'sent' }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await audit({ actor, action: 'user.invite', target: user.email, result: 'refused', error: reason })
      return { invite: 'failed', inviteError: reason }
    }
  }

  const storeHasAdmins = async (): Promise<boolean> => (await team.plugin().count().catch(() => ({ admins: 0 }))).admins > 0

  async function confirmIfRemoved(userId: string, actor: string, error: unknown): Promise<never> {
    const entry = error instanceof Refused && error.code === 'not-found' ? (await readRemovedUsers(team.dir))[userId] : undefined
    if (entry?.unconfirmed === true && await storeHasAdmins()) {
      await confirmRemovedUser(userId, team.dir)
      const removedBots = await endEverythingOf(userId, actor)
      await audit({ actor, action: 'user.remove', target: entry.email || userId, result: 'ok', detail: { removedBots } })
    }
    throw error
  }

  const unconfirmed = (set: Set) => {
    set.status = 503
    return { error: CHANGE_UNCONFIRMED }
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
      const [users, removed, resets] = await Promise.all([team.plugin().list(), readRemovedUsers(team.dir), readUnconfirmedResets(team.dir)])
      const active = team.sessions.lastActive()
      const listed = new Set(users.map(user => user.id))
      const row = (user: PublicUser) => ({
        ...user,
        running: (({ jobs, runs, terminals }) => jobs.length + runs.length + terminals)(runningWorkOf(user.id)),
        lastActive: active[user.id] ?? null,
        ...(removed[user.id]?.unconfirmed === true ? { removalUnconfirmed: true } : {}),
        ...(resets.has(user.id) ? { resetUnconfirmed: true } : {}),
      })
      const pending = Object.entries(removed).filter(([id, entry]) => entry.unconfirmed === true && !listed.has(id))
      return {
        users: [
          ...users.map(row),
          ...pending.map(([id, entry]) => row({ id, name: entry.name, email: entry.email, role: entry.role, tempPassword: false, createdAt: entry.removedAt, epoch: 0 })),
        ],
        removed: Object.entries(removed).filter(([id, entry]) => !listed.has(id) && entry.unconfirmed !== true).map(([id, entry]) => ({ id, name: entry.name, email: entry.email, role: entry.role, removedAt: entry.removedAt })),
      }
    }))
    .get('/api/users/password', ({ set }) => guarded(set, async () => ({ password: await team.plugin().generatePassword() })))
    .post('/api/users', ({ body, set, request }) => guarded(set, async () => {
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      const fields = { name: String(payload.name ?? ''), email: String(payload.email ?? ''), role: payload.role as Role, password: String(payload.password ?? '') }
      if (!isPersonName(fields.name)) { set.status = 400; return { error: ENTER_A_NAME, field: 'name' } }
      const user = await team.plugin().add(fields)
      const principal = principalOf(request)
      await audit({ actor: actorOf(principal), action: 'user.add', target: user.email, result: 'ok', detail: { role: user.role } })
      return { user, ...(await invite(user, principal.user?.name ?? 'Your admin', actorOf(principal))) }
    }, { request, action: 'user.add', target: String((body as Record<string, unknown> | null)?.email ?? '') }))
    .get('/api/users/:id/impact', async ({ params, query, set }) => {
      if (!isRole(query.role)) { set.status = 400; return { error: 'Pick a role.' } }
      const role = query.role
      const bots = await store().list()
      const presets = new Map(bots.map(bot => [bot.id, bot]))
      const stops = (await personalBotsOf(params.id)).flatMap(bot => {
        if (madeFromBlank(bot)) return botUsableBy({ ...bot, preset: null, projectDetails: [] }, role) ? [] : [{ id: bot.id, name: bot.name, preset: null }]
        const preset = presets.get(bot.presetId ?? '') ?? null
        return preset !== null && botUsableBy({ ...preset, preset: null, projectDetails: [] }, role) ? [] : [{ id: bot.id, name: bot.name, preset: preset?.name ?? null }]
      })
      return { stops }
    })
    .post('/api/users/:id/stop-turns', async ({ params }) => {
      const { jobs, runs } = runningWorkOf(params.id)
      const terminals = endTerminalsOf(params.id)
      const killed = await Promise.all(jobs.map(job => deps.manager.killJob(job.id).then(result => result.ok, () => false)))
      const stopped = await Promise.all(runs.map(run => deps.runs!.stop(run.id).then(() => true, () => false)))
      return { stopped: killed.filter(Boolean).length + stopped.filter(Boolean).length + terminals }
    })
    .put('/api/users/:id/role', ({ params, body, set, request }) => guarded(set, async () => {
      const role = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).role : undefined
      if (!isRole(role)) { set.status = 400; return { error: PICK_A_ROLE, field: 'role' } }
      if (params.id === firstAdmin()) { set.status = 409; return { error: OWNER_STAYS } }
      const actor = actorOf(principalOf(request))
      const before = await team.plugin().get(params.id)
      if (before?.role === role) return { user: before }
      await afterRoleChange(params.id, role)
      const user = await confirmed(() => team.plugin().setRole(params.id, role), async () => {
        const after = await team.plugin().get(params.id)
        return after !== null && after.role === role && before?.role !== role ? after : null
      }).catch(unsent).catch(error => confirmIfRemoved(params.id, actor, error))
      if (user === null || user === UNSENT) {
        await afterRoleChange(params.id, role)
        return unconfirmed(set)
      }
      await afterRoleChange(params.id, user.role)
      await audit({ actor, action: 'user.role', target: user.email, result: 'ok', detail: { from: before?.role ?? null, to: user.role } })
      return { user }
    }, { request, action: 'user.role', target: params.id }))
    .post('/api/users/:id/reset', ({ params, body, set, request }) => guarded(set, async () => {
      const chosen = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).password : undefined
      if (typeof chosen === 'string' && (chosen.length < MIN_PASSWORD || chosen.length > MAX_PASSWORD)) { set.status = 400; return { error: WEAK_PASSWORD, field: 'password' } }
      const actor = actorOf(principalOf(request))
      await signOutEverywhere(params.id, 'reset', actor)
      const answer = await (async () => {
        const password = typeof chosen === 'string' ? chosen : await team.plugin().generatePassword()
        const before = await team.plugin().get(params.id)
        const user = await confirmed(() => team.plugin().reset(params.id, password), async () => {
          const after = await team.plugin().get(params.id)
          return after !== null && before !== null && after.epoch > before.epoch ? after : null
        })
        return user === null ? null : { user, password }
      })().catch(unsent).catch(error => confirmIfRemoved(params.id, actor, error))
      if (answer !== UNSENT) await signOutEverywhere(params.id, 'reset', actor)
      if (answer === null || answer === UNSENT) {
        await markResetUnconfirmed(params.id, team.dir).catch((error: unknown) => console.error('Marking a reset failed', error))
        return unconfirmed(set)
      }
      const { user, password } = answer
      await clearResetUnconfirmed(params.id, team.dir).catch((error: unknown) => console.error('Clearing a reset mark failed', error))
      if ((await readRemovedUsers(team.dir))[params.id]?.unconfirmed === true) await forgetRemovedUser(params.id, team.dir).catch((error: unknown) => console.error('Clearing a removal mark failed', error))
      await audit({ actor, action: 'user.reset', target: user.email, result: 'ok' })
      return typeof chosen === 'string' ? { user } : { user, password }
    }, { request, action: 'user.reset', target: params.id }))
    .delete('/api/users/:id', ({ params, set, request }) => guarded(set, async () => {
      const principal = principalOf(request)
      if (principal.userId === params.id && principal.via === 'session') { set.status = 409; return { error: NOT_YOURSELF } }
      if (params.id === firstAdmin()) { set.status = 409; return { error: OWNER_STAYS } }
      const keepName = (person: Pick<PublicUser, 'id' | 'name' | 'email' | 'role'>, pending: boolean) => recordRemovedUser(person.id, { name: person.name, email: person.email, role: person.role, removedAt: new Date(team.clock()).toISOString(), ...(pending ? { unconfirmed: true as const } : {}) }, team.dir)
        .catch((error: unknown) => console.error('Keeping a removed name failed', error))
      const actor = actorOf(principal)
      const earlier = (await readRemovedUsers(team.dir))[params.id]
      const known = team.users.peek(params.id)
      await revokeAccessOf(params.id, actor)
      const before = await team.plugin().get(params.id).catch(unsent)
      if (before === UNSENT) {
        if (earlier === undefined) await keepName(known ?? { id: params.id, name: params.id, email: '', role: 'biz' }, true)
        return unconfirmed(set)
      }
      if (before !== null) await keepName(before, true)
      const gone = await confirmed<PublicUser | 'gone'>(
        () => team.plugin().remove(params.id),
        async () => (await team.plugin().get(params.id)) === null && await storeHasAdmins() ? 'gone' : null,
        error => error instanceof ChangeUnconfirmed || (error instanceof Refused && error.code === 'not-found'),
      ).catch(async (error: unknown) => {
        if (error instanceof PluginDown) return null
        if (before !== null && error instanceof Refused) await forgetRemovedUser(before.id, team.dir).catch(() => {})
        throw error
      })
      if (gone === null) {
        await revokeAccessOf(params.id, actor)
        return unconfirmed(set)
      }
      const removed = gone === 'gone' ? before : gone
      if (removed !== null) await keepName(removed, false)
      else await confirmRemovedUser(params.id, team.dir).catch((error: unknown) => console.error('Confirming a removed name failed', error))
      const removedBots = await endEverythingOf(params.id, actor)
      await audit({ actor, action: 'user.remove', target: removed?.email ?? params.id, result: 'ok', detail: { removedBots } })
      return { ok: true, removedBots }
    }, { request, action: 'user.remove', target: params.id }))
}
