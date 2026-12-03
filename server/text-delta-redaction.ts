import { clip } from './fence'
import { isLogEvent, mentionsLogEvent } from './log-events'

const REDACTED = '[REDACTED]'

export type TextRedactor = { push(text: string): string; release(): string; reset(): void }
export type TextDeltaView = { line(line: string): string[]; end(): string[] }

type Fields = Record<string, unknown>
type LogLine = { type?: unknown; text?: unknown; event?: { type?: unknown; index?: unknown; delta?: Fields }; message?: { content?: unknown } }
type Pieces = { block: string; kind: string; fields: Fields; resetsAtAssistant: boolean; withFields: (fields: Fields) => string; alone: (field: string, text: string) => string }
type Held = { redactor: TextRedactor; pieces: Pieces; field: string }

function heldLength(text: string, code: string): number {
  for (let length = Math.min(code.length - 1, text.length); length > 0; length -= 1) {
    if (text.endsWith(code.slice(0, length))) return length
  }
  return 0
}

export function createTextRedactor(codes: () => readonly string[]): TextRedactor {
  let pending = ''
  return {
    push(text) {
      const known = codes()
      const joined = known.reduce((current, code) => current.split(code).join(REDACTED), pending + text)
      const hold = Math.max(0, ...known.map(code => heldLength(joined, code)))
      pending = joined.slice(joined.length - hold)
      return joined.slice(0, joined.length - hold)
    },
    release() {
      const rest = pending
      pending = ''
      return rest
    },
    reset() {
      pending = ''
    },
  }
}

const mayMatter = (line: string): boolean => line.includes('content_block_delta') || line.includes('content_block_stop') || mentionsLogEvent(line, 'stderr') || line.includes('"assistant"') || line.includes('"result"')

function piecesOf(parsed: LogLine): Pieces | null {
  const delta = parsed.event?.delta
  if (parsed.type === 'stream_event' && parsed.event?.type === 'content_block_delta' && typeof delta === 'object' && delta !== null) {
    const withDelta = (next: Fields): string => JSON.stringify({ ...parsed, event: { ...parsed.event, delta: next } })
    return { block: String(parsed.event.index), kind: String(delta.type), fields: delta, resetsAtAssistant: true, withFields: fields => withDelta({ ...delta, ...fields }), alone: (field, text) => withDelta({ type: delta.type, [field]: text }) }
  }
  if (isLogEvent(parsed.type, 'stderr') && typeof parsed.text === 'string') {
    const withText = (text: unknown): string => JSON.stringify({ ...parsed, text })
    return { block: '', kind: 'stderr', fields: { text: parsed.text }, resetsAtAssistant: false, withFields: fields => withText(fields.text), alone: (_field, text) => withText(text) }
  }
  return null
}

const textFields = (fields: Fields): string[] => Object.keys(fields).filter(field => field !== 'type' && typeof fields[field] === 'string')
const releasedLine = ({ redactor, pieces, field }: Held): string[] => {
  const rest = redactor.release()
  return rest === '' ? [] : [pieces.alone(field, rest)]
}

const RECORD_KINDS = ['text', 'thinking'] as const
const RECORD_DELTAS: Record<string, string> = { text_delta: 'text', thinking_delta: 'thinking' }
const streamOf = (kind: string, field: string): string => RECORD_DELTAS[kind] === field ? field : `${kind}:${field}`
const FROM_RECORD = 'record'

type Span = { cut: number; skip: number }
type Slot = { lines: string[] }
type Boundary = { tail: string; seen: string; block: string; own?: (text: string) => string; ownSlot?: Slot; record?: Slot; next?: { pieces: Pieces; field: string } }
type Block = Record<string, unknown>

export function spanAcross(before: string, after: string, codes: readonly string[], complete: boolean): Span | 'none' | 'wait' {
  const starts = codes.flatMap(code => Array.from({ length: Math.min(code.length - 1, before.length) }, (_, at) => at + 1)
    .filter(cut => before.endsWith(code.slice(0, cut)))
    .map(cut => ({ cut, rest: code.slice(cut) })))
  for (const { cut, rest } of starts.sort((a, b) => b.cut - a.cut)) {
    if (after.startsWith(rest)) return { cut, skip: rest.length }
    if (!complete && rest.startsWith(after)) return 'wait'
  }
  return 'none'
}

const settledSpan = (span: Span | 'none' | 'wait'): Span | 'none' => span === 'wait' ? 'none' : span
const textOf = (block: Block | undefined, kind: string): string | null => block !== undefined && block.type === kind && typeof block[kind] === 'string' ? block[kind] as string : null
const heldTail = (text: string, codes: readonly string[]): string => text.slice(text.length - Math.max(0, ...codes.map(code => heldLength(text, code))))

