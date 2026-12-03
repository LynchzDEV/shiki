import { describe, expect, test } from 'bun:test'

import { headCut, redactLogText, redactedHead, redactedTail, tailCut } from '../server/log-redaction'
import { createTailWithoutSplitRun, createTextDeltaView, createTextRedactor, headOfRedacted, headWithoutSplitRun, tailOfRedacted } from '../server/text-delta-redaction'
import { leakedRun } from './support/account-code'

const code = 'sk-ant-oat01-UNITcode0123456789abcdefghij'
const codes = () => [code]
const textDelta = (text: string, index = 0) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } }, session_id: 's1' })
const blockStop = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
const assistantSays = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const result = JSON.stringify({ type: 'result', subtype: 'success', result: 'done' })

const deltaOf = (type: string, field: string, text: string, index = 0) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type, [field]: text } } })

function fieldTexts(log: string, type: string, field: string): string[] {
  return log.split('\n').flatMap(line => {
    try {
      const parsed = JSON.parse(line) as { type?: string; event?: { delta?: Record<string, unknown> } }
      const delta = parsed.event?.delta
      return parsed.type === 'stream_event' && delta?.type === type && typeof delta[field] === 'string' ? [delta[field] as string] : []
    } catch {
      return []
    }
  })
}

function deltaTexts(log: string): string[] {
  return log.split('\n').flatMap(line => {
    try {
      const parsed = JSON.parse(line) as { type?: string; event?: { delta?: { type?: string; text?: string } } }
      return parsed.type === 'stream_event' && parsed.event?.delta?.type === 'text_delta' ? [parsed.event.delta.text ?? ''] : []
    } catch {
      return []
    }
  })
}

describe('text redactor', () => {
  test('a text ending in the start of a code is held until the next text shows it is not one', () => {
    const text = createTextRedactor(codes)
    expect(text.push('Breakfast is sk-ant-oat')).toBe('Breakfast is ')
    expect(text.push('meal with honey')).toBe('sk-ant-oatmeal with honey')
  })

  test('a code finished across pushes comes out as [REDACTED] and none of it goes out first', () => {
    const text = createTextRedactor(codes)
    const sent = [...code.slice(0, 20)].map(char => text.push(char)).join('') + text.push(`${code.slice(20)} after`)
    expect(sent).toBe('[REDACTED] after')
  })

  test('a held start is given back on release, never dropped', () => {
    const text = createTextRedactor(codes)
    expect(text.push('ends with s')).toBe('ends with ')
    expect(text.release()).toBe('s')
    expect(text.release()).toBe('')
  })

  test('a reset forgets the held text', () => {
    const text = createTextRedactor(codes)
    text.push('x sk-ant')
    text.reset()
    expect(text.release()).toBe('')
  })
})

describe('text delta view', () => {
  test('a line whose text comes out unchanged passes through byte for byte', () => {
    const view = createTextDeltaView(codes)
    const raw = '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"caf\\u00e9 \\/ ok"}}}'
    expect(view.line(raw)).toEqual([raw])
    expect(view.line(blockStop)).toEqual([blockStop])
  })

  test('a delta whose whole text is held keeps its line with an empty text', () => {
    const view = createTextDeltaView(codes)
    expect(deltaTexts(view.line(textDelta('sk-ant-')).join('\n'))).toEqual([''])
  })

  test('a code split across a block stop ends the first block as [REDACTED], and the next block keeps only its own text', () => {
    const view = createTextDeltaView(codes)
    const out = [textDelta('Look: sk-ant-'), blockStop, textDelta(`${code.slice(7)} and more`, 1)].flatMap(line => view.line(line))
    expect(textsByBlock(out, 'text_delta', 'text')).toEqual({ 0: 'Look: [REDACTED]', 1: ' and more' })
    expect(out.indexOf(blockStop)).toBe(2)
  })

  test('held text is discarded at an assistant line, which carries the whole text and waits until nothing can follow it', () => {
    const view = createTextDeltaView(codes)
    const out = [textDelta('x sk-ant'), assistantSays('x sk-ant')].flatMap(line => view.line(line))
    expect(deltaTexts(out.join('\n'))).toEqual(['x '])
    expect(view.end()).toEqual([assistantSays('x sk-ant')])
  })

  test('held text is sent as its own text delta just before a result line', () => {
    const view = createTextDeltaView(codes)
    const out = [textDelta('Breakfast is sk-ant-oat'), result].flatMap(line => view.line(line))
    expect(out).toHaveLength(3)
    expect(deltaTexts(out.slice(0, 2).join('\n'))).toEqual(['Breakfast is ', 'sk-ant-oat'])
    expect(out[2]).toBe(result)
  })

  test('held text is sent at the end of a stopped job', () => {
    const view = createTextDeltaView(codes)
    view.line(textDelta('ends with s'))
    expect(deltaTexts(view.end().join('\n'))).toEqual(['s'])
  })

  test('a code learned while text is held is matched against the held text', () => {
    const known: string[] = []
    const view = createTextDeltaView(() => known)
    expect(deltaTexts(view.line(textDelta('Key: sk-ant-oat01-UNIT')).join('\n'))).toEqual(['Key: sk-ant-oat01-UNIT'])
    known.push(code)
    const out = [textDelta('the code is sk-ant-oat01-UN'), textDelta(`${code.slice(15)} end`)].flatMap(line => view.line(line))
    expect(deltaTexts(out.join('\n')).join('')).toBe('the code is [REDACTED] end')
  })
})

