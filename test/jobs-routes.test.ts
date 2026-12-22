import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { Elysia } from 'elysia'

import { createApp } from '../server/index'
import { createJobManager } from '../server/jobs'
import type { JobManager } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { engineArgs } from '../server/jobs-engine-iface'
import { CHAT_TITLE_MAX, LIVE_TURNS_INVALID, jobsRoutes, safeEnqueue } from '../server/routes/jobs'
import { createClaudeAccounts } from '../server/claude-accounts'
import { codeAcrossCut, leakedRun } from './support/account-code'
import { historyRoutes } from '../server/routes/history'
import { createChatQueue } from '../server/chat-queue'
import { attentionKey, createAttentionStore } from '../server/attention'
import { attentionEvents } from '../server/attention-events'
import { readApiToken, writeConfig } from '../server/secrets'
import { botUsableBy, createBotStore, readBotRecents, resolveBot, SHIKIDAN_BOT, type Bot } from '../server/bots'
import { CHAT_RULES, CHAT_STYLE_RULES } from '../server/chat-profile'
import { PROJECTS_FIRST, projectsBlock } from '../server/project-prompt'
import { initScratchGitRepo, runGit } from './support/scratch-git-repo'
import { seedProject } from './support/projects'
import { executionPlan } from './support/execution-plan'
import { BOTS_ASK_ONLY, OWN_CHAT_ONLY, turnOf, turnPrincipal, turnToken } from '../server/turn-tokens'
import { botsRoutes } from '../server/routes/bots'
import { holdTurnsWith, UPDATING } from '../server/self-update'
import { effectiveTools, readPolicy } from '../server/tool-policy'
import { createGroupStore } from '../server/groups'
import { closeTeamApps, teamApp } from './support/team-app'

const echoResolver: EngineResolver = ({ prompt }) => ({ cmd: 'echo', args: [prompt], env: {} })
const sleepResolver: EngineResolver = () => ({ cmd: 'sleep', args: ['30'], env: {} })

let configDir: string
let repo: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-jobs-routes-config-'))
  process.env.SKD_CONFIG_DIR = configDir

  repo = await mkdtemp(join(homedir(), 'mc-jobs-routes-scratch-'))
  await initScratchGitRepo(repo)
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(repo, { recursive: true, force: true })
})

function buildApp(manager: JobManager, resolver: EngineResolver, knownDirectories?: () => string[]): Elysia {
  return new Elysia().use(jobsRoutes(manager, resolver, knownDirectories === undefined ? {} : { knownDirectories }))
}

const REBIND = 'http://rebind.example'

function post(path: string, body: unknown, origin = 'http://localhost'): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  return new Request(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
}

function get(path: string, origin = 'http://localhost'): Request {
  return new Request(`${origin}${path}`)
}

async function pollUntilDone(
  app: Elysia,
  id: string,
  timeoutMs = 3000,
): Promise<{ id: string; status: string; diffStat: string | null; stoppedAt?: number }> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const response = await app.handle(get('/api/jobs'))
    const { jobs } = (await response.json()) as { jobs: Array<{ id: string; status: string; diffStat: string | null; stoppedAt?: number }> }
    const job = jobs.find((entry) => entry.id === id)
    if (job !== undefined && job.status !== 'running') return job
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle within ${timeoutMs}ms`)
    await new Promise((resolveWait) => setTimeout(resolveWait, 20))
  }
}

describe('POST /api/jobs', () => {
  test('rejects a rebinding host', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'x' }, REBIND),
    )
    expect(response.status).toBe(403)
  })

  test('rejects an incomplete payload', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(post('/api/jobs', { engine: 'claude' }))
    expect(response.status).toBe(400)
  })

  test('rejects a cwd outside HOME', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: '/tmp', prompt: 'hi', label: 'x' }),
    )
    expect(response.status).toBe(400)
  })

  test('creates a job that completes with a readable log and a diffStat', async () => {
    const app = buildApp(createJobManager(), echoResolver)

    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hello-from-route', label: 'route-smoke' }),
    )
    expect(created.status).toBe(200)
    const job = (await created.json()) as { id: string; status: string }
    expect(job.status).toBe('running')

    const finished = await pollUntilDone(app, job.id)
    expect(finished.status).toBe('done')

    const log = await app.handle(get(`/api/jobs/${job.id}/log`))
    expect(log.status).toBe(200)
    expect(await log.text()).toContain('hello-from-route')
  })

  test('passes SKD_JOB_ID and the legacy MC_JOB_ID in the spawned process env', async () => {
    const envResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', 'echo "job=$SKD_JOB_ID legacy=$MC_JOB_ID"'], env: {} })
    const app = buildApp(createJobManager(), envResolver)

    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'mc-job-id' }),
    )
    expect(created.status).toBe(200)
    const job = (await created.json()) as { id: string }

    const finished = await pollUntilDone(app, job.id)
    expect(finished.status).toBe('done')

    const log = await app.handle(get(`/api/jobs/${job.id}/log`))
    expect(await log.text()).toContain(`job=${job.id} legacy=${job.id}`)
  })

  test('passes an optional model to the resolver and stores it on the record', async () => {
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capturingResolver(calls))

    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'with-model', model: 'opus' }),
    )
    expect(created.status).toBe(200)
    expect(calls[0]?.model).toBe('opus')
    expect(((await created.json()) as { model: string | null }).model).toBe('opus')

    const { jobs } = (await (await app.handle(get('/api/jobs'))).json()) as {
      jobs: Array<{ label: string; model: string | null }>
    }
    expect(jobs.find((row) => row.label === 'with-model')?.model).toBe('opus')
  })

  test('defaults the record model to null when none is sent', async () => {
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capturingResolver(calls))

    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'no-model' }),
    )
    expect(((await created.json()) as { model: string | null }).model).toBeNull()
    expect(calls[0]?.model).toBeUndefined()
  })

  test('rejects a model longer than 100 characters', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'l', model: 'x'.repeat(101) }),
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'model too long' })
  })
})

describe('GET /api/jobs', () => {
  test('rejects a rebinding host', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(get('/api/jobs', REBIND))
    expect(response.status).toBe(403)
  })

  test('lists dispatched jobs', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'listed' }),
    )
    const job = (await created.json()) as { id: string }

    const response = await app.handle(get('/api/jobs'))
    const { jobs } = (await response.json()) as { jobs: Array<{ label: string; turns: number; lastTool: string | null }> }
    expect(jobs.some((entry) => entry.label === 'listed')).toBe(true)
    expect(jobs.find((entry) => entry.label === 'listed')).toMatchObject({ turns: 0, lastTool: null, slowAt: null })

    await pollUntilDone(app, job.id)
  })

  test('lists only the first line of each prompt, so the list stays small for remote browsers', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: `Fix the login page\n${'long spec line\n'.repeat(2000)}`, label: 'long-prompt' }))
    const job = (await created.json()) as { id: string }

    const { jobs } = (await (await app.handle(get('/api/jobs'))).json()) as { jobs: Array<{ label: string; prompt: string }> }
    expect(jobs.find((entry) => entry.label === 'long-prompt')?.prompt).toBe('Fix the login page')

    await pollUntilDone(app, job.id)
  })

  test('carries the Claude session of the terminal that started a job, even after that terminal ended', async () => {
    const terminals = { list: () => [{ id: 'live', sessionId: 'conv-2' }], ended: () => [{ id: 'gone', sessionId: 'conv-1' }] }
    const app = new Elysia().use(jobsRoutes(createJobManager(), echoResolver, { terminals }))
    const started = await Promise.all(['gone', 'live', 'unknown'].map(async (terminalId) => (await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: terminalId, terminalId }))).json()) as { id: string }))
    await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'none' }))

    const { jobs } = (await (await app.handle(get('/api/jobs'))).json()) as { jobs: Array<{ label: string; terminalSessionId?: string }> }
    expect(Object.fromEntries(jobs.map((entry) => [entry.label, entry.terminalSessionId ?? null]))).toEqual({ gone: 'conv-1', live: 'conv-2', unknown: null, none: null })

    await Promise.all(started.map((job) => pollUntilDone(app, job.id)))
  })
})

describe('POST /api/jobs/:id/reviewed', () => {
  test('rejects a rebinding host', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(post('/api/jobs/does-not-exist/reviewed', {}, REBIND))
    expect(response.status).toBe(403)
  })

  test('404s for an unknown job id', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(post('/api/jobs/does-not-exist/reviewed', {}))
    expect(response.status).toBe(404)
  })

  test('stamps reviewedAt, keeps it stable on a repeat call, and drops the job from the flow queue', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, echoResolver)

    const created = await app.handle(
      post('/api/jobs', { engine: 'glm', cwd: repo, prompt: executionPlan('hi'), label: 'reviewed-me' }),
    )
    const job = (await created.json()) as { id: string }
    const finished = await pollUntilDone(app, job.id)
    expect(finished.status).toBe('done')

    const listed = await app.handle(get('/api/jobs'))
    const { jobs } = (await listed.json()) as { jobs: Array<{ id: string; reviewedAt: number | null }> }
    expect(jobs.find((entry) => entry.id === job.id)?.reviewedAt).toBeNull()

    const marked = await app.handle(post(`/api/jobs/${job.id}/reviewed`, {}))
    expect(marked.status).toBe(200)
    const reviewed = (await marked.json()) as { reviewedAt: number }
    expect(typeof reviewed.reviewedAt).toBe('number')

    const again = await app.handle(post(`/api/jobs/${job.id}/reviewed`, {}))
    expect(((await again.json()) as { reviewedAt: number }).reviewedAt).toBe(reviewed.reviewedAt)

    const relisted = await app.handle(get('/api/jobs'))
    const listedAgain = (await relisted.json()) as { jobs: Array<{ id: string; reviewedAt: number | null }> }
    expect(listedAgain.jobs.find((entry) => entry.id === job.id)?.reviewedAt).toBe(reviewed.reviewedAt)
    expect(manager.getJob(job.id)?.reviewedAt).toBe(reviewed.reviewedAt)
  })
})

describe('GET /api/jobs/:id/log', () => {
  test('404s for an unknown job id', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(get('/api/jobs/does-not-exist/log'))
    expect(response.status).toBe(404)
  })
})

describe('POST /api/jobs/:id/kill', () => {
  test('rejects a rebinding host', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(post('/api/jobs/does-not-exist/kill', {}, REBIND))
    expect(response.status).toBe(403)
  })

  test('errors for a job id that is not running', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(post('/api/jobs/does-not-exist/kill', {}))
    expect(response.status).toBe(404)
  })

  test('kills a running job', async () => {
    const app = buildApp(createJobManager(), sleepResolver)

    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'kill-me' }),
    )
    const job = (await created.json()) as { id: string }

    const killed = await app.handle(post(`/api/jobs/${job.id}/kill`, {}))
    expect(killed.status).toBe(200)

    const finished = await pollUntilDone(app, job.id)
    expect(finished.status).toBe('failed')
    expect(finished.stoppedAt).toBeNumber()
    expect(createJobManager().getJob(job.id)?.stoppedAt).toBeNumber()
  })

  test('marks a failed agent stopped, so it no longer waits on anyone', async () => {
    const app = buildApp(createJobManager(), () => ({ cmd: 'false', args: [], env: {} }))
    const job = (await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'fail-me' }))).json()) as { id: string }
    expect((await pollUntilDone(app, job.id)).status).toBe('failed')

    const stopped = await app.handle(post(`/api/jobs/${job.id}/kill`, {}))
    expect(stopped.status).toBe(200)
    expect(createJobManager().getJob(job.id)?.stoppedAt).toBeNumber()
  })

  test('marking a chat read stops its failed agents that were not retried and clears its alert', async () => {
    const attention = createAttentionStore(join(mkdtempSync(join(tmpdir(), 'mc-attention-')), 'attention.json'))
    const manager = createJobManager()
    const app = new Elysia().use(jobsRoutes(manager, echoResolver, { attention }))
    const failing: EngineResolver = () => ({ cmd: 'false', args: [], env: {} })
    const root = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'h', label: 'h', purpose: 'chat' }, echoResolver)
    if (!root.ok) throw new Error('create failed')
    const agent = async (label: string, resolver: EngineResolver) => {
      const made = await manager.createJob({ engine: 'claude', cwd: repo, prompt: label, label, chatId: root.job.id }, resolver)
      if (!made.ok) throw new Error('create failed')
      const deadline = Date.now() + 3000
      while (manager.getJob(made.job.id)?.status === 'running' && Date.now() < deadline) await new Promise(wait => setTimeout(wait, 20))
      return made.job.id
    }
    const retried = await agent('fix', failing)
    const failed = await agent('fix', failing)
    const done = await agent('docs', echoResolver)
    await attention.raise({ key: attentionKey.needs(root.job.id), kind: 'needs', title: 'chat', detail: 'Needs you: fix', command: null, chatId: root.job.id, jobId: null, requestId: null })

    const read = await app.handle(post(`/api/jobs/${root.job.id}/read`, {}))
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual({ read: 1 })
    expect(manager.getJob(failed)?.stoppedAt).toBeNumber()
    expect(manager.getJob(retried)?.stoppedAt).toBeUndefined()
    expect(manager.getJob(done)?.stoppedAt).toBeUndefined()
    expect(attention.list()).toEqual([])
    expect(await (await app.handle(post(`/api/jobs/${root.job.id}/read`, {}))).json()).toEqual({ read: 0 })
    expect((await app.handle(post(`/api/jobs/${failed}/read`, {}))).status).toBe(404)
  })

  test('still answers not running for an agent that finished without failing', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const job = (await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'done-me' }))).json()) as { id: string }
    expect((await pollUntilDone(app, job.id)).status).toBe('done')

    const refused = await app.handle(post(`/api/jobs/${job.id}/kill`, {}))
    expect(refused.status).toBe(404)
    expect(createJobManager().getJob(job.id)?.stoppedAt).toBeUndefined()
  })
})

describe('GET /api/jobs/:id/stream', () => {
  test('rejects a rebinding host', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(get('/api/jobs/does-not-exist/stream', REBIND))
    expect(response.status).toBe(403)
  })

  test('404s for an unknown job id', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(get('/api/jobs/does-not-exist/stream'))
    expect(response.status).toBe(404)
  })

  test('streams the initial log tail then closes cleanly when the client aborts', async () => {
    const app = buildApp(createJobManager(), echoResolver)

    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'stream-me', label: 'stream' }),
    )
    const job = (await created.json()) as { id: string }
    await pollUntilDone(app, job.id)

    const server = app.listen({ hostname: '127.0.0.1', port: 0 })
    const base = `http://127.0.0.1:${server.server?.port}`
    const controller = new AbortController()

    try {
      const response = await fetch(`${base}/api/jobs/${job.id}/stream`, {
        signal: controller.signal,
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/event-stream')

      const reader = response.body?.getReader()
      expect(reader).toBeDefined()
      const { value } = await reader!.read()
      const chunk = new TextDecoder().decode(value)
      expect(chunk).toContain('data:')
      expect(chunk).toContain('stream-me')

      controller.abort()
      await expect(reader!.read()).rejects.toBeDefined()
    } finally {
      server.stop(true)
    }
  })
})

describe('GET /api/jobs/:id/activity', () => {
  const STREAM_LINE =
    '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"server/flow.ts"}}]}}'

  test('rejects a rebinding host and 404s an unknown id', async () => {
    const app = buildApp(createJobManager(), echoResolver)

    expect((await app.handle(get('/api/jobs/nope/activity', REBIND))).status).toBe(403)
    expect((await app.handle(get('/api/jobs/nope/activity'))).status).toBe(404)
  })

  test('parses the job log into a feed and reports the running activity on the list row', async () => {
    const app = buildApp(createJobManager(), echoResolver)

    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: STREAM_LINE, label: 'activity-smoke' }),
    )
    const job = (await created.json()) as { id: string }
    await pollUntilDone(app, job.id)

    const feed = (await (await app.handle(get(`/api/jobs/${job.id}/activity`))).json()) as {
      status: string
      currentActivity: string | null
      events: Array<{ kind: string; title: string; detail: string }>
    }
    expect(feed.status).toBe('done')
    expect(feed.events).toEqual([{ kind: 'tool', title: 'Edit', detail: 'server/flow.ts' }])
    expect(feed.currentActivity).toBe('Edit · server/flow.ts')

    const { jobs } = (await (await app.handle(get('/api/jobs'))).json()) as {
      jobs: Array<{ id: string; currentActivity: string | null; turns: number; lastTool: string | null }>
    }
    expect(jobs.find((row) => row.id === job.id)?.currentActivity).toBe('Edit · server/flow.ts')
    expect(jobs.find((row) => row.id === job.id)?.turns).toBe(1)
    expect(jobs.find((row) => row.id === job.id)?.lastTool).toBe('Edit')
  })

  test('returns an empty feed for a job whose output is not stream-json', async () => {
    const app = buildApp(createJobManager(), echoResolver)

    const created = await app.handle(
      post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'plain text output', label: 'plain' }),
    )
    const job = (await created.json()) as { id: string }
    await pollUntilDone(app, job.id)

    const feed = (await (await app.handle(get(`/api/jobs/${job.id}/activity`))).json()) as {
      currentActivity: string | null
      events: unknown[]
    }
    expect(feed.events).toEqual([])
    expect(feed.currentActivity).toBeNull()
  })
})

const SESSION_LINE = '{"type":"system","subtype":"init","session_id":"sess-1"}'

// Echoes one real init line so the pump finds a session id exactly the way it does for claude.
const sessionResolver: EngineResolver = () => ({ cmd: 'echo', args: [SESSION_LINE], env: {} })

function capturingResolver(calls: EngineResolverParams[]): EngineResolver {
  return (params) => {
    calls.push(params)
    return { cmd: 'echo', args: [SESSION_LINE], env: {} }
  }
}

async function dispatch(
  app: Elysia,
  body: Record<string, unknown>,
): Promise<{ id: string }> {
  const response = await app.handle(post('/api/jobs', body))
  return (await response.json()) as { id: string }
}

describe('POST /api/jobs/:id/reply', () => {
  test('rejects a rebinding host', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const response = await app.handle(post('/api/jobs/anything/reply', { message: 'hi' }, REBIND))
    expect(response.status).toBe(403)
  })

  test('404s for an unknown job', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const response = await app.handle(post('/api/jobs/nope/reply', { message: 'hi' }))
    expect(response.status).toBe(404)
  })

  test('rejects a blank message', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const job = await dispatch(app, { engine: 'claude', cwd: repo, prompt: 'p', label: 'l' })
    await pollUntilDone(app, job.id)

    const response = await app.handle(post(`/api/jobs/${job.id}/reply`, { message: '   ' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'message is required' })
  })

  test('chains a new job whose argv carries --resume with the parent session id', async () => {
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capturingResolver(calls))

    const parent = await dispatch(app, {
      engine: 'claude',
      cwd: repo,
      prompt: 'reply with the word alpha',
      label: 'thread-work',
    })
    await pollUntilDone(app, parent.id)

    const response = await app.handle(
      post(`/api/jobs/${parent.id}/reply`, { message: 'what word did you say?' }),
    )
    expect(response.status).toBe(200)
    const child = (await response.json()) as {
      id: string
      engine: string
      cwd: string
      label: string
      prompt: string
      parentJobId: string
      threadRoot: string
    }

    expect(child.id).not.toBe(parent.id)
    expect(child.engine).toBe('claude')
    expect(child.label).toBe('thread-work')
    expect(child.prompt).toBe('what word did you say?')
    expect(child.parentJobId).toBe(parent.id)
    expect(child.threadRoot).toBe(parent.id)

    expect(calls[1]?.resumeSessionId).toBe('sess-1')
    expect(engineArgs('claude', 'what word did you say?', calls[1]?.resumeSessionId)).toEqual([
      '--resume',
      'sess-1',
      '-p',
      'what word did you say?',
      '--output-format',
      'stream-json',
      '--verbose',
    ])
    expect(calls[0]?.resumeSessionId).toBeUndefined()
  })

  test('a reply inherits the parent model', async () => {
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capturingResolver(calls))

    const parent = await dispatch(app, {
      engine: 'claude',
      cwd: repo,
      prompt: 'reply with the word alpha',
      label: 'thread-work',
      model: 'opus',
    })
    await pollUntilDone(app, parent.id)

    const child = (await (
      await app.handle(post(`/api/jobs/${parent.id}/reply`, { message: 'again' }))
    ).json()) as { id: string; model: string | null }
    expect(child.model).toBe('opus')
    expect(calls[1]?.model).toBe('opus')
    await pollUntilDone(app, child.id)
  })

  test('a reply to the reply stays on the same thread root', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const root = await dispatch(app, { engine: 'claude', cwd: repo, prompt: 'one', label: 'l' })
    await pollUntilDone(app, root.id)

    const first = (await (
      await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'two' }))
    ).json()) as { id: string }
    await pollUntilDone(app, first.id)

    const second = (await (
      await app.handle(post(`/api/jobs/${first.id}/reply`, { message: 'three' }))
    ).json()) as { threadRoot: string; parentJobId: string }

    expect(second.threadRoot).toBe(root.id)
    expect(second.parentJobId).toBe(first.id)
  })

  test('400s while the job has produced no session id', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const job = await dispatch(app, { engine: 'claude', cwd: repo, prompt: 'no json here', label: 'l' })
    await pollUntilDone(app, job.id)

    const response = await app.handle(post(`/api/jobs/${job.id}/reply`, { message: 'hi' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'job has no session id to resume yet' })
  })

  test('400s for an engine with no verified resume invocation', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const job = await dispatch(app, { engine: 'mystery', cwd: repo, prompt: 'p', label: 'l' })
    await pollUntilDone(app, job.id)

    const response = await app.handle(post(`/api/jobs/${job.id}/reply`, { message: 'hi' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'engine does not support conversation resume' })
  })
})

