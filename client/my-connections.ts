import { button, closeTaDialog, dialogButton, el, failureText, openTaDialog, resultLine, textField } from './connect-dialog'
import { deleteJson, getJson, postJson, type ApiResult } from './shared'
import { viewer } from './viewer'

type Mine = { id: string; name: string; tone: string; mono: string; status: string; as: string | null; source?: string; what: string }

const SIGN_IN = ['slack', 'drive']
const PASTE_HELP: Record<string, string> = {
  github: 'Make a fine-grained GitHub token for your own account, then paste it here.',
  clickup: 'In ClickUp open Settings → Apps and copy your personal API token, then paste it here.',
}
const SIGN_IN_HERE = 'Sign-in for Slack and Google Drive works only on the computer running Shikidan until an admin sets the Shikidan address.'

const asMine = (value: unknown): Mine[] => Array.isArray(value) ? value.filter((entry): entry is Mine => typeof entry === 'object' && entry !== null && typeof (entry as Mine).id === 'string') : []

function statusOf(row: Mine): string {
  if (row.source === 'shared-fallback') return 'Using the shared login'
  if (row.status === 'connected') return row.as ? `Connected as ${row.as}` : 'Connected'
  if (row.status === 'signed-out') return 'Signed out. Connect again.'
  return row.what === '' ? 'Not connected' : row.what
}

function rowOf(row: Mine, refresh: () => void, slot: HTMLElement): HTMLElement {
  const tile = el('span', 'ta-confirm-tile', row.mono)
  tile.style.setProperty('--tone', `var(--tone-${row.tone})`)
  const connected = row.status !== 'not-connected'
  const mine = connected && row.source !== 'shared-fallback'
  const actions = [
    ...(mine ? [] : [button('ta-step', () => void connect(row, refresh, slot), 'Connect')]),
    ...(connected ? [button('ta-step', () => void disconnect(row, refresh, slot), 'Disconnect')] : []),
    ...(row.id === 'clickup' && viewer().role === 'admin' && !mine ? [button('ta-step', () => void claim(refresh, slot), 'Use the plugin’s token')] : []),
  ]
  const line = el('div', 'my-conn-row', tile, el('span', 'my-conn-name', el('strong', '', row.name), el('span', 'my-conn-status', statusOf(row))), el('span', 'my-conn-actions', ...actions))
  line.dataset.id = row.id
  return line
}

async function settle(result: ApiResult, slot: HTMLElement, refresh: () => void): Promise<void> {
  if (!result.ok) {
    slot.replaceChildren(resultLine('danger', failureText(result)))
    return
  }
  refresh()
}

async function connect(row: Mine, refresh: () => void, slot: HTMLElement): Promise<void> {
  if (SIGN_IN.includes(row.id)) {
    const result = await postJson(`/api/connectors/mine/${row.id}/start`, {})
    if (!result.ok || typeof result.data.url !== 'string') return settle(result, slot, refresh)
    open(result.data.url, '_blank', 'noopener')
    addEventListener('focus', refresh, { once: true })
    return
  }
  pasteDialog(row, refresh)
}

function pasteDialog(row: Mine, refresh: () => void): void {
  const field = textField('Token', '', 'password')
  const slot = el('div', 'ta-slot')
  const save = dialogButton('Connect', 'primary', () => void submit())
  async function submit(): Promise<void> {
    save.disabled = true
    const result = await postJson(`/api/connectors/mine/${row.id}`, { token: field.input.value.trim() })
    save.disabled = false
    if (!result.ok) {
      slot.replaceChildren(resultLine('danger', failureText(result)))
      save.textContent = 'Try again'
      return
    }
    refresh()
  }
  openTaDialog({ tile: { tone: row.tone, iconId: 'link-icon' }, head: `Connect your ${row.name}`, body: PASTE_HELP[row.id] ?? '', content: [field.wrap, slot], actions: [dialogButton('Back', 'plain', refresh), save] })
}

async function disconnect(row: Mine, refresh: () => void, slot: HTMLElement): Promise<void> {
  await settle(await deleteJson(`/api/connectors/mine/${row.id}`), slot, refresh)
}

async function claim(refresh: () => void, slot: HTMLElement): Promise<void> {
  await settle(await postJson('/api/connectors/mine/clickup/claim', {}), slot, refresh)
}

export async function openMyConnections(): Promise<void> {
  const loaded = await getJson('/api/connectors/mine')
  const slot = el('div', 'ta-slot')
  const refresh = (): void => void openMyConnections()
  if (!loaded.ok) {
    openTaDialog({ tile: { tone: 'paper', iconId: 'link-icon' }, head: 'My connections', content: [resultLine('danger', failureText(loaded))], actions: [dialogButton('Close', 'plain', closeTaDialog)] })
    return
  }
  const rows = asMine(loaded.data.connectors).map(row => rowOf(row, refresh, slot))
  const note = typeof loaded.data.address === 'string' ? [] : [el('p', 'cfg-confirm-body my-conn-note', SIGN_IN_HERE)]
  openTaDialog({
    tile: { tone: 'paper', iconId: 'link-icon' },
    head: 'My connections',
    body: 'Bots you chat with use your own logins. Nobody else’s chats use them.',
    content: [el('div', 'my-conn-list', ...rows), ...note, slot],
    actions: [dialogButton('Done', 'primary', closeTaDialog)],
  })
}
