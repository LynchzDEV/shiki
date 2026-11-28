import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Elysia } from 'elysia'

import { createApp } from '../server/index'
import { readApiToken, writeConfig } from '../server/secrets'
import { turnToken } from '../server/turn-tokens'

const ENV = { SKD_FAKE_ENGINES: '1', SKD_FAKE_CHAT_BRIDGE: '1', SKD_PORT: '1' }
let configDir: string
let scratch: string
let app: Elysia

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-bot-asks-app-'))
  scratch = await realpath(await mkdtemp(join(homedir(), 'skd-bot-asks-app-')))
  Object.assign(process.env, { SKD_CONFIG_DIR: configDir, ...ENV })
  await mkdir(join(scratch, 'home'))
  await writeConfig({ chatHome: join(scratch, 'home') })
  app = await createApp()
})

afterEach(async () => {
  for (const name of ['SKD_CONFIG_DIR', ...Object.keys(ENV)]) delete process.env[name]
  await rm(configDir, { recursive: true, force: true })
  await rm(scratch, { recursive: true, force: true })
})

const call = async (method: string, path: string, body?: unknown, token?: string) => app.handle(new Request(`http://localhost${path}`, {
  method,
  headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
  body: body === undefined ? undefined : JSON.stringify(body),
}))

const bot = (name: string, extra: Record<string, unknown>) => ({
  name, description: '', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [], instructions: '',
  starters: [], projects: [], roles: [], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...extra,
})

async function askStatus(chat: string): Promise<string> {
  const { asks } = await (await call('GET', `/api/bots/asks?chat=${chat}`)).json() as { asks: Array<{ status: string }> }
  return asks[0]?.status ?? 'none'
}

test("the app stops a turn's running asks when that turn ends", async () => {
  const superDev = await (await call('POST', '/api/bots', bot('Super Dev', { kind: 'general', tools: { read: true, edit: false, web: false } }))).json() as { bot: { id: string } }
  const bizGrill = await (await call('POST', '/api/bots', bot('Biz grill', { kind: 'preset', tools: { read: false, edit: false, web: false }, canAsk: [superDev.bot.id] }))).json() as { bot: { id: string } }
  const chat = await (await call('POST', '/api/jobs', { purpose: 'chat', bot: bizGrill.bot.id, engine: 'claude', prompt: 'fixture:slow' })).json() as { id: string }
  const asked = await call('POST', '/api/bots/ask', { bot: superDev.bot.id, question: 'fixture:slow' }, turnToken(chat.id, await readApiToken()))
  expect(asked.status).toBe(200)
  expect(await askStatus(chat.id)).toBe('running')
  expect((await call('POST', `/api/jobs/${chat.id}/kill`)).status).toBe(200)
  const deadline = Date.now() + 5000
  while ((await askStatus(chat.id)) === 'running' && Date.now() < deadline) await Bun.sleep(50)
  expect(await askStatus(chat.id)).toBe('stopped')
})