function textsByBlock(lines: string[], type: string, field: string): Record<number, string> {
  const blocks: Record<number, string> = {}
  for (const line of lines) {
    const parsed = JSON.parse(line) as { event?: { type?: string; index?: number; delta?: Record<string, unknown> } }
    const delta = parsed.event?.delta
    if (parsed.event?.type === 'content_block_delta' && delta?.type === type) blocks[parsed.event.index!] = (blocks[parsed.event.index!] ?? '') + String(delta[field])
  }
  return blocks
}

const recordOf = (...blocks: Array<[string, string]>) => JSON.stringify({ type: 'assistant', message: { content: blocks.map(([kind, text]) => ({ type: kind, [kind]: text })) } })
const recordTexts = (lines: string[], kind: string): string[] => lines.flatMap(line => {
  const parsed = JSON.parse(line) as { type?: string; message?: { content?: Array<Record<string, unknown>> } }
  return parsed.type === 'assistant' ? (parsed.message?.content ?? []).filter(block => block.type === kind).map(block => String(block[kind])) : []
})
const stopAt = (index: number) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index } })

describe('a code split across two blocks of the same kind', () => {
  const kinds: Array<[string, string]> = [['text_delta', 'text'], ['thinking_delta', 'thinking']]
  for (const [type, kind] of kinds) {
    const split = [deltaOf(type, kind, `Look: ${code.slice(0, 20)}`, 0), stopAt(0), recordOf([kind, `Look: ${code.slice(0, 20)}`]), deltaOf(type, kind, `${code.slice(20)} and more`, 1), stopAt(1), recordOf([kind, `${code.slice(20)} and more`]), result]

    test(`${kind}: no part of the code goes out live or in either finished record, and each block keeps its own text`, () => {
      const view = createTextDeltaView(codes)
      const out = [...split.flatMap(line => view.line(line)), ...view.end()]
      expect(leakedRun(out.join('\n'), code, 6)).toBeUndefined()
      expect(textsByBlock(out, type, kind)).toEqual({ 0: 'Look: [REDACTED]', 1: ' and more' })
      expect(recordTexts(out, kind)).toEqual(['Look: [REDACTED]', ' and more'])
      expect(out.at(-1)).toBe(result)
    })

    test(`${kind}: the first block's stop and record wait until the next block shows whether a code goes on`, () => {
      const view = createTextDeltaView(codes)
      const early = split.slice(0, 3).flatMap(line => view.line(line))
      expect(early.join('\n')).not.toContain(code.slice(0, 20))
      expect(early).not.toContain(stopAt(0))
      expect(early.some(line => line.includes('"assistant"'))).toBe(false)
    })

    test(`${kind}: a block ending in a code's first letters that the next block doesn't finish keeps its own text, and both records stay byte for byte`, () => {
      const view = createTextDeltaView(codes)
      const lines = [deltaOf(type, kind, 'Breakfast is sk-ant-oat', 0), stopAt(0), recordOf([kind, 'Breakfast is sk-ant-oat']), deltaOf(type, kind, 'meal with honey', 1), stopAt(1), recordOf([kind, 'meal with honey']), result]
      const out = [...lines.flatMap(line => view.line(line)), ...view.end()]
      expect(textsByBlock(out, type, kind)).toEqual({ 0: 'Breakfast is sk-ant-oat', 1: 'meal with honey' })
      expect(out.filter(line => line.includes('"assistant"'))).toEqual([lines[2], lines[5]])
      expect(out.indexOf(stopAt(0))).toBeGreaterThan(out.findIndex(line => line.includes('sk-ant-oat')))
    })
  }

  test('finished records alone: a code split across two records goes out as [REDACTED] at the end of the first', () => {
    const view = createTextDeltaView(codes)
    const out = [recordOf(['text', `Look: ${code.slice(0, 20)}`]), recordOf(['text', `${code.slice(20)} end`]), result].flatMap(line => view.line(line))
    expect(leakedRun(out.join('\n'), code, 6)).toBeUndefined()
    expect(recordTexts(out, 'text')).toEqual(['Look: [REDACTED]', ' end'])
  })

  test('one record with two text blocks: a code split between them goes out as [REDACTED] in the first block', () => {
    const view = createTextDeltaView(codes)
    const out = [recordOf(['text', `Look: ${code.slice(0, 20)}`], ['text', `${code.slice(20)} end`]), result].flatMap(line => view.line(line))
    expect(recordTexts(out, 'text')).toEqual(['Look: [REDACTED]', ' end'])
  })

  test('redactLogText, which the full log route uses, gives the same blocks', () => {
    const split = [textDelta(`Look: ${code.slice(0, 20)}`), stopAt(0), recordOf(['text', `Look: ${code.slice(0, 20)}`]), textDelta(`${code.slice(20)} and more`, 1), stopAt(1), recordOf(['text', `${code.slice(20)} and more`])]
    const out = redactLogText(`${split.join('\n')}\n`, [code], { ended: true }).split('\n').filter(line => line !== '')
    expect(leakedRun(out.join('\n'), code, 6)).toBeUndefined()
    expect(textsByBlock(out, 'text_delta', 'text')).toEqual({ 0: 'Look: [REDACTED]', 1: ' and more' })
    expect(recordTexts(out, 'text')).toEqual(['Look: [REDACTED]', ' and more'])
  })
})

