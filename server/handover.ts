import { lastText, parseThread, type ActivityEvent } from './activity'
import type { JobRecord } from './jobs'

export const HANDOVER_BUDGET = 200_000
const HEADING = 'Earlier in this chat, on another AI:'
const CLOSING = 'Continue the conversation from here.'
const CHECK_FILES = 'Check the files’ current state before redoing an edit.'
export const CUT_OFF_NOTE = `Your last reply was cut off by a usage limit. ${CHECK_FILES}`

const toolsLine = (events: ActivityEvent[]): string[] => {
  const tools = events.filter(event => event.kind === 'tool').map(event => `${event.title} ${event.detail}`.trim())
  return tools.length === 0 ? [] : [`Tools: ${tools.join(', ')}`]
}

function replyBlock(heading: string, reply: string, events: ActivityEvent[]): string {
  const body = [...(reply === '' ? [] : [reply]), ...toolsLine(events)]
  return body.length === 0 ? '' : [heading, ...body].join('\n')
}

async function turnBlock(turn: JobRecord, readLog: (id: string) => Promise<string>, botName: string): Promise<string> {
  const log = await readLog(turn.id)
  return [`## Person\n${turn.prompt}`, replyBlock(`## ${botName}`, lastText(log), parseThread(log))].filter(part => part !== '').join('\n\n')
}

async function cutOffBlock(turn: JobRecord, readLog: (id: string) => Promise<string>, botName: string): Promise<string> {
  const events = parseThread(await readLog(turn.id))
  const partial = events.filter(event => event.kind === 'text').map(event => event.detail.trim()).filter(Boolean).join('\n\n')
  return [replyBlock(`## ${botName} (cut off by a usage limit)`, partial, events) || `## ${botName} (cut off by a usage limit)`, CHECK_FILES].join('\n\n')
}

export async function handoverPrompt(missed: JobRecord[], readLog: (id: string) => Promise<string>, opts: { cutOff?: JobRecord; budget?: number; botName?: string }): Promise<string> {
  const botName = opts.botName ?? 'Assistant'
  const budget = opts.budget ?? HANDOVER_BUDGET
  const blocks = await Promise.all(missed.filter(turn => turn.id !== opts.cutOff?.id).map(turn => turnBlock(turn, readLog, botName)))
  const tail = opts.cutOff === undefined ? [] : [await cutOffBlock(opts.cutOff, readLog, botName)]
  let size = [...blocks, ...tail].reduce((sum, block) => sum + block.length, 0)
  let dropped = 0
  while (dropped < blocks.length && size > budget) size -= blocks[dropped++]!.length
  const text = [HEADING, ...(dropped === 0 ? [] : [`(${dropped} earlier messages left out)`]), ...blocks.slice(dropped), ...tail, CLOSING].join('\n\n')
  const { logSecrets, redactAll } = await import('./log-redaction')
  return redactAll(text, await logSecrets())
}
