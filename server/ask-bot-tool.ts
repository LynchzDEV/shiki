import type { AskTarget } from './bot-asks'

export const ASK_SERVER = 'shiki'
export const ASK_TOOL_NAME = 'ask_bot'
export const ASK_TOOL = `mcp__${ASK_SERVER}__${ASK_TOOL_NAME}`
export const NOT_ASKED = 'Not asked: '
export const ASK_PAUSE_CAP_MS = 30 * 60_000
const LONGEST_ANSWER_MS = 30 * 60_000
export const ASK_TOOL_TIMEOUT_MS = LONGEST_ANSWER_MS + ASK_PAUSE_CAP_MS + 2 * 60_000
const POLL_MS = 1000

export type BridgeAsk = { url: string; token: string; bots: AskTarget[] }
export type AskArgs = { bot: string; question: string }
export type AskResult = { text: string; isError: boolean }
export type BridgeTools = { ask_bot?: (args: AskArgs) => Promise<AskResult>; apps?: (short: string, input: Record<string, unknown>) => Promise<AskResult> }
type AskCallDeps = { fetch: typeof fetch; waitMs: (ms: number) => Promise<void> }
type AskStatusBody = { status?: string; name?: string; answer?: string; error?: string; limit?: boolean }

export function askToolDescription(bots: AskTarget[]): string {
  const lines = bots.map(bot => `- ${bot.id}: ${bot.name}${bot.description === '' ? '' : `. ${bot.description}`}`)
  return ['Ask another bot in Shikidan a question and wait for its answer. It sees only your question, never this chat. Asking the same bot again in this chat continues your conversation with it. Bots you may ask:', ...lines].join('\n')
}

const errorOf = async (response: Response): Promise<string> => {
  const body = await response.json().catch(() => ({})) as { error?: unknown }
  return typeof body.error === 'string' ? body.error : `HTTP ${response.status}`
}

async function status(ask: BridgeAsk, turn: string, deps: AskCallDeps): Promise<AskStatusBody | AskResult | null> {
  const response = await deps.fetch(`${ask.url}/api/bots/asks/${encodeURIComponent(turn)}`, { headers: { authorization: `Bearer ${ask.token}` } }).catch(() => null)
  if (response === null || response.status >= 500) return null
  if (!response.ok) return { text: await errorOf(response), isError: true }
  return await response.json() as AskStatusBody
}

function settled(body: AskStatusBody): AskResult {
  const name = body.name ?? 'The bot'
  if (body.status === 'done') return body.answer === undefined || body.answer === '' ? { text: `${name} answered without any text.`, isError: false } : { text: body.answer, isError: false }
  if (body.status === 'failed') return { text: `${name} couldn't answer: ${body.error ?? ''}`, isError: true }
  return { text: body.limit === true ? `${name} ran past its longest answer time and was stopped.` : `${name} was stopped before it answered.`, isError: true }
}

export async function askBotCall(ask: BridgeAsk, args: AskArgs, deps: AskCallDeps): Promise<AskResult> {
  const started = await deps.fetch(`${ask.url}/api/bots/ask`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ask.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  }).catch(() => null)
  if (started === null) return { text: `${NOT_ASKED}Shikidan didn't answer. Try again in a moment.`, isError: true }
  if (!started.ok) return { text: `${NOT_ASKED}${await errorOf(started)}`, isError: true }
  const { turn } = await started.json() as { turn: string }
  for (;;) {
    await deps.waitMs(POLL_MS)
    const body = await status(ask, turn, deps)
    if (body === null) continue
    if ('isError' in body) return body
    if (body.status !== 'running') return settled(body)
  }
}
