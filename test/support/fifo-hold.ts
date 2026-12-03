import { constants } from 'node:fs'
import { open, rm, type FileHandle } from 'node:fs/promises'

export type HeldFile = { parked(): Promise<void>; release(text?: string): Promise<void> }

export async function holdReads(path: string): Promise<HeldFile> {
  await rm(path, { force: true })
  if (Bun.spawnSync(['mkfifo', path]).exitCode !== 0) throw new Error(`mkfifo ${path} failed`)
  let writer: FileHandle | undefined
  return {
    async parked() {
      for (let tries = 0; tries < 300 && writer === undefined; tries++) {
        writer = await open(path, constants.O_WRONLY | constants.O_NONBLOCK).catch(() => undefined)
        if (writer === undefined) await Bun.sleep(10)
      }
      if (writer === undefined) throw new Error(`nothing read ${path}`)
    },
    async release(text = '') {
      if (text !== '') await writer?.write(text)
      await rm(path, { force: true })
      await writer?.close()
    },
  }
}
