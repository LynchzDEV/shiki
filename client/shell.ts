import './session-watch'
import { fold, reveal } from './morph'
import { growComposer } from './composer-grow'
import { PHONE_QUERY, enterIntent, isBackground, isDrawerLayout, isMobileLayout, isPhoneVersion, onDrawerLayoutChange, onMobileLayoutChange } from './shared'
import { initScreenActions } from './screen-actions'
import { initBotChats } from './bot-chats'
import './sidebar'
import { rosterStartsOpen } from './roster'
import './spirit'
import { initBotPicker } from './bot-picker'
import { initBotsScreen } from './bots-screen'
import { initBotConfig, leaveGuard } from './bot-config'
import { initToolsAccess } from './tools-access'
import { initAccountMenu } from './account-menu'
import { ADMIN_SCREENS, FOR_ADMINS, adminLink, canOpenTerminal, isAdmin } from './viewer'
import { initUsersScreen } from './users-screen'
import { initPageViewer } from './page-viewer'
import { initPagesPanel } from './pages-panel'
import { initChatPluginButtons } from './plugin-chat-buttons'
import { initChatTasks } from './chat-tasks'
import { initViewportProbe } from './viewport-probe'

initBotPicker()
initBotsScreen()
initBotConfig()
initToolsAccess()
initUsersScreen()
initPageViewer()
initPagesPanel()
initChatPluginButtons()
initChatTasks()

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const screens = ['welcome', 'history', 'conversation', 'studio', 'plugin', 'marketplace', 'queue', 'queue-review', 'bots', 'bot-config', 'tools-access', 'users'] as const
const agents = $('agents') as HTMLDialogElement
const flow = $('flow')
const message = $('message') as HTMLTextAreaElement
const composer = $('composer') as HTMLFormElement

const forAdmins = (): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail: FOR_ADMINS })) }
function refuseFor(intent: string, refused: (detail: unknown) => boolean): void {
  addEventListener(intent, (event) => {
    if (!refused((event as CustomEvent).detail)) return
    event.stopImmediatePropagation()
    forAdmins()
  }, true)
}
refuseFor('quiet:show', detail => !isAdmin() && ADMIN_SCREENS.has(String(detail)))
refuseFor('quiet:open-terminal', () => !canOpenTerminal())
if (!isAdmin() && adminLink(new URL(location.href), canOpenTerminal())) {
  history.replaceState(null, '', '/')
  if (document.readyState === 'complete') setTimeout(forAdmins, 0)
  else addEventListener('load', forAdmins, { once: true })
}

const STUDIO_LAYOUT = new Set<string>(['plugin', 'marketplace', 'queue', 'queue-review', 'bots', 'bot-config', 'tools-access', 'users'])
const layoutOf = (name: (typeof screens)[number]): string => STUDIO_LAYOUT.has(name) ? 'studio' : name
const PAGE_TITLES: Record<(typeof screens)[number], string> = { welcome: 'New chat', history: 'History', conversation: '', studio: 'Studio', plugin: 'Plugin', marketplace: 'Marketplace', queue: 'Queue', 'queue-review': 'Pick a design', bots: 'Bots', 'bot-config': 'Bot settings', 'tools-access': 'Tools and access', users: 'Users' }

const leavingBotConfig = (retry: () => void): boolean => !$('bot-config').hidden && leaveGuard(retry)
for (const intent of ['quiet:open-chat', 'quiet:open-turn', 'quiet:open-group', 'quiet:open-terminal', 'quiet:show-plugin', 'quiet:pick-bot']) addEventListener(intent, (event) => {
  const { detail } = event as CustomEvent
  if (leavingBotConfig(() => dispatchEvent(new CustomEvent(intent, { detail })))) event.stopImmediatePropagation()
}, true)

function showScreen(name: (typeof screens)[number]): void {
  if (document.getElementById(name) === null) return
  if (name !== 'bot-config' && leavingBotConfig(() => showScreen(name))) return
  const changed = $(name).hidden
  if (name !== 'history') { beforeHistory = null; $('search').setAttribute('aria-pressed', 'false') }
  if (name !== 'studio' && name !== 'history') beforeStudio = null
  $('open-studio').setAttribute('aria-pressed', String(name === 'studio'))
  if (name === 'bots' || name === 'bot-config') $('open-bots').setAttribute('aria-current', 'page')
  else $('open-bots').removeAttribute('aria-current')
  for (const screen of screens) document.getElementById(screen)?.toggleAttribute('hidden', screen !== name)
  ;(document.querySelector('.canvas') as HTMLElement).dataset.screen = layoutOf(name)
  $('toolbar-title').textContent = PAGE_TITLES[name]
  $('toolbar-add').setAttribute('aria-label', name === 'bots' ? 'New bot' : 'Add item')
  dispatchEvent(new Event('quiet:design'))
  dispatchEvent(new CustomEvent('quiet:screen', { detail: name }))
  const stage = document.querySelector('.stage') as HTMLElement
  if (changed) stage.scrollTop = name === 'conversation' ? stage.scrollHeight : 0
}

