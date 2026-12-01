import { listed, plural, roleNames, strings, text } from './bot-fields'
import { newReposLines, type MemberRole } from '../server/project-access-wording'
import { basename, icon, readFeed, spirit, tag, type BotLook } from './bot-picker'
import { getJson, openChatHome, postJson, putJson, readArray, readRecord, type ApiResult, type JsonRecord } from './shared'

export type ProjectInfo = { id: string; name: string; description: string; repos: string[]; missing: string[]; bots: Array<{ id: string; name: string }>; roles: string[] }
type FoundRepo = { name: string; path: string }
type Start = { view: 'list' } | { view: 'form'; project: ProjectInfo | null }
type Change = { saved: ProjectInfo } | { removed: string }

const DESCRIPTION_MAX = 200
const SAVE_FAILED = 'Couldn’t save. Your changes are kept.'

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const dialog = $<HTMLDialogElement>('projects')
const confirmDialog = $<HTMLDialogElement>('project-confirm')
const nameInput = $<HTMLInputElement>('project-name')
const descriptionInput = $<HTMLTextAreaElement>('project-description')
const saveButton = $<HTMLButtonElement>('projects-save')
const banner = $('projects-banner')

let projects: ProjectInfo[] | null = null
let listFailed = false
let looks = new Map<string, BotLook>()
let found: FoundRepo[] | null = null
let home: string | null = null
let truncated = false
let view: Start['view'] = 'list'
let fromList = false
let editing: ProjectInfo | null = null
let ticked: string[] = []
let nameError = ''
let saving = false
let opened = 0
let notify: (change: Change) => void = () => {}

function readProject(entry: JsonRecord): ProjectInfo | null {
  if (typeof entry.id !== 'string' || typeof entry.name !== 'string') return null
  const bots = readArray(entry.bots).flatMap(bot => typeof bot.id === 'string' && typeof bot.name === 'string' ? [{ id: bot.id, name: bot.name }] : [])
  return { id: entry.id, name: entry.name, description: text(entry.description), repos: strings(entry.repos), missing: strings(entry.missing), bots, roles: strings(entry.roles) }
}

export function readProjectList(data: unknown): ProjectInfo[] {
  return readArray(readRecord(data).projects).flatMap(entry => readProject(entry) ?? [])
}

function button(className: string, label: string, run: () => void): HTMLButtonElement {
  const element = tag('button', className, label)
  element.type = 'button'
  element.onclick = run
  return element
}

function check(label: string, on: boolean, run: () => void): HTMLButtonElement {
  const box = tag('span', 'cfg-box')
  if (on) box.innerHTML = icon('check-icon')
  const element = button('cfg-project', '', run)
  element.append(box, label)
  element.setAttribute('aria-pressed', String(on))
  return element
}

const repoLabel = (path: string): string => found?.find(repo => repo.path === path)?.name ?? basename(path)

function candidates(): string[] {
  const paths = new Set([...(found ?? []).map(repo => repo.path), ...(editing?.repos ?? []), ...ticked])
  return [...paths].sort((a, b) => repoLabel(a).localeCompare(repoLabel(b)))
}

function projectRow(project: ProjectInfo): HTMLElement {
  const row = tag('div', 'projects-row')
  const repos = tag('span', 'ta-projects')
  repos.append(...project.repos.map(path => {
    const chip = tag('span', 'ta-project')
    chip.innerHTML = icon('folder-icon')
    chip.append(repoLabel(path))
    return chip
  }))
  const actions = tag('span', 'cfg-project-actions')
  actions.append(button('cfg-link', 'Edit', () => openForm(project, true)), button('cfg-link', 'Remove', () => void remove(project)))
  row.append(tag('strong', '', project.name), ...(project.description === '' ? [] : [tag('span', 'cfg-hint', project.description)]), repos, tag('span', 'cfg-hint', `Used by ${plural(project.bots.length, 'bot')}`), actions)
  return row
}

