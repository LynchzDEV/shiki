import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Elysia } from 'elysia'

import { createApp, transpileClientModule } from '../server/index'
import { ShellPage } from '../server/views/shell'

let dir: string
let app: Elysia

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mc-shell-'))
  process.env.SKD_CONFIG_DIR = dir
  app = await createApp()
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(dir, { recursive: true, force: true })
})

describe('quiet shell', () => {
  test('/ renders the composer, toolbar controls and the usage card mount', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    for (const marker of ['id="composer"', 'id="new-chat"', 'id="bot-chip"', 'id="bot-menu"', 'id="bot-card"', 'id="recent-bots"', 'id="open-agents"', 'id="toggle-flow"', 'id="usage-track"', 'id="live-launch" class="access-dialog flat"', 'id="live-stage"', 'list="live-cwd-recents"', 'id="live-cwd-recents"','id="drop-stage"', 'id="term-park"', 'id="drop-over"', 'id="toast"', 'id="term-bar"', 'id="find-input"', 'id="backdrop"', 'id="motion"', 'id="messages"', 'id="queued"', 'id="team-card"', '/js/chat.js', 'id="history-list"', 'id="agents-count"', 'id="agent-reply"', 'id="studio"', 'id="studio-root"', '/js/studio.js', 'href="/quiet.css"', 'id="open-studio"', 'id="session-icon"', 'window.SKD_WORKSPACE_DIR=', 'id="flow-stage"', 'id="flow-banner"', 'id="flow-quick"', '/js/flow-drawer.js']) expect(markup).toContain(marker)
    for (const gone of ['id="project-chip"', 'id="project-menu"', 'id="chat-home"', 'home-candidates', 'id="chip-group"', 'id="model-chip"', 'id="mode-chip"', 'id="edit-chip"', 'id="model-menu"', 'id="show-history"', 'data-dialog="session"', 'id="session"', 'id="live-recents"', 'id="new-conversation"', 'id="rail', 'with-rail', 'Design preview', 'id="live-flow']) expect(markup).not.toContain(gone)
    expect(markup).not.toContain('id="tabs"')
    expect(markup).not.toContain('Design preview')
    expect(markup).not.toContain('./vendor/')
    for (const cdn of ['cdn.jsdelivr.net', 'fonts.googleapis.com']) expect(markup).not.toContain(cdn)
  })

  test('/ puts New chat, search and New terminal in the sidebar instead of the toolbar', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    for (const marker of ['id="sidebar"', 'id="new-chat"', 'id="search"', 'data-live', 'id="sidebar-list"', 'id="open-marketplace"']) expect(markup).toContain(marker)
    expect(markup).not.toContain('aria-label="Chats"')
    expect(markup).not.toContain('id="new-chat-menu"')
    expect(markup.indexOf('id="sidebar"')).toBeLessThan(markup.indexOf('<main class="canvas">'))
    expect(markup).toContain('<div class="sb-shell" id="sb-shell">')
  })

  test('the flow header has a back link before the menu, Pause and Stop as icon buttons, a divider, and no Studio button', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    expect(markup).not.toContain('id="flow-studio"')
    expect(markup).toContain('<button id="flow-back" class="text-button flow-back" type="button" hidden><svg aria-hidden="true"><use href="#back-icon"/></svg>All flows</button><select id="flow-runs"')
    expect(markup).toContain('<symbol id="stop-outline-icon" viewBox="0 0 20 20"><rect x="6" y="6" width="8" height="8" rx="1.5"/></symbol>')
    expect(markup).toContain('<button id="flow-save" class="pill flow-sm" type="button" hidden>Save as workflow</button><button id="flow-pause" class="round flow-icon-button" type="button" aria-label="Pause" title="Pause" hidden><svg aria-hidden="true"><use href="#pause-icon"/></svg></button><button id="flow-stop" class="round flow-icon-button flow-stop flow-confirm" type="button" aria-label="Stop" title="Stop" hidden><svg aria-hidden="true"><use href="#stop-icon"/></svg></button><span class="term-bar-sep flow-sep" hidden></span><button id="close-flow"')
    for (const symbol of ['pause-icon', 'play-icon', 'chevron-icon', 'back-icon']) expect(markup).toContain(`<symbol id="${symbol}"`)
  })

  test('the All flows list sits between the banner and the graph', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const at = (marker: string): number => markup.indexOf(marker)
    expect(at('<ol id="flow-rows" class="flow-rows" hidden></ol>')).toBeGreaterThan(at('id="flow-banner"'))
    expect(at('id="flow-rows"')).toBeLessThan(at('id="flow-stage"'))
  })

  test('on a narrow screen the flow actions wrap under the title and a row keeps its graph beside the name', async () => {
    const quiet = await Bun.file(join(import.meta.dir, '../public/quiet.css')).text()
    const narrow = [...quiet.matchAll(/@media \(max-width: 899px\) \{([^@]*)\n\}/g)].map(match => match[1]).join('\n')
    expect(narrow).toContain('.flow-actions { flex: 1 1 100%; flex-wrap: wrap; justify-content: flex-end; }')
    expect(narrow).toContain('.flow-row { grid-template-columns: minmax(0, 40%) minmax(0, 1fr) 16px; gap: 10px; }')
  })

  test('neumo-ui loads once, layered beneath quiet.css', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    expect(markup).not.toContain('href="/vendor/neumo-ui.css"')
    const quiet = await Bun.file(join(import.meta.dir, '../public/quiet.css')).text()
    expect(quiet.startsWith("@import url('/vendor/neumo-ui.css') layer(neumo);")).toBe(true)
  })

  test('the settings dialog states only true facts', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    expect(markup).toContain('<dialog id="settings" class="access-dialog" aria-labelledby="settings-title">')
    expect(markup).toContain('aria-label="Close settings"')
    expect(markup).not.toContain('<dialog id="access"')
    expect(markup).toContain('id="access-host"')
    for (const id of ['access-token', 'access-reveal', 'access-rotate', 'access-home', 'access-flow-approval']) expect(markup).toContain(`id="${id}"`)
    expect(markup).toContain('>Command prompts</span>')
    for (const mode of ['settings', 'never-ask']) expect(markup).toContain(`name="command-prompts" type="radio" value="${mode}"`)
    expect(markup).not.toContain('href="/settings"')
    for (const placeholder of ['127.0.0.1:3000', 'Not loaded in this preview', 'Rotate token']) expect(markup).not.toContain(placeholder)
  })

  test('the toolbar reads Studio, Flow, Agents and no longer holds motion or access', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const toolbar = markup.slice(markup.indexOf('<header class="toolbar">'), markup.indexOf('</header>', markup.indexOf('<header class="toolbar">')))
    const order = ['id="open-studio"', 'id="toggle-flow"', 'id="open-agents"'].map(marker => toolbar.indexOf(marker))
    expect(order.every(index => index > 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    for (const gone of ['id="motion"', 'data-dialog=', 'lock-icon']) expect(toolbar).not.toContain(gone)
  })

  test('Marketplace sits above the account row at the bottom of the open and collapsed sidebar; history is reached through search', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const foot = markup.slice(markup.indexOf('class="sb-foot"'), markup.indexOf('</div>', markup.indexOf('class="sb-foot"')))
    expect(foot.indexOf('id="open-marketplace"')).toBeGreaterThan(0)
    expect(foot.indexOf('id="open-account"')).toBeGreaterThan(foot.indexOf('id="open-marketplace"'))
    const strip = markup.slice(markup.indexOf('class="sb-strip"'), markup.indexOf('</aside>'))
    expect(strip.indexOf('data-account')).toBeGreaterThan(strip.indexOf('data-click="open-marketplace"'))
    expect(strip.indexOf('data-click="open-marketplace"')).toBeGreaterThan(0)
    expect(markup).not.toContain('all-history')
    expect(markup).not.toContain('data-dialog="settings"')
    expect(markup.match(/aria-haspopup="menu" aria-expanded="false" aria-label="Account"/g)).toHaveLength(2)
  })

  test('Settings holds the dark theme and background motion switches, and the theme applies before first paint', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const settings = markup.slice(markup.indexOf('<dialog id="settings"'), markup.indexOf('</dialog>', markup.indexOf('<dialog id="settings"')))
    expect(settings).toContain('<input id="theme-dark" type="checkbox" role="switch">Dark theme')
    expect(settings).toContain('<input id="motion" type="checkbox" role="switch">Background motion')
    const head = markup.slice(0, markup.indexOf('</head>'))
    expect(head.indexOf("localStorage.getItem('skd.theme')")).toBeGreaterThan(0)
    expect(head.indexOf("localStorage.getItem('skd.theme')")).toBeLessThan(head.indexOf('href="/quiet.css"'))
    expect(head.indexOf('skd.legacyCopied')).toBeGreaterThan(0)
    expect(head.indexOf('skd.legacyCopied')).toBeLessThan(head.indexOf("localStorage.getItem('skd.theme')"))
  })

  test('dark theme overrides the palette tokens on the root', async () => {
    const quiet = await Bun.file(join(import.meta.dir, '../public/quiet.css')).text()
    const dark = quiet.slice(quiet.indexOf(':root[data-theme="dark"] {'), quiet.indexOf('}', quiet.indexOf(':root[data-theme="dark"] {')))
    for (const token of ['color-scheme: dark', '--paper:', '--line:', '--muted:', '--text:', '--field:', '--hi:', '--nui-lights:', '--nui-shadows:', '--studio-dots:']) expect(dark).toContain(token)
  })

  test('the shell islands transpile', async () => {
    for (const island of ['shell', 'shell-composer', 'terminals', 'shell-activity', 'flow-drawer', 'usage-card', 'backdrop', 'chat', 'studio', 'access', 'plugins']) {
      const response = await app.handle(new Request(`http://localhost/js/${island}.js`))
      expect(response.status).toBe(200)
      expect((await response.text()).length).toBeGreaterThan(100)
    }
  })

  test('the old tab pages redirect home to the shell and never to a gate', async () => {
    const response = await app.handle(new Request('http://localhost/settings'))
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/')
  })
})

