import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { configDir } from './secrets'
import { nextRunAt, parseTimetable, type Timetable } from './task-timetable'
import { atomicJson } from './workflows'

export const TASKS_FILE = 'tasks.json'
export const LATE_MS = 2 * 60_000
export const TASK_TICK_MS = 30_000
const NAME_MAX = 80
const PROMPT_MAX = 4000
const TASKS_PER_CHAT = 20
export const TASK_CHAT_GONE = 'The chat this task belongs to is gone.'
export const TASK_GROUP_CHAT = 'Tasks run in a chat with one bot.'
export const TASK_NO_SESSION = 'Send the bot a message first, then the task can continue that chat.'
export const BUSY_CHAT = 'The bot is busy in this chat. Try again when it finishes.'

export type TaskInput = { name: string; prompt: string; timetable: Timetable }
export type Task = TaskInput & { id: string; chatId: string; owner: string | null; on: boolean; createdAt: number; nextAt: number | null; firedAt?: number; startError?: string }
export type TaskPatch = Partial<TaskInput> & { on?: boolean }
export type StartResult = { ok: true; jobId: string } | { ok: false; error: string }
export type StartTask = (task: Task, late: boolean) => Promise<StartResult>

export function tasksPath(): string {
  return join(configDir(), TASKS_FILE)
}

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

export function parseTaskInput(value: unknown): { ok: true; input: TaskInput } | { ok: false; error: string } {
  const input = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  const [name, prompt] = [text(input.name), text(input.prompt)]
  if (name === '') return { ok: false, error: 'Give the task a name.' }
  if (name.length > NAME_MAX) return { ok: false, error: `Keep the name under ${NAME_MAX} characters.` }
  if (prompt === '') return { ok: false, error: 'Say what the bot should do.' }
  if (prompt.length > PROMPT_MAX) return { ok: false, error: `Keep what to do under ${PROMPT_MAX} characters.` }
  const timetable = parseTimetable(input.timetable)
  return timetable === null ? { ok: false, error: 'Pick when the task runs.' } : { ok: true, input: { name, prompt, timetable } }
}

function isTask(value: unknown): value is Task {
  const task = value as Partial<Task> | null
  return typeof task === 'object' && task !== null && typeof task.id === 'string' && typeof task.chatId === 'string' && typeof task.name === 'string' && typeof task.prompt === 'string' && typeof task.on === 'boolean' && parseTimetable(task.timetable) !== null
}

function load(path: string): Task[] {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { tasks?: unknown }
    return Array.isArray(parsed.tasks) ? parsed.tasks.filter(isTask) : []
  } catch {
    return []
  }
}

export type TaskStore = ReturnType<typeof createTaskStore>

export function createTaskStore(path: string) {
  let tasks = load(path)
  let writes = Promise.resolve()

  const save = (): Promise<void> => {
    const snapshot = { tasks }
    const write = writes.then(async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await atomicJson(path, snapshot)
    })
    writes = write.catch((error) => console.error('tasks write failed', error))
    return write
  }

  const replace = async (id: string, change: (task: Task) => Task): Promise<Task | null> => {
    const current = tasks.find(task => task.id === id)
    if (current === undefined) return null
    const next = change(current)
    tasks = tasks.map(task => task === current ? next : task)
    await save()
    return next
  }

  const scheduled = (task: Task, now: number): Task => {
    const nextAt = task.on ? nextRunAt(task.timetable, now) : null
    return { ...task, nextAt, on: task.on && nextAt !== null }
  }

  return {
    list: (): Task[] => tasks,
    forChat: (chatId: string): Task[] => tasks.filter(task => task.chatId === chatId),
    get: (id: string): Task | undefined => tasks.find(task => task.id === id),
    async create(chatId: string, owner: string | null, input: TaskInput, now: number): Promise<Task> {
      if (tasks.filter(task => task.chatId === chatId).length >= TASKS_PER_CHAT) throw new Error(`This chat already has ${TASKS_PER_CHAT} tasks.`)
      const task = scheduled({ ...input, id: crypto.randomUUID(), chatId, owner, on: true, createdAt: now, nextAt: null }, now)
      tasks = [...tasks, task]
      await save()
      return task
    },
    update: (id: string, patch: TaskPatch, now: number): Promise<Task | null> =>
      replace(id, task => {
        const { startError: _cleared, ...rest } = task
        return scheduled({ ...rest, ...patch }, now)
      }),
    fired: (id: string, at: number): Promise<Task | null> =>
      replace(id, task => ({ ...scheduled(task, at), firedAt: at })),
    startFailed: (id: string, error: string | null): Promise<Task | null> =>
      replace(id, ({ startError: _old, ...task }) => error === null ? task : { ...task, startError: error }),
    async remove(id: string): Promise<boolean> {
      const rest = tasks.filter(task => task.id !== id)
      if (rest.length === tasks.length) return false
      tasks = rest
      await save()
      return true
    },
    async removeChat(chatId: string): Promise<void> {
      const rest = tasks.filter(task => task.chatId !== chatId)
      if (rest.length === tasks.length) return
      tasks = rest
      await save()
    },
  }
}

export type TaskSchedulerDeps = { store: TaskStore; start: StartTask; busy: (chatId: string) => boolean; now: () => number }

export type TaskScheduler = ReturnType<typeof createTaskScheduler>

export function createTaskScheduler({ store, start, busy, now }: TaskSchedulerDeps) {
  let ticking: Promise<void> | null = null

  const launch = async (task: Task, late: boolean): Promise<StartResult> => {
    const result = await start(task, late)
    if (!result.ok && result.error === TASK_CHAT_GONE) {
      await store.remove(task.id)
      return result
    }
    await store.startFailed(task.id, result.ok ? null : result.error)
    return result
  }

  const runDue = async (): Promise<void> => {
    const at = now()
    for (const task of store.list().filter(task => task.on && task.nextAt !== null && task.nextAt <= at)) {
      if (busy(task.chatId)) continue
      const late = at - task.nextAt! > LATE_MS
      const fired = await store.fired(task.id, at)
      if (fired !== null) await launch(fired, late)
    }
  }

  return {
    tick(): Promise<void> {
      ticking ??= runDue().finally(() => { ticking = null })
      return ticking
    },
    async runNow(id: string): Promise<StartResult> {
      const task = store.get(id)
      if (task === undefined) return { ok: false, error: 'That task is gone.' }
      if (busy(task.chatId)) return { ok: false, error: BUSY_CHAT }
      return await launch(task, false)
    },
  }
}