function joinedBlocks(content: readonly Block[], codes: readonly string[]): Block[] {
  const blocks = content.map(block => ({ ...block }))
  for (let at = 0; at + 1 < blocks.length; at += 1) {
    for (const kind of RECORD_KINDS) {
      const before = textOf(blocks[at], kind)
      const after = textOf(blocks[at + 1], kind)
      const span = before === null || after === null ? 'none' : spanAcross(before, after, codes, true)
      if (typeof span === 'string') continue
      blocks[at]![kind] = before!.slice(0, before!.length - span.cut) + REDACTED
      blocks[at + 1]![kind] = after!.slice(span.skip)
    }
  }
  return blocks
}

function withEndRedacted(line: string, kind: string, start: string): string {
  const parsed = JSON.parse(line) as { message: { content: Block[] } }
  const at = parsed.message.content.findLastIndex(block => textOf(block, kind) !== null)
  const text = at === -1 ? null : textOf(parsed.message.content[at], kind)
  if (text === null || !text.endsWith(start)) return line
  const content = parsed.message.content.map((block, index) => index === at ? { ...block, [kind]: text.slice(0, text.length - start.length) + REDACTED } : block)
  return JSON.stringify({ ...parsed, message: { ...parsed.message, content } })
}

export function createTextDeltaView(codes: () => readonly string[]): TextDeltaView {
  const held = new Map<string, Held>()
  const open = new Map<string, Boundary>()
  const heads = new Map<string, string>()
  let queue: Slot[] = []
  const redactorFor = (pieces: Pieces, field: string): TextRedactor => {
    const key = `${pieces.block}:${pieces.kind}:${field}`
    const entry = { redactor: held.get(key)?.redactor ?? createTextRedactor(codes), pieces, field }
    held.set(key, entry)
    return entry.redactor
  }
  const release = (): string[] => [...held.values()].flatMap(releasedLine)
  const drain = (): string[] => {
    const lines = queue.flatMap(slot => slot.lines)
    queue = []
    return lines
  }
  const emit = (lines: string[]): string[] => {
    queue.push({ lines })
    return open.size === 0 ? drain() : []
  }

  function settle(stream: string, boundary: Boundary, span: Span | 'none'): void {
    open.delete(stream)
    const matched = span === 'none' ? null : span
    const own = matched === null ? boundary.tail : boundary.tail.slice(0, boundary.tail.length - matched.cut) + REDACTED
    if (boundary.ownSlot !== undefined && boundary.own !== undefined && own !== '') boundary.ownSlot.lines = [boundary.own(own)]
    if (matched !== null && boundary.record !== undefined) boundary.record.lines = boundary.record.lines.map(line => withEndRedacted(line, stream, boundary.tail.slice(boundary.tail.length - matched.cut)))
    if (boundary.next === undefined) return
    if (matched !== null) heads.set(stream, boundary.seen.slice(0, matched.skip))
    const sent = redactorFor(boundary.next.pieces, boundary.next.field).push(matched === null ? boundary.seen : boundary.seen.slice(matched.skip))
    if (sent !== '') queue.push({ lines: [boundary.next.pieces.alone(boundary.next.field, sent)] })
  }
  const settleAll = (): void => {
    for (const [stream, boundary] of open) settle(stream, boundary, settledSpan(spanAcross(boundary.tail, boundary.seen, codes(), true)))
  }

  function deltaLine(pieces: Pieces, line: string): string[] {
    const fields = textFields(pieces.fields)
    if (pieces.kind !== 'stderr') {
      const streams = new Set(fields.map(field => streamOf(pieces.kind, field)))
      for (const [stream, boundary] of open) if (!streams.has(stream) && boundary.block !== pieces.block && boundary.next === undefined) settle(stream, boundary, 'none')
    }
    const sent: Fields = {}
    let handed = false
    for (const field of fields) {
      const text = pieces.fields[field] as string
      const stream = streamOf(pieces.kind, field)
      const boundary = pieces.kind === 'stderr' ? undefined : open.get(stream)
      if (boundary === undefined || boundary.block === pieces.block) {
        sent[field] = redactorFor(pieces, field).push(text)
        continue
      }
      handed = true
      boundary.seen += text
      boundary.next = { pieces, field }
      const span = spanAcross(boundary.tail, boundary.seen, codes(), false)
      if (span !== 'wait') settle(stream, boundary, span)
    }
    if (handed) return open.size === 0 ? drain() : []
    return emit([Object.entries(sent).every(([field, text]) => text === pieces.fields[field]) ? line : pieces.withFields(sent)])
  }

  function stopLine(block: string, line: string): string[] {
    for (const [stream, boundary] of open) if (boundary.next?.pieces.block === block) settle(stream, boundary, settledSpan(spanAcross(boundary.tail, boundary.seen, codes(), true)))
    for (const [key, entry] of held) {
      if (entry.pieces.block !== block) continue
      held.delete(key)
      const tail = entry.redactor.release()
      if (tail === '') continue
      const stream = streamOf(entry.pieces.kind, entry.field)
      const prior = open.get(stream)
      if (prior !== undefined) settle(stream, prior, settledSpan(spanAcross(prior.tail, prior.seen, codes(), true)))
      const ownSlot: Slot = { lines: [] }
      queue.push(ownSlot)
      open.set(stream, { tail, seen: '', block, ownSlot, own: text => entry.pieces.alone(entry.field, text) })
    }
    return emit([line])
  }

  function recordLine(parsed: LogLine, line: string): string[] {
    for (const entry of held.values()) if (entry.pieces.resetsAtAssistant) entry.redactor.reset()
    const content = parsed.message?.content
    if (!Array.isArray(content)) return emit([line])
    const known = codes()
    const blocks = joinedBlocks(content as Block[], known)
    const first = blocks[0]
    for (const [stream, rest] of heads) {
      const text = textOf(first, stream)
      if (text !== null && rest !== '' && text.startsWith(rest)) first![stream] = text.slice(rest.length)
    }
    heads.clear()
    const slot: Slot = { lines: [] }
    for (const kind of RECORD_KINDS) {
      const boundary = open.get(kind)
      if (boundary === undefined) continue
      if (boundary.block !== FROM_RECORD && boundary.record === undefined) {
        boundary.record = slot
        continue
      }
      const head = textOf(first, kind)
      const span = head === null ? 'none' : settledSpan(spanAcross(boundary.tail, head, known, true))
      settle(kind, boundary, span)
      if (head !== null && span !== 'none') first![kind] = head.slice(span.skip)
    }
    for (const kind of RECORD_KINDS) {
      const text = textOf(blocks.at(-1), kind)
      const tail = text === null || open.has(kind) ? '' : heldTail(text, known)
      if (tail !== '') open.set(kind, { tail, seen: '', block: FROM_RECORD, record: slot })
    }
    slot.lines = [JSON.stringify(blocks) === JSON.stringify(content) ? line : JSON.stringify({ ...parsed, message: { ...parsed.message, content: blocks } })]
    queue.push(slot)
    return open.size === 0 ? drain() : []
  }

  return {
    line(line) {
      if (!mayMatter(line)) return emit([line])
      let parsed: LogLine
      try {
        parsed = JSON.parse(line) as LogLine
      } catch {
        return emit([line])
      }
      const pieces = piecesOf(parsed)
      if (pieces !== null) return deltaLine(pieces, line)
      if (parsed.type === 'stream_event' && parsed.event?.type === 'content_block_stop') return stopLine(String(parsed.event.index), line)
      if (parsed.type === 'assistant') return recordLine(parsed, line)
      if (parsed.type !== 'result') return emit([line])
      settleAll()
      return [...drain(), ...release(), line]
    },
    end() {
      settleAll()
      return [...drain(), ...release()]
    },
  }
}

