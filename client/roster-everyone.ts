import type { HistoryItem } from './chat-view'
import { initials } from './names'
import { UNKNOWN_PERSON, type Me, type Person } from './people'
import { ROLE_LABELS } from './viewer'
import { botSubtitle, groupRows, rosterRows, shortTime, type BotLook, type RosterBot, type RosterGroup, type TerminalItem } from './roster'

export type Scope = 'mine' | 'everyone'
export type GroupEntry = { key: string; name: string; preview: string; live: boolean; at: number; look: BotLook | null; opens: HistoryItem; group?: true }
export type PersonGroup = { id: string; person: Person; you: boolean; live: boolean; at: number; entries: GroupEntry[] }
export type GroupActions = { toggle: (id: string, open: boolean) => void; expand: (id: string) => void; open: (item: HistoryItem) => void }

const SHOWN_ROWS = 3
const OPEN_PEOPLE_WIDE = 3
const SCOPE_KEY = 'skd.roster.scope.'
const OPEN_KEY = 'skd.roster.open.'
const NOBODY_ELSE = 'No one else has chats yet.'

const tag = <K extends keyof HTMLElementTagNameMap>(name: K, className: string, text?: string): HTMLElementTagNameMap[K] => Object.assign(document.createElement(name), { className, ...(text === undefined ? {} : { textContent: text }) })
const stored = (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } }
const store = (key: string, value: string): void => { try { localStorage.setItem(key, value) } catch {} }

export const ownerOfItem = (item: HistoryItem): string | undefined => item.kind === 'claude-history' ? undefined : item.owner
export const isMine = (item: HistoryItem, viewer: Me): boolean => { const owner = ownerOfItem(item); return owner === undefined || owner === viewer.userId }
export const readScope = (viewer: Me): Scope => stored(`${SCOPE_KEY}${viewer.userId}`) === 'everyone' ? 'everyone' : 'mine'
export const saveScope = (viewer: Me, scope: Scope): void => store(`${SCOPE_KEY}${viewer.userId}`, scope)
const openKey = (viewer: Me, id: string): string => `${OPEN_KEY}${viewer.userId}.${id}`
export const saveGroupOpen = (viewer: Me, id: string, open: boolean): void => store(openKey(viewer, id), open ? '1' : '0')

export function openGroups(groups: readonly PersonGroup[], ranked: Map<string, boolean>, viewer: Me, openOwner: string | null, phone: boolean): Set<string> {
  const others = groups.filter(group => !group.you)
  for (const group of others) if (!ranked.has(group.id)) ranked.set(group.id, others.indexOf(group) < OPEN_PEOPLE_WIDE)
  return new Set(groups.filter(group => {
    const saved = stored(openKey(viewer, group.id))
    return saved === null ? group.id === openOwner || (!phone && ranked.get(group.id) === true) : saved === '1'
  }).map(group => group.id))
}

export function everyoneGroups(items: readonly HistoryItem[], terminals: readonly TerminalItem[], bots: readonly RosterBot[], names: ReadonlyMap<string, Person>, viewer: Me, now: number, teams: readonly RosterGroup[] = []): PersonGroup[] {
  const owned = new Map<string, HistoryItem[]>()
  for (const item of [...items.filter(entry => entry.kind === 'chat'), ...terminals]) {
    const owner = ownerOfItem(item)
    if (owner !== undefined) owned.set(owner, [...owned.get(owner) ?? [], item])
  }
  return [...owned].map(([id, mine]): PersonGroup => {
    const botEntries = rosterRows(mine, bots).flatMap((row): GroupEntry[] => {
      const chat = row.latest
      if (chat === null) return []
      const subtitle = row.unavailable ? chat.reply ?? chat.title : botSubtitle(row).preview
      return [{ key: `${id}/${row.key}`, name: row.name, preview: `${subtitle} · ${shortTime(chat.updatedAt, now)}`, live: chat.running, at: chat.updatedAt, look: row.look, opens: chat }]
    })
    const teamEntries = groupRows(mine, teams, viewer.userId, {}, true, now).flatMap((row): GroupEntry[] => row.latest === null ? [] : [{ key: `${id}/${row.key}`, name: row.name, preview: row.preview, live: row.latest.running, at: row.latest.updatedAt, look: row.looks[0] ?? null, opens: row.latest, group: true }])
    const terminalEntries = mine.flatMap((item): GroupEntry[] => item.kind === 'chat' ? [] : [{ key: `${id}/${item.kind}:${item.id}`, name: item.title, preview: `Terminal · ${shortTime(item.updatedAt, now)}`, live: false, at: item.updatedAt, look: null, opens: item }])
    const entries = [...botEntries, ...teamEntries, ...terminalEntries].sort((a, b) => b.at - a.at)
    return { id, person: names.get(id) ?? { ...UNKNOWN_PERSON, id }, you: id === viewer.userId, live: mine.some(item => item.kind === 'chat' && item.running), at: entries[0]?.at ?? 0, entries }
  }).sort((a, b) => b.at - a.at)
}

