import { segment } from '../client'
import { arg, emit, flag, oneOf, records, stringOpt, UsageError, type Command, type Context, type OptionSpec } from '../command'
import { relativeAge, table } from '../format'
import { findPerson, people } from '../owners'

type Row = Record<string, unknown>

const ROLES = ['admin', 'biz', 'po', 'dev'] as const
const PASSWORD_STDIN: Record<string, OptionSpec> = { 'password-stdin': { type: 'boolean', description: 'read the password from standard input' } }
const YES = (what: string): Record<string, OptionSpec> => ({ yes: { type: 'boolean', description: what } })
const FIRST_ADMIN = 'team mode needs a first admin: shiki auth on --email you@example.com --password-stdin'
const SIGNED_OUT = 'They are signed out everywhere.'

const passwordFromStdin = async (ctx: Context): Promise<string> => (await ctx.stdin()).replace(/\r?\n$/, '')
const record = (value: unknown): Row => (value !== null && typeof value === 'object' ? value as Row : {})
const emailOf = (value: unknown): string => String(record(record(value).user).email)

function statusText(value: unknown): string {
  const status = record(value)
  const admins = typeof status.admins === 'number' ? `, ${status.admins} admin${status.admins === 1 ? '' : 's'}` : ''
  return [
    `Team mode  ${status.on === true ? 'on' : 'off'}`,
    `Plugin     ${String(status.plugin)} (${String(status.pluginState)})`,
    `People     ${typeof status.users === 'number' ? `${status.users}${admins}` : '-'}`,
    `Sessions   ${String(status.sessions)}`,
    `Address    ${typeof status.publicHost === 'string' ? `https://${status.publicHost} (${typeof status.publicGate === 'string' ? status.publicGate : 'Cloudflare Access'})` : '-'}`,
  ].join('\n') + '\n'
}

async function turnOn(ctx: Context): Promise<void> {
  const email = stringOpt(ctx, 'email')
  const owner = stringOpt(ctx, 'owner')
  const name = stringOpt(ctx, 'name')
  const status = record(await ctx.client.get('/api/auth/status'))
  let body: Row
  if (email !== undefined || status.admins === 0) {
    if (email === undefined || !flag(ctx, 'password-stdin')) throw new UsageError(FIRST_ADMIN)
    body = { email, password: await passwordFromStdin(ctx), ...(name === undefined ? {} : { name }) }
  } else {
    body = owner === undefined ? {} : { owner }
  }
  emit(ctx, await ctx.client.post('/api/auth/on', body), () => 'Team mode is on. Everyone signs in from now on.\n')
}

async function turnOff(ctx: Context): Promise<void> {
  if (!flag(ctx, 'yes')) throw new UsageError('turning team mode off signs everyone out and lets anyone who can reach the server in; pass --yes')
  emit(ctx, await ctx.client.post('/api/auth/off'), () => 'Team mode is off. Everyone is signed out.\n')
}

function usersText(value: unknown): string {
  const marks = (row: Row) => [row.tempPassword === true ? ' (temporary password)' : '', row.removalUnconfirmed === true ? ' (removal not confirmed)' : '', row.resetUnconfirmed === true ? ' (reset not confirmed)' : ''].join('')
  const lastActive = (row: Row) => `${typeof row.lastActive === 'number' ? `${relativeAge(row.lastActive)} ago` : 'never'}${marks(row)}`
  return table(records(value, 'users'), [
    { header: 'NAME', value: (row) => String(row.name) },
    { header: 'EMAIL', value: (row) => String(row.email) },
    { header: 'ROLE', value: (row) => String(row.role) },
    { header: 'RUNNING', value: (row) => String(row.running ?? 0) },
    { header: 'LAST ACTIVE', value: lastActive },
  ])
}

const listUsers = async (ctx: Context) => emit(ctx, await ctx.client.get('/api/users'), usersText)

async function personPath(ctx: Context, suffix = ''): Promise<string> {
  const { users } = await people(ctx)
  return `/api/users/${segment(String(findPerson(users, arg(ctx, 'user')).id))}${suffix}`
}

async function addUser(ctx: Context): Promise<void> {
  const name = stringOpt(ctx, 'name')
  if (name === undefined) throw new UsageError('missing --name')
  const role = oneOf(stringOpt(ctx, 'role') ?? '', ROLES, '--role')
  const chosen = flag(ctx, 'password-stdin') ? await passwordFromStdin(ctx) : null
  const password = chosen ?? String(record(await ctx.client.get('/api/users/password')).password)
  const added = await ctx.client.post('/api/users', { name, email: arg(ctx, 'email'), role, password })
  emit(ctx, chosen === null ? { ...record(added), password } : added, () => chosen === null
    ? `Temporary password for ${emailOf(added)}: ${password}\n${inviteLine(added, 'Pass the password on yourself.')}\n`
    : `Added ${emailOf(added)}.${record(added).invite === 'sent' ? ` ${inviteLine(added, '')}` : ''}\n`)
}

function inviteLine(added: unknown, fallback: string): string {
  const result = record(added)
  if (result.invite === 'sent') return 'Emailed them an invite with a link to choose their own password.'
  if (result.invite === 'failed') return `Couldn’t email the invite: ${String(result.inviteError)} ${fallback}`.trimEnd()
  return 'Email isn’t set up; pass it on yourself.'
}

