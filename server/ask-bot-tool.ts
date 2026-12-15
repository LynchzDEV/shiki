import type { AskTarget } from './bot-asks'

export const ASK_SERVER = 'shiki'
export const ASK_TOOL_NAME = 'ask_bot'
export const ASK_TOOL = `mcp__${ASK_SERVER}__${ASK_TOOL_NAME}`
export const TASK_TOOL_NAME = 'schedule_task'
export const TASK_TOOL = `mcp__${ASK_SERVER}__${TASK_TOOL_NAME}`
export const TASK_MADE = 'Made task '
export const NOT_ASKED = 'Not asked: '
export const ASK_PAUSE_CAP_MS = 30 * 60_000
const LONGEST_ANSWER_MS = 30 * 60_000
export const ASK_TOOL_TIMEOUT_MS = LONGEST_ANSWER_MS + ASK_PAUSE_CAP_MS + 2 * 60_000
const POLL_MS = 1000

export type BridgeAsk = { url: string; token: string; bots: AskTarget[]; tasks?: true }
export type AskArgs = { bot: string; question: string }
export type TaskArgs = { name: string; prompt: string; repeat: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly'; time: string; days?: number[]; day?: number; date?: string }
export type AskResult = { text: string; isError: boolean }
export type BridgeTools = { ask_bot?: (args: AskArgs) => Promise<AskResult>; schedule_task?: (args: TaskArgs) => Promise<AskResult>; apps?: (short: string, input: Record<string, unknown>) => Promise<AskResult> }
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

export function taskToolDescription(now = new Date()): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return [
    'Make a scheduled task in this chat: at the set time Shikidan sends the prompt to you here, as the person, and your answer lands in this chat. Use it only when the person asks for something to happen later or on a schedule.',
    'prompt: what you should do each time, written as the person would ask it. repeat: once (with date YYYY-MM-DD), daily, weekdays, weekly (with days, 0 = Sunday … 6 = Saturday), or monthly (with day 1-31). time: HH:MM, 24-hour.',
    `Times are this computer's local time (${zone}); today is ${today}. Tell the person the task is made and that they can change it with the clock button at the top of the chat.`,
  ].join('\n')
}

export async function scheduleTaskCall(ask: BridgeAsk, args: TaskArgs, deps: Pick<AskCallDeps, 'fetch'>): Promise<AskResult> {
  const { name, prompt, ...timetable } = args
  const response = await deps.fetch(`${ask.url}/api/bots/tasks`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ask.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, prompt, timetable }),
  }).catch(() => null)
  if (response === null) return { text: "No task made: Shikidan didn't answer. Try again in a moment.", isError: true }
  if (!response.ok) return { text: `No task made: ${await errorOf(response)}`, isError: true }
  const { task } = await response.json() as { task: { id: string; name: string; when: string; nextAt: number | null } }
  const next = task.nextAt === null ? '' : ` Next run: ${new Date(task.nextAt).toString().slice(0, 21)}.`
  return { text: `${TASK_MADE}${task.id} "${task.name}": ${task.when}.${next}`, isError: false }
}
