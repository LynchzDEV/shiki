import { basename, icon, readFeed, readableProjects, type BotAsk, type BotsFeed, type PickerBot } from './bot-picker'
import { reveal } from './morph'
import { postJson } from './shared'
import { readRecentDirectories } from './shell-launch'

type Tag = { kind: 'hidden' } | { kind: 'fixed'; path: string; why: string } | { kind: 'pick'; options: string[]; current: string | null; noProject: boolean }

const SHIKIDAN_BOT_ID = 'shikidan'
const RECENT_KEY = 'skd.term.recentCwd'
const SHIKIDAN_PROJECT_KEY = 'skd.chat.shikidanProject'
const NO_PROJECT = 'No project'
const HIDDEN: Tag = { kind: 'hidden' }

const read = (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string | null): void => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch {} }

function tagFor(bot: PickerBot | null, chosen: string | null, gone: ReadonlySet<string>): Tag {
  if (bot === null) return HIDDEN
  if (bot.id === SHIKIDAN_BOT_ID) {
    const recents = readRecentDirectories(read(RECENT_KEY)).filter(path => !gone.has(path))
    const current = chosen !== null && gone.has(chosen) ? null : chosen
    return { kind: 'pick', options: current === null || recents.includes(current) ? recents : [current, ...recents], current, noProject: true }
  }
  const projects = readableProjects(bot).filter(project => !bot.missingProjects?.includes(project))
  if (projects.length === 0) return HIDDEN
  if (projects.length === 1) return { kind: 'fixed', path: projects[0]!, why: `${bot.name} works only in ${projects[0]}.` }
  return { kind: 'pick', options: projects, current: chosen !== null && projects.includes(chosen) ? chosen : projects[0]!, noProject: false }
}

