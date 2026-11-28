export type RawInput = {
  setRawMode(on: boolean): unknown
  setEncoding(encoding: 'utf8'): unknown
  resume(): unknown
  pause(): unknown
  on(event: 'data', listener: (chunk: string) => void): unknown
  off(event: 'data', listener: (chunk: string) => void): unknown
}

const ENTER = new Set(['\r', '\n'])
const CTRL_C = '\u0003'
const ERASE = new Set(['\u007f', '\b'])

export function readHidden(prompt: string, input: RawInput, write: (text: string) => void): Promise<string> {
  write(prompt)
  input.setRawMode(true)
  input.setEncoding('utf8')
  input.resume()
  return new Promise((resolve, reject) => {
    let value = ''
    const finish = (error: Error | null) => {
      input.off('data', onData)
      input.setRawMode(false)
      input.pause()
      write('\n')
      if (error === null) resolve(value)
      else reject(error)
    }
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (ENTER.has(char)) return finish(null)
        if (char === CTRL_C) return finish(new Error('Cancelled.'))
        if (ERASE.has(char)) value = value.slice(0, -1)
        else if (char >= ' ') value += char
      }
    }
    input.on('data', onData)
  })
}

export type SecretLines = (prompts: string[]) => Promise<string[]>

export function secretReader(stdin: (() => Promise<string>) | undefined, write: (text: string) => void): SecretLines {
  if (stdin === undefined && process.stdin.isTTY) {
    return async prompts => {
      const values: string[] = []
      for (const prompt of prompts) values.push(await readHidden(prompt, process.stdin, write))
      return values
    }
  }
  const read = stdin ?? (() => Bun.stdin.text())
  return async () => (await read()).split(/\r?\n/).filter(line => line !== '')
}
