import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createTaskScheduler, createTaskStore, LATE_MS, parseTaskInput, type StartTask, type Task } from '../server/tasks'

const at = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime()
const daily = { name: 'Inbox summary', prompt: 'Summarise my inbox.', timetable: { repeat: 'daily' as const, time: '09:00' } }

let dir: string
let path: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-tasks-'))
  path = join(dir, 'nested', 'tasks.json')
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('parseTaskInput', () => {
  test('trims the name and prompt and checks the timetable', () => {
    expect(parseTaskInput({ name: '  Stats ', prompt: ' Do it. ', timetable: { repeat: 'daily', time: '9:00' } })).toEqual({ ok: true, input: { name: 'Stats', prompt: 'Do it.', timetable: { repeat: 'daily', time: '09:00' } } })
  })

  test('says what is missing or wrong', () => {
    expect(parseTaskInput({ name: '', prompt: 'x', timetable: daily.timetable })).toEqual({ ok: false, error: 'Give the task a name.' })
    expect(parseTaskInput({ name: 'x', prompt: ' ', timetable: daily.timetable })).toEqual({ ok: false, error: 'Say what the bot should do.' })
    expect(parseTaskInput({ name: 'x', prompt: 'y', timetable: { repeat: 'weekly', time: '09:00', days: [] } })).toEqual({ ok: false, error: 'Pick when the task runs.' })
    expect(parseTaskInput({ name: 'x'.repeat(81), prompt: 'y', timetable: daily.timetable })).toEqual({ ok: false, error: 'Keep the name under 80 characters.' })
  })
})

describe('createTaskStore', () => {
  test('a new task is on, owned, and due at its next time; it survives a new store', async () => {
    const store = createTaskStore(path)
    const task = await store.create('chat1', 'u1', daily, at(2026, 12, 15, 8))
    expect(task).toMatchObject({ chatId: 'chat1', owner: 'u1', name: 'Inbox summary', on: true, nextAt: at(2026, 12, 15, 9) })
    expect(createTaskStore(path).forChat('chat1')).toEqual([task])
  })

  test('turning a task off clears its next time; turning it back on counts from now', async () => {
    const store = createTaskStore(path)
    const task = await store.create('chat1', 'u1', daily, at(2026, 12, 15, 8))
    expect((await store.update(task.id, { on: false }, at(2026, 12, 15, 8)))?.nextAt).toBeNull()
    expect((await store.update(task.id, { on: true }, at(2026, 12, 15, 10)))?.nextAt).toBe(at(2026, 12, 16, 9))
  })

  test('removing a chat removes its tasks only', async () => {
    const store = createTaskStore(path)
    await store.create('chat1', 'u1', daily, 0)
    const kept = await store.create('chat2', 'u1', daily, 0)
    await store.removeChat('chat1')
    expect(store.list()).toEqual([kept])
  })

  test('a chat holds at most 20 tasks', async () => {
    const store = createTaskStore(path)
    for (let index = 0; index < 20; index++) await store.create('chat1', 'u1', daily, 0)
    await expect(store.create('chat1', 'u1', daily, 0)).rejects.toThrow('This chat already has 20 tasks.')
  })
})

describe('createTaskScheduler', () => {
  const setup = async (now: { value: number }, busy = new Set<string>()) => {
    const store = createTaskStore(path)
    const started: { task: Task; late: boolean }[] = []
    let result: Awaited<ReturnType<StartTask>> = { ok: true, jobId: 'job1' }
    const scheduler = createTaskScheduler({ store, start: async (task, late) => { started.push({ task, late }); return result }, busy: chatId => busy.has(chatId), now: () => now.value })
    return { store, started, scheduler, fail: (error: string) => { result = { ok: false, error } } }
  }

  test('a due task starts once and moves to its next time', async () => {
    const now = { value: at(2026, 12, 15, 8) }
    const { store, started, scheduler } = await setup(now)
    const task = await store.create('chat1', 'u1', daily, now.value)
    now.value = at(2026, 12, 15, 9, 0)
    await scheduler.tick()
    await scheduler.tick()
    expect(started.map(run => [run.task.id, run.late])).toEqual([[task.id, false]])
    expect(store.get(task.id)).toMatchObject({ nextAt: at(2026, 12, 16, 9), firedAt: at(2026, 12, 15, 9) })
  })

  test('several missed times run once, marked late', async () => {
    const now = { value: at(2026, 12, 15, 8) }
    const { store, started, scheduler } = await setup(now)
    await store.create('chat1', 'u1', daily, now.value)
    now.value = at(2026, 12, 18, 12)
    await scheduler.tick()
    expect(started.map(run => run.late)).toEqual([true])
    expect(started[0]!.late).toBe(now.value - at(2026, 12, 15, 9) > LATE_MS)
    expect(store.list()[0]!.nextAt).toBe(at(2026, 12, 19, 9))
  })

  test('a busy chat waits: the task stays due and starts when the chat is free', async () => {
    const now = { value: at(2026, 12, 15, 9) }
    const busy = new Set(['chat1'])
    const { store, started, scheduler } = await setup(now, busy)
    await store.create('chat1', 'u1', daily, at(2026, 12, 15, 8))
    await scheduler.tick()
    expect(started).toEqual([])
    busy.clear()
    await scheduler.tick()
    expect(started).toHaveLength(1)
  })

  test('a run that cannot start is kept on the task as the reason', async () => {
    const now = { value: at(2026, 12, 15, 9) }
    const { store, scheduler, fail } = await setup(now)
    const task = await store.create('chat1', 'u1', daily, at(2026, 12, 15, 8))
    fail('The bot is no longer available.')
    await scheduler.tick()
    expect(store.get(task.id)).toMatchObject({ startError: 'The bot is no longer available.', nextAt: at(2026, 12, 16, 9) })
  })

  test('a task whose chat is gone is removed', async () => {
    const now = { value: at(2026, 12, 15, 9) }
    const { store, scheduler, fail } = await setup(now)
    await store.create('chat1', 'u1', daily, at(2026, 12, 15, 8))
    fail('The chat this task belongs to is gone.')
    await scheduler.tick()
    expect(store.list()).toEqual([])
  })

  test('a once task turns off after it runs', async () => {
    const now = { value: at(2026, 12, 15, 8) }
    const { store, scheduler } = await setup(now)
    const task = await store.create('chat1', 'u1', { ...daily, timetable: { repeat: 'once', time: '09:00', date: '2026-12-15' } }, now.value)
    now.value = at(2026, 12, 15, 9)
    await scheduler.tick()
    expect(store.get(task.id)).toMatchObject({ on: false, nextAt: null })
  })

  test('run now starts the task without moving its next time, and refuses a busy chat', async () => {
    const now = { value: at(2026, 12, 15, 8) }
    const busy = new Set<string>()
    const { store, started, scheduler } = await setup(now, busy)
    const task = await store.create('chat1', 'u1', daily, now.value)
    expect(await scheduler.runNow(task.id)).toEqual({ ok: true, jobId: 'job1' })
    expect(store.get(task.id)?.nextAt).toBe(at(2026, 12, 15, 9))
    busy.add('chat1')
    expect(await scheduler.runNow(task.id)).toEqual({ ok: false, error: 'The bot is busy in this chat. Try again when it finishes.' })
    expect(started).toHaveLength(1)
  })
})
