import { button, closeTaDialog, dialogButton, el, failureText, openTaDialog, resultLine, textField } from './connect-dialog'
import { getJson, putJson, type ApiResult } from './shared'

const ADDRESS_HELP = 'Slack and Google Drive send people back here after they sign in. Use the https address people open Shikidan at. Leave it empty to allow sign-in only on this computer.'
const SLACK_HELP = 'People sign in to Slack through this app and post as themselves. Copy the Client ID and Client secret from the app’s Basic Information page.'

function settingsDialog(head: string, body: string, fields: HTMLElement[], save: () => Promise<ApiResult>): void {
  const slot = el('div', 'ta-slot')
  const saveButton = dialogButton('Save', 'primary', () => void submit())
  async function submit(): Promise<void> {
    saveButton.disabled = true
    const result = await save()
    saveButton.disabled = false
    if (result.ok) return closeTaDialog()
    slot.replaceChildren(resultLine('danger', failureText(result)))
  }
  openTaDialog({ tile: { tone: 'paper', iconId: 'link-icon' }, head, body, content: [...fields, slot], actions: [dialogButton('Cancel', 'plain', closeTaDialog), saveButton] })
}

async function openAddress(): Promise<void> {
  const current = await getJson('/api/connectors/address')
  const field = textField('Shikidan address', current.ok && typeof current.data.address === 'string' ? current.data.address : '', 'mono')
  settingsDialog('Shikidan address', ADDRESS_HELP, [field.wrap], () => {
    const address = field.input.value.trim()
    return putJson('/api/connectors/address', { address: address === '' ? null : address })
  })
}

async function openSlackApp(): Promise<void> {
  const current = await getJson('/api/connectors/slack/app')
  const clientId = textField('Client ID', current.ok && typeof current.data.clientId === 'string' ? current.data.clientId : '', 'mono')
  const secret = textField('Client secret', '', 'password')
  settingsDialog('Slack app for personal sign-in', SLACK_HELP, [clientId.wrap, secret.wrap], () => putJson('/api/connectors/slack/app', { clientId: clientId.input.value.trim(), clientSecret: secret.input.value.trim() }))
}

export function signInSettings(): HTMLElement {
  const address = button('ta-step', () => void openAddress(), 'Shikidan address')
  address.id = 'ta-signin-address'
  const slack = button('ta-step', () => void openSlackApp(), 'Slack app')
  slack.id = 'ta-signin-slack'
  return el('div', 'ta-signin', el('strong', '', 'Personal sign-in'), el('p', 'ta-signin-note', 'Each person connects their own in My connections.'), el('div', 'my-conn-actions', address, slack))
}
