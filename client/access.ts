import { confirmButton } from './confirm-button'
import { morph, rollText } from './morph'
import { errorText, getJson, postJson, putJson } from './shared'
import { isDarkTheme, setDarkTheme } from './theme'

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const MASK = '••••••••••••'
const COPIED_MS = 1600
const dialog = $('settings') as HTMLDialogElement
const token = $('access-token') as HTMLInputElement
const tokenButton = $('access-reveal') as HTMLButtonElement
const rotate = $('access-rotate') as HTMLButtonElement
const home = $('access-home') as HTMLInputElement
const homeForm = $('access-home-form') as HTMLFormElement
const homeNote = $('access-home-note')
const tokenNote = $('access-token-note')
const commandPromptsUrl = '/api/chat/command-prompts'
const commandSettings = $('access-command-settings') as HTMLInputElement
const commandNeverAsk = $('access-command-never-ask') as HTMLInputElement
const commandSettingsLabel = $('access-command-settings-label')
const commandPromptsNote = $('access-command-prompts-note')
let commandMode = 'settings'
let savingCommandPrompts = false
const flowApproval = $('access-flow-approval') as HTMLInputElement
const flowNote = $('access-flow-note')
const themeDark = $('theme-dark') as HTMLInputElement
let copiedTimer = 0

function label(text: string, copied = false): void {
  morph(tokenButton, () => { tokenButton.textContent = text; tokenButton.classList.toggle('copied', copied) })
}

function hideToken(): void {
  clearTimeout(copiedTimer)
  token.value = MASK
  tokenButton.dataset.mode = 'reveal'
  tokenButton.textContent = 'Reveal'
  tokenButton.classList.remove('copied')
}

function showToken(value: string): void {
  token.value = value
  token.animate?.([{ opacity: .2, filter: 'blur(2px)' }, { opacity: 1, filter: 'none' }], { duration: 240, easing: 'cubic-bezier(.2, .8, .2, 1)' })
  tokenButton.dataset.mode = 'copy'
  label('Copy')
}

async function loadHome(): Promise<void> {
  const result = await getJson('/api/chat/home')
  if (!result.ok) { rollText(homeNote, errorText(result)); return }
  if (result.data.ok === true) { home.value = String(result.data.path); rollText(homeNote, result.data.source === 'config' ? 'Set by you.' : 'Worked out from your projects.'); return }
  home.value = ''
  rollText(homeNote, 'Not set yet. Type the folder that holds your projects.')
}

async function revealToken(): Promise<void> {
  rollText(tokenNote, '')
  const result = await postJson('/api/secrets/api-token/reveal', {})
  if (!result.ok) { rollText(tokenNote, errorText(result)); return }
  showToken(String(result.data.apiToken))
}

async function copyToken(): Promise<void> {
  try { await navigator.clipboard.writeText(token.value) } catch { token.select(); rollText(tokenNote, 'Press ⌘C to copy.'); return }
  clearTimeout(copiedTimer)
  label('✓ Copied', true)
  copiedTimer = window.setTimeout(() => label('Copy'), COPIED_MS)
}

tokenButton.onclick = () => void (tokenButton.dataset.mode === 'copy' ? copyToken() : revealToken())

confirmButton(rotate, 'Make new token', async () => {
  const result = await postJson('/api/secrets/api-token/rotate', {})
  if (!result.ok) { rollText(tokenNote, errorText(result)); return }
  showToken(String(result.data.apiToken))
  rollText(tokenNote, 'New token. Scripts using the old one stop working.')
})

homeForm.onsubmit = async (event) => {
  event.preventDefault()
  const response = await fetch('/api/chat/home', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: home.value.trim() }) })
  const payload = (await response.json().catch(() => ({}))) as { path?: string; error?: string }
  if (!response.ok || typeof payload.path !== 'string') { rollText(homeNote, payload.error ?? 'That folder cannot be used.'); return }
  home.value = payload.path
  rollText(homeNote, 'Saved.')
}

async function loadCommandPrompts(): Promise<void> {
  if (savingCommandPrompts) return
  commandSettings.disabled = commandNeverAsk.disabled = true
  const result = await getJson(commandPromptsUrl)
  if (!result.ok) { rollText(commandPromptsNote, errorText(result)); return }
  commandMode = result.data.mode === 'never-ask' ? 'never-ask' : 'settings'
  commandSettings.checked = commandMode === 'settings'
  commandNeverAsk.checked = commandMode === 'never-ask'
  commandSettingsLabel.textContent = `Use my Claude settings (now: ${String(result.data.settingsMode)})`
  commandSettings.disabled = commandNeverAsk.disabled = false
  rollText(commandPromptsNote, '')
}

for (const radio of [commandSettings, commandNeverAsk]) {
  radio.onchange = async () => {
    savingCommandPrompts = true
    commandSettings.disabled = commandNeverAsk.disabled = true
    const result = await putJson(commandPromptsUrl, { mode: radio.value })
    if (result.ok) commandMode = radio.value
    commandSettings.checked = commandMode === 'settings'
    commandNeverAsk.checked = commandMode === 'never-ask'
    commandSettings.disabled = commandNeverAsk.disabled = false
    savingCommandPrompts = false
    rollText(commandPromptsNote, result.ok ? 'Saved.' : errorText(result))
  }
}

async function loadFlowApproval(): Promise<void> {
  const result = await getJson('/api/flow-approval')
  if (!result.ok) { rollText(flowNote, errorText(result)); return }
  flowApproval.checked = result.data.flowApproval === true
}

flowApproval.onchange = async () => {
  const checked = flowApproval.checked
  const response = await fetch('/api/flow-approval', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowApproval: checked }) })
  const payload = (await response.json().catch(() => ({}))) as { flowApproval?: boolean; error?: string }
  if (!response.ok || typeof payload.flowApproval !== 'boolean') { flowApproval.checked = !checked; rollText(flowNote, payload.error ?? 'That could not be saved.'); return }
  rollText(flowNote, checked ? 'Flows wait for you.' : 'Flows start on their own.')
}

themeDark.checked = isDarkTheme()
themeDark.onchange = () => setDarkTheme(themeDark.checked)

dialog.addEventListener('close', () => { hideToken(); tokenNote.textContent = '' })
new MutationObserver(() => { if (dialog.open) { void loadHome(); void loadCommandPrompts(); void loadFlowApproval() } }).observe(dialog, { attributes: true, attributeFilter: ['open'] })
hideToken()

export {}
