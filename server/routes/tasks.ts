import { Elysia } from 'elysia'

import { gate, openNow, principalOf, type Principal } from '../gate'
import { hiddenThread, type JobManager, type JobRecord } from '../jobs'
import { canReadChat, canWriteChat, firstAdminNow, onlyOwnerCanReply, ownerOf } from '../ownership'
import { describeTimetable } from '../task-timetable'
import { parseTaskInput, type Task, type TaskPatch, type TaskScheduler, type TaskStore } from '../tasks'
import { turnPrincipal } from '../turn-tokens'

const RUNS_SHOWN = 5
const NOT_FOUND = 'task not found'
const TURN_CANT_SCHEDULE = "This turn can't make tasks."

export type TaskRunView = { jobId: string; at: number; endedAt: number | null; status: 'running' | 'done' | 'failed' | 'stopped'; late: boolean }
export type TaskView = Task & { when: string; runs: TaskRunView[] }
export type TaskCounts = Record<string, { count: number; failed: number }>

type Deps = { manager: JobManager; store: TaskStore; scheduler: TaskScheduler; now?: () => number }

const runStatus = (job: JobRecord): TaskRunView['status'] => job.status === 'running' ? 'running' : job.stoppedAt !== undefined ? 'stopped' : job.status

export function taskRuns(jobs: readonly JobRecord[], taskId: string): TaskRunView[] {
  return jobs.filter(job => job.task?.id === taskId)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, RUNS_SHOWN)
    .map(job => ({ jobId: job.id, at: job.startedAt, endedAt: job.endedAt, status: runStatus(job), late: job.task?.late === true }))
}

export const needsYou = (task: Task, runs: readonly TaskRunView[]): boolean => task.startError !== undefined || runs[0]?.status === 'failed'

export function tasksRoutes({ manager, store, scheduler, now = Date.now }: Deps): Elysia {
  const view = (task: Task): TaskView => ({ ...task, when: describeTimetable(task.timetable), runs: taskRuns(manager.listJobs(), task.id) })
  const chatRoot = (chatId: string): JobRecord | undefined => {
    const root = manager.getJob(chatId)
    return root !== undefined && root.purpose === 'chat' && root.threadRoot === root.id && root.group === undefined && root.deletedAt === undefined && !hiddenThread(root) ? root : undefined
  }
  const writes = (principal: Principal, root: JobRecord): boolean => principal.via === 'open' ? openNow(principal) : canWriteChat(principal, root, null)
  const reads = (principal: Principal, root: JobRecord): boolean => principal.via === 'open' ? openNow(principal) : canReadChat(principal, root, null)

  const chatFor = async (request: Request, chatId: string, set: { status?: number | string }): Promise<JobRecord | { error: string }> => {
    const root = chatRoot(chatId)
    const principal = principalOf(request)
    if (principal.via === 'turn') { set.status = 403; return { error: TURN_CANT_SCHEDULE } }
    if (root === undefined || !reads(principal, root)) { set.status = 404; return { error: 'chat not found' } }
    if (!writes(principal, root)) { set.status = 403; return { error: await onlyOwnerCanReply(ownerOf(root, firstAdminNow())) } }
    return root
  }
  const taskFor = async (request: Request, id: string, set: { status?: number | string }): Promise<Task | { error: string }> => {
    const task = store.get(id)
    if (task === undefined) { set.status = 404; return { error: NOT_FOUND } }
    const root = await chatFor(request, task.chatId, set)
    if ('error' in root) { set.status = 404; return { error: NOT_FOUND } }
    return task
  }
  const create = async (root: JobRecord, body: unknown, set: { status?: number | string }) => {
    const parsed = parseTaskInput(body)
    if (!parsed.ok) { set.status = 400; return { error: parsed.error } }
    try {
      return { task: view(await store.create(root.id, ownerOf(root, firstAdminNow()), parsed.input, now())) }
    } catch (error) {
      set.status = 409
      return { error: (error as Error).message }
    }
  }

  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/tasks', ({ request }) => {
      const principal = principalOf(request)
      const counts: TaskCounts = {}
      for (const task of store.list()) {
        const root = chatRoot(task.chatId)
        if (root === undefined || !reads(principal, root)) continue
        const entry = counts[task.chatId] ?? { count: 0, failed: 0 }
        counts[task.chatId] = { count: entry.count + 1, failed: entry.failed + (needsYou(task, taskRuns(manager.listJobs(), task.id)) ? 1 : 0) }
      }
      return { chats: counts }
    })
    .get('/api/jobs/:id/tasks', async ({ params, request, set }) => {
      const root = await chatFor(request, params.id, set)
      return 'error' in root ? root : { tasks: store.forChat(root.id).map(view) }
    })
    .post('/api/jobs/:id/tasks', async ({ params, request, set, body }) => {
      const root = await chatFor(request, params.id, set)
      return 'error' in root ? root : await create(root, body, set)
    })
    .patch('/api/tasks/:id', async ({ params, request, set, body }) => {
      const task = await taskFor(request, params.id, set)
      if ('error' in task) return task
      const input = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      const patch: TaskPatch = {}
      if ('name' in input || 'prompt' in input || 'timetable' in input) {
        const parsed = parseTaskInput({ name: task.name, prompt: task.prompt, timetable: task.timetable, ...input })
        if (!parsed.ok) { set.status = 400; return { error: parsed.error } }
        Object.assign(patch, parsed.input)
      }
      if ('on' in input) {
        if (typeof input.on !== 'boolean') { set.status = 400; return { error: 'Send on as true or false.' } }
        patch.on = input.on
      }
      const updated = await store.update(task.id, patch, now())
      return updated === null ? (set.status = 404, { error: NOT_FOUND }) : { task: view(updated) }
    })
    .delete('/api/tasks/:id', async ({ params, request, set }) => {
      const task = await taskFor(request, params.id, set)
      if ('error' in task) return task
      await store.remove(task.id)
      return { ok: true }
    })
    .post('/api/tasks/:id/run', async ({ params, request, set }) => {
      const task = await taskFor(request, params.id, set)
      if ('error' in task) return task
      const started = await scheduler.runNow(task.id)
      if (!started.ok) { set.status = 409; return { error: started.error } }
      return { jobId: started.jobId, task: view(store.get(task.id) ?? task) }
    })
    .post('/api/bots/tasks', async ({ request, set, body }) => {
      const principal = await turnPrincipal(request, manager.getJob)
      const turn = principal === null || principal === 'invalid' ? undefined : manager.getJob(principal.turn)
      const root = principal === null || principal === 'invalid' ? undefined : chatRoot(principal.chatId)
      if (turn === undefined || root === undefined || turn.purpose !== 'chat' || turn.askChat !== undefined || turn.task !== undefined) { set.status = 403; return { error: TURN_CANT_SCHEDULE } }
      return await create(root, body, set)
    })
}
