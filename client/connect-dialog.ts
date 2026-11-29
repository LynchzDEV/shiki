import { plural } from './bot-fields'
import { icon, tag } from './bot-picker'
import { errorText, postJson, type ApiResult } from './shared'

export type Member = 'biz' | 'po' | 'dev'
export type DialogTile = { tone: string; mono?: string; iconId?: string }
export type DialogParts = { tile: DialogTile; head: string; body?: string; content?: Node[]; actions: HTMLButtonElement[] }
export type Connector = { id: string; name: string; tone: string; status: 'connected' | 'signed-out' | 'not-connected'; failedAt: number | null; bots: unknown[] }

export const MEMBERS: Member[] = ['biz', 'po', 'dev']
export const ROLE_NAME: Record<Member | 'admin', string> = { admin: 'Admin', biz: 'Biz', po: 'PO', dev: 'Dev' }
const GITHUB_TOKENS = 'https://github.com/settings/personal-access-tokens/new'
const STEPS: Record<string, string> = {
  slack: 'Create a Slack app from Shikidan’s manifest, install it in your workspace, then paste its Bot User OAuth Token. It reads only the channels you invite it to.',
  github: 'Make a fine-grained token, ideally on a machine account, with Metadata read, Issues read and write, and Pull requests read and write. Then paste it here.',
  drive: 'Make a Google Cloud OAuth client of type Desktop and paste its Client ID and Client secret. Google opens in a new tab on this computer to finish signing in.',
}

export function el<K extends keyof HTMLElementTagNameMap>(name: K, className: string, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const element = tag(name, className)
  element.append(...children)
  return element
}

export function svg(id: string): Element {
  const holder = tag('span', '')
  holder.innerHTML = icon(id)
  return holder.firstElementChild!
}

export function button(className: string, run: () => void, ...children: Array<Node | string>): HTMLButtonElement {
  const element = el('button', className, ...children)
  element.type = 'button'
  element.onclick = run
  return element
}

export const shortName = (name: string): string => name.replace(/^Google /, '')
const host = (): HTMLDialogElement => document.getElementById('ta-dialog') as HTMLDialogElement
export const closeTaDialog = (): void => host().close()
export const dialogButton = (label: string, kind: 'plain' | 'primary' | 'danger', run: () => void): HTMLButtonElement => button(kind === 'plain' ? '' : `cfg-confirm-${kind}`, run, label)

export function openTaDialog(parts: DialogParts): void {
  const tile = el('span', 'ta-confirm-tile', parts.tile.iconId ? svg(parts.tile.iconId) : parts.tile.mono ?? '')
  tile.style.setProperty('--tone', `var(--tone-${parts.tile.tone})`)
  const head = el('strong', 'cfg-confirm-head', parts.head)
  head.id = 'ta-dialog-head'
  host().replaceChildren(el('div', 'ta-confirm-top', tile, head), ...(parts.body === undefined ? [] : [el('p', 'cfg-confirm-body', parts.body)]), ...(parts.content ?? []), el('div', 'cfg-confirm-actions', ...parts.actions))
  if (!host().open) host().showModal()
  ;(host().querySelector<HTMLElement>('input') ?? parts.actions.at(-1))?.focus()
}

export function resultLine(tone: 'ok' | 'danger', text: string): HTMLElement {
  const line = el('div', 'ta-result', svg(tone === 'ok' ? 'check-icon' : 'alert-icon'), text)
  line.dataset.tone = tone
  line.setAttribute('role', tone === 'ok' ? 'status' : 'alert')
  return line
}

export function textField(label: string, value: string, kind: 'text' | 'password' | 'mono' = 'text'): { wrap: HTMLElement; input: HTMLInputElement } {
  const input = Object.assign(tag('input', 'ta-input'), { value, type: kind === 'password' ? 'password' : 'text', autocomplete: 'off', spellcheck: false })
  input.toggleAttribute('data-mono', kind === 'mono')
  return { wrap: el('label', 'ta-field', el('span', 'ta-field-label', label), input), input }
}

