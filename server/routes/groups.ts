import { Elysia } from 'elysia'

import type { PublicUser } from '../auth-plugin'
import { promptingMode } from '../chat-bridge-core'
import { botUsableBy, readRemovedBots, resolveBot, type createBotStore } from '../bots'
import { gate, openNow, principalOf, staleOpen, type Principal } from '../gate'
import { endAskedBy, endGroupChats, groupCast, groupRootsOf, startGroupChat, type GroupFlushDeps } from '../group-flush'
import { GROUP_MESSAGE_TOO_LONG, ITEM_MAX } from '../group-route'
import { groupBotViews, groupChatCount, type BotView } from '../group-view'
import { checkGroup, editCheckInput, GroupError, newGroupRecord, nextInCast, type Group, type GroupCheck, type GroupPatch, type GroupStore } from '../groups'
import { canEditGroup, canSeeGroup, canUseGroup, GROUP_PEOPLE_ONLY, groupPeople, isMember, onlyOwnerChangesGroup, seesGroupChats, terminalsOfGroup } from '../ownership'
import { closeGroup, closeGroupPerson, revokeTerminal } from '../live-connections'
import type { Team } from '../team'
import { askCard, settingsCaller, type SettingsCaller } from '../settings-cards'
import type { SettingsApprovals } from '../settings-approvals'
import { settingsScope, withSettingsLock } from '../settings-lock'
import { UPDATING, updateHeld } from '../self-update'

export const GROUPS_PEOPLE_ONLY = 'Only a person can use group chats.'
const NOT_FOUND = 'group not found'
const UNKNOWN_PERSON = 'That person isn’t on this Shikidan.'

export type GroupsDeps = { groups: GroupStore; bots: ReturnType<typeof createBotStore>; flush: GroupFlushDeps; team: () => Team | null; approvals?: SettingsApprovals }
export type GroupView = Group & { botViews: BotView[]; peopleNames: Record<string, string>; chats: number; canEdit: boolean; addable: string[] }

type Set = { status?: number | string }
type Fields = { name?: string; bots?: string[]; lead?: string; people?: string[] }
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string')

function fieldsOf(body: unknown): Fields | string {
  const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  if (payload.name !== undefined && typeof payload.name !== 'string') return 'Name the group with text.'
  if (payload.bots !== undefined && !isTextList(payload.bots)) return 'Pick two or more bots.'
  if (payload.lead !== undefined && typeof payload.lead !== 'string') return 'The lead must be one of the group’s bots.'
  if (payload.people !== undefined && !isTextList(payload.people)) return UNKNOWN_PERSON
  return payload as Fields
}

const BOT_READS = new Set(['GET /api/groups', 'GET /api/groups/:id'])
const BOT_CARDS = new Set(['POST /api/groups', 'PUT /api/groups/:id', 'DELETE /api/groups/:id'])

export async function closeLeavers(before: Group, after: Group, flush: GroupFlushDeps): Promise<void> {
  for (const person of groupPeople(before).filter(id => !groupPeople(after).includes(id))) await endGroupPerson(before.id, person, flush)
}

export async function endGroupPerson(groupId: string, person: string, flush: GroupFlushDeps): Promise<void> {
  closeGroupPerson(groupId, person)
  for (const terminal of terminalsOfGroup(groupId)) revokeTerminal(terminal)
  await endAskedBy(person, groupRootsOf(flush.manager.listJobs(), groupId), flush)
}

export async function endGroup(groupId: string, flush: GroupFlushDeps): Promise<void> {
  closeGroup(groupId)
  for (const terminal of terminalsOfGroup(groupId)) revokeTerminal(terminal)
  await endGroupChats(groupId, flush)
}

type Eligible = Extract<SettingsCaller, { eligible: true }>

export function groupChecker(bots: ReturnType<typeof createBotStore>, team: () => Team | null): GroupCheck {
  return async (group, kept = []) => {
    const removed = await readRemovedBots(bots.base)
    const teamOn = team()?.mode().on === true
    return checkGroup(group, {
      bot: async id => { const bot = await resolveBot(bots, id); return 'unavailable' in bot ? { ...bot, ...(removed[id] ? { name: removed[id].name } : {}) } : bot },
      person: async id => { const user = teamOn ? await team()!.users.get(id).catch(() => null) : null; return user === null ? null : { name: user.name, role: user.role } },
      team: teamOn,
    }, kept)
  }
}