describe('GET /api/jobs/:id/thread', () => {
  test('rejects a rebinding host and 404s an unknown job', async () => {
    const app = buildApp(createJobManager(), sessionResolver)

    expect((await app.handle(get('/api/jobs/x/thread', REBIND))).status).toBe(403)
    expect((await app.handle(get('/api/jobs/x/thread'))).status).toBe(404)
  })

  test('returns the ordered conversation for the whole chain from either end', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const root = await dispatch(app, {
      engine: 'claude',
      cwd: repo,
      prompt: 'reply with the word alpha',
      label: 'l',
    })
    await pollUntilDone(app, root.id)

    const child = (await (
      await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'what word did you say?' }))
    ).json()) as { id: string }
    await pollUntilDone(app, child.id)

    for (const id of [root.id, child.id]) {
      const thread = (await (await app.handle(get(`/api/jobs/${id}/thread`))).json()) as {
        rootId: string
        engine: string
        running: boolean
        canReply: boolean
        sessionId: string | null
        messages: Array<{ role: string; kind: string; text: string; jobId: string }>
      }

      expect(thread.rootId).toBe(root.id)
      expect(thread.engine).toBe('claude')
      expect(thread.running).toBe(false)
      expect(thread.canReply).toBe(true)
      expect(thread.sessionId).toBe('sess-1')

      const prompts = thread.messages.filter((message) => message.role === 'user')
      expect(prompts.map((message) => message.text)).toEqual([
        'reply with the word alpha',
        'what word did you say?',
      ])
      expect(prompts.map((message) => message.jobId)).toEqual([root.id, child.id])
    }
  })

  test('reports the size of the job log it read, so a live view can follow from there', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, echoResolver)
    const job = await dispatch(app, { engine: 'claude', cwd: repo, prompt: 'plain', label: 'l' })
    await pollUntilDone(app, job.id)

    const thread = (await (await app.handle(get(`/api/jobs/${job.id}/thread`))).json()) as { logSize: number }
    expect(thread.logSize).toBe((await stat(manager.logPath(job.id))).size)
  })

  test('reports canReply false while no session id has appeared', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const job = await dispatch(app, { engine: 'claude', cwd: repo, prompt: 'plain', label: 'l' })
    await pollUntilDone(app, job.id)

    const thread = (await (await app.handle(get(`/api/jobs/${job.id}/thread`))).json()) as {
      canReply: boolean
      sessionId: string | null
      messages: unknown[]
    }
    expect(thread.canReply).toBe(false)
    expect(thread.sessionId).toBeNull()
    expect(thread.messages).toHaveLength(1)
  })

  test('sends only the turns after the ones the caller holds', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const root = await dispatch(app, { engine: 'claude', cwd: repo, prompt: 'reply with the word alpha', label: 'l' })
    await pollUntilDone(app, root.id)
    const child = (await (await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'what word did you say?' }))).json()) as { id: string }
    await pollUntilDone(app, child.id)
    type Thread = { from: number; turns: Array<{ id: string; rev: string; settled: boolean }>; messages: Array<{ jobId: string }> }
    const thread = async (query = '') => (await (await app.handle(get(`/api/jobs/${root.id}/thread${query}`))).json()) as Thread
    const turnIds = (body: Thread) => [...new Set(body.messages.map((message) => message.jobId))]

    const full = await thread()
    expect(full.from).toBe(0)
    expect(full.turns.map((turn) => turn.id)).toEqual([root.id, child.id])
    expect(turnIds(full)).toEqual([root.id, child.id])

    const afterFirst = await thread(`?have=1.${full.turns[0]!.rev}`)
    expect(afterFirst.from).toBe(1)
    expect(turnIds(afterFirst)).toEqual([child.id])
    expect(afterFirst.messages).toEqual(full.messages.filter((message) => message.jobId === child.id))

    const all = await thread(`?have=2.${full.turns[1]!.rev}`)
    expect(all.from).toBe(2)
    expect(all.messages).toEqual([])

    const bogus = await thread('?have=1.bogus')
    expect(bogus.from).toBe(0)
    expect(turnIds(bogus)).toEqual([root.id, child.id])
  })
})

describe('safeEnqueue', () => {
  test('skips enqueue once already closed', () => {
    let called = false
    safeEnqueue({ enqueue: () => (called = true) }, () => true, 'chunk')
    expect(called).toBe(false)
  })

  test('enqueues when not closed', () => {
    let received: string | null = null
    safeEnqueue<string>({ enqueue: (chunk) => (received = chunk) }, () => false, 'chunk')
    expect(received).toBe('chunk')
  })

  test('swallows a throw from enqueue on an already-torn-down controller', () => {
    const torndown = {
      enqueue: () => {
        throw new TypeError('Invalid state: Controller is already closed')
      },
    }
    expect(() => safeEnqueue(torndown, () => false, 'chunk')).not.toThrow()
  })
})

describe('mounted in the real app', () => {
  test('createApp wires the jobs routes behind the local-access guard', async () => {
    configDir = await mkdtemp(join(tmpdir(), 'mc-jobs-routes-config-'))
    process.env.SKD_CONFIG_DIR = configDir
    const app = await createApp()

    const rebound = await app.handle(get('/api/jobs', REBIND))
    expect(rebound.status).toBe(403)

    const listed = await app.handle(get('/api/jobs'))
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({ jobs: [] })
  })
})

describe('POST /api/jobs/:id/land', () => {
  async function setup(worktree = true) {
    const manager = createJobManager()
    const app = buildApp(manager, echoResolver)
    const response = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hello', label: 'land-me', worktree }))
    expect(response.status).toBe(200)
    const job = await response.json()
    await pollUntilDone(app, job.id)
    return { app, manager, job }
  }

  test('lands all commits oldest first, cleans up, and persists reviewed marking', async () => {
    const { app, manager, job } = await setup()
    await writeFile(join(job.cwd, 'result.txt'), 'first\n')
    await runGit(['add', '-A'], job.cwd)
    await runGit(['commit', '-m', 'first change'], job.cwd)
    await writeFile(join(job.cwd, 'result.txt'), 'second\n')
    await runGit(['add', '-A'], job.cwd)
    await runGit(['commit', '-m', 'second change'], job.cwd)
    const response = await app.handle(post(`/api/jobs/${job.id}/land`, {}))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.base).toBe(job.baseBranch)
    expect(body.landed).toHaveLength(2)
    expect(await readFile(join(repo, 'result.txt'), 'utf8')).toBe('second\n')
    expect(await stat(job.cwd).catch(() => null)).toBeNull()
    const branch = Bun.spawn(['git', '-C', repo, 'show-ref', '--verify', 'refs/heads/land-me'], { stdout: 'ignore', stderr: 'ignore' })
    expect(await branch.exited).not.toBe(0)
    expect(manager.getJob(job.id)?.reviewedAt).toBeNumber()
    expect(createJobManager().getJob(job.id)?.reviewedAt).toBeNumber()
    expect(manager.getJob(job.id)?.landedAt).toBeNumber()
    expect(createJobManager().getJob(job.id)?.landedAt).toBeNumber()
  })

  test('auto-commits dirty changes before landing', async () => {
    const { app, job } = await setup()
    await writeFile(join(job.cwd, 'dirty.txt'), 'auto committed\n')
    const response = await app.handle(post(`/api/jobs/${job.id}/land`, {}))
    expect(response.status).toBe(200)
    expect((await response.json()).landed).toHaveLength(1)
    expect(await readFile(join(repo, 'dirty.txt'), 'utf8')).toBe('auto committed\n')
    const log = Bun.spawn(['git', '-C', repo, 'log', '-1', '--format=%s'], { stdout: 'pipe' })
    expect((await new Response(log.stdout).text()).trim()).toBe('land-me: landed from cockpit')
    expect(await log.exited).toBe(0)
  })

  test('a label saved before its code was registered goes into the landing commit as [REDACTED]', async () => {
    const code = 'sk-ant-oat01-TESTqzxa1k9m0123456789bcdfgh'
    const manager = createJobManager()
    const app = buildApp(manager, echoResolver)
    const job = await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hello', label: `Ship ${code}`, worktree: true }))).json()
    await pollUntilDone(app, job.id)
    await createClaudeAccounts(configDir).add('palm', code)
    await writeFile(join(job.cwd, 'dirty.txt'), 'auto committed\n')
    expect((await app.handle(post(`/api/jobs/${job.id}/land`, {}))).status).toBe(200)
    const log = Bun.spawn(['git', '-C', repo, 'log', '-1', '--format=%B'], { stdout: 'pipe' })
    const message = (await new Response(log.stdout).text()).trim()
    expect(message).toBe('Ship [REDACTED]: landed from cockpit')
    expect(leakedRun(message, code, 4)).toBeUndefined()
  })

  test('aborts the entire sequence on conflict and preserves the worktree', async () => {
    const { app, manager, job } = await setup()
    await writeFile(join(job.cwd, 'first.txt'), 'first commit\n')
    await runGit(['add', '-A'], job.cwd)
    await runGit(['commit', '-m', 'first'], job.cwd)
    await writeFile(join(job.cwd, 'README.md'), 'worker\n')
    await runGit(['add', '-A'], job.cwd)
    await runGit(['commit', '-m', 'worker'], job.cwd)
    await writeFile(join(repo, 'README.md'), 'base\n')
    await runGit(['add', 'README.md'], repo)
    await runGit(['commit', '-m', 'base'], repo)
    const response = await app.handle(post(`/api/jobs/${job.id}/land`, {}))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'cherry-pick conflict', files: ['README.md'] })
    expect(await readFile(join(repo, 'README.md'), 'utf8')).toBe('base\n')
    expect(await stat(join(repo, 'first.txt')).catch(() => null)).toBeNull()
    expect(await readFile(join(job.cwd, 'README.md'), 'utf8')).toBe('worker\n')
    expect(manager.getJob(job.id)?.reviewedAt).toBeNull()
    await runGit(['diff', '--exit-code'], repo)
    const picking = Bun.spawn(['git', '-C', repo, 'rev-parse', '--verify', 'CHERRY_PICK_HEAD'], { stdout: 'ignore', stderr: 'ignore' })
    expect(await picking.exited).not.toBe(0)
  })

  test('rejects jobs without a worktree and unknown jobs', async () => {
    const { app, job } = await setup(false)
    expect((await app.handle(post(`/api/jobs/${job.id}/land`, {}))).status).toBe(400)
    expect((await app.handle(post('/api/jobs/missing/land', {}))).status).toBe(404)
    expect((await app.handle(post(`/api/jobs/${job.id}/land`, {}, REBIND))).status).toBe(403)
  })

  test('refuses to land onto a different checked-out branch', async () => {
    const { app, job } = await setup()
    await runGit(['checkout', '-b', 'other-base'], repo)
    await writeFile(join(job.cwd, 'dirty.txt'), 'keep\n')
    expect((await app.handle(post(`/api/jobs/${job.id}/land`, {}))).status).toBe(409)
    expect(await readFile(join(job.cwd, 'dirty.txt'), 'utf8')).toBe('keep\n')
  })
})

describe('POST /api/jobs spec lint', () => {
  const thin = 'Goal: add a label filter.\nAcceptance:\n- works\nPointers: server/routes/jobs.ts'
  const full = `${thin}\n## Decisions\n1. exact match.\n## Preserve\n- shape (server/routes/jobs.ts:152).\n## Steps\n### Step 1 — server/routes/jobs.ts\nedit.\nDone means all of these hold, verified by you before you report:\n1. acceptance criteria are met.`

  test('rejects a thin prompt for the execute engine with every miss listed', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(post('/api/jobs', { engine: 'glm', cwd: repo, prompt: thin, label: 'thin' }))
    expect(response.status).toBe(422)
    const body = (await response.json()) as { error: string; misses: string[] }
    expect(body.error).toBe('spec lint failed: the execute engine only takes an execution plan')
    expect(body.misses).toHaveLength(4)
    expect(body.misses[0]).toBe('missing "## Decisions" section')
    const listed = await app.handle(get('/api/jobs'))
    expect(((await listed.json()) as { jobs: unknown[] }).jobs).toEqual([])
  })

  test('a full plan for the execute engine and any prompt for other engines pass', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    const planned = await app.handle(post('/api/jobs', { engine: 'glm', cwd: repo, prompt: full, label: 'full' }))
    expect(planned.status).toBe(200)
    const review = await app.handle(post('/api/jobs', { engine: 'codex', cwd: repo, prompt: 'Review ONLY the diff', label: 'full' }))
    expect(review.status).toBe(200)
    for (const created of [planned, review]) await pollUntilDone(app, ((await created.json()) as { id: string }).id)
  })
})

