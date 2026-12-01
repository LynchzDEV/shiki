import { Lexer, type MarkedToken, type Token } from 'marked'

import { lastText } from './activity'
import { ENGINE_NAMES, type EngineName } from './engines'
import { readLogFile, type JobRecord } from './jobs'
import { logSecrets, logSecretsRevision, redactAll } from './log-redaction'

function plainText(tokens: Token[]): string {
  return (tokens as MarkedToken[]).map(token => {
    switch (token.type) {
      case 'code':
      case 'def':
      case 'html':
      case 'checkbox':
        return ''
      case 'text':
        return token.tokens ? plainText(token.tokens) : token.text
      case 'codespan':
      case 'escape':
        return token.text
      case 'list':
        return plainText(token.items)
      case 'table':
        return [token.header, ...token.rows].flatMap(row => row.map(cell => plainText(cell.tokens))).join(' ')
      case 'strong':
      case 'em':
      case 'del':
      case 'link':
      case 'image':
        return plainText(token.tokens)
      case 'heading':
      case 'paragraph':
      case 'blockquote':
      case 'list_item':
        return ` ${plainText(token.tokens)} `
      default:
        return ' '
    }
  }).join('')
}

export async function replyPreviewFrom(log: string, engine: string): Promise<string | undefined> {
  const reply = lastText(log, ENGINE_NAMES.includes(engine as EngineName) ? 'assistant' : 'reply-result')
  if (reply === '') return undefined
  const secrets = await logSecrets()
  const plain = plainText(Lexer.lex(redactAll(reply, secrets)))
  const flat = redactAll(plain, secrets).replace(/\s+/gu, ' ').trim()
  const points = Array.from(flat)
  return points.length > 159 ? `${points.slice(0, 159).join('')}…` : flat || undefined
}

export type LatestReplies = (jobs: readonly JobRecord[]) => Promise<Map<string, string>>

export function createLatestReplies(logPath: (id: string) => string): LatestReplies {
  const built = new Map<string, { revision: number; preview: Promise<string | undefined> }>()
  const previewOf = (turn: JobRecord, revision: number): Promise<string | undefined> => {
    const cached = built.get(turn.id)
    if (cached?.revision === revision) return cached.preview
    const preview = readLogFile(logPath(turn.id)).then(log => replyPreviewFrom(log, turn.engine)).catch(() => undefined)
    built.set(turn.id, { revision, preview })
    return preview
  }
  return async (jobs) => {
    const revision = await logSecretsRevision()
    const threads = new Map(jobs.filter(job => job.purpose === 'chat' && job.threadRoot === job.id && job.deletedAt === undefined).map(root => [root.id, [] as JobRecord[]]))
    for (const turn of jobs) if (turn.purpose === 'chat' && turn.status !== 'running') threads.get(turn.threadRoot)?.push(turn)
    const replies = new Map<string, string>()
    await Promise.all([...threads].map(async ([root, turns]) => {
      for (const turn of turns.sort((a, b) => b.startedAt - a.startedAt)) {
        const preview = await previewOf(turn, revision)
        if (preview !== undefined) return void replies.set(root, preview)
      }
    }))
    return replies
  }
}
