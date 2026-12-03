import { segment } from '../client'
import { arg, emit, flag, records, stringOpt, textArg, UsageError, type Command, type Context, type OptionSpec } from '../command'
import { cell, keyValue, table } from '../format'

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const groupPath = (id: string): string => `/api/groups/${segment(id)}`
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])
const commaList = (value: string): string[] => value.split(',').map(entry => entry.trim()).filter(entry => entry !== '')
const firstName = (name: string): string => name.split(' ')[0] ?? name

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

const botNames = (group: Json): string[] => records(group, 'botViews').map(bot => String(bot.name))
const personName = (group: Json, id: string): string => String((isRecord(group.peopleNames) ? group.peopleNames[id] : undefined) ?? id)
const botName = (group: Json, id: unknown): string => String(records(group, 'botViews').find(bot => bot.id === id)?.name ?? id)

function peopleCell(group: Json, me: string | null): string {
  const names = strings(group.people).map(id => id === me ? 'you' : firstName(personName(group, id)))
  return names.length === 0 ? 'you' : joinNames(names.includes('you') ? ['you', ...names.filter(name => name !== 'you')] : names)
}

const chatsCell = (count: unknown): string => `${Number(count ?? 0)} chat${Number(count ?? 0) === 1 ? '' : 's'}`

async function viewer(ctx: Context): Promise<string | null> {
  const me = await ctx.client.get('/api/auth/me').catch(() => null)
  return isRecord(me) && typeof me.userId === 'string' ? me.userId : null
}

async function listGroups(ctx: Context): Promise<void> {
  const listed = await ctx.client.get(flag(ctx, 'deleted') ? '/api/groups?deleted=1' : '/api/groups')
  const me = ctx.json ? null : await viewer(ctx)
  emit(ctx, listed, value => table(records(value, 'groups'), [
    { header: 'ID', value: group => cell(group.id) },
    { header: 'NAME', value: group => cell(group.name) },
    { header: 'BOTS', value: group => botNames(group).join(', ') },
    { header: 'PEOPLE', value: group => peopleCell(group, me) },
    { header: 'CHATS', value: group => chatsCell(group.chats) },
  ]))
}

function readable(group: Json): Json {
  return {
    name: group.name,
    id: group.id,
    role: group.role,
    lead: botName(group, group.lead),
    bots: botNames(group).join(', '),
    people: strings(group.people).map(id => personName(group, id)).join(', ') || '(none)',
    chats: Number(group.chats ?? 0),
  }
}

function fields(ctx: Context): Json {
  const name = stringOpt(ctx, 'name')
  const bots = stringOpt(ctx, 'bots')
  const lead = stringOpt(ctx, 'lead')
  const people = stringOpt(ctx, 'people')
  return {
    ...(name === undefined ? {} : { name }),
    ...(bots === undefined ? {} : { bots: commaList(bots) }),
    ...(lead === undefined ? {} : { lead }),
    ...(people === undefined ? {} : { people: commaList(people) }),
  }
}

async function addGroup(ctx: Context): Promise<void> {
  if (stringOpt(ctx, 'bots') === undefined) throw new UsageError('give --bots with two or more bot ids')
  const group = await ctx.client.post('/api/groups', fields(ctx))
  emit(ctx, group, value => `Added ${cell(isRecord(value) ? value.name : '')} (${cell(isRecord(value) ? value.id : '')}).\n`)
}

async function editGroup(ctx: Context): Promise<void> {
  const body = fields(ctx)
  if (Object.keys(body).length === 0) throw new UsageError('give --name, --bots, --lead or --people')
  const group = await ctx.client.put(groupPath(arg(ctx, 'id')), body)
  emit(ctx, group, value => `Changed ${cell(isRecord(value) ? value.name : '')} (${cell(isRecord(value) ? value.id : '')}).\n`)
}

async function removeGroup(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const group = await ctx.client.get(groupPath(id))
  const name = cell(isRecord(group) ? group.name : id)
  if (!flag(ctx, 'yes')) throw new Error(`Add --yes to remove ${name}.`)
  emit(ctx, await ctx.client.del(groupPath(id)), () => `Removed ${name}.\n`)
}

async function startChat(ctx: Context): Promise<void> {
  const started = await ctx.client.post(`${groupPath(arg(ctx, 'id'))}/chats`, { message: await textArg(ctx, 'message') })
  emit(ctx, started, value => `Started chat ${cell(isRecord(value) ? value.chat : '')}.\n`)
}

async function say(ctx: Context): Promise<void> {
  const queued = await ctx.client.post(`/api/jobs/${segment(arg(ctx, 'chat'))}/reply`, { message: await textArg(ctx, 'message') })
  emit(ctx, queued, () => 'Queued.\n')
}

const GROUP_OPTIONS: Record<string, OptionSpec> = {
  name: { type: 'string', description: 'group name, 1 to 80 characters (default: the bot names)', placeholder: 'TEXT' },
  bots: { type: 'string', description: 'bot ids, 2 to 8, comma separated; the first is the lead', placeholder: 'IDS' },
  people: { type: 'string', description: "people's emails or ids, comma separated (team mode); you are always in", placeholder: 'EMAILS' },
}

const LIST_OPTIONS: Record<string, OptionSpec> = { deleted: { type: 'boolean', description: 'list deleted groups instead; in team mode nobody can open their chats' } }

export const groupCommands: Command[] = [
  { path: ['groups'], summary: 'List the group chats you are in (admins see every group, but only the chats of groups they are in)', options: LIST_OPTIONS, run: listGroups },
  { path: ['groups', 'list'], summary: 'List the group chats you are in (admins see every group, but only the chats of groups they are in)', options: LIST_OPTIONS, run: listGroups },
  { path: ['groups', 'show'], args: ['id'], summary: 'Show one group', run: async ctx => emit(ctx, await ctx.client.get(groupPath(arg(ctx, 'id'))), value => keyValue(readable(isRecord(value) ? value : {}))) },
  { path: ['groups', 'add'], summary: 'Make a group of bots for your role', options: GROUP_OPTIONS, run: addGroup },
  {
    path: ['groups', 'edit'], args: ['id'], summary: 'Change a group; only the options you give change (its owner or an admin)',
    options: { ...GROUP_OPTIONS, lead: { type: 'string', description: 'bot that answers a message with no @mention', placeholder: 'ID' } },
    run: editGroup,
  },
  { path: ['groups', 'remove'], args: ['id'], summary: 'Remove a group; its chats stay on disk, but in team mode nobody can open them (needs --yes)', options: { yes: { type: 'boolean', description: 'confirm' } }, run: removeGroup },
  { path: ['groups', 'chat'], args: ['id', 'message'], summary: 'Start a chat in a group; @name picks who answers (- reads stdin)', run: startChat },
  { path: ['groups', 'say'], args: ['chat', 'message'], summary: 'Queue a message in a group chat (- reads stdin)', run: say },
]
