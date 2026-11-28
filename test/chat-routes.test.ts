import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'
import { chatRoutes } from '../server/routes/chat'
import { readConfig } from '../server/secrets'

let configDir: string
let project: string
beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-chat-routes-'))
  process.env.SKD_CONFIG_DIR = configDir
  project = await mkdtemp(join(homedir(), 'mc-chat-home-'))
})
afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(project, { recursive: true, force: true })
})

const app = (known: string[]) => new Elysia().use(chatRoutes({ knownDirectories: () => known }))
const local = (init: RequestInit = {}) => ({ headers: { host: '127.0.0.1:7777', ...(init.headers ?? {}) }, ...init })

describe('chat home routes', () => {
  test('GET reports a derived home and PUT stores one', async () => {
    const first = await app([join(project, 'a'), join(project, 'b')]).handle(new Request('http://127.0.0.1:7777/api/chat/home', local()))
    expect(await first.json()).toEqual({ ok: true, path: project, source: 'derived' })
    const put = await app([]).handle(new Request('http://127.0.0.1:7777/api/chat/home', local({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: project }) })))
    expect(put.status).toBe(200)
    expect((await readConfig()).chatHome).toBe(project)
  })
  test('folders/missing counts a path outside home, a file or a gone folder as missing', async () => {
    const ask = (body: unknown) => app([]).handle(new Request('http://127.0.0.1:7777/api/folders/missing', local({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })))
    await writeFile(join(project, 'notes.md'), 'x')
    const reply = await ask({ paths: [project, join(project, 'gone'), 'relative/path', tmpdir(), '/etc/passwd', join(project, 'notes.md')] })
    expect(await reply.json()).toEqual({ missing: [join(project, 'gone'), 'relative/path', tmpdir(), '/etc/passwd', join(project, 'notes.md')] })
    expect((await ask({ paths: 'not a list' })).status).toBe(400)
    expect((await ask({ paths: Array.from({ length: 101 }, () => project) })).status).toBe(400)
  })
  test('PUT rejects ~, a missing folder and a folder outside $HOME', async () => {
    for (const path of [homedir(), join(project, 'missing'), tmpdir()]) {
      const response = await app([]).handle(new Request('http://127.0.0.1:7777/api/chat/home', local({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) })))
      expect(response.status).toBe(400)
    }
  })
})
