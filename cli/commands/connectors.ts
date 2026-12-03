import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { showHiddenChars } from '../../server/hidden-chars'
import { segment } from '../client'
import { arg, emit, flag, oneOf, records, stringOpt, textArg, UsageError, type Command, type Context, type OptionSpec } from '../command'
import { cell, table } from '../format'

type Json = Record<string, unknown>

const MEMBER_ROLES = ['biz', 'po', 'dev'] as const
const ROLE_LABEL: Record<string, string> = { biz: 'Biz', po: 'PO', dev: 'Dev' }
const NAMES: Record<string, string> = { slack: 'Slack', drive: 'Google Drive', clickup: 'ClickUp', github: 'GitHub' }
const TOKEN_APPS = ['slack', 'github'] as const
const SIGN_IN_MS = 10 * 60_000

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const nameOf = (id: string): string => NAMES[id] ?? id

function statusText(card: Json): string {
  if (card.status === 'connected') return card.as ? `Connected as ${String(card.as)}` : 'Connected'
  return card.status === 'signed-out' ? 'Needs signing in again' : 'Not connected'
}

function allowedFor(card: Json): string {
  const rows = records(card, 'rows')
  const roles = MEMBER_ROLES.filter((role) => rows.some((row) => isRecord(row.access) && (row.access[role] ?? 'off') !== 'off'))
  return roles.map((role) => ROLE_LABEL[role]).join(', ') || 'none'
}

function usedBy(card: Json): string {
  const count = Array.isArray(card.bots) ? card.bots.length : 0
  return count === 0 ? 'none' : `${count} bot${count === 1 ? '' : 's'}`
}

const cardsText = (value: unknown): string => table(records(value, 'connectors'), [
  { header: 'NAME', value: (card) => cell(card.name) },
  { header: 'STATUS', value: statusText },
  { header: 'WHERE', value: (card) => cell(card.what) },
  { header: 'ALLOWED FOR', value: allowedFor },
])

const SIGN_IN_HERE = 'Sign-in for Slack and Google Drive works only on the computer running Shikidan until an admin sets the Shikidan address.'
const SHARED = 'Shared (server use and team mode off)'

function mineText(value: unknown): string {
  const rows = table(records(value, 'connectors'), [
    { header: 'NAME', value: (card) => cell(card.name) },
    { header: 'STATUS', value: (card) => card.source === 'shared-fallback' ? 'Using the shared login' : statusText(card) },
    { header: 'WHERE', value: (card) => cell(card.what) },
  ])
  const address = isRecord(value) && typeof value.address === 'string' ? '' : `${SIGN_IN_HERE}\n`
  return `Mine\n${rows}${address}`
}

async function list(ctx: Context): Promise<void> {
  const mine = await ctx.client.get('/api/connectors/mine')
  const shared = await ctx.client.get('/api/connectors')
  emit(ctx, { mine, shared }, () => `${mineText(mine)}\n${SHARED}\n${cardsText(shared)}`)
}

const PERSONAL_TOKEN_APPS = ['github', 'clickup'] as const
const PERSONAL_SIGN_IN_APPS = ['slack', 'drive'] as const
const PERSONAL_APPS = [...PERSONAL_TOKEN_APPS, ...PERSONAL_SIGN_IN_APPS] as const

const myCard = async (ctx: Context, id: string): Promise<Json> => records(await ctx.client.get('/api/connectors/mine'), 'connectors').find((entry) => entry.id === id) ?? {}
const connectedAsMine = (card: Json): boolean => card.status === 'connected' && card.source !== 'shared-fallback'
const newlySaved = (card: Json, before: Json): boolean => connectedAsMine(card) && (before.connectedAt === undefined || card.connectedAt !== before.connectedAt)

async function mySignIn(ctx: Context, id: string): Promise<void> {
  const before = await myCard(ctx, id)
  const started = await ctx.client.post(`/api/connectors/mine/${id}/start`, {})
  ctx.out(`Open this in a browser signed in to Shikidan: ${String(isRecord(started) ? started.url : '')}\n`)
  const deadline = Date.now() + SIGN_IN_MS
  while (Date.now() < deadline) {
    await Bun.sleep(ctx.pollMs)
    const card = await myCard(ctx, id)
    if (newlySaved(card, before)) {
      ctx.out(`${nameOf(id)} is connected as ${cell(card.as)}.\n`)
      return
    }
  }
  throw new Error('The sign-in link expired after 10 minutes. Run the command again.')
}