describe('chat jobs', () => {
  const chatBody = (extra: Record<string, unknown> = {}) => JSON.stringify({ engine: 'claude', cwd: repo, prompt: 'Fix the login bug\nmore', purpose: 'chat', ...extra })
  const post = (app: Elysia, body: string) => app.handle(new Request('http://127.0.0.1:7777/api/jobs', { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body }))

  test('a chat root takes its title from the first line and carries the chat env', async () => {
    const seen: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, (params) => { seen.push(params); return { cmd: 'echo', args: [params.prompt], env: {} } })
    const response = await post(app, chatBody({ edit: true }))
    expect(response.status).toBe(200)
    const job = await response.json()
    expect(job.purpose).toBe('chat')
    expect(job.label).toBe('Fix the login bug')
    expect(job.edit).toBe(true)
    expect(seen[0]?.purpose).toBe('chat')
    expect(seen[0]?.edit).toBe(true)
    expect(seen[0]?.coreRules).toContain('Shikidan chat')
    expect(seen[0]?.coreRules).toContain(`Chat id ${job.id}`)
  })

  test('a chat job gets the cockpit address and its chat id in its env', async () => {
    const envResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', 'echo "chat=$SKD_CHAT_ID url=$SKD_URL token=${#SKD_TOKEN}"'], env: {} })
    const app = buildApp(createJobManager({ home: homedir() }), envResolver)
    const root = await (await post(app, chatBody())).json()
    await pollUntilDone(app, root.id)
    const log = await (await app.handle(get(`/api/jobs/${root.id}/log`))).text()
    expect(log).toContain(`chat=${root.id} url=http://127.0.0.1:`)
    expect(log).not.toContain('token=0')
  })

  test('a chat needs a resumable engine and skips the spec lint', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    expect((await post(app, chatBody({ engine: 'glm' }))).status).toBe(200)
    expect((await post(app, chatBody({ engine: 'unknown-connection' }))).status).toBe(400)
  })

  test('a chat may name a project folder that is not a git repository', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const plain = await mkdtemp(join(homedir(), 'mc-chat-plain-'))
    try {
      const response = await post(app, chatBody({ project: plain }))
      expect(response.status).toBe(200)
      expect((await response.json()).project).toBe(await realpath(plain))
    } finally { await rm(plain, { recursive: true, force: true }) }
  })

  test('spawned jobs carry chatId/chatTurn/reason and are listed by ?chat=', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const root = await (await post(app, chatBody())).json()
    const spawned = await (await post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: executionPlan('Build it'), label: 'Build it', chat: root.id, chatTurn: root.id, reason: 'Codex · many small edits' }))).json()
    expect(spawned.chatId).toBe(root.id)
    expect(spawned.chatTurn).toBe(root.id)
    expect(spawned.reason).toBe('Codex · many small edits')
    await post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: 'unrelated', label: 'other' }))
    const listed = await (await app.handle(new Request(`http://127.0.0.1:7777/api/jobs?chat=${root.id}`, { headers: { host: '127.0.0.1:7777' } }))).json()
    expect(listed.jobs.map((job: { id: string }) => job.id).sort()).toEqual([root.id, spawned.id].sort())
  })

  test('a spawn naming a chat that does not exist is refused', async () => {
    const app = buildApp(createJobManager({ home: homedir() }), echoResolver)
    const worker = await (await post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: 'p', label: 'x' }))).json()
    for (const chat of ['nope', worker.id]) {
      expect((await post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: 'p', label: 'y', chat }))).status).toBe(400)
    }
    const root = await (await post(app, chatBody())).json()
    expect((await post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: 'p', label: 'y', chat: root.id, reason: 'x'.repeat(201) }))).status).toBe(400)
  })

  test('the fourth attempt at a step is refused', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const root = await (await post(app, chatBody())).json()
    const step = () => post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: executionPlan('Build it'), label: 'Build it', chat: root.id, chatTurn: root.id }))
    for (let attempt = 0; attempt < 3; attempt += 1) expect((await step()).status).toBe(200)
    const fourth = await step()
    expect(fourth.status).toBe(409)
    expect((await fourth.json()).error).toContain('retry cap')
  })

  test('a review names an existing job, is marked reviewOf, and does not count toward the retry cap', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const root = await (await post(app, chatBody())).json()
    const step = (extra: Record<string, unknown> = {}) => post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: executionPlan('Build it'), label: 'Build it', chat: root.id, ...extra }))
    const first = await (await step()).json()
    for (let attempt = 0; attempt < 2; attempt += 1) expect((await step()).status).toBe(200)
    for (const reviewOf of ['nope', 42]) expect((await step({ reviewOf })).status).toBe(400)
    const review = await step({ reviewOf: first.id })
    expect(review.status).toBe(200)
    expect((await review.json()).reviewOf).toBe(first.id)
    expect((await step()).status).toBe(409)
  })

  test('the API token a chat job carries is redacted from its served log', async () => {
    const token = await readApiToken()
    const envResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', 'echo "token=$SKD_TOKEN"'], env: {} })
    const app = buildApp(createJobManager({ home: homedir() }), envResolver)
    const root = await (await post(app, chatBody())).json()
    await pollUntilDone(app, root.id)
    const log = await (await app.handle(get(`/api/jobs/${root.id}/log`))).text()
    expect(log).toContain('token=[REDACTED]')
    expect(log).not.toContain(token)
  })

  test('a new chat in a project carries the memory of earlier chats there', async () => {
    const seen: EngineResolverParams[] = []
    const app = buildApp(createJobManager({ home: homedir() }), (params) => { seen.push(params); return { cmd: 'echo', args: [SESSION_LINE], env: {} } })
    const first = await (await post(app, chatBody({ project: repo, prompt: 'Login fix' }))).json()
    await pollUntilDone(app, first.id)
    const second = await (await post(app, chatBody({ project: repo, prompt: 'Next thing' }))).json()
    await pollUntilDone(app, second.id)
    expect(seen[0]?.coreRules).not.toContain('Login fix (today)')
    expect(seen[1]?.coreRules).toContain('Login fix (today)')
    const reply = await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${second.id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'go on' }) }))
    expect(reply.status).toBe(200)
    expect(seen[2]?.coreRules).toContain('Login fix (today)')
    await pollUntilDone(app, (await reply.json()).id)
  })

  test('the log stream redacts the API token', async () => {
    const token = await readApiToken()
    const envResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', 'echo "token=$SKD_TOKEN"'], env: {} })
    const app = buildApp(createJobManager({ home: homedir() }), envResolver)
    const root = await (await post(app, chatBody())).json()
    await pollUntilDone(app, root.id)
    const controller = new AbortController()
    const response = await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}/stream`, { headers: { host: '127.0.0.1:7777' }, signal: controller.signal }))
    const reader = response.body!.getReader()
    const chunk = new TextDecoder().decode((await reader.read()).value)
    controller.abort()
    expect(chunk).toContain('token=[REDACTED]')
    expect(chunk).not.toContain(token)
  })

  test("landing a chat-spawned job clears that chat's waiting item", async () => {
    const attention = createAttentionStore(join(mkdtempSync(join(tmpdir(), 'mc-attention-')), 'attention.json'))
    const manager = createJobManager({ home: homedir() })
    const app = new Elysia().use(jobsRoutes(manager, echoResolver, { attention }))
    const root = await (await post(app, chatBody())).json()
    await attention.raise({ key: attentionKey.needs(root.id), kind: 'needs', title: 'chat', detail: 'Needs you: land-me', command: null, chatId: root.id, jobId: null, requestId: null })
    const job = await (await post(app, JSON.stringify({ engine: 'claude', cwd: repo, prompt: 'hello', label: 'land-me', worktree: true, chat: root.id }))).json()
    await pollUntilDone(app, job.id)
    await writeFile(join(job.cwd, 'result.txt'), 'first\n')
    expect((await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${job.id}/land`, { method: 'POST', headers: { host: '127.0.0.1:7777' } }))).status).toBe(200)
    expect(attention.list()).toEqual([])
  })

  test('PATCH renames a chat, sets its project, and a locked title stays', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const root = await (await post(app, chatBody())).json()
    const patch = (body: Record<string, unknown>) => app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}`, { method: 'PATCH', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    expect((await (await patch({ project: repo })).json()).project).toBe(repo)
    expect((await (await patch({ label: 'Login fix', titleLocked: true })).json()).label).toBe('Login fix')
    expect((await (await patch({ label: 'Auto title' })).json()).label).toBe('Login fix')
    expect((await patch({ project: '/tmp' })).status).toBe(400)
    expect(manager.getJob(root.id)?.project).toBe(repo)
    const worker = await (await post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: executionPlan('x'), label: 'x' }))).json()
    expect((await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${worker.id}`, { method: 'PATCH', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: '{"label":"y"}' }))).status).toBe(404)
  })

  test('a reply to a chat is a user chat turn whatever source the body names', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, capturingResolver(calls))
    const root = await (await post(app, chatBody({ edit: true }))).json()
    await pollUntilDone(app, root.id)
    const reply = await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message: '[agent Build it] done', source: 'agent' }) }))
    expect(reply.status).toBe(200)
    const turn = await reply.json()
    expect(turn.purpose).toBe('chat')
    expect(turn.source).toBe('user')
    expect(turn.edit).toBe(true)
    expect(turn.threadRoot).toBe(root.id)
    expect(calls[1]?.purpose).toBe('chat')
    expect(calls[1]?.resumeSessionId).toBe('sess-1')
    expect(calls[1]?.coreRules).toContain(`Chat id ${root.id}`)
    await pollUntilDone(app, turn.id)
    const user = await (await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${turn.id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'thanks', source: 'bogus' }) }))).json()
    expect(user.source).toBe('user')
  })

  const replyTo = (app: Elysia, id: string, message: string) => app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message }) }))

  const queueOf = (app: Elysia, id: string) => app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${id}/queue`, { headers: { host: '127.0.0.1:7777' } }))
  const unqueue = (app: Elysia, id: string, itemId: string) => app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${id}/queue/${itemId}`, { method: 'DELETE', headers: { host: '127.0.0.1:7777' } }))

  async function runningChat(app: Elysia, manager: JobManager): Promise<{ id: string }> {
    const root = await (await post(app, chatBody())).json()
    const deadline = Date.now() + 5000
    while (manager.getJob(root.id)?.sessionId === null) {
      if (Date.now() > deadline) throw new Error('no session id')
      await new Promise((resolveWait) => setTimeout(resolveWait, 20))
    }
    return root
  }

  test('a reply while the chat is still replying is queued and listed on any turn of the chat', async () => {
    const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${SESSION_LINE}'; sleep 30`], env: {} })
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, resolver)
    const root = await runningChat(app, manager)
    const reply = await replyTo(app, root.id, 'hurry up')
    expect(reply.status).toBe(202)
    const body = await reply.json()
    expect(body.queued).toBe(true)
    expect(body.item.chatId).toBe(root.id)
    expect(body.item.text).toBe('hurry up')
    expect(manager.listJobs()).toHaveLength(1)
    const listed = await (await queueOf(app, root.id)).json()
    expect(listed.items.map((item: { text: string }) => item.text)).toEqual(['hurry up'])
    expect(JSON.parse(await readFile(join(configDir, 'chat-queue.json'), 'utf8')).items).toHaveLength(1)
    await manager.killJob(root.id)
    await pollUntilDone(app, root.id)
  })

  const controlledChat = (seen: string) => (): ReturnType<EngineResolver> => ({ cmd: '/bin/sh', args: ['-c', `echo '${SESSION_LINE}'; cat > '${seen}'`], env: {}, stdin: 'LAUNCH', control: true })

  test('a reply while the chat is replying goes straight into the running reply, and stays listed until the bot reads it', async () => {
    const seen = join(configDir, 'controls.txt')
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, controlledChat(seen))
    const root = await runningChat(app, manager)
    const reply = await replyTo(app, root.id, 'also add tests')
    expect(reply.status).toBe(202)
    const { item } = await reply.json()
    expect(item).toMatchObject({ text: 'also add tests', live: true })
    await waitFor(async () => (await readFile(seen, 'utf8').catch(() => '')).includes('also add tests'))
    expect((await readFile(seen, 'utf8')).trim().split('\n')).toEqual(['LAUNCH', JSON.stringify({ type: 'message', id: item.id, text: 'also add tests' })])
    expect((await (await queueOf(app, root.id)).json()).items.map((listed: { id: string }) => listed.id)).toEqual([item.id])
    await manager.killJob(root.id)
    await pollUntilDone(app, root.id)
  })

  test('a reply that goes into the running reply declines the cards waiting in bots this chat asked', async () => {
    const seen = join(configDir, 'controls.txt')
    const askSeen = join(configDir, 'ask-controls.txt')
    const manager = createJobManager({ home: homedir() })
    const asked = await manager.createJob({ purpose: 'chat', engine: 'claude', cwd: homedir(), prompt: 'q', label: 'Asked Moni' }, controlledChat(askSeen))
    if (!asked.ok) throw new Error(asked.error)
    let askedChat = ''
    const asks = { asksOfChat: async (chatId: string) => { askedChat = chatId; return [{ turn: asked.job.id, permissions: [{ requestId: 'r-1' }, { requestId: 'r-2' }] }] as never } }
    const app = new Elysia().use(jobsRoutes(manager, controlledChat(seen), { asks }))
    const root = await runningChat(app, manager)
    expect((await (await replyTo(app, root.id, 'skip that')).json()).item.live).toBe(true)
    await waitFor(async () => (await readFile(askSeen, 'utf8').catch(() => '')).includes('r-2'))
    expect(askedChat).toBe(root.id)
    expect((await readFile(askSeen, 'utf8')).trim().split('\n').slice(1).map(line => JSON.parse(line))).toEqual([
      { type: 'permission', requestId: 'r-1', decision: 'deny' },
      { type: 'permission', requestId: 'r-2', decision: 'deny' },
    ])
    for (const id of [root.id, asked.job.id]) await manager.killJob(id)
    await pollUntilDone(app, root.id)
  })

  test('a reply asking another AI waits in the queue instead of going into the running reply', async () => {
    const seen = join(configDir, 'controls.txt')
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, controlledChat(seen))
    const root = await runningChat(app, manager)
    const reply = await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'then on GLM', ai: 'glm' }) }))
    expect((await reply.json()).item.live).toBeUndefined()
    await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    expect((await readFile(seen, 'utf8').catch(() => '')).trim()).toBe('LAUNCH')
    await manager.killJob(root.id)
    await pollUntilDone(app, root.id)
  })

  test('a reply queued behind a running turn keeps its AI pick', async () => {
    const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${SESSION_LINE}'; sleep 30`], env: {} })
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, resolver)
    const root = await runningChat(app, manager)
    const reply = await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'then on GLM', ai: 'glm' }) }))
    expect(reply.status).toBe(202)
    expect((await reply.json()).item).toMatchObject({ text: 'then on GLM', ai: 'glm' })
    await manager.killJob(root.id)
    await pollUntilDone(app, root.id)
  })

  describe('while an update holds new turns', () => {
    afterEach(() => holdTurnsWith(() => false))

    test('a reply to an idle chat is queued instead of starting a turn', async () => {
      const manager = createJobManager({ home: homedir() })
      const app = buildApp(manager, capturingResolver([]))
      const root = await (await post(app, chatBody())).json()
      await pollUntilDone(app, root.id)
      holdTurnsWith(() => true)
      const reply = await replyTo(app, root.id, 'after the update')
      expect(reply.status).toBe(202)
      expect((await reply.json()).item.text).toBe('after the update')
      expect(manager.listJobs()).toHaveLength(1)
    })

    test('landing a job waits until the update is done', async () => {
      const manager = createJobManager({ home: homedir() })
      const app = buildApp(manager, capturingResolver([]))
      holdTurnsWith(() => true)
      const refused = await app.handle(new Request('http://127.0.0.1:7777/api/jobs/any/land', { method: 'POST', headers: { host: '127.0.0.1:7777' } }))
      expect(refused.status).toBe(503)
      expect((await refused.json()).error).toBe(UPDATING)
    })

    test('a new chat is refused with a try-again message', async () => {
      const manager = createJobManager({ home: homedir() })
      const app = buildApp(manager, capturingResolver([]))
      holdTurnsWith(() => true)
      const refused = await post(app, chatBody())
      expect(refused.status).toBe(503)
      expect((await refused.json()).error).toBe(UPDATING)
      expect(manager.listJobs()).toHaveLength(0)
    })
  })

  test('DELETE removes a queued message and a missing one is a 404', async () => {
    const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${SESSION_LINE}'; sleep 30`], env: {} })
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, resolver)
    const root = await runningChat(app, manager)
    const { item } = await (await replyTo(app, root.id, 'never mind')).json()
    await replyTo(app, root.id, 'keep this')
    expect((await unqueue(app, root.id, item.id)).status).toBe(200)
    expect((await unqueue(app, root.id, item.id)).status).toBe(404)
    expect((await unqueue(app, 'nope', item.id)).status).toBe(404)
    expect((await queueOf(app, 'nope')).status).toBe(404)
    const listed = await (await queueOf(app, root.id)).json()
    expect(listed.items.map((entry: { text: string }) => entry.text)).toEqual(['keep this'])
    await manager.killJob(root.id)
    await pollUntilDone(app, root.id)
  })

  test('a reply to an idle chat sends earlier queued messages first, in order', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, capturingResolver(calls))
    const root = await (await post(app, chatBody())).json()
    await pollUntilDone(app, root.id)
    const queue = createChatQueue(join(configDir, 'chat-queue.json'))
    await queue.add(root.id, 'first')
    await queue.add(root.id, 'second')
    const replyApp = buildApp(manager, capturingResolver(calls))
    const reply = await replyTo(replyApp, root.id, 'third')
    expect(reply.status).toBe(200)
    const turn = await reply.json()
    expect(turn.prompt).toBe('first\n\nsecond\n\nthird')
    expect((await (await queueOf(replyApp, root.id)).json()).items).toEqual([])
    await pollUntilDone(app, turn.id)
  })

  test('under never-ask a direct reply folding queued messages launches the most guarded mode among them', async () => {
    await writeConfig({ chatCommandPrompts: 'never-ask' })
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, capturingResolver(calls))
    const root = await (await post(app, chatBody())).json()
    await pollUntilDone(app, root.id)
    const folds: Array<[string, string, string]> = [['plan', 'acceptEdits', 'plan'], ['acceptEdits', 'ask', 'ask'], ['ask', 'bypass', 'ask']]
    for (const [queued, sent, launched] of folds) {
      await createChatQueue(join(configDir, 'chat-queue.json')).add(root.id, 'queued', undefined, queued as 'plan')
      const reply = await buildApp(manager, capturingResolver(calls)).handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'now', permissionMode: sent }) }))
      expect(reply.status).toBe(200)
      expect(calls.at(-1)?.permissionMode).toBe(launched as 'plan')
      await pollUntilDone(app, (await reply.json()).id)
    }
  })

  test('a reply rejected for a bad image keeps the queued messages', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, capturingResolver(calls))
    const root = await (await post(app, chatBody())).json()
    await pollUntilDone(app, root.id)
    const queue = createChatQueue(join(configDir, 'chat-queue.json'))
    await queue.add(root.id, 'first')
    await queue.add(root.id, 'second')
    const replyApp = buildApp(manager, capturingResolver(calls))
    const rejected = await replyApp.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'third', images: [{ path: join(configDir, 'missing.png') }] }) }))
    expect(rejected.status).toBe(400)
    const badMode = await replyApp.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}/reply`, { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'third', permissionMode: 'yolo' }) }))
    expect(badMode.status).toBe(400)
    const items = (await (await queueOf(replyApp, root.id)).json()).items as Array<{ text: string }>
    expect(items.map(item => item.text)).toEqual(['first', 'second'])
  })

  test('a reply to a running non-chat job is still not queued', async () => {
    const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${SESSION_LINE}'; sleep 30`], env: {} })
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, resolver)
    const job = await (await post(app, JSON.stringify({ engine: 'claude', cwd: repo, prompt: 'p', label: 'plain' }))).json()
    const deadline = Date.now() + 5000
    while (manager.getJob(job.id)?.sessionId === null) {
      if (Date.now() > deadline) throw new Error('no session id')
      await new Promise((resolveWait) => setTimeout(resolveWait, 20))
    }
    const reply = await replyTo(app, job.id, 'more')
    expect(reply.status).toBe(200)
    expect((await (await queueOf(app, job.id)).json()).items).toEqual([])
    for (const entry of manager.listJobs()) await manager.killJob(entry.id)
    for (const entry of manager.listJobs()) await pollUntilDone(app, entry.id)
  })

  test('a follow-up to a chat-spawned agent stays in the chat and is not a new attempt', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, capturingResolver([]))
    const root = await (await post(app, chatBody())).json()
    const step = () => post(app, JSON.stringify({ engine: 'codex', cwd: repo, prompt: executionPlan('Build it'), label: 'Build it', chat: root.id, chatTurn: root.id, reason: 'Codex · edits' }))
    const agent = await (await step()).json()
    for (let attempt = 0; attempt < 2; attempt += 1) expect((await step()).status).toBe(200)
    await pollUntilDone(app, agent.id)
    const reply = await replyTo(app, agent.id, 'also add a test')
    expect(reply.status).toBe(200)
    const followUp = await reply.json()
    expect(followUp.chatId).toBe(root.id)
    expect(followUp.chatTurn).toBe(root.id)
    expect(followUp.reason).toBe('Codex · edits')
    expect(followUp.threadRoot).toBe(agent.id)
    const listed = await (await app.handle(new Request(`http://127.0.0.1:7777/api/jobs?chat=${root.id}`, { headers: { host: '127.0.0.1:7777' } }))).json()
    expect(listed.jobs.map((job: { id: string }) => job.id)).toContain(followUp.id)
    expect((await step()).status).toBe(409)
    for (const job of listed.jobs as Array<{ id: string }>) await pollUntilDone(app, job.id)
  })

  test('titleLocked can only be switched on', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const root = await (await post(app, chatBody())).json()
    const patch = (body: Record<string, unknown>) => app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}`, { method: 'PATCH', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    expect((await patch({ titleLocked: false })).status).toBe(400)
    expect((await patch({ label: 'Mine', titleLocked: true })).status).toBe(200)
    expect((await patch({ titleLocked: false, label: 'Theirs' })).status).toBe(400)
    expect((await (await patch({ label: 'Theirs' })).json()).label).toBe('Mine')
    expect(manager.getJob(root.id)?.titleLocked).toBe(true)
  })

  test('the listed current activity never shows the API token', async () => {
    const token = await readApiToken()
    const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `token=${token}` }] } })
    const app = buildApp(createJobManager({ home: homedir(), activityIntervalMs: 0 }), () => ({ cmd: '/bin/sh', args: ['-c', `echo '${line}'; sleep 30`], env: {} }))
    const job = await (await post(app, JSON.stringify({ engine: 'claude', cwd: repo, prompt: 'p', label: 'leaky' }))).json()
    const deadline = Date.now() + 5000
    let activity: string | null = null
    while (activity === null) {
      if (Date.now() > deadline) throw new Error('no activity')
      await new Promise((resolveWait) => setTimeout(resolveWait, 50))
      const listed = await (await app.handle(new Request('http://127.0.0.1:7777/api/jobs', { headers: { host: '127.0.0.1:7777' } }))).json()
      activity = listed.jobs.find((entry: { id: string }) => entry.id === job.id)?.currentActivity ?? null
    }
    expect(activity).toContain('[REDACTED]')
    expect(activity).not.toContain(token.slice(0, 12))
    const feed = await (await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${job.id}/activity`, { headers: { host: '127.0.0.1:7777' } }))).json()
    expect(feed.currentActivity).not.toContain(token.slice(0, 12))
    await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${job.id}/kill`, { method: 'POST', headers: { host: '127.0.0.1:7777' } }))
    await pollUntilDone(app, job.id)
  })
})

describe('POST /api/jobs/:id/permission', () => {
  const requestLine = '{"type":"skd_permission_request","skd":true,"requestId":"r1","toolName":"Bash","title":"Claude wants to run a command","description":"To check","decisionReason":"","suppressAlways":false,"input":{"command":"bun test"}}'
  const askResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `printf '%s\\n' '${requestLine}'; cat`], env: {}, control: true })

  test('rejects a bad body with 400 and an unknown job with 404', async () => {
    const app = buildApp(createJobManager(), echoResolver)
    expect((await app.handle(post('/api/jobs/x/permission', {}))).status).toBe(400)
    expect((await app.handle(post('/api/jobs/x/permission', { requestId: 'r1', decision: 'maybe' }))).status).toBe(400)
    expect((await app.handle(post('/api/jobs/missing/permission', { requestId: 'r1', decision: 'deny' }))).status).toBe(404)
  })

  test('409 for a finished job or a request the log does not show as pending', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, echoResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'done-job' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    expect((await app.handle(post(`/api/jobs/${id}/permission`, { requestId: 'r1', decision: 'allow_once' }))).status).toBe(409)

    const running = buildApp(manager, sleepResolver)
    const live = await running.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'quiet-job' }))
    const { id: liveId } = (await live.json()) as { id: string }
    expect((await running.handle(post(`/api/jobs/${liveId}/permission`, { requestId: 'r1', decision: 'allow_once' }))).status).toBe(409)
    await manager.killJob(liveId)
  })

  test('409 once the request is already resolved, 200 while it waits', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, askResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'ask-job' }))
    const { id } = (await created.json()) as { id: string }
    for (let attempt = 0; attempt < 50; attempt++) {
      const log = await readFile(manager.logPath(id), 'utf8').catch(() => '')
      if (log.includes('skd_permission_request')) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    const allowed = await app.handle(post(`/api/jobs/${id}/permission`, { requestId: 'r1', decision: 'allow_once' }))
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ ok: true })
    for (let attempt = 0; attempt < 50; attempt++) {
      const log = await readFile(manager.logPath(id), 'utf8').catch(() => '')
      if (log.includes('"decision":"allow_once"')) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    await appendFile(manager.logPath(id), '{"type":"skd_permission_resolved","skd":true,"requestId":"r1","decision":"allow_once"}\n')
    expect((await app.handle(post(`/api/jobs/${id}/permission`, { requestId: 'r1', decision: 'deny' }))).status).toBe(409)
    await manager.killJob(id)
  })

  test('the job manager reports each message the bot has read, once', async () => {
    const read: Array<[string, string]> = []
    const manager = createJobManager({ onUserMessageRead: (record, id) => { read.push([record.id, id]) } })
    const line = '{"type":"skd_user_message","skd":true,"id":"m-1","text":"also add tests"}'
    const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${line}'; echo '${line}'; echo '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'`], env: {} })
    const app = new Elysia().use(jobsRoutes(manager, resolver))
    const { id } = (await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'slip-read' }))).json()) as { id: string }
    await pollUntilDone(app, id)
    expect(read).toEqual([[id, 'm-1']])
  })

  test('a job asking permission puts it on the Waiting-on-you list, and answering clears it', async () => {
    const attention = createAttentionStore(join(mkdtempSync(join(tmpdir(), 'mc-attention-')), 'attention.json'))
    const events = attentionEvents(attention)
    const manager = createJobManager({ onPermissionRequest: (record, request) => { void events.permission(record, request) } })
    const app = new Elysia().use(jobsRoutes(manager, askResolver, { attention }))
    const { id } = (await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'ask-raise' }))).json()) as { id: string }
    for (let attempt = 0; attempt < 50 && attention.list().length === 0; attempt++) await new Promise((resolve) => setTimeout(resolve, 40))
    expect(attention.list()).toMatchObject([{ key: attentionKey.permission(id, 'r1'), kind: 'permission', title: 'ask-raise', detail: 'Claude wants to run a command', command: 'bun test', jobId: id, requestId: 'r1' }])
    expect((await app.handle(post(`/api/jobs/${id}/permission`, { requestId: 'r1', decision: 'allow_once' }))).status).toBe(200)
    expect(attention.list()).toEqual([])
    await manager.killJob(id)
  })

  test('a test chat asking permission raises no Waiting-on-you item and no webhook', async () => {
    const attention = createAttentionStore(join(mkdtempSync(join(tmpdir(), 'mc-attention-')), 'attention.json'))
    const events = attentionEvents(attention)
    const told: string[] = []
    const manager = createJobManager({ onPermissionRequest: (record, request) => { told.push(request.requestId); void events.permission(record, request) } })
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: 'Test chat', purpose: 'chat', ephemeral: true }, askResolver)
    if (!created.ok) throw new Error(created.error)
    const id = created.job.id
    for (let attempt = 0; attempt < 50; attempt++) {
      const log = await readFile(manager.logPath(id), 'utf8').catch(() => '')
      if (log.includes('skd_permission_request')) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect((await readFile(manager.logPath(id), 'utf8')).includes('skd_permission_request')).toBe(true)
    expect(told).toEqual([])
    expect(attention.list()).toEqual([])
    await manager.killJob(id)
  })

  test('answering a request clears its Waiting-on-you item', async () => {
    const attention = createAttentionStore(join(mkdtempSync(join(tmpdir(), 'mc-attention-')), 'attention.json'))
    const manager = createJobManager()
    const app = new Elysia().use(jobsRoutes(manager, askResolver, { attention }))
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'ask-attention' }))
    const { id } = (await created.json()) as { id: string }
    for (let attempt = 0; attempt < 50; attempt++) {
      const log = await readFile(manager.logPath(id), 'utf8').catch(() => '')
      if (log.includes('skd_permission_request')) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    await attention.raise({ key: attentionKey.permission(id, 'r1'), kind: 'permission', title: 'ask-attention', detail: 'Claude wants to run a command', command: 'bun test', chatId: id, jobId: id, requestId: 'r1' })
    expect(attention.list().map(item => item.key)).toEqual([attentionKey.permission(id, 'r1')])
    expect((await app.handle(post(`/api/jobs/${id}/permission`, { requestId: 'r1', decision: 'allow_once' }))).status).toBe(200)
    expect(attention.list()).toEqual([])
    await manager.killJob(id)
  })
})