describe('queue screen', () => {
  test('/ has the Queue screen, its island and its icons', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    expect(markup).toContain('<section id="queue" class="studio" aria-label="Queue" hidden></section>')
    expect(markup).toContain('<script src="/js/queue.js" type="module" defer></script>')
    for (const symbol of ['q-grip', 'q-queue', 'q-clock']) expect(markup).toContain(`<symbol id="${symbol}"`)
  })
})

describe('attention delivery', () => {
  test('/ links the Shikidan favicon and the attention island', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    expect(markup).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">')
    expect(markup).toContain('<link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">')
    expect(markup).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">')
    expect(markup).not.toContain('href="data:,"')
    expect(markup).toContain('<script src="/js/attention.js" type="module" defer></script>')
  })

  test('/ puts the bell after Agents and the Waiting-on-you panel in the canvas', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    for (const marker of ['id="bell-icon"', 'id="open-attention"', 'aria-controls="attention"', 'id="attention-count"', '<section id="attention" class="nt-panel"', 'id="attention-list"', 'id="attention-empty"', 'id="attention-off"', 'id="attention-on"', 'id="attention-foot"', 'id="attention-mute"']) expect(markup).toContain(marker)
    expect(markup.indexOf('id="open-attention"')).toBeGreaterThan(markup.indexOf('id="open-agents"'))
    expect(markup.indexOf('id="open-attention"')).toBeLessThan(markup.indexOf('</header>'))
  })

  test('/sw.js serves the service worker with its click handler, and /favicon.svg serves the icon', async () => {
    const worker = await app.handle(new Request('http://localhost/sw.js'))
    expect(worker.status).toBe(200)
    expect(worker.headers.get('content-type')).toContain('javascript')
    const code = await worker.text()
    expect(code).toContain('notificationclick')
    expect(code).toContain('mc:open')
    const icon = await app.handle(new Request('http://localhost/favicon.svg'))
    expect(icon.status).toBe(200)
    const svg = await icon.text()
    expect(svg).toContain('<svg')
    expect(svg).toContain('data:image/png;base64,')
    expect(svg).not.toContain('m14 3 2.4 6.6')
  })
})

