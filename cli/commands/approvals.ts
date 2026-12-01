import { segment } from '../client'
import { arg, emit, records, type Command, type Context } from '../command'
import { cell, relativeAge, table } from '../format'

type View = Record<string, unknown>

const lines = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : []

function cardText(view: View): string {
  const affected = lines(view.affected)
  return [
    `${String(view.title)} (${String(view.state)})${view.error === undefined ? '' : `: ${String(view.error)}`}`,
    ...lines(view.lines).map(line => `  ${line}`),
    ...(affected.length === 0 ? [] : ['Who it affects:', ...affected.map(line => `  ${line}`)]),
  ].join('\n') + '\n'
}

const answered = (view: View): string => `${view.state === 'approved' ? 'Approved' : view.state === 'skipped' ? 'Skipped' : `Not changed (${String(view.state)})`}: ${String(view.title)}.${view.error === undefined ? '' : ` ${String(view.error)}`}\n`

async function list(ctx: Context): Promise<void> {
  const waiting = await ctx.client.get('/api/settings-approvals', { state: 'pending' })
  emit(ctx, waiting, () => {
    const rows = records(waiting, 'approvals')
    if (rows.length === 0) return 'No changes are waiting for an OK.\n'
    return table(rows, [
      { header: 'ID', value: row => cell(row.id) },
      { header: 'CHANGE', value: row => cell(row.title) },
      { header: 'CHAT', value: row => cell(row.chatId) },
      { header: 'ASKED', value: row => `${relativeAge(row.createdAt)} ago` },
    ])
  })
}

async function show(ctx: Context): Promise<void> {
  const view = await ctx.client.get(`/api/settings-approvals/${segment(arg(ctx, 'id'))}`) as View
  emit(ctx, view, () => cardText(view))
}

const decide = (decision: 'approve' | 'skip') => async (ctx: Context): Promise<void> => {
  const view = await ctx.client.post(`/api/settings-approvals/${segment(arg(ctx, 'id'))}`, { decision }) as View
  emit(ctx, view, () => answered(view))
}

async function retry(ctx: Context): Promise<void> {
  const view = await ctx.client.post(`/api/settings-approvals/${segment(arg(ctx, 'id'))}/retry`) as View
  emit(ctx, view, () => answered(view))
}

export const approvalCommands: Command[] = [
  { path: ['approvals'], summary: 'List bot, project and group changes a bot asked for that wait for your OK', run: list },
  { path: ['approvals', 'show'], args: ['id'], summary: 'Show every line of a change waiting for an OK', run: show },
  { path: ['approvals', 'approve'], args: ['id'], summary: 'Approve a change a bot asked for; it runs as you', run: decide('approve') },
  { path: ['approvals', 'skip'], args: ['id'], summary: 'Skip a change a bot asked for; nothing changes', run: decide('skip') },
  { path: ['approvals', 'retry'], args: ['id'], summary: 'Finish a half-applied change so settings can be saved again', run: retry },
]
