import { segment } from '../client'
import { arg, emit, flag, records, textArg, UsageError, type Command, type Context } from '../command'
import { cell, table } from '../format'

type Json = Record<string, unknown>

const botNames = (entry: Json): string => records(entry, 'bots').map(bot => cell(bot.name)).join(', ') || '-'

const accountsText = (value: unknown): string => {
  const accounts = records(value, 'accounts')
  if (accounts.length === 0) return 'No Claude accounts yet. Run claude setup-token, then: shiki claude-accounts add <name> -\n'
  return table(accounts, [
    { header: 'NAME', value: (account) => cell(account.name) },
    { header: 'AI', value: (account) => cell(account.engine) },
    { header: 'BOTS', value: botNames },
  ])
}

const list = async (ctx: Context) => emit(ctx, await ctx.client.get('/api/claude-accounts'), accountsText)

async function add(ctx: Context): Promise<void> {
  const name = arg(ctx, 'name')
  const code = (await textArg(ctx, 'code')).trim()
  if (code === '') throw new UsageError('the login code is empty')
  emit(ctx, await ctx.client.post('/api/claude-accounts', { name, code }), () =>
    `Saved Claude account ${name}. Put a bot on it with: shiki bots edit <bot> --engine claude:${name}\n`)
}

async function remove(ctx: Context): Promise<void> {
  const name = arg(ctx, 'name')
  if (!flag(ctx, 'yes')) throw new Error(`Add --yes to remove ${name}. Bots on it stop until you pick another AI for them.`)
  emit(ctx, await ctx.client.del(`/api/claude-accounts/${segment(name)}`), (result) => {
    const stopped = records(result, 'stopped').map(bot => cell(bot.name))
    return `Removed ${name}.${stopped.length === 0 ? '' : ` These bots stop until you pick another AI: ${stopped.join(', ')}.`}\n`
  })
}

export const claudeAccountCommands: Command[] = [
  { path: ['claude-accounts'], summary: 'List the named Claude accounts bots can run on, and the bots on each', run: list },
  {
    path: ['claude-accounts', 'add'],
    args: ['name', 'code'],
    summary: 'Add or replace a Claude account from the code claude setup-token prints (code - reads stdin)',
    run: add,
  },
  {
    path: ['claude-accounts', 'remove'],
    args: ['name'],
    summary: 'Remove a Claude account; bots on it stop until given another AI (needs --yes)',
    options: { yes: { type: 'boolean', description: 'confirm' } },
    run: remove,
  },
]