const pngHeader = async (response: Response): Promise<{ width: number; height: number; colorType: number }> => {
  const bytes = new DataView(await response.arrayBuffer())
  return { width: bytes.getUint32(16), height: bytes.getUint32(20), colorType: bytes.getUint8(25) }
}

describe('Shikidan logo', () => {
  test('the welcome heading is the wide logo, followed by the team question', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const welcome = markup.slice(markup.indexOf('<section id="welcome"'), markup.indexOf('</section>', markup.indexOf('<section id="welcome"')))
    expect(welcome).toContain('<h1 id="welcome-title" class="welcome-logo"><img src="/logo-wide.png" alt="Shikidan" width="440" height="165"></h1>')
    expect(welcome).toContain('<p>What should your team build today?</p>')
    expect(welcome).not.toContain('A little space to build.')
    expect(welcome).not.toContain('What would you like to work on?')
    expect(welcome).not.toContain('welcome-mark')
  })

  test('the sidebar top row, the closed rail and the phone top bar carry the plain stacked logo', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const top = markup.slice(markup.indexOf('<div class="sb-top">'), markup.indexOf('</div>', markup.indexOf('<div class="sb-top">')))
    expect(top.indexOf('<img class="sb-logo" src="/logo-stacked.png" alt="Shikidan">')).toBeGreaterThan(top.indexOf('data-sidebar-toggle'))
    expect(top.indexOf('<img class="sb-logo"')).toBeLessThan(top.indexOf('id="search"'))
    const strip = markup.slice(markup.indexOf('<div class="sb-strip">'))
    expect(strip.indexOf('<img class="sb-strip-logo" src="/logo-stacked.png" alt="Shikidan">')).toBeLessThan(strip.indexOf('data-sidebar-toggle'))
    expect(strip.indexOf('<img class="sb-strip-logo"')).toBeGreaterThan(-1)
    const phoneLogo = markup.indexOf('<img class="phone-logo" src="/logo-stacked.png" alt="Shikidan">')
    expect(phoneLogo).toBeGreaterThan(markup.indexOf('id="phone-sessions"'))
    expect(phoneLogo).toBeLessThan(markup.indexOf('<nav aria-label="Session activity" data-admin>'))
  })

  test('replies carry the S mark where the sparkle was; the sparkle stays as the AI icon elsewhere', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    expect(markup).toContain('<span class="avatar"><img src="/logo-s.png" alt=""></span>')
    expect(markup).not.toContain('<span class="avatar"><svg><use href="#spark-icon"/></svg></span>')
    expect(markup).toContain('<button type="button" class="sb-link" data-proxy="open-studio"><svg><use href="#roster-studio"/></svg>Studio</button>')
  })

  test('every logo file is served as a PNG', async () => {
    await app.modules
    for (const path of ['/logo-wide.png', '/logo-stacked.png', '/logo-s.png', '/favicon-32.png', '/apple-touch-icon.png']) {
      const response = await app.handle(new Request(`http://localhost${path}`))
      expect(`${path} ${response.status} ${response.headers.get('content-type')}`).toBe(`${path} 200 image/png`)
    }
  })

  test('the iPhone icon is a 180x180 opaque PNG, since iPhone paints transparency black', async () => {
    await app.modules
    expect(await pngHeader(await app.handle(new Request('http://localhost/apple-touch-icon.png')))).toEqual({ width: 180, height: 180, colorType: 2 })
  })

  test('the PNG tab icon is 32x32', async () => {
    await app.modules
    const { width, height } = await pngHeader(await app.handle(new Request('http://localhost/favicon-32.png')))
    expect({ width, height }).toEqual({ width: 32, height: 32 })
  })
})

