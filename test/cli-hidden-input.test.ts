import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'

import { readHidden, secretReader } from '../cli/hidden-input'

function fakeTty() {
  const stream = Object.assign(new EventEmitter(), {
    raw: [] as boolean[],
    setRawMode(on: boolean) { this.raw.push(on); return this },
    setEncoding() { return this },
    resume() { return this },
    pause() { return this },
  })
  let shown = ''
  return { stream, write: (text: string) => { shown += text }, shown: () => shown }
}

describe('hidden input', () => {
  test('typed characters are never shown, and backspace edits the value', async () => {
    const tty = fakeTty()
    const reading = readHidden('Slack token: ', tty.stream, tty.write)
    tty.stream.emit('data', 'xoxb-12')
    tty.stream.emit('data', '34x\u007f5\r')
    expect(await reading).toBe('xoxb-12345')
    expect(tty.shown()).toBe('Slack token: \n')
    expect(tty.stream.raw).toEqual([true, false])
    expect(tty.stream.listenerCount('data')).toBe(0)
  })

  test('Ctrl+C cancels and puts the terminal back', async () => {
    const tty = fakeTty()
    const reading = readHidden('Client secret: ', tty.stream, tty.write)
    tty.stream.emit('data', 'abc\u0003')
    await expect(reading).rejects.toThrow('Cancelled.')
    expect(tty.stream.raw).toEqual([true, false])
    expect(tty.shown()).toBe('Client secret: \n')
  })

  test('a pasted value with a trailing newline ends at the newline', async () => {
    const tty = fakeTty()
    const reading = readHidden('KEY: ', tty.stream, tty.write)
    tty.stream.emit('data', 'sk-pasted-value\nrest')
    expect(await reading).toBe('sk-pasted-value')
  })
})

describe('secret lines', () => {
  test('piped input gives one value per line and skips blank lines', async () => {
    const lines = secretReader(async () => 'first-value\n\nsecond-value\r\n', () => { throw new Error('a piped read never prompts') })
    expect(await lines(['A: ', 'B: '])).toEqual(['first-value', 'second-value'])
  })
})
