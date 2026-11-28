import type { BotLook, BotsFeed } from './bot-picker'
import type { PermissionView } from './chat-view'

export type AskTurnView = { thread: string; turn: string; askedIn: string | null; bot: string; question: string; status: 'running' | 'done' | 'failed' | 'stopped'; permissions: PermissionView[]; cwd: string }
export type AskGroup = { bot: string; thread: string; turns: AskTurnView[]; messages: number; running: boolean; pending: PermissionView[]; failed: boolean; stopped: boolean }
export type AskCardBot = { name: string; kind: string; look: BotLook }

const REMOVED_LOOK: BotLook = { kind: 'mochi', palette: 'paper' }

export function askGroups(asks: readonly AskTurnView[], turnId: string, newest = false): AskGroup[] {
  const groups = new Map<string, AskTurnView[]>()
  for (const ask of asks) if (ask.askedIn === turnId || (newest && ask.askedIn === null)) groups.set(ask.bot, [...(groups.get(ask.bot) ?? []), ask])
  return [...groups].map(([bot, turns]) => {
    const newest = turns.at(-1)!
    return {
      bot,
      thread: newest.thread,
      turns,
      messages: turns.reduce((sum, turn) => sum + (turn.status === 'done' ? 2 : 1), 0),
      running: turns.some(turn => turn.status === 'running'),
      pending: turns.flatMap(turn => turn.permissions.filter(permission => permission.state === 'pending')),
      failed: newest.status === 'failed',
      stopped: newest.status === 'stopped',
    }
  })
}

export function askCardBot(feed: BotsFeed | null, id: string): AskCardBot {
  const bot = feed?.bots.find(entry => entry.id === id)
  return bot === undefined ? { name: id, kind: 'removed', look: REMOVED_LOOK } : { name: bot.name, kind: bot.kind, look: bot.look }
}

export function runningAsk(asks: readonly AskTurnView[], turnId: string): AskTurnView | undefined {
  return asks.filter(ask => ask.askedIn === turnId && ask.status === 'running').at(-1)
}
