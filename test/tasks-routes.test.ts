import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'

import { createJobManager, type JobManager } from '../server/jobs'
import { tasksRoutes } from '../server/routes/tasks'
import { writeConfig } from '../server/secrets'
import { BUSY_CHAT, createTaskScheduler, createTaskStore, type TaskStore } from '../server/tasks'

let config: string, home: string, manager: JobManager, store: TaskStore
const busy = new Set<string>()
const started: string[] = []
const roles = { plan: { engine: 'claude', model: null }, execute: { engine: 'claude', model: null }, review: { engine: 'codex', model: null } }
const weekly = { name: 'Page stats', prompt: 'Report last week.', timetable: { repeat: 'weekly', time: '9:00', days: [1] } }

beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'skd-tasks-routes-'))
  home = await mkdtemp(join(homedir(), 'skd-tasks-routes-home-'))
  Object.assign(process.env, { SKD_CONFIG_DIR: config, SKD_FAKE_ENGINES: '1' })
  await writeConfig({ roles })
  manager = createJobManager()
  store = createTaskStore(join(config, 'tasks.json'))
  busy.clear()
  started.length = 0
})
afterEach(async () => {
  for (const job of manager.listJobs()) if (job.status === 'running') await manager.killJob(job.id)
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_FAKE_ENGINES
  await rm(config, { recursive: true, force: true })
  await rm(home, { recursive: true, force: true })
})

function buildApp() {
  const scheduler = createTaskScheduler({ store, busy: chatId => busy.has(chatId), now: Date.now, start: async task => { started.push(task.id); return { ok: true, jobId: 'job-run' } } })
  const app = new Elysia().use(tasksRoutes({ manager, store, scheduler }))
  return async (method: string, path: string, body?: unknown) => {
    const response = await app.handle(new Request(`http://localhost${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
    return { status: response.status, body: await response.json() as Record<string, any> }
  }
}

async function chat(): Promise<string> {
  const created = await manager.createJob({ engine: 'claude', cwd: home, prompt: 'hello', label: 'Hello', purpose: 'chat' }, () => ({ cmd: 'true', args: [], env: {} }))
  if (!created.ok) throw new Error(created.error)
  return created.job.id
}

describe('task routes', () => {
  test('a chat\'s tasks can be made, listed, switched off and deleted', async () => {
    const send = buildApp()
    const chatId = await chat()
    const made = await send('POST', `/api/jobs/${chatId}/tasks`, weekly)
    expect(made.status).toBe(200)
    expect(made.body.task).toMatchObject({ chatId, name: 'Page stats', on: true, when: 'Mondays 9:00', runs: [] })
    const id = made.body.task.id as string
    expect((await send('GET', `/api/jobs/${chatId}/tasks`)).body.tasks.map((task: { id: string }) => task.id)).toEqual([id])
    const off = await send('PATCH', `/api/tasks/${id}`, { on: false })
    expect(off.body.task).toMatchObject({ on: false, nextAt: null })
    const renamed = await send('PATCH', `/api/tasks/${id}`, { name: 'Stats' })
    expect(renamed.body.task).toMatchObject({ name: 'Stats', prompt: 'Report last week.', on: false })
    expect((await send('DELETE', `/api/tasks/${id}`)).body).toEqual({ ok: true })
    expect((await send('GET', `/api/jobs/${chatId}/tasks`)).body.tasks).toEqual([])
  })

  test('bad input says what is wrong, and an unknown chat or task is not found', async () => {
    const send = buildApp()
    const chatId = await chat()
    expect(await send('POST', `/api/jobs/${chatId}/tasks`, { ...weekly, prompt: '' })).toEqual({ status: 400, body: { error: 'Say what the bot should do.' } })
    expect((await send('POST', '/api/jobs/nope/tasks', weekly)).status).toBe(404)
    expect((await send('PATCH', '/api/tasks/nope', { on: true })).status).toBe(404)
    const id = (await send('POST', `/api/jobs/${chatId}/tasks`, weekly)).body.task.id
    expect(await send('PATCH', `/api/tasks/${id}`, { on: 'yes' })).toEqual({ status: 400, body: { error: 'Send on as true or false.' } })
  })

  test('run now starts the task, and a busy chat says so', async () => {
    const send = buildApp()
    const chatId = await chat()
    const id = (await send('POST', `/api/jobs/${chatId}/tasks`, weekly)).body.task.id
    expect((await send('POST', `/api/tasks/${id}/run`)).body.jobId).toBe('job-run')
    busy.add(chatId)
    expect(await send('POST', `/api/tasks/${id}/run`)).toEqual({ status: 409, body: { error: BUSY_CHAT } })
    expect(started).toEqual([id])
  })

  test('the counts list each chat with its tasks and how many need you', async () => {
    const send = buildApp()
    const chatId = await chat()
    const id = (await send('POST', `/api/jobs/${chatId}/tasks`, weekly)).body.task.id
    await send('POST', `/api/jobs/${chatId}/tasks`, { ...weekly, name: 'Other' })
    await store.startFailed(id, 'The bot is no longer available.')
    expect((await send('GET', '/api/tasks')).body).toEqual({ chats: { [chatId]: { count: 2, failed: 1 } } })
  })

  test('a bot can make a task only from its own running turn', async () => {
    const send = buildApp()
    expect(await send('POST', '/api/bots/tasks', weekly)).toEqual({ status: 403, body: { error: "This turn can't make tasks." } })
  })
})
