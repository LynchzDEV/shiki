import { firstName } from './names'
import type { BotLook } from './roster'

export type CastBot = { id: string; name: string; look: BotLook; awake: boolean }
export type CastInput = { bots: readonly CastBot[]; answering: readonly string[]; lastSpeaker: string | null; lastAnsweredAt: number | null; now: number; phone: boolean; canAdd: boolean }

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`
const joined = (parts: readonly string[]): string => parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`

export function castSubline(bots: number, people: readonly string[], viewer: string | null, names: Readonly<Record<string, string>>, solo: boolean): string {
  const named = (id: string): string => firstName(names[id] ?? 'Someone')
  const who = solo ? ['you'] : people.includes(viewer ?? '') ? ['you', ...people.filter(id => id !== viewer).map(named)] : people.map(named)
  return ['Group', plural(bots, 'bot'), ...(who.length > 0 ? [joined(who)] : [])].join(' · ')
}

function answeredAgo(at: number | null, now: number): string {
  if (at === null) return 'Idle'
  const ago = Math.max(0, now - at)
  return ago < HOUR ? `Answered ${Math.max(1, Math.floor(ago / MINUTE))} min ago` : `Answered ${Math.floor(ago / HOUR)} h ago`
}

function castState(bot: CastBot, input: CastInput): { state: string; doing: string } {
  if (input.answering.includes(bot.id)) return { state: 'talking', doing: 'Writing an answer' }
  if (!bot.awake) return { state: 'sleep', doing: 'Not available' }
  if (bot.id === input.lastSpeaker) return { state: 'happy', doing: answeredAgo(input.lastAnsweredAt, input.now) }
  return { state: 'idle', doing: 'Idle' }
}

const tag = <K extends keyof HTMLElementTagNameMap>(name: K, className: string, text?: string): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { className, ...(text === undefined ? {} : { textContent: text }) })

function castBot(bot: CastBot, input: CastInput): HTMLElement {
  const on = input.answering.includes(bot.id)
  const { state, doing } = castState(bot, input)
  const wrap = tag('span', 'cast-bot')
  wrap.dataset.bot = bot.id
  wrap.title = doing
  wrap.toggleAttribute('data-on', on)
  const side = on ? (input.phone ? 48 : 56) : (input.phone ? 38 : 44)
  const box = tag('span', 'cast-box')
  Object.assign(box.style, { width: `${side}px`, height: `${side}px`, boxShadow: on ? 'var(--raised), 0 0 0 2px var(--accent)' : 'var(--raised)' })
  box.style.setProperty('--tone', `var(--tone-${bot.look.palette})`)
  box.style.setProperty('--k', on ? '40%' : '24%')
  const spirit = document.createElement('shiki-spirit')
  for (const [name, value] of Object.entries({ kind: bot.look.kind, palette: bot.look.palette, size: String(side - 6), state, track: '1', 'aria-hidden': 'true' })) spirit.setAttribute(name, value)
  box.append(spirit)
  wrap.append(box)
  if (!input.phone) wrap.append(tag('span', 'cast-name', bot.name))
  return wrap
}

function addTile(): HTMLButtonElement {
  const add = tag('button', 'cast-add')
  add.type = 'button'
  const box = tag('span', 'cast-box')
  box.innerHTML = '<svg aria-hidden="true"><use href="#plus-icon"/></svg>'
  add.append(box, tag('span', 'cast-name', 'Add bot'))
  return add
}

export function castElement(input: CastInput): HTMLElement {
  const cast = tag('span', 'cast')
  cast.append(...input.bots.map(bot => castBot(bot, input)), ...(input.canAdd && !input.phone ? [addTile()] : []))
  return cast
}

export function castFaces(bots: readonly CastBot[], answering: readonly string[]): HTMLElement {
  const faces = tag('span', 'cast-faces')
  faces.setAttribute('aria-hidden', 'true')
  faces.append(...bots.slice(0, 3).map(bot => {
    const face = tag('span', 'cast-face')
    face.dataset.bot = bot.id
    face.toggleAttribute('data-on', answering.includes(bot.id))
    face.style.setProperty('--tone', `var(--tone-${bot.look.palette})`)
    const spirit = document.createElement('shiki-spirit')
    for (const [name, value] of Object.entries({ kind: bot.look.kind, palette: bot.look.palette, size: '20', state: answering.includes(bot.id) ? 'talking' : bot.awake ? 'idle' : 'sleep' })) spirit.setAttribute(name, value)
    face.append(spirit)
    return face
  }))
  return faces
}

export function answeringLine(bots: readonly CastBot[], answering: readonly string[]): string | null {
  const names = bots.filter(bot => answering.includes(bot.id)).map(bot => bot.name)
  if (names.length === 0) return null
  return `${joined(names)} ${names.length === 1 ? 'is' : 'are'} answering…`
}