export function initProjectTag(): void {
  const chip = document.getElementById('project-chip') as HTMLButtonElement
  const menu = document.getElementById('project-menu') as HTMLElement
  let bot: PickerBot | null = null
  let inChat = false
  let chatProject: string | null = null
  const picks = new Map<string, string | null>()
  let gone: ReadonlySet<string> = new Set()
  let feed: BotsFeed | null = null
  let checked = ''

  const chosen = (): string | null => {
    if (bot === null) return null
    if (picks.has(bot.id)) return picks.get(bot.id) ?? null
    return bot.id === SHIKIDAN_BOT_ID ? read(SHIKIDAN_PROJECT_KEY) : null
  }
  const state = (): Tag => {
    if (!inChat) return tagFor(bot, chosen(), gone)
    const talkOnly = feed?.bots.find(entry => entry.id === document.body.dataset.chatBot)?.power === 'talk'
    return chatProject === null || talkOnly ? HIDDEN : { kind: 'fixed', path: chatProject, why: `This chat stays in ${chatProject}.` }
  }
  const isOpen = (): boolean => !menu.hidden

  function close(refocus: boolean): void {
    if (!isOpen()) return
    reveal(menu, false, 'left bottom')
    chip.setAttribute('aria-expanded', 'false')
    if (refocus) chip.focus()
  }

  function paint(): void {
    const tag = state()
    const opens = tag.kind === 'pick'
    chip.hidden = tag.kind === 'hidden'
    chip.toggleAttribute('data-fixed', tag.kind === 'fixed')
    chip.tabIndex = opens ? 0 : -1
    for (const [name, value] of [['aria-haspopup', 'true'], ['aria-controls', 'project-menu'], ['aria-expanded', String(isOpen())]]) {
      if (opens) chip.setAttribute(name, value)
      else chip.removeAttribute(name)
    }
    const path = tag.kind === 'fixed' ? tag.path : tag.kind === 'pick' ? tag.current : null
    chip.innerHTML = `${icon('folder-icon')}<span class="project-chip-name"></span>`
    chip.querySelector('.project-chip-name')!.textContent = path === null ? NO_PROJECT : basename(path)
    chip.title = tag.kind === 'fixed' ? tag.why : path === null ? 'Project for this chat: none. It runs in Chat home.' : `Project for this chat: ${path}`
    if (!opens) close(false)
  }

  function row(label: string, detail: string, current: boolean, choose: () => void): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `row${current ? ' current' : ''}`
    button.setAttribute('role', 'menuitemradio')
    button.setAttribute('aria-checked', String(current))
    button.innerHTML = icon('folder-icon')
    const words = document.createElement('span')
    words.textContent = label
    const small = document.createElement('small')
    small.textContent = detail
    words.append(small)
    button.append(words)
    if (current) button.insertAdjacentHTML('beforeend', icon('check-icon', 'check'))
    button.onclick = choose
    return button
  }

  async function dropGoneFolders(): Promise<void> {
    const saved = read(SHIKIDAN_PROJECT_KEY)
    const paths = [...new Set([...(saved === null ? [] : [saved]), ...readRecentDirectories(read(RECENT_KEY))])]
    if (paths.join('\n') === checked) return
    checked = paths.join('\n')
    const result = await postJson('/api/folders/missing', { paths })
    if (!result.ok || !Array.isArray(result.data.missing)) return
    gone = new Set(result.data.missing.map(String))
    if (saved !== null && gone.has(saved) && read(SHIKIDAN_PROJECT_KEY) === saved) write(SHIKIDAN_PROJECT_KEY, null)
    paint()
  }

  function choose(path: string | null): void {
    if (bot === null) return
    picks.set(bot.id, path)
    if (bot.id === SHIKIDAN_BOT_ID) write(SHIKIDAN_PROJECT_KEY, path)
    close(true)
    paint()
  }

  function open(): void {
    const tag = state()
    if (tag.kind !== 'pick' || isOpen()) return
    menu.replaceChildren(
      ...tag.options.map(path => row(basename(path), path, path === tag.current, () => choose(path))),
      ...(tag.noProject ? [row(NO_PROJECT, 'Runs in Chat home, your projects folder', tag.current === null, () => choose(null))] : []),
    )
    menu.style.setProperty('--at', `${chip.offsetLeft}px`)
    reveal(menu, true, 'left bottom')
    chip.setAttribute('aria-expanded', 'true')
    ;(menu.querySelector<HTMLElement>('.row.current') ?? menu.querySelector<HTMLElement>('.row'))?.focus()
  }

  chip.onclick = () => { if (isOpen()) close(true); else open() }
  menu.addEventListener('keydown', (event) => {
    const rows = [...menu.querySelectorAll<HTMLElement>('.row')]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape') { event.preventDefault(); close(true) }
    else if (event.key === 'ArrowDown') { event.preventDefault(); rows[Math.min(at + 1, rows.length - 1)]?.focus() }
    else if (event.key === 'ArrowUp') { event.preventDefault(); rows[Math.max(at - 1, 0)]?.focus() }
  })
  document.addEventListener('click', (event) => {
    if (isOpen() && event.target instanceof Node && !menu.contains(event.target) && !chip.contains(event.target)) close(false)
  })

  addEventListener('quiet:composer-bot', (event) => {
    bot = (event as CustomEvent<PickerBot | null>).detail
    if (!inChat) paint()
    if (bot?.id === SHIKIDAN_BOT_ID) void dropGoneFolders()
  })
  addEventListener('quiet:new-chat', () => {
    inChat = false
    chatProject = null
    picks.clear()
    paint()
  })
  addEventListener('quiet:chat-open', () => {
    inChat = true
    chatProject = null
    paint()
  })
  addEventListener('quiet:bots', (event) => {
    feed = readFeed((event as CustomEvent<unknown>).detail)
    if (inChat) paint()
  })
  addEventListener('quiet:chat-project', (event) => {
    chatProject = (event as CustomEvent<string | null>).detail
    if (inChat) paint()
  })
  addEventListener('quiet:collect-bot', (event) => {
    const tag = state()
    if (!inChat && tag.kind === 'pick' && tag.current !== null) (event as CustomEvent<BotAsk>).detail.project = tag.current
  })
  paint()
}
