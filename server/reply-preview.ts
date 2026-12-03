import { stat } from 'node:fs/promises'

import { Lexer, type MarkedToken, type Token } from 'marked'

import { lastText } from './activity'
import { ENGINE_NAMES, type EngineName } from './engines'
import type { JobRecord } from './jobs'
import { logSecrets, logSecretsRevision, readRedactedLog, redactAll } from './log-redaction'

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

const LATEST_REPLIES_TRIES = 3

export function createLatestReplies(logPath: (id: string) => string): LatestReplies {
  const built = new Map<string, { revision: number; preview: Promise<string | undefined> }>()
  const previewOf = async (turn: JobRecord, revision: number): Promise<string | undefined> => {
    try {
      const path = logPath(turn.id)
      let entry = built.get(turn.id)
      if (entry?.revision !== revision) {
        entry = { revision, preview: readRedactedLog(path, { ended: true }).then(log => replyPreviewFrom(log, turn.engine)) }
        built.set(turn.id, entry)
      }
      const preview = await entry.preview
      if (preview !== undefined) await stat(path)
      return preview
    } catch {
      return undefined
    }
  }
  const repliesAt = async (jobs: readonly JobRecord[], revision: number): Promise<Map<string, string>> => {
    const threads = new Map(jobs.filter(job => job.purpose === 'chat' && job.threadRoot === job.id && job.deletedAt === undefined).map(root => [root.id, [] as JobRecord[]]))
    for (const turn of jobs) if (turn.purpose === 'chat' && turn.status !== 'running') threads.get(turn.threadRoot)?.push(turn)
    const replies = new Map<string, string>()
    for (const [root, turns] of threads) {
      for (const turn of turns.sort((a, b) => b.startedAt - a.startedAt)) {
        const preview = await previewOf(turn, revision)
        if (preview === undefined) continue
        replies.set(root, preview)
        break
      }
    }
    return replies
  }
  return async (jobs) => {
    let revision = await logSecretsRevision()
    for (let tries = 0; tries < LATEST_REPLIES_TRIES; tries++) {
      const replies = await repliesAt(jobs, revision)
      const after = await logSecretsRevision()
      if (after === revision) return replies
      revision = after
    }
    return new Map()
  }
}