async function setRole(ctx: Context): Promise<void> {
  const role = oneOf(arg(ctx, 'role'), ROLES, 'role')
  const changed = await ctx.client.put(await personPath(ctx, '/role'), { role })
  emit(ctx, changed, () => `${emailOf(changed)} is now ${role}.\n`)
}

function impactText(email: string, role: string, value: unknown): string {
  const impact = record(value)
  const stops = (Array.isArray(impact.stops) ? impact.stops : []).map(stop => {
    const bot = record(stop)
    return typeof bot.preset === 'string' ? `${String(bot.name)} (${bot.preset})` : String(bot.name)
  })
  const stopped = stops.length === 0 ? 'no bots stop working' : `${stops.join(', ')} ${stops.length === 1 ? 'stops' : 'stop'} working`
  return `Moving ${email} to ${role}: ${stopped}.\n`
}

async function roleImpact(ctx: Context): Promise<void> {
  const role = oneOf(arg(ctx, 'role'), ROLES, 'role')
  const { users } = await people(ctx)
  const person = findPerson(users, arg(ctx, 'user'))
  const impact = await ctx.client.get(`/api/users/${segment(String(person.id))}/impact`, { role })
  emit(ctx, impact, () => impactText(String(person.email), role, impact))
}

async function resetPassword(ctx: Context): Promise<void> {
  const path = await personPath(ctx, '/reset')
  const chosen = flag(ctx, 'password-stdin') ? await passwordFromStdin(ctx) : null
  const reset = record(await ctx.client.post(path, chosen === null ? {} : { password: chosen }))
  emit(ctx, reset, () => typeof reset.password === 'string'
    ? `New password for ${emailOf(reset)}: ${reset.password}. ${SIGNED_OUT}\n`
    : `Password set for ${emailOf(reset)}. ${SIGNED_OUT}\n`)
}

async function removeUser(ctx: Context): Promise<void> {
  if (!flag(ctx, 'yes')) throw new UsageError('removing a person removes their own bots; pass --yes')
  const { users } = await people(ctx)
  const person = findPerson(users, arg(ctx, 'user'))
  const removed = record(await ctx.client.del(`/api/users/${segment(String(person.id))}`))
  const bots = Array.isArray(removed.removedBots) ? removed.removedBots.map(String) : []
  emit(ctx, removed, () => `Removed ${String(person.email)}.${bots.length === 0 ? '' : ` Their bots were removed: ${bots.join(', ')}.`} Their chats stay on this computer; nobody can open them in Shikidan.\n`)
}

async function stopWork(ctx: Context): Promise<void> {
  const stopped = record(await ctx.client.post(await personPath(ctx, '/stop-turns'), {}))
  emit(ctx, stopped, () => `Stopped ${Number(stopped.stopped ?? 0)}.\n`)
}

const statusCommand = async (ctx: Context) => emit(ctx, await ctx.client.get('/api/auth/status'), statusText)

export const teamCommands: Command[] = [
  { path: ['auth'], summary: 'Show whether team mode is on and whether the sign-in plugin answers', run: statusCommand },
  { path: ['auth', 'status'], summary: 'Show whether team mode is on and whether the sign-in plugin answers', run: statusCommand },
  {
    path: ['auth', 'on'], summary: 'Turn team mode on',
    options: {
      email: { type: 'string', description: 'first admin email, when there are no admins yet', placeholder: 'EMAIL' },
      name: { type: 'string', description: 'first admin name (default: from the email)', placeholder: 'NAME' },
      owner: { type: 'string', description: 'admin the CLI token acts as, when admins exist and no owner is named yet', placeholder: 'EMAIL' },
      ...PASSWORD_STDIN,
    },
    run: turnOn,
  },
  { path: ['auth', 'off'], summary: 'Turn team mode off; everyone is signed out', options: YES('turn team mode off'), run: turnOff },
  { path: ['users'], summary: 'List people', run: listUsers },
  { path: ['users', 'list'], summary: 'List people: name, email, role, running work and last active', run: listUsers },
  {
    path: ['users', 'add'], args: ['email'], summary: 'Add a person and print their temporary password once',
    options: { name: { type: 'string', description: 'their name', placeholder: 'NAME' }, role: { type: 'string', description: 'admin, biz, po or dev', placeholder: 'ROLE' }, ...PASSWORD_STDIN },
    run: addUser,
  },
  { path: ['users', 'role'], args: ['user', 'role'], summary: "Change a person's role (user: id or email)", run: setRole },
  { path: ['users', 'impact'], args: ['user', 'role'], summary: "Show which of a person's bots stop working if their role changes", run: roleImpact },
  { path: ['users', 'reset'], args: ['user'], summary: 'Give a person a new password and sign them out everywhere', options: PASSWORD_STDIN, run: resetPassword },
  { path: ['users', 'remove'], args: ['user'], summary: 'Remove a person; their own bots go, their chats stay on disk', options: YES('remove the person'), run: removeUser },
  { path: ['users', 'stop'], args: ['user'], summary: "Stop every running chat turn, chat-started agent and flow run of that person and end their open terminals; shows a count, never the chats", run: stopWork },
]