function toggleFlow(open: boolean): void {
  flow.dataset.open = String(open)
  flow.inert = !open
  flow.setAttribute('aria-hidden', String(!open))
  $('toggle-flow').setAttribute('aria-expanded', String(open))
  dispatchEvent(new CustomEvent('quiet:flow-open', { detail: open }))
}

const mobileAgents = matchMedia(PHONE_QUERY)
function showAgents(): void {
  (document.getElementById('pages-panel') as HTMLDialogElement | null)?.close()
  if (mobileAgents.matches) agents.showModal()
  else agents.show()
}
mobileAgents.addEventListener('change', () => {
  if (!agents.open) return
  agents.close()
  showAgents()
})
$('open-agents').onclick = () => {
  if (agents.open) agents.close()
  else showAgents()
  $('open-agents').setAttribute('aria-expanded', String(agents.open))
}
agents.addEventListener('close', () => $('open-agents').setAttribute('aria-expanded', String(agents.open)))
addEventListener('quiet:agent-open', () => {
  if (!agents.open) showAgents()
  $('open-agents').setAttribute('aria-expanded', String(agents.open))
})
agents.onkeydown = (event) => {
  if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); agents.close(); $('open-agents').focus() }
}
$('toggle-flow').onclick = () => toggleFlow(flow.dataset.open !== 'true')
$('close-flow').onclick = () => { toggleFlow(false); $('toggle-flow').focus() }





$('new-chat').onclick = () => {
  if (leavingBotConfig(() => $('new-chat').click())) return
  dispatchEvent(new Event('quiet:new-chat'))
  showScreen('welcome')
  message.focus()
}
if (location.search === '' && location.hash === '' && !$('welcome').hidden && !isPhoneVersion()) message.focus()
addEventListener('quiet:show', (event) => showScreen((event as CustomEvent<(typeof screens)[number]>).detail))

let beforeHistory: { screen: (typeof screens)[number]; live: boolean } | null = null
let beforeStudio: { screen: (typeof screens)[number]; live: boolean } | null = null
function currentView(): { screen: (typeof screens)[number]; live: boolean } {
  return { screen: screens.find(screen => document.getElementById(screen)?.hidden === false) ?? 'welcome', live: (document.querySelector('.canvas') as HTMLElement).dataset.live === 'true' }
}
function leaveTo(back: { screen: (typeof screens)[number]; live: boolean }): void {
  showScreen(back.screen)
  if (back.live) dispatchEvent(new CustomEvent('quiet:open-terminal', { detail: { restore: true } }))
}
function enterStudio(): void {
  beforeStudio = currentView()
  showScreen('studio')
}
$('open-studio').onclick = () => {
  if (!$('studio').hidden) { const back = beforeStudio ?? { screen: 'welcome' as const, live: false }; beforeStudio = null; leaveTo(back); return }
  enterStudio()
}
addEventListener('quiet:studio-run', () => { toggleFlow(false); if ($('studio').hidden) enterStudio() })
addEventListener('quiet:flow-watch', () => toggleFlow(true))
function showHistory(): void {
  if (leavingBotConfig(showHistory)) return
  beforeHistory = currentView()
  closeDrawerOnPhone()
  showScreen('history')
  $('search').setAttribute('aria-pressed', 'true')
  $('chat-search').focus()
}
function leaveHistory(): void {
  const back = beforeHistory ?? { screen: 'welcome' as const, live: false }
  beforeHistory = null
  $('search').setAttribute('aria-pressed', 'false')
  closeDrawerOnPhone()
  leaveTo(back)
}
$('search').onclick = () => { if ($('history').hidden) showHistory(); else leaveHistory() }
$('toolbar-history').onclick = () => $('search').click()
$('toolbar-add').onclick = () => document.querySelector<HTMLElement>($('bots').hidden ? '#queue [data-act="add"]' : '#bots-new')?.click()
document.querySelector<HTMLElement>('.sb-top-new')!.onclick = () => $('new-chat').click()
document.getElementById('open-settings')?.addEventListener('click', () => ($('settings') as HTMLDialogElement).showModal())