async function myConnect(ctx: Context): Promise<void> {
  const id = oneOf(arg(ctx, 'id'), PERSONAL_APPS, '<id>')
  if (id === 'slack' || id === 'drive') return mySignIn(ctx, id)
  const sent = ctx.args.token
  const token = sent === undefined || sent === '-' ? await secretLine(ctx, `${nameOf(id)} token: `, 'Paste the token on stdin.') : sent
  const saved = await ctx.client.post(`/api/connectors/mine/${id}`, { token })
  emit(ctx, saved, () => `${nameOf(id)} is connected as ${cell(connectorOf(saved).as)}.\n`)
}

async function myDisconnect(ctx: Context): Promise<void> {
  const id = oneOf(arg(ctx, 'id'), PERSONAL_APPS, '<id>')
  if (!flag(ctx, 'yes')) throw new Error(`Add --yes to disconnect your ${nameOf(id)}.`)
  emit(ctx, await ctx.client.del(`/api/connectors/mine/${id}`), () => `Disconnected your ${nameOf(id)}.\n`)
}

async function myClaim(ctx: Context): Promise<void> {
  oneOf(arg(ctx, 'id'), ['clickup'] as const, '<id>')
  const claimed = await ctx.client.post('/api/connectors/mine/clickup/claim')
  emit(ctx, claimed, () => `Your ClickUp now uses the plugin’s token, as ${cell(connectorOf(claimed).as)}.\n`)
}

async function slackApp(ctx: Context): Promise<void> {
  const clientId = arg(ctx, 'client-id')
  const clientSecret = (await textArg(ctx, 'secret')).trim()
  if (clientSecret === '') throw new UsageError('the client secret is empty')
  emit(ctx, await ctx.client.put('/api/connectors/slack/app', { clientId, clientSecret }), () => `Saved the Slack app ${clientId}. People can now connect their own Slack.\n`)
}

async function address(ctx: Context): Promise<void> {
  const sent = arg(ctx, 'url')
  const saved = await ctx.client.put('/api/connectors/address', { address: sent === 'clear' ? null : sent })
  emit(ctx, saved, () => sent === 'clear' ? `Cleared the Shikidan address. ${SIGN_IN_HERE}\n` : `Sign-in pages now return to ${sent}.\n`)
}

function cardText(card: Json): string {
  const problem = typeof card.failure === 'string' ? `Problem: ${card.failure}\n` : ''
  return `${cell(card.name)}\nStatus: ${statusText(card)}\nWhere: ${cell(card.what)}\nAllowed for: ${allowedFor(card)}\nUsed by: ${usedBy(card)}\n${problem}`
}

const driveCard = async (ctx: Context): Promise<Json> => connectorOf(await ctx.client.get('/api/connectors/drive'))

async function cardOf(ctx: Context, id: string): Promise<Json> {
  const card = records(await ctx.client.get('/api/connectors'), 'connectors').find((entry) => entry.id === id)
  if (card === undefined) throw new Error(`There’s no connector called ${id}.`)
  return card
}

function rolesOpt(ctx: Context): string[] {
  const raw = stringOpt(ctx, 'roles') ?? ''
  return raw.split(',').map((role) => role.trim()).filter((role) => role !== '').map((role) => oneOf(role, MEMBER_ROLES, 'a role'))
}

async function secretLine(ctx: Context, prompt: string, missing: string): Promise<string> {
  const line = (await ctx.secretLines([prompt]))[0]?.trim() ?? ''
  if (line === '') throw new Error(missing)
  return line
}

const connectorOf = (value: unknown): Json => (isRecord(value) && isRecord(value.connector) ? value.connector : {})

async function connectWithToken(ctx: Context, id: string): Promise<void> {
  const roles = rolesOpt(ctx)
  const token = await secretLine(ctx, `${nameOf(id)} token: `, 'Paste the token on stdin.')
  const saved = await ctx.client.post(`/api/connectors/${id}`, { token, roles })
  emit(ctx, saved, () => `${nameOf(id)} is connected as ${cell(connectorOf(saved).as)}.\n`)
}

