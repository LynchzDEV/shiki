import type { DockviewApi, GroupPanelPartInitParameters, IContentRenderer, ITabRenderer, SerializedDockview, TabPartInitParameters } from 'dockview-core'
import { createDockview, themeLight } from 'dockview-core/dist/dockview-core.js'
import { MORPH_MS, settleIn } from './morph'
import { dividerPair } from './terminal-state'
import { chatOfPane, type PaneHeader } from './chat-split'

export type { PaneHeader } from './chat-split'

function withPaneMotion(root: Element | null, change: () => void): void {
  root?.classList.add('panes-morph')
  change()
  setTimeout(() => root?.classList.remove('panes-morph'), MORPH_MS + 80)
}

export type PaneDirection = 'right' | 'below'
export type Panes = {
  show(id: string, host: HTMLElement, header: PaneHeader): void
  split(id: string, host: HTMLElement, header: PaneHeader, direction: PaneDirection, reference?: string): void
  hide(id: string): void
  clear(): void
  focus(id: string): void
  retitle(id: string, header: PaneHeader): void
  header(id: string): PaneHeader | null
  shown(): string[]
  active(): string | null
  maximize(id: string | null): void
  save(): SerializedDockview
  load(layout: SerializedDockview): void
  onHide(callback: (id: string) => void): void
  onActive(callback: (id: string) => void): void
  onLayout(callback: () => void): void
}
type PaneParams = { header: PaneHeader }

class Content implements IContentRenderer {
  readonly element = document.createElement('div')
  constructor(private readonly host: () => HTMLElement | undefined) { this.element.className = 'pane-content' }
  init(_parameters: GroupPanelPartInitParameters): void {
    const host = this.host()
    if (host) this.element.append(host)
  }
}

class Tab implements ITabRenderer {
  readonly element = document.createElement('div')
  private readonly logo = document.createElement('img')
  private face: HTMLElement | null = null
  private readonly title = document.createElement('span')
  private readonly caption = document.createElement('small')
  constructor() {
    this.element.className = 'pane-head'
    this.logo.className = 'logo'
    this.logo.alt = ''
    this.title.className = 'pane-title'
    this.element.append(this.logo, this.title, this.caption)
  }
  init(parameters: TabPartInitParameters): void {
    this.paint((parameters.params as PaneParams).header)
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'round close-split'
    close.setAttribute('aria-label', 'Close this pane')
    close.insertAdjacentHTML('afterbegin', '<svg><use href="#close-icon"/></svg>')
    close.onclick = (event) => { event.stopPropagation(); if (parameters.containerApi.panels.length > 1) withPaneMotion(this.element.closest('[data-single]'), () => parameters.api.close()) }
    this.element.append(close)
  }
  paint(header: PaneHeader): void {
    this.face?.remove()
    this.face = null
    this.logo.hidden = header.face !== undefined
    if (header.face) {
      const face = document.createElement('shiki-spirit')
      for (const [name, value] of Object.entries({ kind: header.face.kind, palette: header.face.palette, size: '18', calm: '1', 'aria-hidden': 'true' })) face.setAttribute(name, value)
      this.face = face
      this.logo.before(face)
    } else this.logo.src = header.logo ?? ''
    this.title.textContent = header.title
    this.caption.textContent = header.caption
  }
}

export function createPanes(root: HTMLElement, hostFor: (id: string) => HTMLElement | undefined = () => undefined): Panes {
  const tabs = new Map<string, Tab>()
  const hosts = new Map<string, HTMLElement>()
  const api: DockviewApi = createDockview(root, {
    className: 'skd-panes',
    theme: { ...themeLight, gap: 14 },
    disableDnd: true,
    hideBorders: true,
    singleTabMode: 'fullwidth',
    createComponent: (options) => new Content(() => hosts.get(options.id) ?? hostFor(options.id)),
    createTabComponent: (options) => { const tab = new Tab(); tabs.set(options.id, tab); return tab },
  })
  const paintSingle = (): void => { root.dataset.single = String(api.panels.length <= 1) }
  api.onDidAddPanel(paintSingle)
  api.onDidRemovePanel(panel => { hosts.delete(panel.id); paintSingle() })
  paintSingle()
  const layout = (): void => { if (root.clientWidth > 0 && root.clientHeight > 0) api.layout(root.clientWidth, root.clientHeight) }
  new ResizeObserver(layout).observe(root)
  root.addEventListener('dblclick', (event) => {
    const divider = (event.target as Element).closest('.dv-sash')
    if (!divider) return
    const groups = api.groups
    const pair = dividerPair(divider.getBoundingClientRect(), groups.map(group => group.element.getBoundingClientRect()))
    if (!pair) return
    const target = groups[pair.before].api
    const half = Math.round((target[pair.axis] + groups[pair.after].api[pair.axis]) / 2)
    const resize = (size: number) => target.setSize(pair.axis === 'width' ? { width: size } : { height: size })
    resize(half)
    // dockview's setSize includes this pane's share of the gap; api.width/height leave it out
    resize(half + half - target[pair.axis])
  })
  layout()
  const add = (id: string, host: HTMLElement, header: PaneHeader, position?: { referencePanel: string; direction: PaneDirection | 'within' }) => {
    hosts.set(id, host)
    // a chat pane is an iframe: moving it in the DOM would reload it, so it stays in dockview's overlay
    const renderer = chatOfPane(id) === null ? {} : { renderer: 'always' as const }
    const panel = api.addPanel<PaneParams>({ id, component: 'terminal', tabComponent: 'terminal', title: header.title, params: { header }, ...renderer, ...(position ? { position } : {}) })
    panel.api.setActive()
  }
  return {
    show(id, host, header) {
      const existing = api.getPanel(id)
      if (existing) { existing.api.setActive(); return }
      const current = api.activePanel
      if (!current || api.panels.length <= 1) { api.closeAllGroups(); add(id, host, header); return }
      add(id, host, header, { referencePanel: current.id, direction: 'within' })
      current.api.close()
    },
    split(id, host, header, direction, referenceId) {
      if (api.getPanel(id)) return
      const reference = (referenceId === undefined ? undefined : api.getPanel(referenceId)) ?? api.activePanel ?? api.panels[0]
      if (!reference) { add(id, host, header); return }
      withPaneMotion(root, () => add(id, host, header, { referencePanel: reference.id, direction }))
      settleIn(host)
    },
    hide(id) { if (api.panels.length > 1) withPaneMotion(root, () => api.getPanel(id)?.api.close()) },
    clear() { api.clear() },
    focus(id) { api.getPanel(id)?.api.setActive() },
    retitle(id, header) {
      const panel = api.getPanel(id)
      if (!panel) return
      panel.api.setTitle(header.title)
      panel.api.updateParameters({ header })
      tabs.get(id)?.paint(header)
    },
    header: (id) => (api.getPanel(id)?.params as PaneParams | undefined)?.header ?? null,
    shown: () => api.panels.map(panel => panel.id),
    active: () => api.activePanel?.id ?? null,
    maximize(id) {
      const panel = id === null ? undefined : api.getPanel(id)
      if (panel) api.maximizeGroup(panel)
      else if (api.hasMaximizedGroup()) api.exitMaximizedGroup()
    },
    save: () => api.toJSON(),
    load(saved) { api.fromJSON(saved) },
    onHide(callback) { api.onDidRemovePanel(panel => { tabs.delete(panel.id); callback(panel.id) }) },
    onActive(callback) { api.onDidActivePanelChange(event => { if (event.panel) callback(event.panel.id) }) },
    onLayout(callback) { api.onDidLayoutChange(callback) },
  }
}