describe('every delta type', () => {
  const kinds: Array<[string, string]> = [['thinking_delta', 'thinking'], ['input_json_delta', 'partial_json']]
  for (const [type, field] of kinds) {
    test(`a code split across two ${type} records never comes out joined, and a held start goes out before the result`, () => {
      const view = createTextDeltaView(codes)
      const out = [deltaOf(type, field, `A: ${code.slice(0, 20)}`), deltaOf(type, field, `${code.slice(20)} end sk-ant`), result].flatMap(line => view.line(line))
      const joined = fieldTexts(out.join('\n'), type, field).join('')
      expect(leakedRun(joined, code)).toBeUndefined()
      expect(joined).toBe('A: [REDACTED] end sk-ant')
      expect(out.at(-1)).toBe(result)
    })

    test(`a held ${type} start is sent at the end of a stopped job as its own ${type}`, () => {
      const view = createTextDeltaView(codes)
      view.line(deltaOf(type, field, 'ends with s'))
      expect(fieldTexts(view.end().join('\n'), type, field)).toEqual(['s'])
    })
  }

  for (const [type, field] of kinds) {
    test(`held ${type} text goes back into its own block before that block's stop, never into the next block`, () => {
      const view = createTextDeltaView(codes)
      const stopAt = (index: number) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index } })
      const out = [deltaOf(type, field, '{"q":"ends with s', 0), stopAt(0), deltaOf(type, field, '{"q":"next"}', 1), stopAt(1), result].flatMap(line => view.line(line))
      const byBlock = new Map<number, string>()
      for (const line of out) {
        const parsed = JSON.parse(line) as { event?: { type?: string; index?: number; delta?: Record<string, unknown> } }
        if (parsed.event?.type === 'content_block_delta' && parsed.event.delta?.type === type) byBlock.set(parsed.event.index!, (byBlock.get(parsed.event.index!) ?? '') + String(parsed.event.delta[field]))
      }
      expect(Object.fromEntries(byBlock)).toEqual({ 0: '{"q":"ends with s', 1: '{"q":"next"}' })
      expect(out.indexOf(stopAt(0))).toBeGreaterThan(out.findIndex(line => line.includes('"s"')))
    })
  }

  test('harmless thinking text passes through byte for byte', () => {
    const view = createTextDeltaView(codes)
    const lines = [deltaOf('thinking_delta', 'thinking', 'Let me think — สวัสดี'), deltaOf('thinking_delta', 'thinking', ' about it.')]
    expect(lines.flatMap(line => view.line(line))).toEqual(lines)
  })

  test('each delta type holds its own text, so a held thinking start does not join visible text', () => {
    const view = createTextDeltaView(codes)
    const out = [deltaOf('thinking_delta', 'thinking', 'maybe sk-ant'), textDelta('Hello'), result].flatMap(line => view.line(line))
    expect(deltaTexts(out.join('\n'))).toEqual(['Hello'])
    expect(fieldTexts(out.join('\n'), 'thinking_delta', 'thinking')).toEqual(['maybe ', 'sk-ant'])
  })
})