async function connectDrive(ctx: Context): Promise<void> {
  const clientId = stringOpt(ctx, 'client-id')
  if (clientId === undefined) throw new UsageError('connect drive needs --client-id <id>')
  const roles = rolesOpt(ctx)
  const before = await driveCard(ctx)
  if (before.status === 'connected') throw new Error(`Google Drive is already connected as ${cell(before.as)}. Disconnect it first: shiki connectors disconnect drive --yes`)
  const clientSecret = await secretLine(ctx, 'Google client secret: ', 'Paste the client secret on stdin.')
  const started = await ctx.client.post('/api/connectors/drive/start', { clientId, clientSecret, roles })
  ctx.out(`Open this on this computer: ${String(isRecord(started) ? started.url : '')}\n`)
  const deadline = Date.now() + SIGN_IN_MS
  while (Date.now() < deadline) {
    await Bun.sleep(ctx.pollMs)
    const card = await driveCard(ctx)
    if (card.status === 'connected') {
      ctx.out(`Google Drive is connected as ${cell(card.as)}.\n`)
      return
    }
  }
  throw new Error('The sign-in link expired after 10 minutes. Run the command again.')
}

async function connect(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  if (id === 'drive') return connectDrive(ctx)
  if (id === 'clickup') throw new UsageError('ClickUp connects through the clickup-board plugin: set its token in the plugin’s Settings')
  await connectWithToken(ctx, oneOf(id, TOKEN_APPS, '<id>'))
}

async function manifest(ctx: Context): Promise<void> {
  const text = await ctx.client.getText('/api/connectors/slack/manifest')
  ctx.out(text.endsWith('\n') ? text : `${text}\n`)
}

async function drives(ctx: Context): Promise<void> {
  if (ctx.rest.length === 0) throw new UsageError('name at least one shared drive')
  emit(ctx, await ctx.client.put('/api/connectors/drive/drives', { names: ctx.rest }), () => `Drive is limited to ${ctx.rest.join(', ')}.\n`)
}

async function disconnect(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  if (!flag(ctx, 'yes')) throw new Error(`Add --yes to disconnect ${nameOf(id)}.`)
  const result = await ctx.client.del(`/api/connectors/${segment(id)}`)
  emit(ctx, result, () => `Disconnected ${nameOf(id)}.${id === 'github' ? ' Also delete the token on GitHub.' : ''}\n`)
}

const fencedBody = (text: string): string => {
  const lines = text.split('\n')
  const end = lines.indexOf('</external>')
  return lines[0]?.startsWith('<external ') && end > 0 ? lines.slice(1, end).join('\n') : text
}

async function waitingItem(ctx: Context, id: string): Promise<Record<string, unknown>> {
  const item = records(await ctx.client.get('/api/attention'), 'items').find(entry => entry.kind === 'approval' && String(entry.key).endsWith(`:${id}`))
  if (item === undefined) throw new Error(`Nothing is waiting under ${id}.`)
  return item
}

const fieldsOf = (item: Record<string, unknown>): Record<string, string> => isRecord(item.fields) ? Object.fromEntries(Object.entries(item.fields).map(([name, value]) => [name, String(value)])) : {}

function waitingText(item: Record<string, unknown>): string {
  const fields = Object.entries(fieldsOf(item)).map(([name, raw]) => {
    const value = showHiddenChars(raw)
    return value.includes('\n') ? `${name}:\n${value.replace(/^/gm, '  ')}` : `${name}: ${value}`
  })
  return `${showHiddenChars(String(item.title))}\n\n${fields.length === 0 ? showHiddenChars(String(item.detail ?? '')) : fields.join('\n')}\n`
}

async function editedBody(ctx: Context, id: string, field: string | undefined): Promise<Record<string, unknown>> {
  const item = await waitingItem(ctx, id)
  if (field === undefined) return { text: await edited(ctx, String(item.detail ?? '')) }
  const fields = fieldsOf(item)
  if (!Object.hasOwn(fields, field)) throw new Error(`That request has no field ${field}. Its fields: ${Object.keys(fields).join(', ')}.`)
  return { fields: { [field]: await edited(ctx, fields[field]!) } }
}