export function groupsRoutes(deps: GroupsDeps) {
  const cardCaller = async (request: Request): Promise<Eligible | null> => {
    const caller = await settingsCaller(request, deps.flush.manager.getJob)
    return caller.kind === 'bot' && caller.eligible && deps.approvals !== undefined ? caller : null
  }
  const teamOn = () => deps.team()?.mode().on === true
  const users = async (): Promise<PublicUser[]> => teamOn() ? await deps.team()!.plugin().list().catch(() => []) : []

  async function personIds(entries: string[] | undefined): Promise<string[] | null> {
    if (entries === undefined) return []
    if (!entries.some(entry => entry.includes('@'))) return entries
    const known = await users()
    const ids = entries.map(entry => entry.includes('@') ? known.find(user => user.email === entry.trim().toLowerCase())?.id : entry)
    return ids.every((id): id is string => id !== undefined) ? ids : null
  }

  const check = groupChecker(deps.bots, deps.team)

  async function awakeLeadAfter(group: Group, kept: readonly string[]): Promise<string | undefined> {
    const awake = new Set((await groupCast({ ...group, bots: [...kept] }, deps.bots)).filter(bot => bot.awake).map(bot => bot.id))
    return nextInCast(group.bots, group.lead, id => awake.has(id)) ?? kept.find(id => awake.has(id))
  }

  async function addable(group: Group): Promise<string[]> {
    const ids = (await deps.bots.list()).filter(bot => !group.bots.includes(bot.id) && bot.kind !== 'personal').map(bot => bot.id)
    const usable = await Promise.all(ids.map(async id => { const bot = await resolveBot(deps.bots, id); return !('unavailable' in bot) && botUsableBy(bot, group.role) }))
    return ids.filter((_, index) => usable[index])
  }

  async function view(principal: Principal, group: Group): Promise<GroupView> {
    const team = deps.team()
    const peopleNames = Object.fromEntries(await Promise.all(groupPeople(group).map(async id => [id, await team?.userName(id) ?? id] as const)))
    const canEdit = group.deletedAt === undefined && canEditGroup(principal, group)
    const botViews = await groupBotViews(group, deps.bots)
    const addableBots = canEdit ? await addable(group) : []
    return {
      ...group,
      botViews,
      peopleNames,
      chats: (principal.via === 'open' ? openNow(principal) : seesGroupChats(principal, group)) ? groupChatCount(deps.flush.manager.listJobs(), group.id) : 0,
      canEdit,
      addable: addableBots,
    }
  }

  async function editable(id: string, principal: Principal, set: Set): Promise<Group | { error: string }> {
    const group = await deps.groups.get(id)
    if (group === null || !canSeeGroup(principal, group)) { set.status = 404; return { error: NOT_FOUND } }
    if (!canEditGroup(principal, group)) { set.status = 403; return { error: await onlyOwnerChangesGroup(group) } }
    return group
  }

  const refused = (set: Set, status: number, error: string) => { set.status = status; return { error } }
  const failure = (set: Set, error: unknown) => {
    if (error instanceof GroupError) return refused(set, 400, error.message)
    throw error
  }

  return new Elysia()
    .use(settingsScope)
    .onBeforeHandle(gate)
    .onBeforeHandle(async ({ request, set, route }) => {
      const caller = await settingsCaller(request, deps.flush.manager.getJob)
      if (caller.kind === 'person') return
      const key = `${request.method} ${route}`
      const allowed = caller.eligible && deps.approvals !== undefined && (BOT_READS.has(key) || BOT_CARDS.has(key))
      if (!allowed) return refused(set, 403, GROUPS_PEOPLE_ONLY)
    })
    .get('/api/groups', async ({ query, request }) => {
      const principal = principalOf(request)
      const deleted = query.deleted === '1' || query.deleted === 'true'
      const listed = deleted ? (await deps.groups.listAny()).filter(group => group.deletedAt !== undefined) : await deps.groups.list()
      const visible = listed.filter(group => canSeeGroup(principal, group)).sort((left, right) => left.createdAt - right.createdAt)
      const choices = (await users()).filter(user => user.id !== principal.userId && (user.role === principal.role || user.role === 'admin'))
      const views = await Promise.all(visible.map(group => view(principal, group)))
      return { groups: staleOpen(request) ? views.map(shown => ({ ...shown, chats: 0 })) : views, peopleChoices: choices.map(user => ({ id: user.id, name: user.name })) }
    })
    .get('/api/groups/:id', async ({ params, request, set }) => {
      const group = await deps.groups.get(params.id)
      if (group === null || !canSeeGroup(principalOf(request), group)) return refused(set, 404, NOT_FOUND)
      return view(principalOf(request), group)
    })
    .post('/api/groups', ({ body, request, set }) => withSettingsLock(async () => {
      const fields = fieldsOf(body)
      if (typeof fields === 'string') return refused(set, 400, fields)
      const principal = principalOf(request)
      const people = await personIds(fields.people)
      if (people === null) return refused(set, 400, UNKNOWN_PERSON)
      const by = principal.via === 'open' ? { userId: null, role: 'admin' as const } : { userId: principal.userId, role: principal.role }
      const bots = [...new Set(fields.bots ?? [])]
      const error = await check({ bots, lead: bots[0] ?? '', people: by.userId === null ? people : [...new Set([by.userId, ...people])], role: by.role })
      if (error !== null) return refused(set, 400, error)
      try {
        const names = await Promise.all(bots.map(async id => (await deps.bots.get(id))?.name ?? id))
        const input = { ...(fields.name === undefined ? {} : { name: fields.name }), bots, people }
        const card = await cardCaller(request)
        if (card !== null) return askCard(set, deps.approvals!, card, { action: 'group-create', group: newGroupRecord(input, by, names) })
        const group = await deps.groups.create(input, by, names)
        set.status = 201
        return view(principal, group)
      } catch (caught) {
        return failure(set, caught)
      }
    }))
    .put('/api/groups/:id', ({ params, body, request, set }) => withSettingsLock(async () => {
      const principal = principalOf(request)
      const group = await editable(params.id, principal, set)
      if ('error' in group) return group
      const fields = fieldsOf(body)
      if (typeof fields === 'string') return refused(set, 400, fields)
      const people = fields.people === undefined ? undefined : await personIds(fields.people)
      if (people === null) return refused(set, 400, UNKNOWN_PERSON)
      const lead = fields.lead ?? (fields.bots !== undefined && !fields.bots.includes(group.lead) ? await awakeLeadAfter(group, fields.bots) : undefined)
      const patch: GroupPatch = { ...(fields.name === undefined ? {} : { name: fields.name }), ...(fields.bots === undefined ? {} : { bots: fields.bots }), ...(lead === undefined ? {} : { lead }), ...(people === undefined ? {} : { people }) }
      try {
        const edit = editCheckInput(group, patch)
        const error = await check(edit.group, edit.kept)
        if (error !== null) return refused(set, 400, error)
        const card = await cardCaller(request)
        if (card !== null) return askCard(set, deps.approvals!, card, { action: 'group-edit', id: group.id, patch, before: group })
        const updated = await deps.groups.update(group.id, patch)
        await closeLeavers(group, updated, deps.flush)
        return view(principal, updated)
      } catch (caught) {
        return failure(set, caught)
      }
    }))
    .delete('/api/groups/:id', ({ params, request, set }) => withSettingsLock(async () => {
      const group = await editable(params.id, principalOf(request), set)
      if ('error' in group) return group
      const card = await cardCaller(request)
      if (card !== null) return askCard(set, deps.approvals!, card, { action: 'group-remove', id: group.id })
      await deps.groups.remove(group.id)
      await endGroup(group.id, deps.flush)
      return { ok: true }
    }))
    .post('/api/groups/:id/chats', async ({ params, body, request, set }) => {
      const message = typeof (body as { message?: unknown } | null)?.message === 'string' ? (body as { message: string }).message.trim() : ''
      if (message === '') return refused(set, 400, 'message is required')
      if (message.length > ITEM_MAX) return refused(set, 400, GROUP_MESSAGE_TOO_LONG)
      const principal = principalOf(request)
      const group = await deps.groups.get(params.id)
      if (group === null || staleOpen(request) || !seesGroupChats(principal, group)) return refused(set, 404, NOT_FOUND)
      if (!canUseGroup(principal, group)) return refused(set, 403, GROUP_PEOPLE_ONLY)
      if (updateHeld()) return refused(set, 503, UPDATING)
      const mode = isMember(principal) ? undefined : promptingMode((body as { permissionMode?: unknown } | null)?.permissionMode)
      const started = await startGroupChat(group, { text: message, by: principal.via === 'open' ? null : principal.userId, ...(mode === undefined ? {} : { mode }) }, deps.flush)
      if (!started.ok) return refused(set, started.status, started.error)
      if (staleOpen(request)) return refused(set, 404, NOT_FOUND)
      set.status = 201
      return { chat: started.chat }
    })
}
