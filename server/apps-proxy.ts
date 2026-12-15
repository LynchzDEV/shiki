import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'

import { logEvent } from './log-events'
import type { ToolImage } from './mcp-pool'

export const APPS_SERVER = 'shiki_apps'
export const APP_TOOL_PREFIX = `mcp__${APPS_SERVER}__`
export const APPS_TIMEOUT_MS = 15 * 60_000
export const SEND_TIMEOUT_MS = 60_000
const POLL_MS = 1500
const MAX_POLLS = 420
const MAX_SENDING_POLLS = Math.ceil((SEND_TIMEOUT_MS + 15_000) / POLL_MS)
export const SENDING_WAIT_MS = MAX_SENDING_POLLS * POLL_MS
export const BRIDGE_WAIT_MS = (MAX_POLLS + MAX_SENDING_POLLS) * POLL_MS

export type BridgeAppTool = { short: string; title: string; description: string; inputSchema: Record<string, unknown>; write: boolean; decision: 'allow' | 'ask' | 'approve' }
export type BridgeApps = { url: string; token: string; key: string; test: boolean; tools: BridgeAppTool[] }
export type AppResult = { text: string; isError: boolean; images?: ToolImage[] }
export type AppsDeps = { fetch: typeof fetch; waitMs: (ms: number) => Promise<void>; emit: (line: object) => void; ask: (name: string, input: Record<string, unknown>) => Promise<string | null> }

export const APPS_KEY_HEADER = 'x-skd-apps'

export type Opened = { id: string; app: string; title: string; target: string; text: string; editable: boolean; editFields: string[]; fields: Record<string, string>; hasHidden: Record<string, true>; approver: string | null }
export type Outcome = { state: string; text?: string; fields?: Record<string, string>; result?: string; error?: string }

const NOT_SENT = 'Shikidan didn’t answer, so this may or may not have run. Check before trying again.'
const MAY_HAVE_POSTED: AppResult = { text: 'It may have been posted. Check before posting again.', isError: true }
const RESTARTED = 'Shikidan restarted before anyone answered, so nothing was sent.'
const EXPIRED = 'Nobody answered within 10 minutes, so nothing was sent.'

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

async function errorText(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({})) as { error?: unknown }
  return typeof body.error === 'string' ? body.error : `HTTP ${response.status}`
}

function resultOf(outcome: Outcome): AppResult {
  switch (outcome.state) {
    case 'posted': return { text: outcome.result ?? '', isError: false }
    case 'skipped': return { text: 'The person chose not to send this. Nothing was sent.', isError: false }
    case 'failed': return { text: `Sending failed: ${outcome.error ?? 'unknown error'}`, isError: true }
    case 'test': return { text: 'Test chat: nothing was sent.', isError: false }
    case 'unknown': return MAY_HAVE_POSTED
    default: return { text: EXPIRED, isError: false }
  }
}

export const approvalLine = (opened: Opened, call: { tool: string; input: Record<string, unknown> }, test: boolean) =>
  ({ type: logEvent('app_approval'), skd: true, approvalId: opened.id, app: opened.app, title: opened.title, target: opened.target, text: opened.text, editable: opened.editable, editFields: opened.editFields, fields: opened.fields, hasHidden: opened.hasHidden, approver: opened.approver ?? null, tool: call.tool, input: call.input, test })

export const approvalDoneLine = (opened: Pick<Opened, 'id' | 'text' | 'fields'>, state: string, sent: Pick<Outcome, 'text' | 'fields' | 'error'>) =>
  ({ type: logEvent('app_approval_done'), skd: true, approvalId: opened.id, state, text: sent.text ?? opened.text, fields: sent.fields ?? opened.fields, ...(sent.error === undefined ? {} : { error: sent.error }) })

async function waitForPerson(apps: BridgeApps, opened: Opened, call: { tool: string; input: Record<string, unknown> }, deps: AppsDeps): Promise<AppResult> {
  deps.emit(approvalLine(opened, call, apps.test))
  const done = (state: string, sent: Pick<Outcome, 'text' | 'fields' | 'error'>, result: AppResult): AppResult => {
    deps.emit(approvalDoneLine(opened, state, sent))
    return result
  }
  let polls = 0
  let sendingPolls = 0
  let sending = false
  while (polls < MAX_POLLS && sendingPolls < MAX_SENDING_POLLS) {
    await deps.waitMs(POLL_MS)
    const response = await deps.fetch(`${apps.url}/api/apps/approvals/${encodeURIComponent(opened.id)}`, { headers: { authorization: `Bearer ${apps.token}`, [APPS_KEY_HEADER]: apps.key } }).catch(() => null)
    if (response?.status === 404) return sending ? done('unknown', {}, MAY_HAVE_POSTED) : done('expired', {}, { text: RESTARTED, isError: false })
    const outcome = response?.ok === true ? await response.json().catch(() => null) as Outcome | null : null
    sending ||= isRecord(outcome) && outcome.state === 'sending'
    if (sending) sendingPolls += 1
    else polls += 1
    if (!isRecord(outcome) || outcome.state === 'pending' || outcome.state === 'sending') continue
    return done(outcome.state, outcome, resultOf(outcome))
  }
  return sending ? done('unknown', {}, MAY_HAVE_POSTED) : done('expired', {}, { text: EXPIRED, isError: false })
}