describe('phone sessions drawer', () => {
  test('the toolbar starts with a Sessions button that toggles the sidebar and carries the waiting count', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const toolbar = markup.slice(markup.indexOf('<header class="toolbar">'), markup.indexOf('</header>', markup.indexOf('<header class="toolbar">')))
    expect(toolbar.indexOf('id="phone-sessions"')).toBeLessThan(toolbar.indexOf('id="open-studio"'))
    expect(toolbar).toContain('id="phone-sessions" class="round phone-nav" data-sidebar-toggle aria-label="Sessions" aria-controls="sidebar" aria-expanded="false"')
    expect(toolbar).toContain('<span class="count" data-waiting-count hidden></span>')
    expect(toolbar).toContain('<button type="button" id="screen-actions" class="round phone-nav" data-admin aria-label="More" aria-haspopup="menu" aria-expanded="false"')
    expect(toolbar.indexOf('id="screen-actions"')).toBeGreaterThan(toolbar.indexOf('</nav>'))
  })

  test('the drawer opens with Waiting, Queue, Flow, Agents and Studio rows, plus History only on the mobile layout', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const nav = markup.slice(markup.indexOf('<nav class="sb-destinations"'), markup.indexOf('</nav>', markup.indexOf('<nav class="sb-destinations"')))
    expect(markup.indexOf('<nav class="sb-destinations" aria-label="Go to" data-admin>')).toBeGreaterThan(markup.indexOf('<div class="sb-open">'))
    expect([...nav.matchAll(/data-proxy="([^"]+)"/g)].map(match => match[1])).toEqual(['open-attention', 'toggle-flow', 'open-agents', 'open-studio', 'search'])
    expect(nav.match(/data-show="queue"/g)).toHaveLength(1)
    expect(nav).toContain('data-proxy="search" data-mobile-only hidden')
    expect(nav.indexOf('data-show="queue"')).toBeLessThan(nav.indexOf('data-proxy="toggle-flow"'))
    expect(nav).toContain('data-waiting-count')
  })
})