describe('stderr records', () => {
  const stderrOf = (text: string) => JSON.stringify({ type: 'skd_stderr', skd: true, text })
  const stderrTexts = (lines: string[]): string[] => lines.map(line => JSON.parse(line) as { type?: string; text?: string }).filter(line => line.type === 'skd_stderr').map(line => line.text ?? '')

  test('a code split across two stderr chunks never comes out joined, and a held start goes out at the end of a stopped job', () => {
    const view = createTextDeltaView(codes)
    const out = [stderrOf(`warn: ${code.slice(0, 20)}`), stderrOf(`${code.slice(20)} done s`), assistantSays('reply')].flatMap(line => view.line(line))
    const joined = stderrTexts(out).join('')
    expect(leakedRun(joined, code)).toBeUndefined()
    expect(joined).toBe('warn: [REDACTED] done ')
    expect(stderrTexts(view.end())).toEqual(['s'])
  })

  test('harmless stderr passes through byte for byte', () => {
    const view = createTextDeltaView(codes)
    const lines = [stderrOf('npm warn deprecated\n'), stderrOf('done.\n')]
    expect(lines.flatMap(line => view.line(line))).toEqual(lines)
  })
})

describe('length cuts run on redacted text only', () => {
  const run = 'z'.repeat(2000)

  test('a head cut redacts a code joined to a long run of letters before cutting', () => {
    const cut = redactedHead(`${run}${code} then more and more`, run.length + 20, [code])
    expect(leakedRun(cut, code)).toBeUndefined()
    expect(cut).toBe(`${run}[REDACTED] then more`)
  })

  test('a tail cut redacts a code joined to a long run of letters before cutting', () => {
    const cut = redactedTail(`more and more ${code}${run}`, run.length + 20, [code])
    expect(leakedRun(cut, code)).toBeUndefined()
    expect(cut).toBe(` and more [REDACTED]${run}`)
  })

  test('a cut that lands in a marker keeps the marker whole within the limit', () => {
    expect(headOfRedacted('abcdefgh [REDACTED] cd', 15)).toBe('abcde[REDACTED]')
    expect(tailOfRedacted('ab [REDACTED] abcdefgh', 15)).toBe('[REDACTED]defgh')
    expect(tailOfRedacted('one two three', 5)).toBe('three')
  })

  test('a cut never splits an emoji', () => {
    expect(headOfRedacted('ok 😀 fine', 4)).toBe('ok ')
    expect(tailOfRedacted('ok 😀 fine', 6)).toBe(' fine')
  })

  test('text that fits is kept as it is, and only a cut redacts', () => {
    expect(headCut(`fits ${code}`, 100, [code])).toBe(`fits ${code}`)
    expect(tailCut(`fits ${code}`, 100, [code])).toBe(`fits ${code}`)
    expect(headCut(`${run}${code} more and more`, run.length + 20, [code])).toBe(`${run}[REDACTED] more and `)
  })
})