describe('chat images', () => {
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

  async function makeDrops(): Promise<string> {
    const drops = join(configDir, 'drops')
    await mkdir(drops, { recursive: true })
    return drops
  }

  test('accepts a PNG from drops, stores its media type and strips the path token from the prompt', async () => {
    const drops = await makeDrops()
    const path = join(drops, 'shot.png')
    await writeFile(path, pngBytes)
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: `look at ${path} and tell me`, purpose: 'chat', images: [{ path }] }))
    expect(response.status).toBe(200)
    const job = (await response.json()) as { id: string; prompt: string; images: Array<{ path: string; mediaType: string }> }
    expect(job.images[0]?.mediaType).toBe('image/png')
    expect(job.images[0]?.path).toBe(await realpath(path))
    expect(job.prompt).toBe('look at and tell me')
    const image = await app.handle(get(`/api/jobs/${job.id}/images/0`))
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect((await app.handle(get(`/api/jobs/${job.id}/images/5`))).status).toBe(404)
    expect((await app.handle(get(`/api/jobs/${job.id}/images/x`))).status).toBe(404)
  })

  test('a Codex chat puts quoted image paths in the engine prompt', async () => {
    const path = join(await makeDrops(), 'screen shot.png')
    await writeFile(path, pngBytes)
    const prompts: string[] = []
    const app = buildApp(createJobManager(), params => {
      prompts.push(params.prompt)
      return echoResolver(params)
    })
    const response = await app.handle(post('/api/jobs', { engine: 'codex', cwd: repo, prompt: 'look', purpose: 'chat', images: [{ path }] }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ prompt: `look '${path}'` })
    expect(prompts).toEqual([`look '${path}'`])
  })

  test('a queued Codex reply keeps quoted image paths and refuses an empty reply', async () => {
    const drops = await makeDrops()
    const path = join(drops, 'screen shot.png')
    const alreadyQuoted = join(drops, 'already quoted.png')
    await writeFile(path, pngBytes)
    await writeFile(alreadyQuoted, pngBytes)
    const manager = createJobManager()
    const app = buildApp(manager, sleepResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'codex', cwd: repo, prompt: 'hi', purpose: 'chat' }))
    expect(created.status).toBe(200)
    const { id } = await created.json() as { id: string }
    try {
      const reply = `/api/jobs/${id}/reply`
      const queued = await app.handle(post(reply, { message: `check '${alreadyQuoted}'`, images: [{ path: alreadyQuoted }, { path }] }))
      expect(queued.status).toBe(202)
      expect(await queued.json()).toMatchObject({ item: { text: `check '${alreadyQuoted}' '${path}'` } })
      expect(await (await app.handle(get(`/api/jobs/${id}/queue`))).json()).toMatchObject({ items: [{ text: `check '${alreadyQuoted}' '${path}'` }] })
      for (const body of [{ message: '' }, { message: '', images: [] }]) {
        expect((await app.handle(post(reply, body))).status).toBe(400)
      }
    } finally {
      await manager.killJob(id)
    }
  })

  test('a queued reply adds a path that the message only mentions as part of a longer name, and never repeats a whole token', async () => {
    const drops = await realpath(await makeDrops())
    const path = join(drops, 'photo.png')
    const spaced = join(drops, 'screen shot.png')
    await writeFile(path, pngBytes)
    await writeFile(spaced, pngBytes)
    const manager = createJobManager()
    const app = buildApp(manager, sleepResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'codex', cwd: repo, prompt: 'hi', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    try {
      const reply = `/api/jobs/${id}/reply`
      const longer = await app.handle(post(reply, { message: `compare ${path}.backup`, images: [{ path }] }))
      expect(await longer.json()).toMatchObject({ item: { text: `compare ${path}.backup ${path}` } })
      const present = await app.handle(post(reply, { message: `${path} and '${spaced}'\tagain`, images: [{ path }, { path: spaced }] }))
      expect(await present.json()).toMatchObject({ item: { text: `${path} and '${spaced}'\tagain` } })
    } finally {
      await manager.killJob(id)
    }
  })

  test('rejects a text file named .png, an oversized image, nine images and a path outside drops', async () => {
    const drops = await makeDrops()
    const textPath = join(drops, 'fake.png')
    await writeFile(textPath, 'definitely not an image')
    const bigPath = join(drops, 'big.png')
    await writeFile(bigPath, Buffer.concat([pngBytes, Buffer.alloc(3_932_161 - pngBytes.length)]))
    const goodPath = join(drops, 'good.png')
    await writeFile(goodPath, pngBytes)
    const outsidePath = join(repo, 'outside.png')
    await writeFile(outsidePath, pngBytes)
    const app = buildApp(createJobManager(), echoResolver)
    const body = (path: string): Record<string, unknown> => ({ engine: 'claude', cwd: repo, prompt: 'look', purpose: 'chat', images: [{ path }] })
    expect(await (await app.handle(post('/api/jobs', body(textPath)))).json()).toEqual({ error: 'Image fake.png cannot be sent: it is not a PNG, JPEG, GIF or WebP image' })
    expect(await (await app.handle(post('/api/jobs', body(bigPath)))).json()).toEqual({ error: 'Image big.png cannot be sent: it is larger than 3.75 MB' })
    const nine = await app.handle(post('/api/jobs', { ...body(goodPath), images: Array.from({ length: 9 }, () => ({ path: goodPath })) }))
    expect(await nine.json()).toEqual({ error: 'An image list may hold at most 8 files' })
    expect(await (await app.handle(post('/api/jobs', body(outsidePath)))).json()).toEqual({ error: 'Image outside.png cannot be sent: attach it again' })
    expect((await app.handle(post('/api/jobs', body(join(drops, 'missing.png'))))).status).toBe(400)
  })

  test('text-only image paths outside drops are refused for a new Codex chat, a Codex reply and a queued reply', async () => {
    await makeDrops()
    const outside = join(repo, 'outside.png')
    await writeFile(outside, pngBytes)
    const refusal = { error: 'Image outside.png cannot be sent: attach it again' }
    const prompts: string[] = []
    const manager = createJobManager()
    const app = buildApp(manager, params => {
      prompts.push(params.prompt)
      return sleepResolver(params)
    })
    const fresh = await app.handle(post('/api/jobs', { engine: 'codex', cwd: repo, prompt: 'look', purpose: 'chat', images: [{ path: outside }] }))
    expect(fresh.status).toBe(400)
    expect(await fresh.json()).toEqual(refusal)
    expect(prompts).toEqual([])

    const sessionResolver: EngineResolver = () => ({ cmd: 'echo', args: ['{"type":"thread.started","thread_id":"codex-session"}'], env: {} })
    const idle = buildApp(createJobManager(), sessionResolver)
    const created = await idle.handle(post('/api/jobs', { engine: 'codex', cwd: repo, prompt: 'hi', purpose: 'chat' }))
    const { id: idleId } = (await created.json()) as { id: string }
    await pollUntilDone(idle, idleId)
    const reply = await idle.handle(post(`/api/jobs/${idleId}/reply`, { message: 'look', images: [{ path: outside }] }))
    expect(reply.status).toBe(400)
    expect(await reply.json()).toEqual(refusal)

    const running = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', purpose: 'chat' }))
    const { id } = (await running.json()) as { id: string }
    try {
      const queued = await app.handle(post(`/api/jobs/${id}/reply`, { message: '', images: [{ path: outside }] }))
      expect(queued.status).toBe(400)
      expect(await queued.json()).toEqual(refusal)
      expect(await (await app.handle(get(`/api/jobs/${id}/queue`))).json()).toMatchObject({ items: [] })
    } finally {
      await manager.killJob(id)
    }
  })

  test('a Codex chat writes the approved absolute path, never a relative spelling', async () => {
    const path = join(await makeDrops(), 'rel.png')
    await writeFile(path, pngBytes)
    const spelled = relative(process.cwd(), path)
    expect(spelled.startsWith('/')).toBe(false)
    const prompts: string[] = []
    const app = buildApp(createJobManager(), params => {
      prompts.push(params.prompt)
      return echoResolver(params)
    })
    const response = await app.handle(post('/api/jobs', { engine: 'codex', cwd: repo, prompt: 'look', purpose: 'chat', images: [{ path: spelled }] }))
    expect(response.status).toBe(200)
    expect(prompts).toEqual([`look ${await realpath(path)}`])
  })

  test('a Claude chat inspects each image before checking the next entry', async () => {
    const textPath = join(await makeDrops(), 'invalid.png')
    await writeFile(textPath, 'definitely not an image')
    const app = buildApp(createJobManager(), echoResolver)
    const response = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'look', purpose: 'chat', images: [{ path: textPath }, {}] }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Image invalid.png cannot be sent: it is not a PNG, JPEG, GIF or WebP image' })
  })

  test('a reply carries its images onto the new turn', async () => {
    const drops = await makeDrops()
    const path = join(drops, 'reply.png')
    await writeFile(path, pngBytes)
    const sessionResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-img', resumeSupported: true })}'`], env: {} })
    const app = buildApp(createJobManager(), sessionResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'img-chat', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    const reply = await app.handle(post(`/api/jobs/${id}/reply`, { message: `check ${path}`, images: [{ path }] }))
    expect(reply.status).toBe(200)
    const turn = (await reply.json()) as { id: string; images: Array<{ mediaType: string }>; prompt: string }
    expect(turn.images[0]?.mediaType).toBe('image/png')
    expect(turn.prompt).toBe('check')
  })

  test('an image-only reply reaches the engine with an empty prompt', async () => {
    const drops = await makeDrops()
    const path = join(drops, 'only.png')
    await writeFile(path, pngBytes)
    const sessionResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-img', resumeSupported: true })}'`], env: {} })
    const app = buildApp(createJobManager(), sessionResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    const reply = await app.handle(post(`/api/jobs/${id}/reply`, { message: '', images: [{ path }] }))
    expect(reply.status).toBe(200)
    expect(await reply.json()).toMatchObject({ prompt: '', images: [{ path: await realpath(path), mediaType: 'image/png' }] })
  })
})

describe('reply model and permission mode', () => {
  const sessionResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-mode', resumeSupported: true })}'`], env: {} })

  test('a reply stores the model and permission mode it was given', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'mode-chat', purpose: 'chat', model: 'opus-first' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    const reply = await app.handle(post(`/api/jobs/${id}/reply`, { message: 'again', model: 'opus-next', permissionMode: 'acceptEdits' }))
    expect(reply.status).toBe(200)
    const turn = (await reply.json()) as { model: string | null; permissionMode?: string }
    expect(turn.model).toBe('opus-next')
    expect(turn.permissionMode).toBe('acceptEdits')
    await pollUntilDone(app, turn.id)
    const inherited = await app.handle(post(`/api/jobs/${turn.id}/reply`, { message: 'once more' }))
    const nextTurn = (await inherited.json()) as { model: string | null; permissionMode?: string }
    expect(nextTurn.model).toBe('opus-next')
    expect(nextTurn.permissionMode).toBe('acceptEdits')
  })

  test('an unknown permission mode is rejected and the default is settings', async () => {
    const app = buildApp(createJobManager(), sessionResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'mode-chat-2', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    expect((await app.handle(post(`/api/jobs/${id}/reply`, { message: 'x', permissionMode: 'yolo' }))).status).toBe(400)
    const reply = await app.handle(post(`/api/jobs/${id}/reply`, { message: 'ok' }))
    const turn = (await reply.json()) as { permissionMode?: string }
    expect(turn.permissionMode).toBe('settings')
  })
})

describe('GET /api/jobs/:id/commands', () => {
  test('returns the newest skd_commands line of the chat, or an empty list', async () => {
    const manager = createJobManager()
    const commandsResolver: EngineResolver = ({ prompt }) => ({ cmd: '/bin/sh', args: ['-c', `echo '{"type":"system","subtype":"init","session_id":"sess-cmds"}'; echo '{"type":"skd_commands","skd":true,"commands":[{"name":"review","description":"Review the current changes","argumentHint":""}]}'; echo "${prompt}"`], env: {} })
    const app = buildApp(manager, commandsResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'cmd-chat', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    const response = await app.handle(get(`/api/jobs/${id}/commands`))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ commands: [{ name: 'review', description: 'Review the current changes', argumentHint: '' }] })
    expect((await app.handle(get('/api/jobs/missing/commands'))).status).toBe(404)
    const plainApp = buildApp(manager, echoResolver)
    const bare = await plainApp.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'plain', label: 'plain-chat', purpose: 'chat' }))
    const { id: bareId } = (await bare.json()) as { id: string }
    await pollUntilDone(app, bareId)
    expect(await (await plainApp.handle(get(`/api/jobs/${bareId}/commands`))).json()).toEqual({ commands: [] })
  })

  test('a later turn that lists commands replaces the earlier list, and a turn that lists none keeps it', async () => {
    const manager = createJobManager()
    const commandsLine = (name: string) => JSON.stringify({ type: 'skd_commands', skd: true, commands: [{ name, description: `Run ${name}`, argumentHint: '' }] })
    const turnResolver: EngineResolver = ({ prompt }) => ({ cmd: '/bin/sh', args: ['-c', `echo '{"type":"system","subtype":"init","session_id":"sess-turns"}'; ${prompt === 'quiet' ? '' : `echo '${commandsLine(prompt)}';`} echo '${commandsLine('broken')}' | cut -c1-20; echo done`], env: {} })
    const app = buildApp(manager, turnResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'first', label: 'turns-chat', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    const second = (await (await app.handle(post(`/api/jobs/${id}/reply`, { message: 'second' }))).json()) as { id: string }
    await pollUntilDone(app, second.id)
    const quiet = (await (await app.handle(post(`/api/jobs/${second.id}/reply`, { message: 'quiet' }))).json()) as { id: string }
    await pollUntilDone(app, quiet.id)
    expect(await (await app.handle(get(`/api/jobs/${id}/commands`))).json()).toEqual({ commands: [{ name: 'second', description: 'Run second', argumentHint: '' }] })
  })
})

describe('live thread and stream offsets', () => {
  const initLine = JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-live' })
  const streamLine = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } } })

  const resultLine = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  const linesResolver: EngineResolver = () => ({
    cmd: '/bin/sh',
    args: ['-c', "printf '%s\\n' '" + initLine + "'; printf '%s\\n' '" + streamLine + "'; sleep 1.6; printf '%s\\n' '" + resultLine + "'"],
    env: {},
  })

  async function logSize(manager: JobManager, id: string): Promise<number> {
    return (await stat(manager.logPath(id))).size
  }

  test('a running chat reports a live turn whose offset ends on a line boundary', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, linesResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'live-chat', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await new Promise((resolve) => setTimeout(resolve, 300))
    const thread = await (await app.handle(get(`/api/jobs/${id}/thread`))).json() as { live: { jobId: string; offset: number; partial: boolean } | null }
    expect(thread.live).not.toBeNull()
    expect(thread.live?.jobId).toBe(id)
    expect(thread.live?.partial).toBe(true)
    const raw = await readFile(manager.logPath(id), 'utf8')
    expect(raw[Number(thread.live?.offset) - 1]).toBe('\n')
    await manager.killJob(id).catch(() => undefined)
  }, 10000)

  test('every running turn of a chat gets its own live turn, newest last', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, linesResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'live-pair', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    const alongside = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi too', label: 'live-pair', purpose: 'chat', threadRoot: id, parentJobId: id }, linesResolver)
    if (!alongside.ok) throw new Error(alongside.error)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const thread = await (await app.handle(get(`/api/jobs/${id}/thread`))).json() as { live: { jobId: string } | null; lives: Array<{ jobId: string; offset: number; partial: boolean }> }
    expect(thread.lives.map((live) => live.jobId)).toEqual([id, alongside.job.id])
    expect(thread.live?.jobId).toBe(alongside.job.id)
    for (const live of thread.lives) expect((await readFile(manager.logPath(live.jobId), 'utf8'))[live.offset - 1]).toBe('\n')
    await Promise.all([id, alongside.job.id].map((job) => manager.killJob(job).catch(() => undefined)))
  }, 10000)

  test('one live stream carries every listed reply of the chat, each under its own event name', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, linesResolver)
    const { id } = (await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'live-shared', purpose: 'chat' }))).json()) as { id: string }
    const alongside = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi too', label: 'live-shared', purpose: 'chat', threadRoot: id, parentJobId: id }, linesResolver)
    if (!alongside.ok) throw new Error(alongside.error)
    const server = app.listen({ hostname: '127.0.0.1', port: 0 })
    const base = `http://127.0.0.1:${server.server?.port}`
    try {
      const response = await fetch(`${base}/api/jobs/${id}/live?turns=${id}:0,${alongside.job.id}:0`)
      expect(response.headers.get('content-type')).toContain('text/event-stream')
      const reader = (response.body as ReadableStream<Uint8Array>).getReader()
      const decoder = new TextDecoder()
      let collected = ''
      const deadline = Date.now() + 3000
      const both = (): boolean => [id, alongside.job.id].every((turn) => collected.includes(`event: ${turn}\ndata: {"type":"system"`))
      while (!both() && Date.now() < deadline) {
        const next = await Promise.race([reader.read(), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 250))])
        if (next !== undefined && !next.done) collected += decoder.decode(next.value)
      }
      await reader.cancel().catch(() => undefined)
      expect(both()).toBe(true)
      for (const block of collected.split('\n\n').filter((block) => block.startsWith('event: '))) expect(block).toMatch(/^event: [\w-]+\n(data: .*(\n|$))+$/)
    } finally {
      server.stop(true)
    }
    await Promise.all([id, alongside.job.id].map((job) => manager.killJob(job).catch(() => undefined)))
  }, 12000)

  test('the live stream refuses replies of another chat, repeats, bad offsets and too many replies', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, linesResolver)
    const { id } = (await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'live-checks', purpose: 'chat' }))).json()) as { id: string }
    const { id: other } = (await (await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'live-other', purpose: 'chat' }))).json()) as { id: string }
    await new Promise((resolve) => setTimeout(resolve, 300))
    const size = await logSize(manager, id)
    for (const turns of ['', `${other}:0`, `${id}:0,${id}:0`, `${id}:-1`, `${id}:abc`, `${id}:${size + 1}`, 'missing:0', `:0`, Array.from({ length: 9 }, () => `${id}:0`).join(',')]) {
      const refused = await app.handle(get(`/api/jobs/${id}/live?turns=${encodeURIComponent(turns)}`))
      expect([turns, refused.status, await refused.json()]).toEqual([turns, 400, { error: LIVE_TURNS_INVALID }])
    }
    expect((await app.handle(get(`/api/jobs/nope/live?turns=${id}:0`))).status).toBe(404)
    await Promise.all([id, other].map((job) => manager.killJob(job).catch(() => undefined)))
  }, 10000)

  test('an offset stream never emits a partial line and rejects bad offsets', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, linesResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'live-chat-2', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await new Promise((resolve) => setTimeout(resolve, 250))
    const size = (await stat(manager.logPath(id))).size
    expect((await app.handle(get(`/api/jobs/${id}/stream?offset=${size + 1}`))).status).toBe(400)
    expect((await app.handle(get(`/api/jobs/${id}/stream?offset=-2`))).status).toBe(400)
    expect((await app.handle(get(`/api/jobs/${id}/stream?offset=abc`))).status).toBe(400)
    const server = app.listen({ hostname: '127.0.0.1', port: 0 })
    const base = `http://127.0.0.1:${server.server?.port}`
    try {
      const response = await fetch(`${base}/api/jobs/${id}/stream?offset=0`)
      expect(response.status).toBe(200)
      const reader = (response.body as ReadableStream<Uint8Array>).getReader()
      const decoder = new TextDecoder()
      let collected = ''
      const deadline = Date.now() + 3000
      while (!collected.includes('stream_event') && Date.now() < deadline) {
        const next = await Promise.race([reader.read(), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 250))])
        if (next === undefined || next.done) continue
        collected += decoder.decode(next.value)
        for (const line of collected.replace(/^data: /gm, '').split('\n')) {
          if (line.startsWith('{') && line.endsWith('}')) expect(() => JSON.parse(line)).not.toThrow()
        }
      }
      await reader.cancel().catch(() => undefined)
      expect(collected).toContain('stream_event')
    } finally {
      server.stop(true)
    }
    await manager.killJob(id).catch(() => undefined)
  }, 12000)

  async function finishedJob(app: Elysia): Promise<string> {
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'log-owner', label: 'log-owner' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    return id
  }

  async function collectSse(response: Response, done: (text: string) => boolean, timeoutMs = 3000): Promise<{ text: string; reader: ReadableStreamDefaultReader<Uint8Array> }> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    let text = ''
    const deadline = Date.now() + timeoutMs
    while (!done(text) && Date.now() < deadline) {
      const next = await Promise.race([reader.read(), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 100))])
      if (next === undefined || next.done) continue
      text += decoder.decode(next.value, { stream: true })
    }
    return { text, reader }
  }

  const dataLines = (sse: string): string[] => sse.split('\n').filter(line => line.startsWith('data: ') && line !== 'data: ').map(line => line.slice('data: '.length))

  test('an offset stream counts bytes, so Thai text and dashes arrive once and whole', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, echoResolver)
    const id = await finishedJob(app)
    const line1 = JSON.stringify({ n: 1, text: 'สวัสดี — one' })
    const line2 = JSON.stringify({ n: 2, text: 'สวัสดี — two' })
    const line3 = JSON.stringify({ n: 3, text: 'สวัสดี — three' })
    const line4 = JSON.stringify({ n: 4, text: 'สวัสดี — four' })
    await writeFile(manager.logPath(id), `${line1}\n${line2}\n`)
    const controller = new AbortController()
    const response = await app.handle(new Request(`http://localhost/api/jobs/${id}/stream?offset=${Buffer.byteLength(`${line1}\n`)}`, { signal: controller.signal }))
    expect(response.status).toBe(200)
    const first = await collectSse(response, text => text.includes('"n":2'))
    await appendFile(manager.logPath(id), `${line3}\n`)
    let text = first.text
    const decoder = new TextDecoder()
    const deadline = Date.now() + 3000
    while (!text.includes('"n":3') && Date.now() < deadline) {
      const next = await Promise.race([first.reader.read(), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 100))])
      if (next !== undefined && !next.done) text += decoder.decode(next.value, { stream: true })
    }
    const tail = Buffer.from(`${line4}\n`)
    const insideThaiChar = Buffer.byteLength('{"n":4,"text":"') + 1
    await appendFile(manager.logPath(id), tail.subarray(0, insideThaiChar))
    await new Promise((resolve) => setTimeout(resolve, 300))
    await appendFile(manager.logPath(id), tail.subarray(insideThaiChar))
    const end = Date.now() + 3000
    while (!text.includes('"n":4') && Date.now() < end) {
      const next = await Promise.race([first.reader.read(), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 100))])
      if (next !== undefined && !next.done) text += decoder.decode(next.value, { stream: true })
    }
    controller.abort()
    await first.reader.cancel().catch(() => undefined)
    expect(dataLines(text)).toEqual([line2, line3, line4])
  })

  test('the stream without an offset keeps its original tail-then-append behaviour', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, echoResolver)
    const id = await finishedJob(app)
    await writeFile(manager.logPath(id), 'alpha\nสวัสดี — beta\nno newline yet')
    const controller = new AbortController()
    const response = await app.handle(new Request(`http://localhost/api/jobs/${id}/stream`, { signal: controller.signal }))
    const initial = await collectSse(response, text => text.endsWith('\n\n'))
    expect(initial.text).toBe('data: alpha\ndata: สวัสดี — beta\ndata: no newline yet\n\n')
    await appendFile(manager.logPath(id), '\nlast line without newline')
    let text = ''
    const decoder = new TextDecoder()
    const deadline = Date.now() + 3000
    while (!text.includes('last line') && Date.now() < deadline) {
      const next = await Promise.race([initial.reader.read(), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 100))])
      if (next !== undefined && !next.done) text += decoder.decode(next.value, { stream: true })
    }
    controller.abort()
    await initial.reader.cancel().catch(() => undefined)
    expect(text).toBe('data: \ndata: last line without newline\n\n')
  })

  test('the live turn and its messages come from one read, so text written in between is not lost', async () => {
    const hello = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'สวัสดี — hello' }] } })
    const late = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'late words' }] } })
    const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `printf '%s\\n' '${initLine}'; printf '%s\\n' '${hello}'; sleep 30`], env: {} })
    const manager = createJobManager()
    let reads = 0
    const readLogBytes = async (path: string): Promise<Uint8Array> => {
      reads += 1
      const bytes = new Uint8Array(await Bun.file(path).arrayBuffer())
      await appendFile(path, `${late}\n`)
      return bytes
    }
    const app = new Elysia().use(jobsRoutes(manager, resolver, { readLogBytes }))
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'live-gap', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    const deadline = Date.now() + 3000
    while (!(await readFile(manager.logPath(id), 'utf8').catch(() => '')).includes('hello') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30))
    const before = Buffer.byteLength(await readFile(manager.logPath(id), 'utf8'))
    const thread = await (await app.handle(get(`/api/jobs/${id}/thread`))).json() as { live: { offset: number } | null; messages: Array<{ kind: string; text: string }> }
    expect(reads).toBe(1)
    expect(thread.live?.offset).toBe(before)
    const texts = thread.messages.filter(message => message.kind === 'text').map(message => message.text)
    expect(texts).toEqual(['สวัสดี — hello'])
    const rest = (await readFile(manager.logPath(id))).subarray(Number(thread.live?.offset)).toString('utf8')
    expect(rest).toBe(`${late}\n`)
    await manager.killJob(id).catch(() => undefined)
  }, 10000)
})

