import { plural } from './bot-fields'
import { confirmButton } from './confirm-button'
import { closeTaDialog, dialogButton, el, failureText, openTaDialog, resultLine, textField, type DialogTile } from './connect-dialog'
import { relativeTimeLong } from './outcome-strip'
import { deleteJson, getJson, postJson, putJson, readArray } from './shared'

export type McpServer = { id: string; name: string; line: string; tools: string[]; lastOk: number | null; lastError: string | null; status: string }

const LOG_LINES = 12
const humanize = (name: string): string => name.replaceAll('_', ' ')
export const toolsSummary = (tools: string[]): string => tools.length === 0 ? '0 tools' : `${plural(tools.length, 'tool')} · ${tools.slice(0, 2).map(humanize).join(', ')}`
const path = (server: McpServer, rest = ''): string => `/api/mcp/${encodeURIComponent(server.id)}${rest}`

export function openServerDialog(server: McpServer | null, tile: DialogTile, done: () => void): void {
  const name = textField('Name', server?.name ?? '')
  const line = textField('Command or URL', server?.line ?? '', 'mono')
  const slot = el('div', 'ta-slot')
  let tested: string | null = null
  const ready = (): boolean => server !== null && line.input.value.trim() === server.line || tested === line.input.value.trim()
  const label = (): string => !ready() ? 'Test connection' : server === null ? 'Add server' : 'Save'
  const primary = dialogButton(label(), 'primary', () => void (ready() ? save() : test()))
  const show = (tone: 'ok' | 'danger', text: string): void => slot.replaceChildren(resultLine(tone, text))
  line.input.addEventListener('input', () => { tested = null; slot.replaceChildren(); primary.textContent = label() })

  async function test(): Promise<void> {
    const sent = line.input.value.trim()
    primary.disabled = true
    const result = await postJson('/api/mcp/test', { line: sent })
    primary.disabled = false
    if (!result.ok) return show('danger', failureText(result))
    if (result.data.ok !== true) return show('danger', `Can’t start or reach it: ${typeof result.data.error === 'string' ? result.data.error : 'no answer'}`)
    const tools = readArray(result.data.tools).map(tool => humanize(String(tool.name)))
    tested = sent
    primary.textContent = label()
    show('ok', `Connected. Offers ${plural(tools.length, 'tool')}${tools.length > 0 ? `: ${tools.join(', ')}` : ''}.`)
  }

  async function save(): Promise<void> {
    const changes = { ...(name.input.value.trim() !== (server?.name ?? '') ? { name: name.input.value.trim() } : {}), ...(line.input.value.trim() !== (server?.line ?? '') ? { line: line.input.value.trim() } : {}) }
    primary.disabled = true
    const result = server === null ? await postJson('/api/mcp', { name: name.input.value.trim(), line: line.input.value.trim() }) : await putJson(path(server), changes)
    primary.disabled = false
    if (!result.ok) return show('danger', failureText(result))
    closeTaDialog()
    done()
  }

  const remove = server === null ? [] : [dialogButton('Remove', 'danger', () => {})]
  if (server !== null) confirmButton(remove[0]!, `Remove ${server.name}`, () => void deleteJson(path(server)).then((result) => {
    if (!result.ok) return show('danger', failureText(result))
    closeTaDialog()
    done()
  }))
  openTaDialog({ tile, head: server === null ? 'Add an MCP server' : `Edit ${server.name}`, content: [name.wrap, line.wrap, slot], actions: [...remove, dialogButton('Cancel', 'plain', closeTaDialog), primary] })
}

export function openFailingDialog(server: McpServer, tile: DialogTile, role: string, done: () => void): void {
  const slot = el('div', 'ta-slot', resultLine('danger', server.lastOk === null ? 'Hasn’t worked yet' : `Last worked ${relativeTimeLong(server.lastOk, Date.now())}`))
  const viewLog = async (): Promise<void> => {
    const result = await getJson(path(server, '/log'))
    const lines = Array.isArray(result.data.lines) ? result.data.lines.map(String) : []
    slot.replaceChildren(!result.ok ? resultLine('danger', failureText(result)) : lines.length === 0 ? el('p', 'ta-log-empty', 'Nothing in the log yet.') : el('pre', 'ta-log', lines.slice(-LOG_LINES).join('\n')))
  }
  const restartButton = dialogButton('Restart', 'primary', () => void restart())
  const restart = async (): Promise<void> => {
    restartButton.disabled = true
    const result = await postJson(path(server, '/restart'), {})
    restartButton.disabled = false
    if (!result.ok) return void slot.replaceChildren(resultLine('danger', failureText(result)))
    closeTaDialog()
    done()
  }
  openTaDialog({
    tile,
    head: `${server.name} isn’t responding`,
    body: `It started, then stopped: “${server.lastError ?? ''}”. ${role} bots that use it answer without ${server.name} data until it’s fixed.`,
    content: [slot],
    actions: [dialogButton('View log', 'plain', () => void viewLog()), restartButton],
  })
}