describe('bridge cuts drop the whole run of letters, digits, _ and - they land in', () => {
  const run = 'z'.repeat(2000)

  test('a head cut inside a code joined to a long run keeps only the text before the run', () => {
    expect(headWithoutSplitRun(`ok ${run}${code} more`, 2010)).toBe('ok ')
    expect(headWithoutSplitRun('one two three', 7)).toBe('one two')
    expect(headWithoutSplitRun('ok 😀 fine', 4)).toBe('ok ')
  })

  test('a kept tail cut inside a code joined to a long run starts after the run', () => {
    const text = `start ${code}${run} after the run`
    const kept = createTailWithoutSplitRun(text.length - 'start '.length - 20)
    kept.add(text)
    expect(kept.text()).toBe(' after the run')
  })

  test('a run that goes on past the cut into later chunks is dropped until it ends', () => {
    const kept = createTailWithoutSplitRun(30)
    kept.add(`log ${code.slice(0, 20)}`)
    kept.add(`${code.slice(20)}${'z'.repeat(40)}`)
    expect(kept.text()).toBe('')
    kept.add('z'.repeat(10))
    expect(kept.text()).toBe('')
    kept.add(`${'z'.repeat(10)} after`)
    expect(kept.text()).toBe(' after')
    expect(leakedRun(kept.text(), code)).toBeUndefined()
  })

  test('a kept tail says it was cut even when dropping the run leaves it short of its limit', () => {
    const kept = createTailWithoutSplitRun(30)
    kept.add('short')
    expect(kept.truncated()).toBe(false)
    kept.add(` ${code}${run} end`)
    expect(kept.text()).toBe(' end')
    expect(kept.truncated()).toBe(true)
  })

  test('a kept tail never starts with half an emoji', () => {
    const kept = createTailWithoutSplitRun(6)
    kept.add('ok 😀 fine')
    expect(kept.text()).toBe(' fine')
  })
})

describe('redactLogText', () => {
  const lines = ['plain line สวัสดี', textDelta('Hello — สวัสดี '), textDelta(`The code is ${code.slice(0, 18)}`), textDelta(`${code.slice(18)} and more`), textDelta(' ends with s')]
  const raw = `${lines.join('\n')}\n`

  test('held text is sent at the end of the log only when the job has stopped', () => {
    expect(deltaTexts(redactLogText(raw, [code], { ended: false })).join('')).toBe('Hello — สวัสดี The code is [REDACTED] and more ends with ')
    expect(deltaTexts(redactLogText(raw, [code], { ended: true })).join('')).toBe('Hello — สวัสดี The code is [REDACTED] and more ends with s')
  })

  test('a slice from a byte offset is the end of the whole view, with multibyte text before the offset', () => {
    const offset = Buffer.byteLength(`${lines.slice(0, 3).join('\n')}\n`)
    const whole = redactLogText(raw, [code], { ended: false }).split('\n')
    const slice = redactLogText(raw, [code], { from: offset, ended: false })
    expect(slice).toBe(`${whole.slice(3).join('\n')}`)
    expect(deltaTexts(slice).join('')).toBe('[REDACTED] and more ends with ')
  })

  test('a snapshot up to an offset plus the slice after it never holds a 12-character run of the code', () => {
    const head = `${lines.slice(0, 3).join('\n')}\n`
    const offset = Buffer.byteLength(head)
    const snapshot = redactLogText(head, [code], { ended: false })
    const joined = deltaTexts(snapshot).join('') + deltaTexts(redactLogText(raw, [code], { from: offset, ended: true })).join('')
    expect(leakedRun(joined, code)).toBeUndefined()
    expect(joined).toBe('Hello — สวัสดี The code is [REDACTED] and more ends with s')
  })

  test('a slice that starts inside a line includes that whole line', () => {
    const offset = Buffer.byteLength(`${lines[0]}\n`) + 3
    expect(redactLogText(raw, [code], { from: offset, ended: false }).split('\n')[0]).toBe(lines[1])
  })

  test('a log whose last line has no newline keeps its shape', () => {
    expect(redactLogText('one\ntwo', [code], { ended: false })).toBe('one\ntwo')
    expect(redactLogText('', [code], { ended: false })).toBe('')
  })
})