describe('chat menu actions', () => {
  const sessionResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', `echo '${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-menu' })}'; echo '${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Worked.' }] } })}'`], env: {} })

  async function chatWithTurn(): Promise<{ app: Elysia; manager: JobManager; id: string }> {
    const manager = createJobManager()
    const app = new Elysia().use(jobsRoutes(manager, sessionResolver)).use(historyRoutes({ manager, registry: { list: () => [], ended: () => [] } }))
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'first question', label: 'Export me now', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    return { app, manager, id }
  }

  test('pinning sets the flag the history feed reports', async () => {
    const { app, id } = await chatWithTurn()
    expect(await (await app.handle(post(`/api/jobs/${id}/permission`, {}))).status).toBe(400)
    const patched = await app.handle(new Request(`http://localhost/api/jobs/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: true }) }))
    expect(patched.status).toBe(200)
    const history = await (await app.handle(get('/api/history'))).json() as { items: Array<{ kind: string; id: string; pinned?: boolean }> }
    expect(history.items.find(item => item.id === id)?.pinned).toBe(true)
    expect((await app.handle(new Request(`http://localhost/api/jobs/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: 'yes' }) }))).status).toBe(400)
  })

  test('a deleted chat leaves the history feed and its thread reads gone', async () => {
    const { app, id } = await chatWithTurn()
    const gone = await app.handle(new Request(`http://localhost/api/jobs/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deleted: true }) }))
    expect(gone.status).toBe(200)
    const history = await (await app.handle(get('/api/history'))).json() as { items: Array<{ id: string }> }
    expect(history.items.some(item => item.id === id)).toBe(false)
    expect((await app.handle(get(`/api/jobs/${id}/thread`))).status).toBe(404)
    expect((await app.handle(new Request(`http://localhost/api/jobs/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deleted: false }) }))).status).toBe(400)
  })

  test('a running chat refuses deletion', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, sleepResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'busy', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    const response = await app.handle(new Request(`http://localhost/api/jobs/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deleted: true }) }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Stop the reply first' })
    await manager.killJob(id)
  })

  test('export renders the chat as markdown with a slug filename', async () => {
    const { app, id } = await chatWithTurn()
    const response = await app.handle(get(`/api/jobs/${id}/export.md`))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="export-me-now.md"')
    const body = await response.text()
    expect(body.startsWith('# Export me now')).toBe(true)
    expect(body).toContain('## You')
    expect(body).toContain('first question')
    expect(body).toContain('## Assistant')
    expect(body).toContain('Worked.')
    expect((await app.handle(get(`/api/jobs/${id}/export.md?leaf=missing`))).status).toBe(404)
    expect((await app.handle(get('/api/jobs/nope/export.md'))).status).toBe(404)
  })
})

describe('thread usage meter', () => {
  test('reports the newest context percentage and cumulative cost for a claude chat', async () => {
    const usageResolver: EngineResolver = () => ({
      cmd: '/bin/sh',
      args: ['-c', `printf '%s\\n' '${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-usage' })}'; printf '%s\\n' '${JSON.stringify({ type: 'skd_context', skd: true, percentage: 47, totalTokens: 94000, maxTokens: 200000 })}'; printf '%s\\n' '${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'first', total_cost_usd: 0.5 })}'`],
      env: {},
    })
    const manager = createJobManager()
    const app = buildApp(manager, usageResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'usage-chat', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    const thread = await (await app.handle(get(`/api/jobs/${id}/thread`))).json() as { usage: { contextPercent: number | null; costUsd: number | null } }
    expect(thread.usage).toEqual({ contextPercent: 47, costUsd: 0.5 })
  })

  test('still reads the legacy mc_context line from a log written before Shikidan', async () => {
    const legacyResolver: EngineResolver = () => ({
      cmd: '/bin/sh',
      args: ['-c', `printf '%s\\n' '${JSON.stringify({ type: 'mc_context', mc: true, percentage: 33, totalTokens: 66000, maxTokens: 200000 })}'; printf '%s\\n' '${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'old', total_cost_usd: 0.25 })}'`],
      env: {},
    })
    const app = buildApp(createJobManager(), legacyResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'legacy-usage-chat', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    const thread = await (await app.handle(get(`/api/jobs/${id}/thread`))).json() as { usage: { contextPercent: number | null; costUsd: number | null } }
    expect(thread.usage).toEqual({ contextPercent: 33, costUsd: 0.25 })
  })

  test('a glm chat reports context but no cost, and the newest result wins', async () => {
    const usageResolver: EngineResolver = () => ({
      cmd: '/bin/sh',
      args: ['-c', `printf '%s\\n' '${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-usage-2' })}'; printf '%s\\n' '${JSON.stringify({ type: 'skd_context', skd: true, percentage: 62, totalTokens: 124000, maxTokens: 200000 })}'; printf '%s\\n' '${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'a', total_cost_usd: 0.5 })}'; printf '%s\\n' '${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'b', total_cost_usd: 0.84 })}'`],
      env: {},
    })
    const manager = createJobManager()
    const app = buildApp(manager, usageResolver)
    const created = await app.handle(post('/api/jobs', { engine: 'glm', cwd: repo, prompt: 'hi', label: 'usage-glm', purpose: 'chat' }))
    const { id } = (await created.json()) as { id: string }
    await pollUntilDone(app, id)
    const thread = await (await app.handle(get(`/api/jobs/${id}/thread`))).json() as { usage: { contextPercent: number | null; costUsd: number | null } }
    expect(thread.usage).toEqual({ contextPercent: 62, costUsd: null })
  })
})

describe('versions and branches', () => {
  const line = (value: unknown): string => `printf '%s\\n' '${JSON.stringify(value).replace(/'/g, "'\\''")}'`
  let claudeDir = ''
  let ambientClaudeDir: string | undefined
  beforeEach(async () => {
    ambientClaudeDir = process.env.CLAUDE_CONFIG_DIR
    claudeDir = await mkdtemp(join(tmpdir(), 'mc-tree-claude-'))
    process.env.CLAUDE_CONFIG_DIR = claudeDir
  })
  afterEach(async () => {
    if (ambientClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = ambientClaudeDir
    await rm(claudeDir, { recursive: true, force: true })
  })
  const savedByClaude = (prompt: string): string => `dir="$CLAUDE_CONFIG_DIR/projects/$(printf %s "$PWD" | sed 's/[^A-Za-z0-9-]/-/g')"; mkdir -p "$dir"; printf '%s\\n' '${JSON.stringify({ type: 'assistant', uuid: `u-${prompt}` })}' >> "$dir/sess-${prompt}.jsonl"`
  const treeResolver: EngineResolver = ({ prompt }) => ({
    cmd: '/bin/sh',
    args: ['-c', [
      line({ type: 'system', subtype: 'init', session_id: `sess-${prompt}`, resumeSupported: true }),
      line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `reply ${prompt}` }] }, uuid: `u-${prompt}`, parent_tool_use_id: null }),
      savedByClaude(prompt),
      line({ type: 'result', subtype: 'success', is_error: false, result: `reply ${prompt}`, total_cost_usd: 0.1 }),
    ].join('; ')],
    env: { CLAUDE_CONFIG_DIR: claudeDir },
  })
  const bareResolver: EngineResolver = ({ prompt }) => ({
    cmd: '/bin/sh',
    args: ['-c', [
      line({ type: 'system', subtype: 'init', session_id: `sess-${prompt}`, resumeSupported: true }),
      line({ type: 'result', subtype: 'success', is_error: false, result: 'no uuids here', uuid: 'result-only' }),
    ].join('; ')],
    env: {},
  })

  async function settle(app: Elysia, id: string): Promise<void> {
    await pollUntilDone(app, id)
  }

  test('a legacy chat threads in order and a replace forks from the kept turn', async () => {
    const spawns: Array<{ prompt?: string; resumeSessionId?: string; forkSession?: boolean; resumeSessionAt?: string }> = []
    const recording: EngineResolver = async (params) => {
      spawns.push({ prompt: params.prompt, resumeSessionId: params.resumeSessionId, forkSession: params.forkSession, resumeSessionAt: params.resumeSessionAt })
      return await treeResolver(params)
    }
    const app = buildApp(createJobManager(), recording)
    const first = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'one', label: 'tree-chat', purpose: 'chat' }))
    const root = ((await first.json()) as { id: string }).id
    await settle(app, root)
    const second = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'two' }))
    const turn2 = ((await second.json()) as { id: string }).id
    await settle(app, turn2)
    const third = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'three' }))
    const turn3 = ((await third.json()) as { id: string }).id
    await settle(app, turn3)

    const replies = (payload: { messages: Array<{ kind: string; text: string }> }): string[] => payload.messages.filter(message => message.kind === 'text').map(message => message.text)
    const legacy = await (await app.handle(get(`/api/jobs/${root}/thread`))).json() as { messages: Array<{ kind: string; text: string }>; versions: Record<string, unknown>; branchPoints: unknown[]; leaf: string }
    expect(replies(legacy)).toEqual(['reply one', 'reply two', 'reply three'])
    expect(legacy.versions).toEqual({})
    expect(legacy.branchPoints).toEqual([])
    expect(legacy.leaf).toBe(turn3)

    const edited = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'two revised', from: { turnId: turn2, mode: 'replace' } }))
    expect(edited.status).toBe(200)
    const version = (await edited.json()) as { id: string; prevTurnId: string | null; versionOf: string }
    expect(version.versionOf).toBe(turn2)
    expect(version.prevTurnId).toBe(root)
    expect(spawns.at(-1)).toMatchObject({ prompt: 'two revised', resumeSessionId: 'sess-one', forkSession: true, resumeSessionAt: 'u-one' })
    await settle(app, version.id)

    const thread = await (await app.handle(get(`/api/jobs/${root}/thread`))).json() as { versions: Record<string, { index: number; count: number }>; leaf: string; messages: Array<{ kind: string; text: string }> }
    expect(thread.versions[turn2]).toMatchObject({ index: 1, count: 2 })
    expect(thread.versions[version.id]).toMatchObject({ index: 2, count: 2 })
    expect(thread.leaf).toBe(version.id)
    expect(replies(thread)).toEqual(['reply one', 'reply two revised'])

    const branched = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'go left instead', from: { turnId: root, mode: 'after' } }))
    expect(branched.status).toBe(200)
    const branch = (await branched.json()) as { id: string; prevTurnId: string; branchFrom: string }
    expect(branch.prevTurnId).toBe(root)
    expect(branch.branchFrom).toBe(root)
    await settle(app, branch.id)
    const withBranch = await (await app.handle(get(`/api/jobs/${root}/thread?leaf=${branch.id}`))).json() as { branchPoints: Array<{ turnId: string; label: string; mainLeaf: string }> }
    expect(withBranch.branchPoints).toEqual([{ turnId: branch.id, label: 'go left instead', mainLeaf: version.id }])
  })

  test('a stale leaf resolves to the newest leaf under it for the thread and the next reply', async () => {
    const app = buildApp(createJobManager(), treeResolver)
    const first = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'one', label: 'stale-leaf', purpose: 'chat' }))
    const root = ((await first.json()) as { id: string }).id
    await settle(app, root)
    const second = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'two' }))
    const turn2 = ((await second.json()) as { id: string }).id
    await settle(app, turn2)
    const edited = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'two revised', from: { turnId: turn2, mode: 'replace' } }))
    await settle(app, ((await edited.json()) as { id: string }).id)

    const fromOld = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'three', parentTurnId: turn2 }))
    expect(fromOld.status).toBe(200)
    const turn3 = ((await fromOld.json()) as { id: string }).id
    await settle(app, turn3)

    const texts = (payload: { messages: Array<{ kind: string; text: string }> }): string[] => payload.messages.filter(message => message.kind === 'text').map(message => message.text)
    const stale = await (await app.handle(get(`/api/jobs/${root}/thread?leaf=${turn2}`))).json() as { leaf: string; messages: Array<{ kind: string; text: string }> }
    expect(stale.leaf).toBe(turn3)
    expect(texts(stale)).toEqual(['reply one', 'reply two', 'reply three'])

    const next = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'four', parentTurnId: turn2 }))
    expect(next.status).toBe(200)
    const turn4 = (await next.json()) as { id: string; prevTurnId: string }
    expect(turn4.prevTurnId).toBe(turn3)
    await settle(app, turn4.id)
  })

  test('export follows the active path, not every turn by start time', async () => {
    const app = buildApp(createJobManager(), treeResolver)
    const first = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'one', label: 'export-path', purpose: 'chat' }))
    const root = ((await first.json()) as { id: string }).id
    await settle(app, root)
    const second = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'two', parentTurnId: root }))
    const turn2 = ((await second.json()) as { id: string }).id
    await settle(app, turn2)
    const edited = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'two revised', from: { turnId: turn2, mode: 'replace' } }))
    const version = ((await edited.json()) as { id: string }).id
    await settle(app, version)

    const active = await (await app.handle(get(`/api/jobs/${root}/export.md`))).text()
    expect(active).toContain('reply two revised')
    expect(active).not.toContain('reply two\n')
    const older = await (await app.handle(get(`/api/jobs/${root}/export.md?leaf=${turn2}`))).text()
    expect(older).toContain('reply two\n')
    expect(older).not.toContain('two revised')
  })

  test('an edit after an aborted turn forks from the message Claude saved, and refuses when none was saved', async () => {
    const abortedResolver: EngineResolver = ({ prompt }) => ({
      cmd: '/bin/sh',
      args: ['-c', [
        line({ type: 'system', subtype: 'init', session_id: `sess-${prompt}`, resumeSupported: true }),
        line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `reply ${prompt}` }], stop_reason: null }, uuid: `saved-${prompt}`, parent_tool_use_id: null }),
        line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'server_tool_use', name: 'advisor' }], stop_reason: null }, uuid: `partial-${prompt}`, parent_tool_use_id: null }),
        line({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Operation aborted' }),
      ].join('; ')],
      env: {},
    })
    const spawns: Array<{ resumeSessionId?: string; resumeSessionAt?: string }> = []
    const recording: EngineResolver = async (params) => {
      spawns.push({ resumeSessionId: params.resumeSessionId, resumeSessionAt: params.resumeSessionAt })
      return await abortedResolver(params)
    }
    const claudeDir = await mkdtemp(join(tmpdir(), 'mc-claude-dir-'))
    const previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = claudeDir
    try {
      const app = buildApp(createJobManager(), recording)
      const first = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'one', label: 'aborted-fork', purpose: 'chat' }))
      const root = (await first.json()) as { id: string; cwd: string }
      await settle(app, root.id)
      const transcripts = join(claudeDir, 'projects', root.cwd.replace(/[^A-Za-z0-9-]/g, '-'))
      await mkdir(transcripts, { recursive: true })
      await writeFile(join(transcripts, 'sess-one.jsonl'), `${JSON.stringify({ type: 'assistant', uuid: 'saved-one' })}\n`)

      const branched = await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'again', from: { turnId: root.id, mode: 'after' } }))
      expect(branched.status).toBe(200)
      expect(spawns.at(-1)).toMatchObject({ resumeSessionId: 'sess-one', resumeSessionAt: 'saved-one' })
      await settle(app, ((await branched.json()) as { id: string }).id)

      await writeFile(join(transcripts, 'sess-one.jsonl'), `${JSON.stringify({ type: 'user', uuid: 'other' })}\n`)
      const refused = await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'once more', from: { turnId: root.id, mode: 'after' } }))
      expect(refused.status).toBe(409)
      expect(await refused.json()).toEqual({ error: 'This reply is too old to branch from' })

      await writeFile(join(transcripts, 'sess-one.jsonl'), `${JSON.stringify({ type: 'user', uuid: 'other' })}\n{"type":"assistant","uuid":"saved-one","message":{"role":"assist`)
      const truncated = await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'cut short', from: { turnId: root.id, mode: 'after' } }))
      expect(truncated.status).toBe(409)
      expect(await truncated.json()).toEqual({ error: 'This reply is too old to branch from' })

      await rm(join(transcripts, 'sess-one.jsonl'))
      const unreadable = await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'and again', from: { turnId: root.id, mode: 'after' } }))
      expect(unreadable.status).toBe(409)
      expect(await unreadable.json()).toEqual({ error: 'This reply is too old to branch from' })
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = previous
      await rm(claudeDir, { recursive: true, force: true })
    }
  })

  test('an unknown parentTurnId, a running chat and a uuid-less fork point are refused', async () => {
    const manager = createJobManager()
    const app = new Elysia().use(jobsRoutes(manager, treeResolver)).use(jobsRoutes(manager, treeResolver))
    const first = await app.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'alpha', label: 'tree-refuse', purpose: 'chat' }))
    const root = ((await first.json()) as { id: string }).id
    await settle(app, root)
    const second = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'beta' }))
    const turn2 = ((await second.json()) as { id: string }).id
    await settle(app, turn2)
    const stale = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'late', parentTurnId: root }))
    expect(stale.status).toBe(200)
    const staleTurn = (await stale.json()) as { id: string; prevTurnId: string }
    expect(staleTurn.prevTurnId).toBe(turn2)
    await settle(app, staleTurn.id)
    const foreign = await app.handle(post(`/api/jobs/${root}/reply`, { message: 'x', parentTurnId: 'nope' }))
    expect(foreign.status).toBe(409)

    const bareApp = buildApp(createJobManager(), bareResolver)
    const bareRoot = await bareApp.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'bare', label: 'bare-chat', purpose: 'chat' }))
    const bareId = ((await bareRoot.json()) as { id: string }).id
    await settle(bareApp, bareId)
    const tooOld = await bareApp.handle(post(`/api/jobs/${bareId}/reply`, { message: 'branch it', from: { turnId: bareId, mode: 'after' } }))
    expect(tooOld.status).toBe(409)
    expect(await tooOld.json()).toEqual({ error: 'This reply is too old to branch from' })

    const runningApp = buildApp(createJobManager(), sleepResolver)
    const live = await runningApp.handle(post('/api/jobs', { engine: 'claude', cwd: repo, prompt: 'busy', label: 'busy-tree', purpose: 'chat' }))
    const liveId = ((await live.json()) as { id: string }).id
    const fromRunning = await runningApp.handle(post(`/api/jobs/${liveId}/reply`, { message: 'edit', from: { turnId: liveId, mode: 'replace' } }))
    expect(fromRunning.status).toBe(409)
    expect(await fromRunning.json()).toEqual({ error: 'Wait for the reply to finish' })
    await manager.killJob(liveId)
  })
})

