import { lastAsk } from '../../client/ask-block'
import { turnsFrom, type ThreadMessage, type TurnJob } from '../../client/chat-view'
import { segment } from '../client'
import { arg, emit, records, textArg, type Command, type Context } from '../command'
import { keyValue } from '../format'

type NoQuestion = 'read-only' | 'running' | 'queued' | 'no-question' | 'changed'
type OpenQuestion = { question: string; choices: string[]; turnId: string }

const REASONS: Record<NoQuestion, string> = {
  'read-only': 'You can’t reply in this chat.',
  running: 'A reply is still running.',
  queued: 'A message is waiting in the queue.',
  'no-question': 'The last reply doesn’t ask anything.',
  changed: 'A newer question replaced the one you answered; run shiki job ask again.',
}

async function openQuestion(ctx: Context, chat: string): Promise<OpenQuestion | NoQuestion> {
  const path = `/api/jobs/${segment(chat)}`
  const [thread, jobs, queue] = await Promise.all([ctx.client.get(`${path}/thread`), ctx.client.get('/api/jobs', { chat }), ctx.client.get(`${path}/queue`)]) as [Record<string, unknown>, unknown, unknown]
  if (thread.canReply !== true) return 'read-only'
  if (thread.running === true) return 'running'
  if (records(queue, 'items').length > 0) return 'queued'
  const rootId = typeof thread.rootId === 'string' ? thread.rootId : chat
  const turnJobs = records(jobs, 'jobs').filter(job => job.threadRoot === rootId) as unknown as TurnJob[]
  const group = thread.group as { speakers?: Record<string, string> } | null | undefined
  const last = turnsFrom(records(thread, 'messages') as unknown as ThreadMessage[], turnJobs, group?.speakers ?? {}).at(-1)
  const settled = records(thread, 'turns').find(turn => turn.id === last?.id)?.settled === true
  const ask = last === undefined || last.id !== thread.leaf || !settled || last.text === '' ? null : lastAsk(last.text)
  return ask === null ? 'no-question' : { ...ask, turnId: last!.id }
}

function pickAnswer(answer: string, choices: string[]): string | null {
  if (choices.length === 0 || !/^\d+$/.test(answer)) return answer
  return choices[Number(answer) - 1] ?? null
}

function noQuestion(ctx: Context, reason: NoQuestion): number {
  ctx.out(ctx.json ? `${JSON.stringify({ question: null, reason })}\n` : `No open question. ${REASONS[reason]}\n`)
  return 1
}

async function askCommand(ctx: Context): Promise<number> {
  const chat = arg(ctx, 'chat')
  const open = await openQuestion(ctx, chat)
  if (typeof open === 'string') return noQuestion(ctx, open)
  if (ctx.args.answer === undefined) {
    emit(ctx, open, () => `? ${open.question}\n${open.choices.map((choice, index) => `  ${index + 1}) ${choice}\n`).join('')}`)
    return 0
  }
  const message = pickAnswer(await textArg(ctx, 'answer'), open.choices)
  if (message === null || message.trim() === '') {
    ctx.err(message === null ? `Pick 1 to ${open.choices.length}, or type your answer.\n` : 'The answer is empty.\n')
    return 2
  }
  const still = await openQuestion(ctx, chat)
  if (typeof still === 'string') return noQuestion(ctx, still)
  if (still.turnId !== open.turnId) return noQuestion(ctx, 'changed')
  emit(ctx, await ctx.client.post(`/api/jobs/${segment(chat)}/reply`, { message, parentTurnId: open.turnId }), keyValue)
  return 0
}

export const jobAskCommand: Command = {
  path: ['job', 'ask'],
  args: ['chat', 'answer?'],
  summary: 'Show the open question of a chat, or answer it with a choice number or text (- reads stdin). Just after an answer leaves the queue the question can still show as open for a moment',
  run: askCommand,
}