export const failureText = (result: ApiResult): string => result.status === 0 ? 'Shikidan didn’t answer. Try again.' : errorText(result)
const monthDay = (at: number): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

export function openConnectDialog(connector: Connector, done: () => void): void {
  const slot = el('div', 'ta-slot')
  const picked = new Set<Member>()
  const chips = MEMBERS.map(role => {
    const chip = button('cfg-role', () => {
      if (picked.has(role)) picked.delete(role)
      else picked.add(role)
      chip.setAttribute('aria-pressed', String(picked.has(role)))
    }, el('span', 'cfg-box', svg('check-icon')), ROLE_NAME[role])
    chip.dataset.role = role
    chip.setAttribute('aria-pressed', 'false')
    return chip
  })
  const drive = connector.id === 'drive'
  const fields = drive ? [textField('Client ID', ''), textField('Client secret', '', 'password')] : [textField('Token', '', 'password')]
  const extra = connector.id === 'slack'
    ? [button('ta-step', () => void copyManifest(), svg('copy-icon'), 'Copy app manifest')]
    : connector.id === 'github' ? [Object.assign(el('a', 'ta-step', svg('link-icon'), 'Open the token page'), { href: GITHUB_TOKENS, target: '_blank', rel: 'noopener noreferrer' })] : []
  const connect = dialogButton('Connect', 'primary', () => void submit())
  async function submit(): Promise<void> {
    connect.disabled = true
    const roles = MEMBERS.filter(role => picked.has(role))
    const values = fields.map(entry => entry.input.value.trim())
    const result = drive
      ? await postJson('/api/connectors/drive/start', { clientId: values[0]!, clientSecret: values[1]!, roles })
      : await postJson(`/api/connectors/${connector.id}`, { token: values[0]!, roles })
    connect.disabled = false
    if (!result.ok) {
      slot.replaceChildren(resultLine('danger', failureText(result)))
      connect.textContent = 'Try again'
      return
    }
    closeTaDialog()
    if (!drive || typeof result.data.url !== 'string') return done()
    open(result.data.url, '_blank', 'noopener')
    addEventListener('focus', done, { once: true })
  }
  openTaDialog({
    tile: { tone: connector.tone, iconId: 'link-icon' },
    head: `Connect ${connector.name}`,
    body: STEPS[connector.id] ?? '',
    content: [...(extra.length > 0 ? [el('div', 'ta-steps', ...extra)] : []), ...fields.map(entry => entry.wrap), el('div', 'ta-field', el('span', 'ta-field-label', 'Allowed for'), el('div', 'cfg-roles', ...chips)), slot],
    actions: [dialogButton('Cancel', 'plain', closeTaDialog), connect],
  })
}

async function copyManifest(): Promise<void> {
  const manifest = await fetch('/api/connectors/slack/manifest').then(response => response.ok ? response.text() : null, () => null)
  const copied = manifest !== null && await navigator.clipboard.writeText(manifest).then(() => true, () => false)
  dispatchEvent(new CustomEvent('quiet:toast', { detail: copied ? 'App manifest copied.' : 'Couldn’t copy the manifest. Run shiki connectors slack-manifest instead.' }))
}

export function openSignedOutDialog(connector: Connector, signIn: () => void): void {
  const name = shortName(connector.name)
  const verb = connector.id === 'drive' ? 'read' : 'use'
  const since = connector.failedAt === null ? '' : ` on ${monthDay(connector.failedAt)}`
  openTaDialog({
    tile: { tone: connector.tone, iconId: 'link-icon' },
    head: `${connector.name} signed out`,
    body: `${name} stopped accepting Shikidan’s sign-in${since}. ${plural(connector.bots.length, 'bot')} can’t ${verb} ${name} until an admin signs in again.`,
    actions: [dialogButton('Later', 'plain', closeTaDialog), dialogButton('Sign in again', 'primary', signIn)],
  })
}
