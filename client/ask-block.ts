import { marked, type TokensList } from 'marked'

export type Ask = { question: string; choices: string[] }

const QUESTION_MAX = 500
const CHOICE_MAX = 200
const CHOICES_MAX = 6

function choicesOf(value: unknown): string[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > CHOICES_MAX || !value.every(entry => typeof entry === 'string')) return null
  const kept = [...new Set(value.map(entry => entry.trim()).filter(entry => entry !== ''))]
  if (kept.some(entry => entry.length > CHOICE_MAX)) return null
  return kept
}

export function parseAskBlock(body: string): Ask | null {
  let value: unknown
  try { value = JSON.parse(body) } catch { return null }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { question, choices } = value as Record<string, unknown>
  if (typeof question !== 'string') return null
  const text = question.trim()
  if (text === '' || text.length > QUESTION_MAX) return null
  const kept = choicesOf(choices)
  return kept === null ? null : { question: text, choices: kept }
}

export function askTokens(markdown: string): { tokens: TokensList; asks: Array<{ index: number; ask: Ask }> } {
  const tokens = marked.lexer(markdown, { gfm: true })
  const asks = tokens.flatMap((token, index) => {
    if (token.type !== 'code' || token.codeBlockStyle === 'indented' || token.lang !== 'ask') return []
    const ask = parseAskBlock(token.text)
    return ask === null ? [] : [{ index, ask }]
  })
  return { tokens, asks }
}

export const lastAsk = (markdown: string): Ask | null => askTokens(markdown).asks.at(-1)?.ask ?? null