const LOW_SURROGATE = /^[\uDC00-\uDFFF]/

function clipTail(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(text.length - max)
  return LOW_SURROGATE.test(cut) ? cut.slice(1) : cut
}

export function headOfRedacted(redacted: string, max: number): string {
  const marker = redacted.lastIndexOf(REDACTED, max - 1)
  return marker !== -1 && marker + REDACTED.length > max ? clip(redacted, Math.max(0, max - REDACTED.length)) + REDACTED : clip(redacted, max)
}

export function tailOfRedacted(redacted: string, max: number): string {
  const start = redacted.length - max
  const marker = start <= 0 ? -1 : redacted.indexOf(REDACTED, Math.max(0, start - REDACTED.length + 1))
  return marker !== -1 && marker < start ? REDACTED + clipTail(redacted, Math.max(0, max - REDACTED.length)) : clipTail(redacted, max)
}

const isRunChar = (char: string | undefined): boolean => char !== undefined && /[\w-]/.test(char)
const runEnd = (text: string, from: number): number => {
  let end = from
  while (end < text.length && isRunChar(text[end])) end += 1
  return end
}

export function headWithoutSplitRun(text: string, max: number): string {
  if (text.length <= max) return text
  let end = max
  if (isRunChar(text[end])) while (end > 0 && isRunChar(text[end - 1])) end -= 1
  return clip(text, end)
}

export type KeptTail = { add(text: string): void; text(): string; truncated(): boolean }

export function createTailWithoutSplitRun(max: number): KeptTail {
  let kept = ''
  let dropping = false
  let cut = false
  return {
    add(chunk) {
      const skipped = dropping ? runEnd(chunk, 0) : 0
      dropping = dropping && skipped === chunk.length
      const joined = kept + chunk.slice(skipped)
      if (joined.length <= max) { kept = joined; return }
      const at = joined.length - max
      const start = isRunChar(joined[at - 1]) ? runEnd(joined, at) : at
      cut = true
      dropping = start === joined.length
      kept = clipTail(joined, joined.length - start)
    },
    text: () => kept,
    truncated: () => cut,
  }
}