describe('chats run with a bot', () => {
  const REPO = 'proj-repo'
  const projectsFor = (...folders: string[]): Promise<string[]> => Promise.all(folders.map(async folder => (await seedProject(configDir, { name: folder.split('/').pop()!, repos: [folder] })).id))
  beforeEach(() => seedProject(configDir, { id: REPO, name: 'repo', repos: [repo] }))
  const readsBot = (overrides: Partial<Bot> = {}): Bot => ({
    id: 'reader', name: 'Reader', description: 'Reads files', kind: 'general', ownerId: 'o', presetId: null,
    look: { kind: 'ofuda', palette: 'paper' }, engine: 'claude', model: 'sonnet', allowedModels: [], instructions: 'Be brief.',
    starters: [], tools: { read: true, edit: false, web: false }, projects: [REPO], roles: ['admin'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  })
  const sessionLine = JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-bot', resumeSupported: true })
  const capture = (calls: EngineResolverParams[]): EngineResolver => (params) => {
    calls.push(params)
    return { cmd: '/bin/sh', args: ['-c', `echo '${sessionLine}'; echo "URL=[$SKD_URL|$MC_URL] TOKEN=[$SKD_TOKEN|$MC_TOKEN] DIR=[$SKD_CONFIG_DIR|$MISSION_CONTROL_CONFIG_DIR] CHAT=[$SKD_CHAT_ID]"`], env: { ...process.env, SKD_TOKEN: 'resolver-skd-token', MC_TOKEN: 'resolver-mc-token', SKD_URL: 'http://resolver.skd', MC_URL: 'http://resolver.mc', SKD_CONFIG_DIR: '/resolver/config', MISSION_CONTROL_CONFIG_DIR: '/resolver/mc-config' } as Record<string, string> }
  }
  const AMBIENT = ['SKD_TOKEN', 'MC_TOKEN', 'SKD_URL', 'MC_URL', 'MISSION_CONTROL_CONFIG_DIR'] as const
  const saved: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const name of AMBIENT) saved[name] = process.env[name]
    Object.assign(process.env, { SKD_TOKEN: 'ambient-skd-token', MC_TOKEN: 'ambient-mc-token', SKD_URL: 'http://ambient.skd', MC_URL: 'http://ambient.mc', MISSION_CONTROL_CONFIG_DIR: '/ambient/mc-config' })
  })
  afterEach(() => {
    for (const name of AMBIENT) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  })
  const startChat = async (app: Elysia, body: Record<string, unknown>) => app.handle(post('/api/jobs', { cwd: repo, prompt: 'hi', purpose: 'chat', ...body }))

  test('a chat started with a bot records it and uses the bot\'s engine and model', async () => {
    await createBotStore().save(readsBot({ engine: 'claude', model: 'sonnet' }))
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capture(calls))
    const response = await startChat(app, { bot: 'reader' })
    const job = (await response.json()) as { bot?: string; model: string | null; engine: string; edit?: boolean; project?: string | null }
    expect(job).toMatchObject({ bot: 'reader', engine: 'claude', model: 'sonnet', edit: false, project: await realpath(repo) })
    expect(calls[0]).toMatchObject({ engine: 'claude', model: 'sonnet', edit: false })
  })

  test('a bot with several projects starts at their shared parent and ignores a project in the body; the guard keeps the bot\'s own list', async () => {
    const [army, kchat] = [join(repo, 'army'), join(repo, 'kchat')]
    for (const folder of [army, kchat]) await mkdir(folder, { recursive: true })
    await createBotStore().save(readsBot({ projects: await projectsFor(army, kchat) }))
    const calls: EngineResolverParams[] = []
    const job = (await (await startChat(buildApp(createJobManager(), capture(calls)), { bot: 'reader', project: kchat })).json()) as { project?: string | null; cwd?: string }
    expect(job).toMatchObject({ project: await realpath(repo), cwd: await realpath(repo) })
    expect(calls[0]!.toolGuard).toMatchObject({ projects: [army, kchat], cwd: await realpath(repo) })
  })

  test('a Full access bot with several projects is told to edit only inside them, not inside the shared parent that holds its other folders', async () => {
    const [army, kchat] = [join(repo, 'army'), join(repo, 'kchat')]
    for (const folder of [army, kchat, join(repo, 'personal-secrets')]) await mkdir(folder, { recursive: true })
    await createBotStore().save(readsBot({ projects: await projectsFor(army, kchat), tools: { read: true, edit: true, web: true } }))
    const calls: EngineResolverParams[] = []
    const job = (await (await startChat(buildApp(createJobManager(), capture(calls)), { bot: 'reader' })).json()) as { project?: string | null }
    expect(job.project).toBe(await realpath(repo))
    expect(calls[0]!.toolGuard).toBeUndefined()
    const rules = calls[0]!.coreRules!
    expect(rules.split('\n').find(line => line.includes('edit files directly'))).toBe("You may edit files directly, only inside your projects' repos listed under Projects; never elsewhere. Say what you changed.")
    expect(rules).toContain(`\n- army\n  - army: ${army}\n- kchat\n  - kchat: ${kchat}\n\n${PROJECTS_FIRST}`)
    expect(rules).toEndWith(PROJECTS_FIRST)
    expect(rules).not.toContain('personal-secrets')
  })

  test('gone project folders are dropped before the shared parent is worked out', async () => {
    const kchat = join(repo, 'nested', 'kchat')
    await mkdir(kchat, { recursive: true })
    await createBotStore().save(readsBot({ projects: await projectsFor(join(repo, 'gone'), kchat) }))
    const job = (await (await startChat(buildApp(createJobManager(), capture([])), { bot: 'reader' })).json()) as { project?: string | null; cwd?: string }
    expect(job).toMatchObject({ project: await realpath(kchat), cwd: await realpath(kchat) })
  })

  test('a bot whose projects share only the home folder starts in Chat home with no project', async () => {
    const second = await mkdtemp(join(homedir(), 'mc-jobs-routes-second-'))
    try {
      await createBotStore().save(readsBot({ projects: [REPO, ...await projectsFor(second)] }))
      const sent = (await (await startChat(buildApp(createJobManager(), capture([])), { bot: 'reader', cwd: second })).json()) as { project?: string | null; cwd?: string }
      expect(sent).toMatchObject({ project: null, cwd: await realpath(second) })
      const worked = (await (await startChat(buildApp(createJobManager(), capture([]), () => [join(repo, 'a'), join(repo, 'b')]), { bot: 'reader', cwd: '' })).json()) as { project?: string | null; cwd?: string }
      expect(worked).toMatchObject({ project: null, cwd: await realpath(repo) })
      const none = await startChat(buildApp(createJobManager(), capture([]), () => []), { bot: 'reader', cwd: '' })
      expect(none.status).toBe(400)
      expect(await none.json()).toEqual({ error: 'Set your projects folder in Chat home first.' })
    } finally {
      await rm(second, { recursive: true, force: true })
    }
  })

  test('the built-in Shikidan bot starts in any project folder under home', async () => {
    const calls: EngineResolverParams[] = []
    const job = (await (await startChat(buildApp(createJobManager(), capture(calls)), { bot: SHIKIDAN_BOT.id, engine: 'claude', project: repo })).json()) as { project?: string | null; bot?: string }
    expect(job).toMatchObject({ bot: 'shikidan', project: await realpath(repo) })
  })

  test.each(['shikidan', 'shiki'])('a chat with the built-in bot as %s and no folder starts in Chat home, or asks for one', async (name) => {
    const job = (await (await buildApp(createJobManager(), capture([]), () => [join(repo, 'a'), join(repo, 'b')]).handle(post('/api/jobs', { purpose: 'chat', bot: name, engine: 'claude', prompt: 'hi' }))).json()) as { bot?: string; cwd?: string }
    expect(job).toMatchObject({ bot: 'shikidan', cwd: await realpath(repo) })
    const none = await buildApp(createJobManager(), capture([]), () => []).handle(post('/api/jobs', { purpose: 'chat', bot: name, engine: 'claude', prompt: 'hi' }))
    expect(none.status).toBe(400)
    expect(await none.json()).toEqual({ error: 'Set your projects folder in Chat home first.' })
  })

  test('the built-in Shikidan bot refuses a project outside home', async () => {
    const calls: EngineResolverParams[] = []
    const response = await startChat(buildApp(createJobManager(), capture(calls)), { bot: SHIKIDAN_BOT.id, engine: 'claude', project: tmpdir() })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Pick a folder inside your home folder.' })
    expect(calls).toHaveLength(0)
  })

  test('a chat start whose folder is gone says so in plain words', async () => {
    await createBotStore().save(readsBot({ projects: await projectsFor(join(repo, 'gone')) }))
    const app = buildApp(createJobManager(), capture([]))
    for (const body of [{ bot: SHIKIDAN_BOT.id, engine: 'claude', project: join(repo, 'gone') }, { bot: 'reader', cwd: join(repo, 'gone') }, { bot: SHIKIDAN_BOT.id, engine: 'claude', cwd: join(repo, 'gone') }]) {
      const response = await startChat(app, body)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'That folder no longer exists.' })
    }
  })

  test('body engine, edit and permissionMode are ignored for a bot chat', async () => {
    await createBotStore().save(readsBot())
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), capture(calls))
    await startChat(app, { bot: 'reader', engine: 'codex', edit: true, permissionMode: 'bypass', model: 'opus' })
    expect(calls[0]!.engine).toBe('claude')
    expect(calls[0]!.model).toBe('sonnet')
    expect(calls[0]!.edit).toBe(false)
    expect(calls[0]!.permissionMode).toBe('ask')
    expect(calls[0]!.toolGuard).toMatchObject({ botName: 'Reader', projects: [repo], cwd: await realpath(repo) })
    expect(calls[0]!.coreRules).toStartWith('You are Reader, a bot in Shikidan, talking with its owner.\n\nBe brief.')
    expect(calls[0]!.botName).toBe('Reader')
  })

  test('a guarded bot is told only its instructions, its projects, its tools and the chat style, never the Shikidan chat rules', async () => {
    await createBotStore().save(readsBot())
    const calls: EngineResolverParams[] = []
    await startChat(buildApp(createJobManager(), capture(calls)), { bot: 'reader' })
    expect(calls[0]!.coreRules).toBe(`You are Reader, a bot in Shikidan, talking with its owner.\n\nBe brief.\n\n${projectsBlock([{ name: 'repo', description: '', repos: [repo] }])}\n\nYour only tool is project files.\n\n${CHAT_STYLE_RULES}`)
    for (const cockpit of ['$SKD_URL', 'system chat', 'spawn agents', '## This chat', 'Never push']) expect(calls[0]!.coreRules).not.toContain(cockpit)
  })

  test('a Full access admin bot with web off keeps the chat rules and the project line', async () => {
    await createBotStore().save(readsBot({ tools: { read: true, edit: true, web: false }, projects: [] }))
    const calls: EngineResolverParams[] = []
    await startChat(buildApp(createJobManager(), capture(calls)), { bot: 'reader' })
    expect(calls[0]!.toolGuard).toMatchObject({ webOnly: true })
    expect(calls[0]!.coreRules).toStartWith(`You are Reader, a bot in Shikidan, talking with its owner.\n\n${CHAT_RULES}`)
    expect(calls[0]!.coreRules).toMatch(/\n## This chat\nChat id [^\n]+ Project[^\n]*\nYou may edit files directly, only inside/)
    expect(calls[0]!.coreRules).toEndWith('## This bot\nBe brief.')
  })

  test('a Full access admin bot is named first, keeps the Shikidan chat rules and gets its instructions after them', async () => {
    await createBotStore().save(readsBot({ tools: { read: true, edit: true, web: true }, projects: [] }))
    const calls: EngineResolverParams[] = []
    await startChat(buildApp(createJobManager(), capture(calls)), { bot: 'reader' })
    expect(calls[0]!.toolGuard ?? null).toBeNull()
    expect(calls[0]!.coreRules).toStartWith(`You are Reader, a bot in Shikidan, talking with its owner.\n\n${CHAT_RULES}`)
    expect(calls[0]!.coreRules).not.toContain('system chat of Shikidan')
    expect(calls[0]!.coreRules).toEndWith('## This bot\nBe brief.')
  })

  test('a bot chat does not need an engine in the body but a non-string bot is refused', async () => {
    const app = buildApp(createJobManager(), capture([]))
    const response = await startChat(app, { bot: 7 })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'bot must be a bot id' })
  })

  test('starting a chat with a missing bot is refused', async () => {
    const app = buildApp(createJobManager(), capture([]))
    const response = await startChat(app, { bot: 'ghost' })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'This bot is no longer available' })
  })

  test('allowRules are not passed for a guarded bot', async () => {
    await createBotStore().save(readsBot())
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    const { id } = (await (await startChat(app, { bot: 'reader' })).json()) as { id: string }
    await pollUntilDone(app, id)
    await manager.updateJob(id, { allowRules: ['Bash'] })
    const reply = await app.handle(post(`/api/jobs/${id}/reply`, { message: 'again' }))
    expect(reply.status).toBe(200)
    expect(calls[1]!.allowedTools).toBeUndefined()
    expect(calls[1]!.permissionMode).toBe('ask')
  })

  test('allowRules carry to the next turn of a Full access bot with web off, the web-only guard', async () => {
    await createBotStore().save(readsBot({ tools: { read: true, edit: true, web: false }, projects: [] }))
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    const { id } = (await (await startChat(app, { bot: 'reader' })).json()) as { id: string }
    await pollUntilDone(app, id)
    expect(calls[0]!.toolGuard).toMatchObject({ webOnly: true })
    await manager.updateJob(id, { allowRules: ['Bash(bun test:*)'] })
    expect((await app.handle(post(`/api/jobs/${id}/reply`, { message: 'again' }))).status).toBe(200)
    expect(calls[1]!.allowedTools).toEqual(['Bash(bun test:*)'])
  })

  test('a guarded bot gets no token in its environment', async () => {
    await createBotStore().save(readsBot())
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    const { id } = (await (await startChat(app, { bot: 'reader' })).json()) as { id: string }
    await pollUntilDone(app, id)
    const log = await readFile(manager.logPath(id), 'utf8')
    expect(log).toContain('URL=[|] TOKEN=[|] DIR=[|]')
    expect(log).not.toContain('CHAT=[]')
  })

  test('a Full access admin bot with web off gets the Shikidan URL and token its chat rules use', async () => {
    await createBotStore().save(readsBot({ tools: { read: true, edit: true, web: false }, projects: [] }))
    const manager = createJobManager()
    const calls: EngineResolverParams[] = []
    const app = buildApp(manager, capture(calls))
    const { id } = (await (await startChat(app, { bot: 'reader' })).json()) as { id: string }
    await pollUntilDone(app, id)
    expect(calls[0]!.toolGuard).toMatchObject({ webOnly: true })
    expect(await readFile(manager.logPath(id), 'utf8')).toMatch(/URL=\[http:\/\/127\.0\.0\.1:\d+\|http:\/\/127\.0\.0\.1:\d+\] TOKEN=\[[^|\]]+\|[^\]]+\]/)
  })

  test('a chat with no bot runs as the built-in Shiki, whose name titles its approvals and whose guide follows the chat rules', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const app = buildApp(manager, capture(calls))
    const { id, bot } = (await (await startChat(app, { engine: 'codex', edit: true })).json()) as { id: string; bot?: string }
    await pollUntilDone(app, id)
    expect(calls[0]!.engine).toBe('codex')
    expect(calls[0]!.edit).toBe(true)
    expect(calls[0]!.toolGuard ?? null).toBeNull()
    expect(calls[0]!.coreRules).toStartWith('You are Shiki, the built-in guide to Shikidan, talking with its owner.\n\n# Shikidan chat')
    expect(calls[0]!.coreRules).toContain(CHAT_RULES)
    expect(calls[0]!.coreRules).toContain('\n## This bot\nHelp people use the app')
    expect(calls[0]!.coreRules).toContain('# Shikidan: setup and everyday use')
    expect(calls[0]!.botName).toBe('Shiki')
    expect(bot).toBe('shikidan')
    expect(await readFile(manager.logPath(id), 'utf8')).toMatch(/URL=\[http:\/\/127\.0\.0\.1:\d+\|http:\/\/127\.0\.0\.1:\d+\] TOKEN=\[[^|\]]+\|[^\]]+\]/)
  })

  test('a Biz-role Shiki turn runs on Shiki\'s own engine under the Biz guard, with its name, the guide and its tools line, never the chat rules', async () => {
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const created = await manager.createJob({ engine: 'codex', cwd: repo, prompt: 'hi', label: 'x', purpose: 'chat', ephemeral: true, bot: 'shikidan', testRole: 'biz', permissionMode: 'bypassPermissions' }, capture(calls))
    if (!created.ok) throw new Error(created.error)
    expect(calls[0]!.toolGuard).toMatchObject({ botName: 'Shiki', tools: { read: 'allowed', edit: 'off', web: 'allowed' } })
    expect(calls[0]!.permissionMode).toBe('ask')
    expect([calls[0]!.engine, calls[0]!.edit]).toEqual(['claude', false])
    expect(calls[0]!.coreRules).toStartWith('You are Shiki, the built-in guide to Shikidan, talking with its owner.\n\nHelp people use the app')
    expect(calls[0]!.coreRules).toContain('# Shikidan: setup and everyday use')
    expect(calls[0]!.coreRules).toContain('Your tools are project files and web search.')
    for (const cockpit of ['$SKD_URL', '## This chat', 'Never push']) expect(calls[0]!.coreRules).not.toContain(cockpit)
  })

  test('a chat with an explicit shikidan bot behaves like a chat with no bot', async () => {
    const plain: EngineResolverParams[] = []
    const explicit: EngineResolverParams[] = []
    const body = { engine: 'codex', edit: true, model: 'opus', project: repo }
    const plainJob = (await (await startChat(buildApp(createJobManager(), capture(plain)), body)).json()) as Record<string, unknown>
    const explicitJob = (await (await startChat(buildApp(createJobManager(), capture(explicit)), { ...body, bot: 'shikidan' })).json()) as Record<string, unknown>
    const strip = ({ id: _id, pid: _pid, startedAt: _at, threadRoot: _root, procStart: _start, bootId: _boot, ...rest }: Record<string, unknown>) => rest
    expect(explicit[0]).toEqual({ ...plain[0], coreRules: expect.any(String) })
    expect(explicit[0]!.engine).toBe('codex')
    expect(strip(explicitJob)).toEqual(strip(plainJob))
    expect(explicitJob.bot).toBe('shikidan')
  })

  test('reply to a chat whose bot was deleted is refused', async () => {
    const store = createBotStore()
    await store.save(readsBot())
    const app = buildApp(createJobManager(), capture([]))
    const { id } = (await (await startChat(app, { bot: 'reader' })).json()) as { id: string }
    await pollUntilDone(app, id)
    await store.remove('reader')
    const reply = await app.handle(post(`/api/jobs/${id}/reply`, { message: 'again' }))
    expect(reply.status).toBe(409)
    expect(await reply.json()).toEqual({ error: 'This bot is no longer available' })
  })

  test('a queued reply drained after the bot was deleted is refused', async () => {
    const store = createBotStore()
    await store.save(readsBot())
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    const { id } = (await (await startChat(app, { bot: 'reader' })).json()) as { id: string }
    await pollUntilDone(app, id)
    await store.remove('reader')
    const result = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'x', label: 'x', purpose: 'chat', threadRoot: id, resumeSessionId: 'sess-bot' }, capture([]))
    expect(result).toMatchObject({ ok: false, status: 409 })
  })

  test('a reply whose root record is missing is refused', async () => {
    const result = await createJobManager().createJob({ engine: 'claude', cwd: repo, prompt: 'x', label: 'x', purpose: 'chat', threadRoot: 'no-such-root', resumeSessionId: 's' }, capture([]))
    expect(result).toEqual({ ok: false, status: 409, error: 'This bot is no longer available' })
  })

  test('a corrupt bot-recents file does not stop a new chat', async () => {
    await writeFile(join(configDir, 'bot-recents.json'), '{not json')
    const response = await startChat(buildApp(createJobManager(), capture([])), { engine: 'claude' })
    expect(response.status).toBe(200)
    expect(await readBotRecents('admin')).toEqual({ lastBotId: 'shikidan', recent: ['shikidan'] })
  })

  test('a bot chat ignores worktree and runs in the project folder', async () => {
    await createBotStore().save(readsBot())
    const job = (await (await startChat(buildApp(createJobManager(), capture([])), { bot: 'reader', worktree: true })).json()) as { worktree: string | null; cwd: string }
    expect(job.worktree).toBeNull()
    expect(job.cwd).toBe(await realpath(repo))
  })

  test('agents started from an ephemeral chat are recorded ephemeral and a reply copies it from its root', async () => {
    const manager = createJobManager()
    const root = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'h', label: 'h', purpose: 'chat', ephemeral: true }, capture([]))
    if (!root.ok) throw new Error('create failed')
    const agent = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'a', label: 'a', chatId: root.job.id }, capture([]))
    const reply = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'r', label: 'h', purpose: 'chat', threadRoot: root.job.id, resumeSessionId: 's' }, capture([]))
    if (!agent.ok || !reply.ok) throw new Error('create failed')
    expect(agent.job.ephemeral).toBe(true)
    expect(reply.job.ephemeral).toBe(true)
  })

  test('an agent started from an ephemeral chat is listed under that chat only', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    const root = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'h', label: 'h', purpose: 'chat', ephemeral: true }, capture([]))
    if (!root.ok) throw new Error('create failed')
    const agent = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'a', label: 'a', chatId: root.job.id }, capture([]))
    if (!agent.ok) throw new Error('create failed')
    const ids = async (path: string) => ((await (await app.handle(get(path))).json()) as { jobs: { id: string }[] }).jobs.map(job => job.id)
    expect(await ids(`/api/jobs?chat=${root.job.id}`)).toContain(agent.job.id)
    expect(await ids('/api/jobs')).not.toContain(agent.job.id)
  })

  test('history drops ephemeral chats', async () => {
    const manager = createJobManager()
    const app = new Elysia().use(jobsRoutes(manager, capture([]))).use(historyRoutes({ manager, registry: { list: () => [], ended: () => [] } }))
    const hidden = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'h', label: 'hidden', purpose: 'chat', ephemeral: true }, capture([]))
    const shown = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 's', label: 'shown', purpose: 'chat' }, capture([]))
    if (!hidden.ok || !shown.ok) throw new Error('create failed')
    await pollUntilDone(app, shown.job.id)
    const ids = ((await (await app.handle(get('/api/history'))).json()) as { items: { id: string }[] }).items.map(item => item.id)
    expect(ids).toContain(shown.job.id)
    expect(ids).not.toContain(hidden.job.id)
  })

  test('ephemeral chats are not listed', async () => {
    const manager = createJobManager()
    const app = buildApp(manager, capture([]))
    const hidden = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'h', label: 'h', purpose: 'chat', ephemeral: true }, capture([]))
    const shown = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 's', label: 's', purpose: 'chat' }, capture([]))
    if (!hidden.ok || !shown.ok) throw new Error('create failed')
    const ids = ((await (await app.handle(get('/api/jobs'))).json()) as { jobs: { id: string }[] }).jobs.map(job => job.id)
    expect(ids).toContain(shown.job.id)
    expect(ids).not.toContain(hidden.job.id)
    const own = ((await (await app.handle(get(`/api/jobs?chat=${hidden.job.id}`))).json()) as { jobs: { id: string }[] }).jobs.map(job => job.id)
    expect(own).toContain(hidden.job.id)
  })

  test('starting a chat updates the recent bots, newest first, keeping history past the 4 shown', async () => {
    const store = createBotStore()
    for (const id of ['a', 'b', 'c', 'd', 'e']) await store.save(readsBot({ id }))
    const app = buildApp(createJobManager(), capture([]))
    for (const id of ['a', 'b', 'c', 'd', 'e', 'c']) await startChat(app, { bot: id })
    expect(await readBotRecents('admin')).toEqual({ lastBotId: 'c', recent: ['c', 'e', 'd', 'b', 'a'] })
  })

  test('recent bots skip ephemeral chats', async () => {
    const manager = createJobManager()
    await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'h', label: 'h', purpose: 'chat', ephemeral: true }, capture([]))
    expect(await readBotRecents('admin')).toEqual({ lastBotId: null, recent: [] })
  })

  test('botUsableBy follows the role, personal bots follow their preset', async () => {
    const store = createBotStore()
    await store.save(readsBot({ id: 'p', kind: 'preset', roles: ['dev'] }))
    await store.save(readsBot({ id: 'mine', kind: 'personal', presetId: 'p', roles: [] }))
    const preset = await resolveBot(store, 'p')
    const personal = await resolveBot(store, 'mine')
    if ('unavailable' in preset || 'unavailable' in personal) throw new Error('unresolved')
    expect(botUsableBy(preset, 'admin')).toBe(true)
    expect(botUsableBy(preset, 'dev')).toBe(true)
    expect(botUsableBy(preset, 'biz')).toBe(false)
    expect(botUsableBy(personal, 'dev')).toBe(true)
    expect(botUsableBy(personal, 'biz')).toBe(false)
    expect(SHIKIDAN_BOT.id).toBe('shikidan')
  })

  test('Bots doesn\'t change who may use a bot: a Bots-only general bot is the admin\'s, never Biz\'s', async () => {
    const store = createBotStore()
    await store.save(readsBot({ id: 'asker', roles: ['admin'], botsCanAsk: true }))
    const asker = await resolveBot(store, 'asker')
    if ('unavailable' in asker) throw new Error('unresolved')
    expect(botUsableBy(asker, 'admin')).toBe(true)
    expect(botUsableBy(asker, 'biz')).toBe(false)
  })
})