export async function appsCall(apps: BridgeApps, short: string, input: Record<string, unknown>, deps: AppsDeps): Promise<AppResult> {
  const response = await deps.fetch(`${apps.url}/api/apps/call`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apps.token}`, [APPS_KEY_HEADER]: apps.key, 'content-type': 'application/json' },
    body: JSON.stringify({ tool: short, input }),
  }).catch(() => null)
  if (response === null) return { text: NOT_SENT, isError: true }
  if (response.status === 409) return { text: `${await errorText(response)} The call wasn’t made.`, isError: true }
  if (response.status !== 200 && response.status !== 202) return { text: await errorText(response), isError: true }
  const body = await response.json().catch(() => null) as unknown
  if (response.status === 202 && isRecord(body) && isRecord(body.approval)) return await waitForPerson(apps, body.approval as Opened, { tool: `${APP_TOOL_PREFIX}${short}`, input }, deps)
  if (isRecord(body) && typeof body.text === 'string') return { text: body.text, isError: body.isError === true, ...(Array.isArray(body.images) && body.images.length > 0 ? { images: body.images as ToolImage[] } : {}) }
  return { text: 'Shikidan sent an answer this tool can’t read.', isError: true }
}

export async function runAppTool(apps: BridgeApps, short: string, input: Record<string, unknown>, deps: AppsDeps): Promise<AppResult> {
  if (apps.tools.find(tool => tool.short === short)?.decision === 'ask') {
    const refused = await deps.ask(`${APP_TOOL_PREFIX}${short}`, input)
    if (refused !== null) return { text: refused, isError: true }
  }
  return await appsCall(apps, short, input, deps)
}

const listed = (tool: BridgeAppTool): Tool => ({
  name: tool.short,
  title: tool.title,
  description: tool.description,
  inputSchema: tool.inputSchema as Tool['inputSchema'],
  annotations: { readOnlyHint: !tool.write },
  _meta: { 'anthropic/alwaysLoad': true },
})

export function appsMcpServer(apps: BridgeApps, deps: AppsDeps): McpServer {
  const instance = new McpServer({ name: APPS_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  instance.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: apps.tools.map(listed) }))
  instance.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const result = await runAppTool(apps, request.params.name, request.params.arguments ?? {}, deps)
    const images = (result.images ?? []).map(({ data, mimeType }) => ({ type: 'image' as const, data, mimeType }))
    return { content: [{ type: 'text', text: result.text }, ...images], isError: result.isError }
  })
  return instance
}

export const appsServer = (apps: BridgeApps, deps: AppsDeps): McpSdkServerConfigWithInstance =>
  ({ type: 'sdk', name: APPS_SERVER, timeout: APPS_TIMEOUT_MS, instance: appsMcpServer(apps, deps) })

export const APPS_TURN_ENV = 'APPS_TURN'
const TURN_ENV_NAME = `SKD_${APPS_TURN_ENV}`

export const toolServerEntry = () => ({ name: APPS_SERVER, command: process.execPath, args: [join(import.meta.dir, 'apps-tool-server.ts')] })

export const toolServerEnv = (apps: BridgeApps): Record<string, string> => ({ [TURN_ENV_NAME]: JSON.stringify(apps) })


export function codexToolServerArgs(): string[] {
  const { command, args } = toolServerEntry()
  const key = `mcp_servers.${APPS_SERVER}.`
  return [
    `command=${JSON.stringify(command)}`,
    `args=${JSON.stringify(args)}`,
    `env_vars=${JSON.stringify([TURN_ENV_NAME])}`,
    `tool_timeout_sec=${APPS_TIMEOUT_MS / 1000}`,
    'startup_timeout_sec=30',
  ].flatMap(setting => ['-c', `${key}${setting}`])
}

export const preAllowedApps = (apps: BridgeApps | null): string[] => apps?.tools.map(tool => `${APP_TOOL_PREFIX}${tool.short}`) ?? []