async function edited(ctx: Context, text: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'shiki-approval-'))
  const file = join(dir, 'approval.txt')
  try {
    await writeFile(file, `${text}\n`)
    const editor = ctx.env.VISUAL ?? ctx.env.EDITOR ?? 'vi'
    const exit = await Bun.spawn(['sh', '-c', `${editor} "$1"`, 'sh', file], { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }).exited
    if (exit !== 0) throw new Error(`The editor exited with ${exit}; nothing was sent.`)
    return (await readFile(file, 'utf8')).replace(/\r?\n$/, '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function answerText(answer: unknown): string {
  const result = isRecord(answer) ? answer : {}
  switch (result.state) {
    case 'posted': return `${fencedBody(String(result.result ?? 'Posted.'))}\n`
    case 'skipped': return 'Not posted.\n'
    case 'test': return 'Test chat: nothing was sent.\n'
    case 'unknown': throw new Error('It may have been posted. Check before posting again.')
    default: throw new Error(`Sending failed: ${String(result.error ?? result.state)}`)
  }
}

async function approve(ctx: Context): Promise<void> {
  const id = arg(ctx, 'id')
  const field = stringOpt(ctx, 'field')
  if (field !== undefined && !flag(ctx, 'edit')) throw new UsageError('--field needs --edit.')
  const edit = flag(ctx, 'edit') ? await editedBody(ctx, id, field) : {}
  const answer = await ctx.client.post(`/api/apps/approvals/${segment(id)}`, { decision: 'post', ...edit })
  emit(ctx, answer, () => answerText(answer))
}

async function show(ctx: Context): Promise<void> {
  const item = await waitingItem(ctx, arg(ctx, 'id'))
  emit(ctx, item, () => waitingText(item))
}

async function skip(ctx: Context): Promise<void> {
  const answer = await ctx.client.post(`/api/apps/approvals/${segment(arg(ctx, 'id'))}`, { decision: 'skip' })
  emit(ctx, answer, () => answerText(answer))
}

const ROLES_OPTION: Record<string, OptionSpec> = { roles: { type: 'string', description: 'roles that get the connector: biz,po,dev (default: none)', placeholder: 'LIST' } }

export const connectorCommands: Command[] = [
  { path: ['connectors'], summary: 'List my connections, then the shared ones with their status, account and roles', run: list },
  { path: ['connectors', 'mine', 'connect'], args: ['id', 'token?'], summary: 'Connect my own github or clickup (token, or - for stdin), or slack or drive (prints a sign-in link)', run: myConnect },
  { path: ['connectors', 'mine', 'disconnect'], args: ['id'], summary: 'Disconnect my own connection (needs --yes)', options: { yes: { type: 'boolean', description: 'confirm' } }, run: myDisconnect },
  { path: ['connectors', 'mine', 'claim'], args: ['id'], summary: 'Owner only: use the ClickUp plugin’s token as my own ClickUp', run: myClaim },
  { path: ['connectors', 'slack-app'], args: ['client-id', 'secret'], summary: 'Save the Slack app people sign in through (secret - reads stdin)', run: slackApp },
  { path: ['connectors', 'address'], args: ['url'], summary: 'Set the https address sign-in pages return to, or clear it', run: address },
  { path: ['connectors', 'show'], args: ['id'], summary: 'Show one connector', run: async (ctx) => { const card = await cardOf(ctx, arg(ctx, 'id')); emit(ctx, card, () => cardText(card)) } },
  {
    path: ['connectors', 'connect'], args: ['id'], summary: 'Connect slack or github (token on stdin), or drive (client secret on stdin, then sign in)',
    options: { ...ROLES_OPTION, 'client-id': { type: 'string', description: 'Google OAuth client ID, for drive', placeholder: 'ID' } },
    run: connect,
  },
  { path: ['connectors', 'slack-manifest'], summary: 'Print the Slack app manifest', run: manifest },
  { path: ['connectors', 'drives'], args: ['name...'], summary: 'Limit Google Drive to these shared drives', run: drives },
  { path: ['connectors', 'disconnect'], args: ['id'], summary: 'Revoke and forget a connector token (needs --yes)', options: { yes: { type: 'boolean', description: 'confirm' } }, run: disconnect },
  { path: ['apps', 'show'], args: ['id'], summary: 'Show every field a waiting connector write will publish', run: show },
  { path: ['apps', 'approve'], args: ['id'], summary: 'Post a connector write that waits for an OK', options: { edit: { type: 'boolean', description: 'edit the text in $EDITOR first' }, field: { type: 'string', description: 'with --edit, the field to edit instead of the main text (e.g. title)', placeholder: 'NAME' } }, run: approve },
  { path: ['apps', 'skip'], args: ['id'], summary: 'Skip a connector write that waits for an OK', run: skip },
]