describe('bot turn tokens', () => {
  const bizGrill = (overrides: Partial<Bot> = {}): Bot => ({
    id: 'biz-grill', name: 'Biz grill', description: 'Grills pitches', kind: 'preset', ownerId: 'o', presetId: null,
    look: { kind: 'mochi', palette: 'peach' }, engine: 'claude', model: null, allowedModels: [], instructions: '',
    starters: [], tools: { read: true, edit: false, web: false }, projects: [], roles: ['biz'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  })
  const slowChats = (calls: EngineResolverParams[] = []): EngineResolver => (params) => {
    calls.push(params)
    return params.purpose === 'chat' ? { cmd: 'sleep', args: ['30'], env: {} } : { cmd: 'echo', args: [SESSION_LINE], env: {} }
  }
  const auth = async (jobId: string) => ({ authorization: `Bearer ${turnToken(jobId, await readApiToken())}` })
  const send = async (app: Elysia, method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    app.handle(new Request(`http://127.0.0.1:7777${path}`, { method, headers: { host: '127.0.0.1:7777', 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
  const chatBody = (extra: Record<string, unknown> = {}) => ({ engine: 'claude', cwd: repo, prompt: 'Fix the login bug', purpose: 'chat', ...extra })
  const startedChats: Array<{ manager: JobManager; id: string }> = []
  const startChat = async (manager: JobManager, resolver: EngineResolver, extra: Record<string, unknown> = {}) => {
    const created = await manager.createJob({ purpose: 'chat', engine: 'claude', cwd: repo, prompt: 'hi', label: 'Chat', ...extra }, resolver)
    if (!created.ok) throw new Error(created.error)
    startedChats.push({ manager, id: created.job.id })
    return created.job
  }
  afterEach(async () => {
    for (const { manager, id } of startedChats.splice(0)) await manager.killJob(id).catch(() => {})
  })
  const memberRole = async (owner: string | undefined) => owner === 'u-2' ? 'biz' as const : 'admin' as const

  test("every chat turn records the chat's owner and the role it ran with", async () => {
    await createBotStore().save(bizGrill())
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir(), ownerRole: memberRole })
    const root = await startChat(manager, capturingResolver(calls), { bot: 'biz-grill', owner: 'u-2' })
    expect(root).toMatchObject({ owner: 'u-2', chatRole: 'biz' })
    expect(calls[0]!.toolGuard!.tools).toEqual(effectiveTools({ ...bizGrill(), preset: null }, 'biz', await readPolicy()))
    const app = buildApp(manager, capturingResolver(calls))
    await pollUntilDone(app, root.id)
    const reply = await manager.createJob({ purpose: 'chat', engine: 'claude', cwd: repo, prompt: 'again', label: 'Chat', threadRoot: root.id, parentJobId: root.id, resumeSessionId: 'sess-1' }, capturingResolver(calls))
    expect(reply.ok && reply.job).toMatchObject({ owner: 'u-2', chatRole: 'biz' })
    const plain = await startChat(manager, capturingResolver(calls))
    expect('owner' in plain).toBe(false)
    expect(plain.chatRole).toBe('admin')
  })

  test('a refused owner stops the turn', async () => {
    const manager = createJobManager({ home: homedir(), ownerRole: async () => ({ refused: "This chat's owner was removed." }) })
    const created = await manager.createJob({ purpose: 'chat', engine: 'claude', cwd: repo, prompt: 'hi', label: 'Chat', owner: 'gone' }, echoResolver)
    expect(created).toEqual({ ok: false, status: 409, error: "This chat's owner was removed." })
  })

  test("a turn token's principal names its turn, chat, owner and role", async () => {
    await createBotStore().save(bizGrill())
    const manager = createJobManager({ home: homedir(), ownerRole: memberRole })
    const root = await startChat(manager, slowChats(), { bot: 'biz-grill', owner: 'u-2' })
    const request = async () => new Request('http://x', { headers: await auth(root.id) })
    expect(await turnPrincipal(await request(), manager.getJob)).toEqual({ via: 'turn', turn: root.id, chatId: root.id, userId: 'u-2', role: 'biz' })
    await manager.killJob(root.id)
    await pollUntilDone(buildApp(manager, echoResolver), root.id, 8000)
    expect(await turnPrincipal(await request(), manager.getJob)).toBe('invalid')
  })

  test('an unguarded chat turn carries a turn token, not the API token', async () => {
    const token = await readApiToken()
    const envResolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', 'echo "token=$SKD_TOKEN"; case "$SKD_TOKEN" in skt_*) echo kind=turn;; esac'], env: {} })
    const app = buildApp(createJobManager({ home: homedir() }), envResolver)
    const root = await (await send(app, 'POST', '/api/jobs', {}, chatBody())).json()
    await pollUntilDone(app, root.id)
    const log = await (await app.handle(get(`/api/jobs/${root.id}/log`))).text()
    expect(log).toContain('token=[REDACTED]')
    expect(log).toContain('kind=turn')
    expect(log).not.toContain(token)
  })

  test('a bot turn token cannot start a chat', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, slowChats())
    const root = await startChat(manager, slowChats())
    const refused = await send(app, 'POST', '/api/jobs', await auth(root.id), chatBody())
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Bots reach other bots only through the ask_bot tool.' })
    expect((await send(app, 'POST', '/api/jobs', await auth(root.id), { engine: 'claude', cwd: repo, prompt: 'hi', label: 'x', bot: 'moni' })).status).toBe(403)
    const listed = await (await app.handle(get('/api/jobs'))).json() as { jobs: Array<{ purpose?: string }> }
    expect(listed.jobs.filter(job => job.purpose === 'chat')).toHaveLength(1)
  })

  test('a token from before a rotation is still refused', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, slowChats())
    const root = await startChat(manager, slowChats())
    const refused = await send(app, 'POST', '/api/jobs', { authorization: `Bearer ${turnToken(root.id, 'x'.repeat(64))}` }, chatBody())
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: BOTS_ASK_ONLY })
  })

  test('a bot turn token cannot reply to a chat', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, slowChats())
    const root = await startChat(manager, slowChats())
    const refused = await send(app, 'POST', `/api/jobs/${root.id}/reply`, await auth(root.id), { message: 'hi' })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: BOTS_ASK_ONLY })
  })

  test('a bot turn token still spawns and answers its agents', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, slowChats())
    const root = await startChat(manager, slowChats())
    const spawned = await send(app, 'POST', '/api/jobs', await auth(root.id), { engine: 'codex', cwd: repo, prompt: executionPlan('Build it'), label: 'Build it', chat: root.id })
    expect(spawned.status).toBe(200)
    const agent = await spawned.json() as { id: string }
    await pollUntilDone(app, agent.id)
    const reply = await send(app, 'POST', `/api/jobs/${agent.id}/reply`, await auth(root.id), { message: 'go on' })
    expect(reply.status).toBe(200)
    expect((await reply.json()).threadRoot).toBe(agent.id)
  })

  test('a bot turn token cannot answer a permission request', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, slowChats())
    const root = await startChat(manager, slowChats())
    const refused = await send(app, 'POST', `/api/jobs/${root.id}/permission`, await auth(root.id), { requestId: 'req_1', decision: 'allow_once' })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Only a person can answer a permission request.' })
  })

  test('a bot turn token changes only its own chat', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, slowChats())
    const root = await startChat(manager, slowChats())
    const other = await startChat(manager, slowChats())
    const headers = await auth(root.id)
    expect((await send(app, 'PATCH', `/api/jobs/${root.id}`, headers, { label: 'Mine' })).status).toBe(200)
    const theirs = await send(app, 'PATCH', `/api/jobs/${other.id}`, headers, { label: 'Theirs' })
    expect(theirs.status).toBe(403)
    expect(await theirs.json()).toEqual({ error: 'A bot can change only its own chat.' })
    const undo = await send(app, 'POST', `/api/jobs/${other.id}/undo`, headers, { toolUseId: 't1' })
    expect(undo.status).toBe(403)
    expect(await undo.json()).toEqual({ error: OWN_CHAT_ONLY })
    const dequeue = await send(app, 'DELETE', `/api/jobs/${other.id}/queue/q1`, headers)
    expect(dequeue.status).toBe(403)
    expect(await dequeue.json()).toEqual({ error: OWN_CHAT_ONLY })
  })

  test("a bot turn token reports agents only into its own chat, never another chat or a bot-to-bot thread", async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, slowChats())
    const root = await startChat(manager, slowChats())
    const other = await startChat(manager, slowChats())
    const spawn = (chat: string) => ({ engine: 'codex', cwd: repo, prompt: executionPlan('Build it'), label: `Build ${chat.slice(0, 4)}`, chat })
    const theirs = await send(app, 'POST', '/api/jobs', await auth(root.id), spawn(other.id))
    expect(theirs.status).toBe(403)
    expect(await theirs.json()).toEqual({ error: OWN_CHAT_ONLY })
    const ask = await startChat(manager, slowChats(), { prompt: 'q', label: 'Asked Super Dev', askChat: root.id, askedBy: 'biz-grill', askTurn: root.id, askerName: 'Biz grill', permissionMode: 'ask' })
    const hidden = await send(app, 'POST', '/api/jobs', {}, spawn(ask.id))
    expect(hidden.status).toBe(400)
    expect(await hidden.json()).toEqual({ error: 'chat not found' })
  })

  const superDev = (overrides: Partial<Bot> = {}): Bot => bizGrill({ id: 'super-dev', name: 'Super Dev', description: 'Answers technical questions', kind: 'general', roles: ['biz'], ...overrides })
  const askThread = async (manager: JobManager, resolver: EngineResolver, rootId: string, extra: Record<string, unknown> = {}) =>
    startChat(manager, resolver, { bot: 'super-dev', prompt: 'q', label: 'Asked Super Dev', askChat: rootId, askedBy: 'biz-grill', askTurn: rootId, askerName: 'Biz grill', permissionMode: 'ask', ...extra })

  test('a bot-to-bot thread is listed only when asked for by its id', async () => {
    await createBotStore().save(superDev())
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const root = await startChat(manager, echoResolver)
    const ask = await askThread(manager, echoResolver, root.id)
    const ids = async (path: string) => ((await (await app.handle(get(path))).json()) as { jobs: Array<{ id: string }> }).jobs.map(job => job.id)
    expect(await ids('/api/jobs')).not.toContain(ask.id)
    expect(await ids(`/api/jobs?chat=${ask.id}`)).toContain(ask.id)
    expect(await ids(`/api/jobs?chat=${root.id}`)).not.toContain(ask.id)
  })

  test('a bot-to-bot turn carries only its own turn token', async () => {
    await createBotStore().save(superDev())
    const saved = { url: process.env.SKD_URL, token: process.env.SKD_TOKEN, chat: process.env.SKD_CHAT_ID }
    Object.assign(process.env, { SKD_URL: 'http://x', SKD_TOKEN: 'leak', SKD_CHAT_ID: 'ambient-chat' })
    try {
      const manager = createJobManager({ home: homedir() })
      const root = await startChat(manager, slowChats())
      const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', 'case "$SKD_TOKEN" in skt_*) echo kind=turn;; esac; echo "chat=${SKD_CHAT_ID:-none} url=$SKD_URL"; sleep 30'], env: {} })
      const ask = await askThread(manager, resolver, root.id)
      const principal = await turnPrincipal(new Request('http://x', { headers: await auth(ask.id) }), manager.getJob)
      expect(principal !== null && principal !== 'invalid' && principal.chatId).toBe(ask.id)
      await waitFor(async () => (await readFile(manager.logPath(ask.id), 'utf8')).includes('url='))
      const log = await readFile(manager.logPath(ask.id), 'utf8')
      expect(log).toContain('kind=turn')
      expect(log).toContain('chat=none')
      expect(log).toMatch(/url=http:\/\/127\.0\.0\.1:\d+/)
      expect(log).not.toContain('leak')
    } finally {
      for (const [name, value] of [['SKD_URL', saved.url], ['SKD_TOKEN', saved.token], ['SKD_CHAT_ID', saved.chat]] as const) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })

  test('a Full access asked bot follows Claude settings like its own chats', async () => {
    await createBotStore().save(superDev({ id: 'ops', name: 'Ops', tools: { read: true, edit: true, web: true } }))
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const root = await startChat(manager, echoResolver)
    await askThread(manager, capturingResolver(calls), root.id, { bot: 'ops', permissionMode: undefined })
    expect(calls[0]!.permissionMode).toBeUndefined()
    expect(calls[0]!.toolGuard).toBeUndefined()
  })

  test("a bot-to-bot turn's token cannot start jobs", async () => {
    await createBotStore().save(superDev())
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, slowChats())
    const root = await startChat(manager, slowChats())
    const ask = await askThread(manager, slowChats(), root.id)
    const refused = await send(app, 'POST', '/api/jobs', await auth(ask.id), { engine: 'codex', cwd: repo, prompt: executionPlan('Build it'), label: 'Build it' })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: "A bot answering another bot can't start jobs." })
  })

  test('a bot-to-bot turn is told who asks, never the chat rules', async () => {
    await createBotStore().save(superDev())
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const root = await startChat(manager, echoResolver)
    await askThread(manager, capturingResolver(calls), root.id)
    expect(calls[0]!.coreRules).toStartWith('You are Super Dev, a bot in Shikidan.')
    expect(calls[0]!.coreRules).toContain('Biz grill, another bot in Shikidan, is asking you')
    expect(calls[0]!.coreRules).not.toContain('# Shikidan chat')
  })

  test("a bot-to-bot thread's next turn keeps its askChat and owner", async () => {
    await createBotStore().save(superDev())
    const manager = createJobManager({ home: homedir(), ownerRole: memberRole })
    const root = await startChat(manager, echoResolver, { owner: 'u-2' })
    const ask = await askThread(manager, capturingResolver([]), root.id, { owner: 'u-2' })
    await waitFor(async () => manager.getJob(ask.id)?.status !== 'running')
    const next = await manager.createJob({ purpose: 'chat', engine: 'claude', cwd: repo, prompt: 'q2', label: 'Asked Super Dev', threadRoot: ask.id, parentJobId: ask.id, resumeSessionId: 'sess-1' }, echoResolver)
    expect(next.ok && next.job).toMatchObject({ askChat: root.id, owner: 'u-2' })
  })

  test("a person can't reply in a bot-to-bot thread", async () => {
    await createBotStore().save(superDev())
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, capturingResolver([]))
    const root = await startChat(manager, echoResolver)
    const ask = await askThread(manager, capturingResolver([]), root.id)
    await waitFor(async () => manager.getJob(ask.id)?.status !== 'running')
    const reply = await send(app, 'POST', `/api/jobs/${ask.id}/reply`, {}, { message: 'hi' })
    expect(reply.status).toBe(409)
    expect(await reply.json()).toEqual({ error: 'Only the bot that asked writes in this thread.' })
    expect((await (await app.handle(get(`/api/jobs/${ask.id}/thread`))).json()).canReply).toBe(false)
  })

  test('a chat turn whose bot can ask gets the ask tool with its turn token', async () => {
    await createBotStore().save(superDev())
    await createBotStore().save(bizGrill({ canAsk: ['super-dev'] }))
    const calls: EngineResolverParams[] = []
    const root = await startChat(createJobManager({ home: homedir() }), capturingResolver(calls), { bot: 'biz-grill' })
    expect(calls[0]!.ask!.bots.map(bot => bot.id)).toEqual(['super-dev'])
    expect(calls[0]!.ask!.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(turnOf(`Bearer ${calls[0]!.ask!.token}`, await readApiToken())).toBe(root.id)
  })

  test('a bot with nothing to ask gets no bots to ask, only the task tool', async () => {
    await createBotStore().save(bizGrill())
    const calls: EngineResolverParams[] = []
    await startChat(createJobManager({ home: homedir() }), capturingResolver(calls), { bot: 'biz-grill' })
    expect(calls[0]!.ask).toMatchObject({ bots: [], tasks: true })
  })

  test('a task run never gets the task tool, so a task cannot make more tasks', async () => {
    await createBotStore().save(bizGrill())
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const root = await startChat(manager, capturingResolver(calls), { bot: 'biz-grill' })
    while (manager.getJob(root.id)?.status === 'running') await new Promise(resolve => setTimeout(resolve, 20))
    await manager.createJob({ engine: root.engine, cwd: root.cwd, prompt: 'Report.', label: root.label, purpose: 'chat', threadRoot: root.id, parentJobId: root.id, task: { id: 't1', name: 'Stats' } }, capturingResolver(calls))
    expect(calls[1]!.ask).toBeUndefined()
  })

  test('a bot-to-bot turn never gets the ask tool', async () => {
    await createBotStore().save(superDev({ canAsk: ['biz-grill'] }))
    await createBotStore().save(bizGrill({ kind: 'general' }))
    const manager = createJobManager({ home: homedir() })
    const root = await startChat(manager, echoResolver)
    const calls: EngineResolverParams[] = []
    await askThread(manager, capturingResolver(calls), root.id)
    expect(calls[0]!.ask).toBeUndefined()
  })

  test('a test chat never gets the ask tool', async () => {
    await createBotStore().save(superDev())
    const calls: EngineResolverParams[] = []
    const manager = createJobManager({ home: homedir() })
    const app = new Elysia().use(botsRoutes(manager, capturingResolver(calls)))
    const started = await send(app, 'POST', '/api/bots/test', {}, { draft: bizGrill({ canAsk: ['super-dev'] }), message: 'hi', cwd: repo })
    expect(started.status).toBe(200)
    startedChats.push({ manager, id: ((await started.json()) as { id: string }).id })
    expect(calls[0]!.ask).toBeUndefined()
  })

  test("Shiki's admin turns get the Other bots section", async () => {
    const calls: EngineResolverParams[] = []
    await startChat(createJobManager({ home: homedir() }), capturingResolver(calls))
    expect(calls[0]!.coreRules).toContain('## Other bots')
  })

  test("a Codex bot's turn names the ask command", async () => {
    await createBotStore().save(superDev())
    await createBotStore().save(bizGrill({ id: 'codex-ops', name: 'Codex ops', engine: 'codex', tools: { read: true, edit: true, web: true }, roles: [], canAsk: ['super-dev'] }))
    const calls: EngineResolverParams[] = []
    await startChat(createJobManager({ home: homedir() }), capturingResolver(calls), { bot: 'codex-ops' })
    expect(calls[0]!.engine).toBe('codex')
    expect(calls[0]!.coreRules).toContain('bots ask <bot id>')
    expect(calls[0]!.coreRules).toContain('super-dev (Super Dev)')
  })
})

async function waitFor(condition: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('condition not met in time')
    await Bun.sleep(20)
  }
}

describe('chat titles never keep part of a code', () => {
  const code = 'sk-ant-oat01-TESTchattitle0123456789abcdefgh'
  const postChat = (app: Elysia, extra: Record<string, unknown>) => app.handle(new Request('http://127.0.0.1:7777/api/jobs', { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ engine: 'claude', cwd: repo, purpose: 'chat', ...extra }) }))
  const hidesCode = (label: string) => { expect(label).toContain('[REDACTED]'); expect(leakedRun(label, code, 4)).toBeUndefined() }

  test('a chat titled from its first line comes out with [REDACTED] when its cut lands in a code', async () => {
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home: homedir() })
    const job = await (await postChat(buildApp(manager, echoResolver), { prompt: `${codeAcrossCut(CHAT_TITLE_MAX, code)}\nmore` })).json()
    hidesCode(job.label)
    hidesCode(manager.getJob(job.id)!.label)
  })

  test('a title the browser cut from a prompt that holds a code is rebuilt from the redacted prompt', async () => {
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home: homedir() })
    const prompt = `${codeAcrossCut(CHAT_TITLE_MAX, code)}\nmore`
    const job = await (await postChat(buildApp(manager, echoResolver), { prompt, label: prompt.slice(0, CHAT_TITLE_MAX) })).json()
    hidesCode(job.label)
  })

  test('a rebuilt title takes the first line with text, so a worktree job whose prompt opens with a blank line still starts', async () => {
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home: homedir() })
    const response = await buildApp(manager, echoResolver).handle(new Request('http://127.0.0.1:7777/api/jobs', { method: 'POST', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ engine: 'claude', cwd: repo, prompt: `\nShip ${code}`, label: `Ship ${code}`.slice(0, 20), worktree: true }) }))
    expect(response.status).toBe(200)
    expect((await response.json()).label).toBe('Ship [REDACTED]')
  })

  test('a chat whose prompt opens with a blank line keeps an empty title', async () => {
    const manager = createJobManager({ home: homedir() })
    const root = await (await postChat(buildApp(manager, echoResolver), { prompt: ' \nno title here' })).json()
    expect(manager.getJob(root.id)!.label).toBe('')
  })

  test('a chat renamed to a title that holds a code saves it as [REDACTED]', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTrename0123')
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const root = await (await postChat(app, { prompt: 'Fix the login bug' })).json()
    const renamed = await app.handle(new Request(`http://127.0.0.1:7777/api/jobs/${root.id}`, { method: 'PATCH', headers: { host: '127.0.0.1:7777', 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Use sk-ant-oat01-TESTrename0123 here', titleLocked: true }) }))
    expect(renamed.status).toBe(200)
    expect(manager.getJob(root.id)!.label).toBe('Use [REDACTED] here')
  })
})

describe('job labels saved before their code was registered', () => {
  const code = 'sk-ant-oat01-TESToldlabel0123456789abcdef'

  test('the jobs list, a chat patch and the chat export serve the label with [REDACTED]', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = buildApp(manager, echoResolver)
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: `Old ${code}`, purpose: 'chat' }, echoResolver)
    if (!created.ok) throw new Error(created.error)
    await createClaudeAccounts(configDir).add('palm', code)
    const listed = (await (await app.handle(new Request('http://localhost/api/jobs'))).json()).jobs.find((job: { id: string }) => job.id === created.job.id)
    expect(listed.label).toBe('Old [REDACTED]')
    const patched = await (await app.handle(new Request(`http://localhost/api/jobs/${created.job.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: true }) }))).json()
    expect(patched.label).toBe('Old [REDACTED]')
    const exported = await app.handle(new Request(`http://localhost/api/jobs/${created.job.id}/export.md`))
    expect((await exported.text()).split('\n')[0]).toBe('# Old [REDACTED]')
    expect(exported.headers.get('content-disposition')).toBe('attachment; filename="old-redacted.md"')
  })
  test('the history feed serves a chat title and its agent label with [REDACTED]', async () => {
    const manager = createJobManager({ home: homedir() })
    const app = new Elysia().use(jobsRoutes(manager, echoResolver)).use(historyRoutes({ manager, registry: { list: () => [], ended: () => [] } }))
    const root = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: `Old ${code}`, purpose: 'chat' }, echoResolver)
    if (!root.ok) throw new Error(root.error)
    await pollUntilDone(app, root.job.id)
    const agent = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'go', label: `Agent ${code}`, chatId: root.job.id }, echoResolver)
    if (!agent.ok) throw new Error(agent.error)
    await createClaudeAccounts(configDir).add('palm', code)
    const history = await (await app.handle(new Request('http://localhost/api/history'))).json() as { items: Array<{ id: string; title?: string; agents?: Array<{ label: string }> }> }
    const item = history.items.find(entry => entry.id === root.job.id)!
    expect(item.title).toBe('Old [REDACTED]')
    expect(item.agents?.map(entry => entry.label)).toEqual(['Agent [REDACTED]'])
    expect(JSON.stringify(history)).not.toContain('TESToldlabel')
  })
})

