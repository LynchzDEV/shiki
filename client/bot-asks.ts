import type { BotLook, BotsFeed } from './bot-picker'
import { WAITING_FOR_OK, type PermissionView } from './chat-view'

export type AskTurnView = { thread: string; turn: string; askedIn: string | null; bot: string; question: string; status: 'running' | 'done' | 'failed' | 'stopped'; permissions: PermissionView[]; cwd: string }
export type AskGroup = { bot: string; thread: string; turns: AskTurnView[]; messages: number; running: boolean; pending: PermissionView[]; failed: boolean; stopped: boolean }
export type AskCardBot = { name: string; kind: string; look: BotLook }
export type AskCardActions = {
  open(thread: string): void
  stop(turn: string): void
  permission(turn: string, permission: PermissionView): HTMLElement
  spirit(host: HTMLElement, look: BotLook, size: number, state: string): void
}

const REMOVED_LOOK: BotLook = { kind: 'mochi', palette: 'paper' }

export function askGroups(asks: readonly AskTurnView[], turnId: string): AskGroup[] {
  const groups = new Map<string, AskTurnView[]>()
  for (const ask of asks) if (ask.askedIn === turnId) groups.set(ask.bot, [...(groups.get(ask.bot) ?? []), ask])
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

const span = (className: string, text = ''): HTMLSpanElement => Object.assign(document.createElement('span'), { className, textContent: text })
const icon = (id: string, className = ''): string => `<svg${className === '' ? '' : ` class="${className}"`} aria-hidden="true"><use href="#${id}"/></svg>`

function stateLine(group: AskGroup): HTMLElement | null {
  const [text, tone] = group.pending.length > 0 ? [WAITING_FOR_OK, 'waiting']
    : group.running ? ['Answering…', 'live']
    : group.failed ? ['Couldn’t answer', 'failed']
    : group.stopped ? ['Stopped', 'stopped']
    : [null, null]
  if (text === null) return null
  const line = span('ask-state', text)
  line.dataset.tone = tone
  if (tone === 'live') line.prepend(document.createElement('i'))
  return line
}

export function askCard(group: AskGroup, bot: AskCardBot, on: AskCardActions): HTMLElement {
  const card = Object.assign(document.createElement('article'), { className: 'ask-card' })
  card.style.setProperty('--tone', `var(--tone-${bot.look.palette})`)
  const open = Object.assign(document.createElement('button'), { type: 'button', className: 'ask-open' })
  open.onclick = () => on.open(group.thread)
  const tile = span('ask-tile')
  on.spirit(tile, bot.look, 28, group.running ? 'talking' : 'idle')
  const who = span('ask-who', `Asked ${bot.name}`)
  who.append(span('ask-count', ` · ${group.messages} message${group.messages === 1 ? '' : 's'}`))
  const name = span('ask-name')
  name.append(who)
  if (bot.kind === 'general') name.append(span('ask-kind', 'General bot'))
  const text = span('ask-text')
  text.append(name)
  const state = stateLine(group)
  if (state !== null) text.append(state)
  open.append(tile, text)
  const row = Object.assign(document.createElement('div'), { className: 'ask-row' })
  row.append(open)
  const live = group.turns.filter(turn => turn.status === 'running').at(-1)
  if (live === undefined) open.insertAdjacentHTML('beforeend', icon('chevron-icon', 'ask-chevron'))
  else {
    const stop = Object.assign(document.createElement('button'), { type: 'button', className: 'ask-stop' })
    stop.innerHTML = icon('stop-icon')
    stop.append('Stop')
    stop.onclick = () => on.stop(live.turn)
    row.append(stop)
  }
  card.append(row)
  for (const turn of group.turns) for (const permission of turn.permissions) if (permission.state === 'pending') card.append(on.permission(turn.turn, permission))
  return card
}