describe('composer on touch layouts', () => {
  test('a touch-only paperclip sits before Send with a hidden multi-file picker', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    expect(markup).toContain('<button type="button" id="attach-files" class="round touch-only" aria-label="Attach files" title="Attach files">')
    expect(markup).toContain('<input type="file" multiple id="attach-input" hidden>')
    expect(markup.indexOf('id="attach-files"')).toBeLessThan(markup.indexOf('class="round send"'))
  })
})

describe('phone held sideways', () => {
  const termBar = (markup: string): string => markup.slice(markup.indexOf('<template id="term-bar">'), markup.indexOf('</template>', markup.indexOf('<template id="term-bar">')))

  test('the terminal bar carries Sessions before the name and Flow, bell, Keyboard, Attach and ⋯ after Find', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const bar = termBar(markup)
    const order = ['data-sidebar-sheet', 'class="term-bar-logo"', 'class="term-bar-name"', 'class="term-bar-status"', 'class="term-bar-find"', 'data-click="toggle-flow"', 'data-click="open-attention"', 'data-keyboard', 'data-attach', 'data-term-menu'].map(marker => bar.indexOf(marker))
    expect(order.every(index => index > 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(bar.match(/class="sb-icon term-bar-mobile"/g)).toHaveLength(6)
    expect(bar).toContain('data-term-menu aria-label="Terminal actions" aria-haspopup="menu" aria-expanded="false"')
    expect(bar).toContain('data-attach aria-label="Attach files"')
    expect(markup).toContain('<input type="file" multiple id="term-attach-input" hidden>')
    expect(markup).toContain('<symbol id="clip-icon"')
    expect(bar).toContain('aria-label="Keyboard" aria-pressed="false"')
    expect(markup).toContain('<symbol id="keyboard-icon"')
  })

  test('the key row reads Esc, Tab, Ctrl, Ctrl-C, scroll up, scroll down, left, right, Enter, Paste', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const row = markup.slice(markup.indexOf('<div id="key-row"'), markup.indexOf('</div>', markup.indexOf('<div id="key-row"')))
    expect(row).toContain('class="key-row" role="toolbar" aria-label="Terminal keys"')
    const keys = [...row.matchAll(/data-key="([^"]+)"/g)].map(match => match[1])
    expect(keys).toEqual(['esc', 'tab', 'ctrl', 'ctrl-c', 'scroll-up', 'scroll-down', 'left', 'right', 'enter', 'paste'])
    expect(row).toContain('data-key="ctrl" aria-pressed="false"')
    expect(markup.indexOf('<div id="key-row"')).toBeGreaterThan(markup.indexOf('id="drop-stage"'))
    expect(markup.indexOf('<div id="key-row"')).toBeLessThan(markup.indexOf('id="term-park"'))
  })

  test('the Back to live pill starts hidden inside the terminal stage', async () => {
    const markup = await (await app.handle(new Request('http://localhost/'))).text()
    const stage = markup.slice(markup.indexOf('id="drop-stage"'), markup.indexOf('id="term-park"'))
    expect(stage).toContain('<button type="button" id="live-jump" class="live-jump" hidden></button>')
  })
})

test('the page runs one copy of the sidebar, so its drag and menu state is not split', async () => {
  const markup = await (await app.handle(new Request('http://localhost/'))).text()
  const scripts = [...markup.matchAll(/<script src="\/js\/([\w-]+\.js)"/g)].map(match => match[1]!)
  const bundles = await Promise.all(scripts.map(async name => [name, await transpileClientModule(name)] as const))
  expect(bundles.filter(([, code]) => code?.includes('/api/roster')).map(([name]) => name)).toEqual(['shell.js'])
}, 60_000)

describe('drawer footer Settings button', () => {
  const viewer = (role: 'admin' | 'biz'): Parameters<typeof ShellPage>[0]['viewer'] => ({ teamMode: true, role, user: { id: 'u-1', name: 'Mai Tanaka', email: 'mai@kumo.co' }, terminal: false, listen: '127.0.0.1:7777' })

  test('is rendered, mobile-only and hidden at first, for admins only, since Settings is an admin entry', () => {
    expect(ShellPage({ workspaceDir: '/work', viewer: viewer('admin') })).toContain('id="open-settings" class="sb-link" data-mobile-only hidden')
    expect(ShellPage({ workspaceDir: '/work', viewer: viewer('biz') })).not.toContain('id="open-settings"')
  })
})