function paintList(): void {
  const list = $('projects-list')
  if (listFailed) list.replaceChildren(tag('span', 'cfg-empty', 'Couldn’t load projects. Close this and try again.'))
  else if (projects === null) list.replaceChildren()
  else if (projects.length === 0) list.replaceChildren(tag('span', 'cfg-empty', 'No projects yet.'))
  else list.replaceChildren(...projects.map(projectRow))
}

function repoNote(): Array<Node | string> {
  if (found === null) return ['Looking for repos…']
  if (home === null) return ['Set Chat home in Settings to find your repos. ', button('text-button', 'Open Chat home', () => { dialog.close(); openChatHome() })]
  if (found.length === 0) return ['No repos found in Chat home.']
  return truncated ? ['Showing the repos found so far.'] : []
}

function paintForm(): void {
  $('project-name-error').hidden = nameError === ''
  $('project-name-error').textContent = nameError
  if (nameError === '') nameInput.removeAttribute('aria-invalid')
  else nameInput.setAttribute('aria-invalid', 'true')
  $('project-description-count').textContent = `Bots read this to tell projects apart. ${descriptionInput.value.length}/${DESCRIPTION_MAX}`
  $('project-repos').replaceChildren(...candidates().map(path => {
    const on = ticked.includes(path)
    const gone = editing?.missing.includes(path) === true
    const chip = check(repoLabel(path), on, () => { ticked = on ? ticked.filter(entry => entry !== path) : [...ticked, path]; paint() })
    chip.disabled = gone && !on
    if (gone) chip.replaceChildren(chip.firstChild!, tag('s', '', repoLabel(path)), tag('span', 'cfg-gone', 'No longer exists'))
    return chip
  }))
  const note = repoNote()
  $('project-repos-note').replaceChildren(...note)
  $('project-repos-note').hidden = note.length === 0
}

function paint(): void {
  const form = view === 'form'
  $('projects-list').hidden = form
  $('projects-form').hidden = !form
  ;(form ? $('projects-form') : $('projects-list')).prepend(banner)
  $('projects-title').textContent = !form ? 'Projects' : editing === null ? 'New project' : 'Edit project'
  $('projects-back').hidden = !(form && fromList)
  saveButton.textContent = form ? 'Save project' : 'New project'
  saveButton.disabled = form && (saving || nameInput.value.trim() === '' || ticked.length === 0)
  if (form) paintForm()
  else paintList()
}

function showBanner(message: string): void {
  banner.textContent = message
  banner.hidden = false
}

function openForm(project: ProjectInfo | null, opener: boolean): void {
  view = 'form'
  fromList = opener
  editing = project
  ticked = [...(project?.repos ?? [])]
  nameInput.value = project?.name ?? ''
  descriptionInput.value = project?.description ?? ''
  nameError = ''
  banner.hidden = true
  paint()
  nameInput.focus()
}

function showList(): void {
  view = 'list'
  editing = null
  banner.hidden = true
  paint()
}

function botRow(bot: { id: string; name: string }): HTMLElement {
  const look = looks.get(bot.id)
  const row = tag('div', 'cfg-confirm-row')
  row.append(look ? spirit(look, 22) : tag('span', ''), tag('span', '', bot.name))
  return row
}

function confirmFirst(head: string, body: string, bots: ProjectInfo['bots'], go: string, danger: boolean): Promise<boolean> {
  $('project-confirm-head').textContent = head
  $('project-confirm-body').textContent = body
  confirmDialog.querySelector('.cfg-confirm-list')!.replaceChildren(...bots.map(botRow))
  const goButton = $<HTMLButtonElement>('project-confirm-go')
  goButton.textContent = go
  goButton.className = danger ? 'cfg-confirm-danger' : 'cfg-confirm-primary'
  return new Promise(resolve => {
    let answer = false
    goButton.onclick = () => { answer = true; confirmDialog.close() }
    $('project-confirm-cancel').onclick = () => confirmDialog.close()
    confirmDialog.addEventListener('close', () => resolve(answer), { once: true })
    confirmDialog.showModal()
    goButton.focus()
  })
}

