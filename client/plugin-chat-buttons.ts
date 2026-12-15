import { createPluginWindow, type PluginWindow } from './plugins/plugin-window'
import type { InstalledPlugin } from './plugins/types'
import { chatPluginButtons, record, type ChatPluginButton } from './plugin-apps'
import { getJson } from './shared'

type Scope = { bot: string | null; group: string | null } | null

let holder: HTMLElement | null = null
let shownBot: string | null = null
let windows: PluginWindow[] = []

function iconOf(plugin: ChatPluginButton): HTMLElement {
  const mark = document.createElement('span')
  mark.className = 'chat-plugin-icon'
  mark.setAttribute('aria-hidden', 'true')
  if (plugin.icon === undefined) mark.innerHTML = '<svg><use href="#auto-icon"/></svg>'
  else mark.style.setProperty('--icon', `url("/api/plugins/${encodeURIComponent(plugin.id)}/icon")`)
  return mark
}

function pluginButton(plugin: ChatPluginButton, installed: InstalledPlugin): HTMLElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'chat-chats-button chat-plugin-button'
  button.title = plugin.name
  button.setAttribute('aria-label', plugin.name)
  button.setAttribute('aria-expanded', 'false')
  const dot = document.createElement('span')
  dot.className = 'chat-plugin-dot'
  dot.hidden = true
  button.append(iconOf(plugin), dot)
  const pluginWindow = createPluginWindow(installed, (badge) => {
    dot.hidden = badge === null
    if (badge !== null) dot.dataset.badge = badge
  }, (open) => button.setAttribute('aria-expanded', String(open)))
  windows.push(pluginWindow)
  button.onclick = () => pluginWindow.toggle(button)
  return button
}

function paint(buttons: ChatPluginButton[], installed: readonly InstalledPlugin[]): void {
  for (const pluginWindow of windows) pluginWindow.remove()
  windows = []
  if (holder === null) {
    const headMore = document.querySelector('#chat-head .chat-head-more')
    if (headMore === null) return
    holder = document.createElement('span')
    holder.className = 'chat-plugins'
    headMore.before(holder)
  }
  holder.replaceChildren(...buttons.flatMap((plugin) => {
    const match = installed.find(entry => entry.id === plugin.id)
    return match === undefined ? [] : [pluginButton(plugin, match)]
  }))
}

async function load(bot: string): Promise<void> {
  const [bots, plugins] = await Promise.all([getJson('/api/bots'), getJson('/api/plugins')])
  if (shownBot !== bot || !bots.ok || !plugins.ok) return
  const list = Array.isArray(bots.data.bots) ? bots.data.bots as unknown[] : []
  const apps = list.map(record).find(entry => entry?.id === bot)?.apps
  const installed = Array.isArray(plugins.data.plugins) ? plugins.data.plugins as InstalledPlugin[] : []
  paint(chatPluginButtons(apps, installed), installed)
}

export function initChatPluginButtons(): void {
  addEventListener('quiet:show', (event) => { if ((event as CustomEvent<string>).detail !== 'conversation') for (const pluginWindow of windows) pluginWindow.close() })
  addEventListener('quiet:chat-scope', (event) => {
    const scope = (event as CustomEvent<Scope>).detail
    const bot = scope === null || scope.group !== null ? null : scope.bot
    if (bot === shownBot) return
    shownBot = bot
    paint([], [])
    if (bot !== null) void load(bot)
  })
}