export const groupSignature = (groups: readonly PersonGroup[], expanded: ReadonlySet<string>, open: ReadonlySet<string>): unknown[] => groups.map(group => [group.id, group.person.name, group.person.role, group.person.removed, group.you, group.live, open.has(group.id), expanded.has(group.id), group.entries.map(entry => [entry.key, entry.name, entry.preview, entry.look, entry.live])])

function entryElement(entry: GroupEntry, actions: GroupActions): HTMLAnchorElement {
  const row = tag('a', 'sb-row sb-person-row')
  row.href = entry.opens.kind === 'chat' ? `?chat=${encodeURIComponent(entry.opens.id)}` : '#'
  row.dataset.key = entry.key
  if (entry.group) row.dataset.kind = 'group'
  if (entry.look !== null) row.style.setProperty('--tone', `var(--tone-${entry.look.palette})`)
  const tile = tag('span', 'sb-person-tile')
  if (entry.look === null) tile.innerHTML = '<svg aria-hidden="true"><use href="#terminal-icon"/></svg>'
  else {
    const spirit = document.createElement('shiki-spirit')
    for (const [name, value] of Object.entries({ kind: entry.look.kind, palette: entry.look.palette, size: '26', state: entry.live ? 'thinking' : 'idle' })) spirit.setAttribute(name, value)
    if (!entry.live) spirit.setAttribute('calm', '1')
    tile.append(spirit)
  }
  const text = tag('span', 'sb-person-text')
  const preview = tag('small', 'sb-person-row-preview', entry.preview)
  if (entry.live) preview.dataset.tone = 'live'
  text.append(tag('span', 'sb-person-row-name', entry.name), preview)
  row.append(tile, text)
  row.onclick = (event) => { event.preventDefault(); actions.open(entry.opens) }
  return row
}

function groupElement(group: PersonGroup, expanded: boolean, open: boolean, actions: GroupActions): HTMLElement {
  const role = group.person.removed ? 'removed' : group.person.role
  const element = tag('section', 'sb-person')
  element.dataset.person = group.id
  element.setAttribute('aria-label', group.you ? 'You' : group.person.name)
  const head = tag('button', 'sb-person-head')
  head.type = 'button'
  head.setAttribute('aria-expanded', String(open))
  const ini = tag('span', 'sb-person-ini', initials(group.person.name))
  ini.dataset.role = role
  const who = tag('span', 'sb-person-who')
  const chip = tag('span', 'sb-person-role', group.person.removed ? 'Removed' : ROLE_LABELS[group.person.role])
  chip.dataset.role = role
  who.append(tag('strong', 'sb-person-name', group.you ? 'You' : group.person.name), chip)
  head.append(ini, who)
  if (group.live) head.append(Object.assign(tag('i', 'sb-person-live'), { title: 'A bot is answering' }))
  head.append(tag('span', 'sb-person-count', String(group.entries.length)))
  head.insertAdjacentHTML('beforeend', '<svg class="sb-person-chev" aria-hidden="true"><use href="#chevron-icon"/></svg>')
  head.onclick = () => actions.toggle(group.id, !open)
  element.append(head)
  if (!open) return element
  const rows = tag('div', 'sb-person-rows')
  const shown = expanded ? group.entries : group.entries.slice(0, SHOWN_ROWS)
  rows.append(...shown.map(entry => entryElement(entry, actions)))
  const hiddenCount = group.entries.length - shown.length
  if (hiddenCount > 0) {
    const more = tag('button', 'sb-person-more', `Show ${hiddenCount} more`)
    more.type = 'button'
    more.onclick = () => actions.expand(group.id)
    rows.append(more)
  }
  element.append(rows)
  return element
}

export function everyoneElements(groups: readonly PersonGroup[], expanded: ReadonlySet<string>, open: ReadonlySet<string>, actions: GroupActions): HTMLElement[] {
  return [...groups.map(group => groupElement(group, expanded.has(group.id), open.has(group.id), actions)), ...(groups.every(group => group.you) ? [tag('p', 'sb-person-empty', NOBODY_ELSE)] : [])]
}