async function remove(project: ProjectInfo): Promise<void> {
  if (project.bots.length > 0 || project.roles.length > 0) {
    const body = [
      ...(project.bots.length > 0 ? ['These bots stop reading its repos from their next message. Their past chats don’t change.'] : []),
      ...(project.roles.length > 0 ? [`${roleNames(project.roles)} can no longer read it.`] : []),
    ].join(' ')
    if (!(await confirmFirst(`Remove ${project.name}?`, body, project.bots, 'Remove project', true))) return
  }
  const ok = await fetch(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' }).then(response => response.ok || response.status === 404, () => false)
  if (!ok) { showBanner('Couldn’t remove. Try again.'); return }
  projects = (projects ?? []).filter(entry => entry.id !== project.id)
  notify({ removed: project.id })
  paint()
}

async function save(): Promise<void> {
  if (view === 'list') { openForm(null, true); return }
  if (saveButton.disabled) return
  const before = editing
  const repos = candidates().filter(path => ticked.includes(path))
  const added = before === null ? [] : repos.filter(path => !before.repos.includes(path))
  if (before !== null && added.length > 0 && (before.bots.length > 0 || before.roles.length > 0)) {
    const body = [`They can read ${listed(added.map(repoLabel))} from their next message.`, ...newReposLines({ bots: [], roles: before.roles as MemberRole[] })].join(' ')
    if (!(await confirmFirst('Give these bots the new repos?', body, before.bots, 'Save project', false))) return
  }
  saving = true
  banner.hidden = true
  paint()
  const payload = { name: nameInput.value.trim(), description: descriptionInput.value, repos }
  const result: ApiResult = before === null ? await postJson('/api/projects', payload) : await putJson(`/api/projects/${encodeURIComponent(before.id)}`, payload)
  saving = false
  const project = result.ok ? readProject(readRecord(result.data.project)) : null
  if (project !== null) {
    const saved = { ...project, missing: (before?.missing ?? []).filter(path => project.repos.includes(path)), bots: before?.bots ?? [], roles: before?.roles ?? [] }
    projects = projects === null ? null : [...projects.filter(entry => entry.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    notify({ saved })
    if (fromList) showList()
    else dialog.close()
    return
  }
  if (result.data.field === 'name' && typeof result.data.error === 'string') {
    nameError = result.data.error
    paint()
    nameInput.focus()
    return
  }
  showBanner(result.status === 400 && typeof result.data.error === 'string' ? result.data.error : SAVE_FAILED)
  paint()
}

async function load(generation: number): Promise<void> {
  const [list, feed] = await Promise.all([getJson('/api/projects'), getJson('/api/bots')])
  if (generation !== opened) return
  listFailed = !list.ok
  projects = list.ok ? readProjectList(list.data) : []
  looks = new Map((readFeed(feed.data)?.bots ?? []).map(bot => [bot.id, bot.look]))
  paint()
}

async function loadRepos(generation: number): Promise<void> {
  const result = await getJson('/api/projects/repos')
  if (generation !== opened) return
  home = typeof result.data.home === 'string' ? result.data.home : null
  found = readArray(result.data.repos).flatMap(repo => typeof repo.name === 'string' && typeof repo.path === 'string' ? [{ name: repo.name, path: repo.path }] : [])
  truncated = result.data.truncated === true
  paint()
}

export function openProjectsDialog(start: Start, onChange: (change: Change) => void): void {
  const generation = ++opened
  notify = onChange
  projects = null
  listFailed = false
  found = null
  home = null
  truncated = false
  saving = false
  if (start.view === 'form') openForm(start.project, false)
  else showList()
  dialog.showModal()
  if (start.view === 'form') nameInput.focus()
  void load(generation)
  void loadRepos(generation)
}

nameInput.addEventListener('input', () => { nameError = ''; paint() })
descriptionInput.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) event.preventDefault() })
descriptionInput.addEventListener('input', () => {
  if (descriptionInput.value.includes('\n')) descriptionInput.value = descriptionInput.value.replace(/\s*\n\s*/g, ' ')
  paint()
})
$('projects-form-shell').addEventListener('submit', (event) => { event.preventDefault(); void save() })
saveButton.onclick = () => void save()
$('projects-back').onclick = showList
$('projects-close').onclick = () => dialog.close()
$('projects-cancel').onclick = () => dialog.close()
