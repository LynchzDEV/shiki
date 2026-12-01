import { emit, flag, type Command, type Context } from '../command'

type Json = Record<string, unknown>

const short = (sha: unknown): string => typeof sha === 'string' ? sha.slice(0, 8) : '-'
const list = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : []

function statusText(value: unknown): string {
  const status = value as Json
  const changes = Array.isArray(status.changes) ? status.changes as Json[] : []
  const lines: string[] = []
  const last = status.lastUpdate as Json | null
  if (last) lines.push(last.result === 'updated' ? `Updated ${short(last.from)} → ${short(last.to)}.` : `The update to ${short(last.to)} kept failing to start, so ${short(last.from)} is back.`)
  switch (status.phase) {
    case 'off': lines.push('Updating from the app is off. Set SKD_UPDATE_REF (for example origin/main) where the server starts.'); break
    case 'current': lines.push(`Up to date with ${status.ref} at ${short(status.current)}.`); break
    case 'available':
      lines.push(`${changes.length} new on ${status.ref} (${short(status.current)} → ${short(status.target)}):`)
      for (const change of changes) lines.push(`  ${short(change.sha)} ${change.title}`)
      lines.push('Run shiki update apply to update.')
      break
    case 'waiting': lines.push(`Waiting for ${list(status.waitingFor).length} running repl${list(status.waitingFor).length === 1 ? 'y' : 'ies'} to finish: ${list(status.waitingFor).join(', ')}. New messages wait in the queue. shiki update cancel stops waiting.`); break
    case 'installing': lines.push('Moving to the new version.'); break
    case 'restarting': lines.push('Restarting on the new version.'); break
    default: lines.push(String(status.reason ?? status.phase))
  }
  if (Number(status.openTerminals) > 0 && (status.phase === 'available' || status.phase === 'waiting')) lines.push(`Restarting closes ${status.openTerminals} open terminal(s).`)
  return `${lines.join('\n')}\n`
}

const show = async (ctx: Context) => emit(ctx, await ctx.client.post('/api/update/check', {}), statusText)

async function apply(ctx: Context): Promise<void> {
  if (!flag(ctx, 'yes')) {
    const checked = await ctx.client.post('/api/update/check', {}) as Json
    throw new Error(`${statusText(checked)}Add --yes to update. Shikidan waits for running replies, then restarts.`)
  }
  emit(ctx, await ctx.client.post('/api/update', {}), statusText)
}

const cancel = async (ctx: Context) => emit(ctx, await ctx.client.del('/api/update'), statusText)

export const updateCommands: Command[] = [
  { path: ['update'], summary: 'Check for a new Shikidan version and list what is new (admin)', run: show },
  {
    path: ['update', 'apply'],
    summary: 'Update: wait for running replies, move to the new version and restart (needs --yes)',
    options: { yes: { type: 'boolean', description: 'confirm' } },
    run: apply,
  },
  { path: ['update', 'cancel'], summary: 'Stop waiting to update; queued messages go out', run: cancel },
]