describe('switching AI in a one-bot chat', () => {
  const REPO = 'switch-repo'
  const CODE = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123456789'
  const REFUSED = { error: 'That AI isn’t on this bot’s list.' }
  beforeEach(() => seedProject(configDir, { id: REPO, name: 'repo', repos: [repo] }))
  afterEach(() => closeTeamApps())
  const switcher = (overrides: Partial<Bot> = {}): Bot => ({
    id: 'switcher', name: 'Mochi', description: '', kind: 'general', ownerId: 'o', presetId: null,
    look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', engines: ['claude', 'claude:palm', 'glm'], model: 'sonnet', allowedModels: [], instructions: '',
    starters: [], tools: { read: true, edit: false, web: false }, apps: [], projects: [REPO], roles: ['admin'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
  })
  const answering = (calls: EngineResolverParams[]): EngineResolver => (params) => {
    calls.push(params)
    const session = params.resumeSessionId ?? `sess-${calls.length}`
    const lines = [
      { type: 'system', subtype: 'init', session_id: session },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `answer ${calls.length}` }] } },
      { type: 'result', subtype: 'success', is_error: false, result: `answer ${calls.length}` },
    ].map(event => JSON.stringify(event))
    return { cmd: '/bin/sh', args: ['-c', 'printf "%s\\n" "$@"', 'sh', ...lines], env: {} }
  }
  type Turn = { id: string; engine: string; ranOn?: string; prompt: string; versionOf?: string }
  async function chat(calls: EngineResolverParams[]) {
    await createBotStore().save(switcher())
    const app = buildApp(createJobManager(), answering(calls))
    const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', bot: 'switcher', cwd: repo, prompt: 'one' }))).json()) as Turn
    await pollUntilDone(app, root.id)
    const send = async (body: Record<string, unknown>): Promise<{ status: number; turn: Turn }> => {
      const response = await app.handle(post(`/api/jobs/${root.id}/reply`, body))
      const turn = (await response.json()) as Turn
      if (response.status === 200) await pollUntilDone(app, turn.id)
      return { status: response.status, turn }
    }
    return { root, send }
  }

  test('a reply with an engine on the list runs on it and records ranOn', async () => {
    const calls: EngineResolverParams[] = []
    const { root, send } = await chat(calls)
    expect(root.ranOn).toBe('claude')
    const { status, turn } = await send({ message: 'two', ai: 'glm' })
    expect(status).toBe(200)
    expect(turn).toMatchObject({ engine: 'glm', ranOn: 'glm' })
    expect(calls[1]).toMatchObject({ engine: 'glm' })
  })

  test('a reply with an engine off the list is refused with 409', async () => {
    const calls: EngineResolverParams[] = []
    const { send } = await chat(calls)
    const { status, turn } = await send({ message: 'two', ai: 'codex' })
    expect(status).toBe(409)
    expect(turn as unknown).toEqual(REFUSED)
    expect(calls).toHaveLength(1)
  })

  test('a reply with no engine continues on the parent turn’s AI, and a turn on an account records it in ranOn', async () => {
    const calls: EngineResolverParams[] = []
    const { send } = await chat(calls)
    expect((await send({ message: 'two', ai: 'claude:palm' })).turn).toMatchObject({ engine: 'claude', ranOn: 'claude:palm' })
    expect((await send({ message: 'three' })).turn).toMatchObject({ engine: 'claude', ranOn: 'claude:palm' })
    expect(calls.map(call => call.claudeAccount)).toEqual([undefined, 'palm', 'palm'])
  })

  test('a Claude account switch resumes the same session with the typed message alone', async () => {
    const calls: EngineResolverParams[] = []
    const { send } = await chat(calls)
    await send({ message: 'two', ai: 'claude:palm' })
    expect(calls[1]).toMatchObject({ engine: 'claude', claudeAccount: 'palm', resumeSessionId: 'sess-1', prompt: 'two' })
  })

  test('a chat that never switches gives the engine exactly what it gives today', async () => {
    const sent: EngineResolverParams[] = []
    const plain: EngineResolverParams[] = []
    const picked = await chat(sent)
    await picked.send({ message: 'two', ai: 'claude' })
    await picked.send({ message: 'three', ai: 'claude' })
    const unpicked = await chat(plain)
    await unpicked.send({ message: 'two' })
    await unpicked.send({ message: 'three' })
    const shape = (call: EngineResolverParams) => ({ engine: call.engine, prompt: call.prompt, resumeSessionId: call.resumeSessionId, forkSession: call.forkSession, claudeAccount: call.claudeAccount, model: call.model })
    expect(sent.map(shape)).toEqual(plain.map(shape))
    expect(plain.map(call => call.resumeSessionId)).toEqual([undefined, 'sess-1', 'sess-1'])
    expect(plain.map(call => call.prompt)).toEqual(['one', 'two', 'three'])
  })

  test('switching to another family starts fresh with the hand-over, and the chat still shows the typed message', async () => {
    const calls: EngineResolverParams[] = []
    const { send } = await chat(calls)
    const { turn } = await send({ message: 'two', ai: 'glm' })
    expect(turn.prompt).toBe('two')
    expect(calls[1]!.resumeSessionId ?? null).toBeNull()
    expect(calls[1]!.prompt).toBe('Earlier in this chat, on another AI:\n\n## Person\none\n\n## Mochi\nanswer 1\n\nContinue the conversation from here.\n\ntwo')
    await send({ message: 'three', ai: 'claude' })
    expect(calls[2]).toMatchObject({ resumeSessionId: 'sess-1', prompt: 'Earlier in this chat, on another AI:\n\n## Person\ntwo\n\n## Mochi\nanswer 2\n\nContinue the conversation from here.\n\nthree' })
    expect(calls[2]!.model).toBe('sonnet')
    expect(calls[1]!.model).toBeUndefined()
  })

  test('a switch away from a chat whose only turn failed before any output starts fresh with the hand-over', async () => {
    const calls: EngineResolverParams[] = []
    await createBotStore().save(switcher())
    const failingFirst: EngineResolver = params => calls.length > 0 ? answering(calls)(params) : (calls.push(params), { cmd: '/bin/sh', args: ['-c', 'exit 1'], env: {} })
    const app = buildApp(createJobManager(), failingFirst)
    const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', bot: 'switcher', cwd: repo, prompt: 'one' }))).json()) as Turn
    expect((await pollUntilDone(app, root.id)).status).toBe('failed')
    const stay = await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'two', ai: 'claude' }))
    expect(stay.status).toBe(400)
    const moved = await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'two', ai: 'glm' }))
    expect(moved.status).toBe(200)
    await pollUntilDone(app, ((await moved.json()) as Turn).id)
    expect(calls[1]!.resumeSessionId ?? null).toBeNull()
    expect(calls[1]!.prompt).toBe('Earlier in this chat, on another AI:\n\n## Person\none\n\nContinue the conversation from here.\n\ntwo')
  })

  test('Shiki for an admin starts on the engine sent, drops the model when the family changes, and stays on a picked account', async () => {
    const calls: EngineResolverParams[] = []
    await createClaudeAccounts().add('personal', CODE)
    const fake = process.env.SKD_FAKE_ENGINES
    process.env.SKD_FAKE_ENGINES = '1'
    try {
      const app = buildApp(createJobManager(), answering(calls))
      const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', engine: 'claude', model: 'opus', cwd: repo, prompt: 'one' }))).json()) as Turn
      await pollUntilDone(app, root.id)
      const send = async (body: Record<string, unknown>): Promise<Turn> => {
        const turn = (await (await app.handle(post(`/api/jobs/${root.id}/reply`, body))).json()) as Turn
        await pollUntilDone(app, turn.id)
        return turn
      }
      expect(root.ranOn).toBe('claude')
      expect(calls[0]).toMatchObject({ engine: 'claude', model: 'opus' })
      expect(await send({ message: 'two', ai: 'glm' })).toMatchObject({ engine: 'glm', ranOn: 'glm' })
      expect(calls[1]!.model).toBeUndefined()
      await send({ message: 'three', ai: 'claude:personal' })
      expect(await send({ message: 'four' })).toMatchObject({ engine: 'claude', ranOn: 'claude:personal' })
      expect(calls.slice(2).map(call => [call.engine, call.claudeAccount, call.resumeSessionId])).toEqual([['claude', 'personal', 'sess-1'], ['claude', 'personal', 'sess-1']])
    } finally {
      if (fake === undefined) delete process.env.SKD_FAKE_ENGINES
      else process.env.SKD_FAKE_ENGINES = fake
    }
  })

  test('a model sent with a pick of another family is dropped', async () => {
    const calls: EngineResolverParams[] = []
    const fake = process.env.SKD_FAKE_ENGINES
    process.env.SKD_FAKE_ENGINES = '1'
    try {
      const app = buildApp(createJobManager(), answering(calls))
      const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', engine: 'claude', model: 'opus', cwd: repo, prompt: 'one' }))).json()) as Turn
      await pollUntilDone(app, root.id)
      const turn = (await (await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'two', ai: 'glm', model: 'opus' }))).json()) as Turn
      await pollUntilDone(app, turn.id)
      expect(calls[1]).toMatchObject({ engine: 'glm' })
      expect(calls[1]!.model).toBeUndefined()
    } finally {
      if (fake === undefined) delete process.env.SKD_FAKE_ENGINES
      else process.env.SKD_FAKE_ENGINES = fake
    }
  })

  test('a plain reply in an admin’s Shiki chat stays on the chat’s AI even when that AI isn’t signed in here', async () => {
    const calls: EngineResolverParams[] = []
    const app = buildApp(createJobManager(), answering(calls))
    const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', engine: 'glm', cwd: repo, prompt: 'one' }))).json()) as Turn
    await pollUntilDone(app, root.id)
    const reply = await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'two' }))
    expect(reply.status).toBe(200)
    expect(await reply.json()).toMatchObject({ engine: 'glm', ranOn: 'glm' })
    expect(calls.map(call => call.engine)).toEqual(['glm', 'glm'])
  })

  test('a plain reply in an admin’s Shiki chat whose Claude account was removed runs on the active account', async () => {
    const calls: EngineResolverParams[] = []
    await createClaudeAccounts().add('personal', CODE)
    const fake = process.env.SKD_FAKE_ENGINES
    process.env.SKD_FAKE_ENGINES = '1'
    try {
      const app = buildApp(createJobManager(), answering(calls))
      const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', engine: 'claude', cwd: repo, prompt: 'one' }))).json()) as Turn
      await pollUntilDone(app, root.id)
      const send = async (body: Record<string, unknown>): Promise<Turn> => {
        const turn = (await (await app.handle(post(`/api/jobs/${root.id}/reply`, body))).json()) as Turn
        await pollUntilDone(app, turn.id)
        return turn
      }
      await send({ message: 'two', ai: 'claude:personal' })
      await createClaudeAccounts().remove('personal')
      expect(await send({ message: 'three' })).toMatchObject({ engine: 'claude', ranOn: 'claude' })
      expect(calls[2]!.claudeAccount).toBeUndefined()
    } finally {
      if (fake === undefined) delete process.env.SKD_FAKE_ENGINES
      else process.env.SKD_FAKE_ENGINES = fake
    }
  })

  test('a pick of an AI that can’t hold the bot’s tools runs with that AI’s tools', async () => {
    const calls: EngineResolverParams[] = []
    await createBotStore().save(switcher({ engines: ['claude', 'codex'] }))
    const app = buildApp(createJobManager(), answering(calls))
    const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', bot: 'switcher', cwd: repo, prompt: 'one' }))).json()) as Turn
    await pollUntilDone(app, root.id)
    const reply = await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'two', ai: 'codex' }))
    expect(reply.status).toBe(200)
    expect(calls.map(call => [call.engine, call.edit])).toEqual([['claude', false], ['codex', true]])
  })

  test('an edit runs on the engine sent and is never refused for a switch', async () => {
    const calls: EngineResolverParams[] = []
    const { root, send } = await chat(calls)
    const second = (await send({ message: 'two' })).turn
    expect((await send({ message: 'two again', from: { turnId: second.id, mode: 'replace' } })).status).toBe(409)
    const { status, turn } = await send({ message: 'two again', ai: 'glm', from: { turnId: second.id, mode: 'replace' } })
    expect(status).toBe(200)
    expect(turn).toMatchObject({ ranOn: 'glm', versionOf: second.id, prompt: 'two again' })
    expect(calls.at(-1)!.resumeSessionId ?? null).toBeNull()
    expect(calls.at(-1)!.forkSession).toBeUndefined()
    expect(calls.at(-1)!.prompt).toBe('Earlier in this chat, on another AI:\n\n## Person\none\n\n## Mochi\nanswer 1\n\nContinue the conversation from here.\n\ntwo again')
    expect(root.id).not.toBe(turn.id)
  })

  test('when the chat’s AI leaves the bot’s list the next plain message runs on the default, without a refusal', async () => {
    const calls: EngineResolverParams[] = []
    const { send } = await chat(calls)
    await send({ message: 'two', ai: 'glm' })
    await createBotStore().save(switcher({ engines: ['claude', 'claude:palm'] }))
    const { status, turn } = await send({ message: 'three' })
    expect(status).toBe(200)
    expect(turn).toMatchObject({ engine: 'claude', ranOn: 'claude' })
    expect(calls[2]).toMatchObject({ resumeSessionId: 'sess-1' })
  })

  test('a group turn ignores ai and keeps the speaker’s own AI', async () => {
    await createBotStore().save(switcher())
    await createBotStore().save(switcher({ id: 'other', name: 'Other' }))
    const groups = createGroupStore(configDir)
    const group = await groups.create({ bots: ['switcher', 'other'] }, { userId: 'u-1', role: 'admin' }, ['Mochi', 'Other'])
    const calls: EngineResolverParams[] = []
    const created = await createJobManager({ groups }).createJob({
      purpose: 'chat', group: group.id, bot: 'switcher', speaker: 'switcher', said: { by: null, text: 'hi' }, groupAsk: { by: null, text: 'hi', at: 1 }, queueBots: [],
      prompt: 'packet', engine: 'claude', ai: 'glm', cwd: repo, label: 'hi',
    }, answering(calls))
    if (!created.ok) throw new Error(created.error)
    expect(calls[0]).toMatchObject({ engine: 'claude', prompt: 'packet' })
    expect(created.job.ranOn).toBeUndefined()
  })

  test('a member’s pick of a named account a shared preset lists is honoured', async () => {
    const team = await teamApp()
    await createClaudeAccounts().add('personal', CODE)
    await createBotStore().save(switcher({ id: 'shared', kind: 'preset', projects: [], tools: { read: false, edit: false, web: false }, roles: ['admin', 'biz'], engine: 'claude', engines: ['claude', 'claude:personal'] }))
    const cookie = await team.signIn('mai@kumo.co', 'long-password-2')
    const response = await team.call('POST', '/api/jobs', { cookie, body: { purpose: 'chat', bot: 'shared', prompt: 'hi', ai: 'claude:personal' } })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ engine: 'claude', ranOn: 'claude:personal' })
    expect(team.resolved.at(-1)!.params).toMatchObject({ engine: 'claude', claudeAccount: 'personal' })
  })

  test('GET /api/bots/:id/ais lists the AIs the caller may pick, with names and the default', async () => {
    const team = await teamApp()
    await createClaudeAccounts().add('personal', CODE)
    const store = createBotStore()
    await store.save(switcher({ id: 'shared', kind: 'preset', projects: [], tools: { read: false, edit: false, web: false }, roles: ['admin', 'biz'], engine: 'claude', engines: ['claude', 'claude:personal'] }))
    await store.save(switcher({ id: 'admins', projects: [], tools: { read: false, edit: false, web: false } }))
    const admin = await team.signIn('aiko@kumo.co', 'long-password-1')
    const member = await team.signIn('mai@kumo.co', 'long-password-2')
    const ais = async (cookie: string, id: string) => {
      const response = await team.call('GET', `/api/bots/${id}/ais`, { cookie })
      return { status: response.status, body: await response.json() }
    }
    const listed = { status: 200, body: { ais: [{ engine: 'claude', name: 'Claude', isDefault: true }, { engine: 'claude:personal', name: 'Claude · personal', isDefault: false }] } }
    expect(await ais(admin, 'shared')).toEqual(listed)
    expect(await ais(member, 'shared')).toEqual(listed)
    expect((await ais(member, 'admins')).status).toBe(404)
    expect((await ais(member, 'shikidan')).body).toEqual({ ais: [{ engine: 'claude', name: 'Claude', isDefault: true }, { engine: 'glm', name: 'GLM', isDefault: false }] })
    expect((await ais(admin, 'shikidan')).body.ais.map((ai: { engine: string }) => ai.engine)).toEqual(['claude', 'claude:personal', 'glm', 'codex'])
  })

  const CUT_OFF_NOTE = 'Your last reply was cut off by a usage limit. Check the files’ current state before redoing an edit.'
  const limitLines = (session: string | null) => [
    ...(session === null ? [] : [{ type: 'system', subtype: 'init', session_id: session }, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Halfway through the edit' }] } }]),
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1796893200, rateLimitType: 'seven_day', overageStatus: 'rejected' } },
    { type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'You’ve hit your weekly limit · resets 4pm' }] }, error: 'rate_limit' },
    { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Claude Code returned an error result: You’ve hit your weekly limit · resets 4pm' },
  ].map(event => JSON.stringify(event))
  const limitedOn = (failing: number[], calls: EngineResolverParams[], withSession = true): EngineResolver => (params) => {
    if (!failing.includes(calls.length)) return answering(calls)(params)
    calls.push(params)
    return { cmd: '/bin/sh', args: ['-c', 'printf "%s\\n" "$@"; exit 1', 'sh', ...limitLines(withSession ? params.resumeSessionId ?? `sess-${calls.length}` : null)], env: {} }
  }
  type Settled = Turn & { status: string; limit?: { resetsAt?: number }; prevTurnId?: string }
  async function limitedChat(calls: EngineResolverParams[], failing = [1], withSession = true) {
    await createBotStore().save(switcher())
    const app = buildApp(createJobManager(), limitedOn(failing, calls, withSession))
    const settle = async (response: Response) => (await pollUntilDone(app, ((await response.json()) as Turn).id)) as unknown as Settled
    const root = await settle(await app.handle(post('/api/jobs', { purpose: 'chat', bot: 'switcher', cwd: repo, prompt: 'one' })))
    const failed = failing[0] === 0 ? root : await settle(await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'two' })))
    expect(failed).toMatchObject({ status: 'failed', limit: { resetsAt: 1796893200000 } })
    const continueOn = async (body: Record<string, unknown>) => {
      const response = await app.handle(post(`/api/jobs/${root.id}/reply`, body))
      const turn = (await response.json()) as Settled
      return { status: response.status, turn: response.status === 200 ? (await pollUntilDone(app, turn.id)) as unknown as Settled : turn }
    }
    return { app, root, failed, continueOn }
  }

  test('continue re-sends the failed message on the chosen AI with the cut-off reply in the hand-over', async () => {
    const calls: EngineResolverParams[] = []
    const { failed, continueOn } = await limitedChat(calls)
    const { status, turn } = await continueOn({ continueFrom: failed.id, ai: 'glm', message: 'not this' })
    expect(status).toBe(200)
    expect(turn).toMatchObject({ engine: 'glm', ranOn: 'glm', prompt: 'two', prevTurnId: failed.id, status: 'done' })
    expect(calls[2]!.engine).toBe('glm')
    expect(calls[2]!.resumeSessionId ?? null).toBeNull()
    expect(calls[2]!.prompt).toStartWith('Earlier in this chat, on another AI:\n\n## Person\none\n\n## Mochi\nanswer 1\n\n## Mochi (cut off by a usage limit)\nHalfway through the edit')
    expect(calls[2]!.prompt).toEndWith('Check the files’ current state before redoing an edit.\n\nContinue the conversation from here.\n\ntwo')
    expect(calls[2]!.prompt.match(/## Person\ntwo/g)).toBeNull()
  })

  test('continue on another Claude account resumes the session with the one-line note', async () => {
    const calls: EngineResolverParams[] = []
    const { failed, continueOn } = await limitedChat(calls)
    const { status, turn } = await continueOn({ continueFrom: failed.id, ai: 'claude:palm' })
    expect(status).toBe(200)
    expect(turn).toMatchObject({ engine: 'claude', ranOn: 'claude:palm', prompt: 'two', prevTurnId: failed.id })
    expect(calls[2]).toMatchObject({ engine: 'claude', claudeAccount: 'palm', resumeSessionId: 'sess-1', prompt: `${CUT_OFF_NOTE}\n\ntwo` })
  })

  test('continue re-sends the failed message’s images', async () => {
    const drops = join(configDir, 'drops')
    await mkdir(drops, { recursive: true })
    const shot = join(drops, 'shot.png')
    await writeFile(shot, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
    const calls: EngineResolverParams[] = []
    await createBotStore().save(switcher())
    const app = buildApp(createJobManager(), limitedOn([1], calls))
    const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', bot: 'switcher', cwd: repo, prompt: 'one' }))).json()) as Turn
    await pollUntilDone(app, root.id)
    const failed = (await (await app.handle(post(`/api/jobs/${root.id}/reply`, { message: 'look at this', images: [{ path: shot }] }))).json()) as Turn
    expect((await pollUntilDone(app, failed.id)).status).toBe('failed')
    const response = await app.handle(post(`/api/jobs/${root.id}/reply`, { continueFrom: failed.id, ai: 'glm' }))
    expect(response.status).toBe(200)
    const image = { path: await realpath(shot), mediaType: 'image/png' }
    expect(await response.json()).toMatchObject({ prompt: 'look at this', images: [image] })
    expect(calls[2]!.images).toEqual([image])
  })

  test('continue on another Claude account after an earlier switch resumes the cut-off session with the note', async () => {
    const calls: EngineResolverParams[] = []
    await createBotStore().save(switcher())
    const app = buildApp(createJobManager(), limitedOn([2], calls))
    const root = (await (await app.handle(post('/api/jobs', { purpose: 'chat', bot: 'switcher', cwd: repo, prompt: 'one' }))).json()) as Turn
    await pollUntilDone(app, root.id)
    const reply = async (body: Record<string, unknown>) => {
      const turn = (await (await app.handle(post(`/api/jobs/${root.id}/reply`, body))).json()) as Turn
      return (await pollUntilDone(app, turn.id)) as unknown as Settled
    }
    await reply({ message: 'two', ai: 'glm' })
    const failed = await reply({ message: 'three', ai: 'claude' })
    expect(failed).toMatchObject({ status: 'failed', limit: { resetsAt: 1796893200000 } })
    expect(await reply({ continueFrom: failed.id, ai: 'claude:palm' })).toMatchObject({ ranOn: 'claude:palm', prompt: 'three', prevTurnId: failed.id })
    expect(calls[3]).toMatchObject({ claudeAccount: 'palm', resumeSessionId: 'sess-1', prompt: `${CUT_OFF_NOTE}\n\nthree` })
  })

  test('continue is never refused because the failed turn has no session', async () => {
    const calls: EngineResolverParams[] = []
    const { root, continueOn } = await limitedChat(calls, [0], false)
    const { status, turn } = await continueOn({ continueFrom: root.id, ai: 'claude:palm' })
    expect(status).toBe(200)
    expect(turn).toMatchObject({ ranOn: 'claude:palm', prompt: 'one', prevTurnId: root.id })
    expect(calls[1]!.resumeSessionId ?? null).toBeNull()
    expect(calls[1]!.prompt).toBe(`${CUT_OFF_NOTE}\n\none`)
  })

  test('continue of a turn that did not fail is refused with 409', async () => {
    const calls: EngineResolverParams[] = []
    const { app, root, continueOn } = await limitedChat(calls, [1, 3])
    const refused = { status: 409, turn: { error: 'Only a failed reply can be continued.' } }
    expect(await continueOn({ continueFrom: root.id, ai: 'glm' })).toEqual(refused)
    const other = (await (await app.handle(post('/api/jobs', { purpose: 'chat', bot: 'switcher', cwd: repo, prompt: 'elsewhere' }))).json()) as Turn
    await pollUntilDone(app, other.id)
    const fresh = await app.handle(post(`/api/jobs/${other.id}/reply`, { message: 'fails' }))
    const otherFailed = (await fresh.json()) as Turn
    expect((await pollUntilDone(app, otherFailed.id)).status).toBe('failed')
    expect(await continueOn({ continueFrom: otherFailed.id, ai: 'glm' })).toEqual(refused)
    expect(await continueOn({ continueFrom: 'no-such-turn', ai: 'glm' })).toEqual(refused)
    expect(calls).toHaveLength(4)
  })

  test('continue without ai is refused with 400', async () => {
    const calls: EngineResolverParams[] = []
    const { failed, continueOn } = await limitedChat(calls)
    expect(await continueOn({ continueFrom: failed.id })).toEqual({ status: 400, turn: { error: 'Pick the AI to continue on.' } as unknown as Settled })
    expect(await continueOn({ continueFrom: failed.id, ai: 'codex' })).toEqual({ status: 409, turn: { error: 'That AI isn’t on this bot’s list.' } as unknown as Settled })
    expect(calls).toHaveLength(2)
  })
})