const sidebarShell = $('sb-shell')
const sidebarOpen = (): boolean => !sidebarShell.classList.contains('collapsed')
const drawerCovers = (): boolean => isDrawerLayout() && sidebarOpen()
let focusBeforeDrawer: HTMLElement | null = null
function holdFocusInDrawer(): void {
  const covering = drawerCovers()
  document.querySelector('.canvas')?.toggleAttribute('inert', covering)
  if (covering) {
    focusBeforeDrawer = document.activeElement instanceof HTMLElement ? document.activeElement : null
    $('sidebar').querySelector<HTMLElement>('.sb-destinations button')?.focus()
    return
  }
  const opener = focusBeforeDrawer
  focusBeforeDrawer = null
  const active = document.activeElement
  if (opener?.isConnected && (active === null || active === document.body || $('sidebar').contains(active))) opener.focus()
}
function setSidebarOpen(open: boolean): void {
  const covered = drawerCovers()
  sidebarShell.classList.toggle('collapsed', !open)
  document.querySelectorAll('#phone-sessions, .chat-head-nav').forEach(toggle => toggle.setAttribute('aria-expanded', String(open)))
  if (covered !== drawerCovers()) holdFocusInDrawer()
  dispatchEvent(new Event('quiet:sidebar-toggle'))
}
onDrawerLayoutChange(() => {
  const canvas = document.querySelector('.canvas')
  if (drawerCovers() && canvas?.contains(document.activeElement)) setSidebarOpen(false)
  else canvas?.toggleAttribute('inert', drawerCovers())
})
document.querySelectorAll<HTMLElement>('[data-sidebar-toggle]').forEach(button => {
  button.onclick = () => setSidebarOpen(!sidebarOpen())
})
document.querySelector('.sb-destinations')?.addEventListener('click', (event) => {
  const row = (event.target as Element).closest<HTMLElement>('[data-proxy], [data-show]')
  if (!row) return
  event.stopPropagation()
  setSidebarOpen(false)
  if (row.dataset.proxy) $(row.dataset.proxy).click()
  else dispatchEvent(new CustomEvent('quiet:show', { detail: row.dataset.show }))
})
document.querySelector('.sb-foot')?.addEventListener('click', (event) => {
  const row = (event.target as Element).closest<HTMLElement>('[data-show]')
  if (row) dispatchEvent(new CustomEvent('quiet:show', { detail: row.dataset.show }))
})
closeSidebarOnPick()
initAccountMenu()
setSidebarOpen(rosterStartsOpen(isDrawerLayout(), new URL(location.href), isMobileLayout()))
const showMobileOnly = (): void => { for (const element of document.querySelectorAll<HTMLElement>('[data-mobile-only]')) element.hidden = !isMobileLayout() }
showMobileOnly()
onMobileLayoutChange(showMobileOnly)
document.querySelector('.canvas')?.toggleAttribute('inert', drawerCovers())
addEventListener('quiet:sidebar-open', (event) => setSidebarOpen((event as CustomEvent<boolean>).detail))
const closeDrawerOnPhone = (): void => { if (isDrawerLayout() && sidebarOpen()) setSidebarOpen(false) }
addEventListener('quiet:show', (event) => { if (!isBackground(event)) closeDrawerOnPhone() })
for (const opened of ['quiet:open-chat', 'quiet:open-turn', 'quiet:open-group', 'quiet:agent-open']) addEventListener(opened, closeDrawerOnPhone)
initScreenActions()
initBotChats()
document.querySelectorAll<HTMLElement>('[data-click]').forEach(button => {
  button.onclick = () => $(button.dataset.click ?? '').click()
})

addEventListener('quiet:history-painted', () => $('chat-search').dispatchEvent(new Event('input')))
$('chat-search').oninput = () => {
  const query = ($('chat-search') as HTMLInputElement).value.trim().toLowerCase()
  const items = [...document.querySelectorAll<HTMLElement>('#history .history-item')]
  const matches = (item: HTMLElement): boolean => (item.textContent ?? '').toLowerCase().includes(query)
  for (const item of items) {
    if (matches(item) === !item.hidden) continue
    if (matches(item)) reveal(item, true, 'top center')
    else fold(item)
  }
  $('no-results').hidden = items.some(matches)
}


;($('access-host') as HTMLInputElement).value = location.host
if (new URLSearchParams(location.search).get('screen') === 'studio') { history.replaceState(null, '', location.pathname); showScreen('studio') }

message.onkeydown = (event) => {
  if (enterIntent(event, false) !== 'send') return
  event.preventDefault()
  composer.requestSubmit()
}
message.oninput = () => growComposer(message)
const regrowComposer = (): void => { requestAnimationFrame(() => growComposer(message)) }
window.visualViewport?.addEventListener('resize', regrowComposer)
addEventListener('resize', regrowComposer)

document.querySelectorAll<HTMLElement>('[data-live]').forEach(button => {
  button.onclick = () => dispatchEvent(new CustomEvent('quiet:open-terminal', { detail: { restore: false } }))
})

function closeSidebarOnPick(): void {
  const holdOpen = (): boolean => document.querySelector('.sb-rename, .popover.row-menu') !== null
  const closable = (): boolean => isDrawerLayout() && sidebarOpen() && !holdOpen()
  $('sidebar').addEventListener('click', (event) => {
    if (closable() && (event.target as Element).closest('.sb-row:not([data-kind="preset"]), .sb-new, .sb-link, .acct-menu .row')) setSidebarOpen(false)
  })
  document.addEventListener('pointerdown', (event) => {
    if (closable() && !(event.target as Element).closest('#sidebar, [data-sidebar-toggle], [data-sidebar-sheet]')) setSidebarOpen(false)
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && closable()) setSidebarOpen(false)
  })
}

export {}
initViewportProbe()
