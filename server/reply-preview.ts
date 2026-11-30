import { Lexer, type MarkedToken, type Token } from 'marked'

import { lastText } from './activity'
import { ENGINE_NAMES, type EngineName } from './engines'
import { logSecrets, redactAll } from './log-redaction'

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
