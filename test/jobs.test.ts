import { createClaudeAccounts } from '../server/claude-accounts'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { appendFile, chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  JOBS_FILE,
  LOGS_DIR,
  createJobManager,
  createLogRedactor,
  normalizeJobRecord,
  readLogSince,
  readLogTail,
  redactSecrets,
  validateJobCwd,
} from '../server/jobs'
import { createLatestReplies, replyPreviewFrom } from '../server/reply-preview'
import { buildHistory } from '../server/history'
import type { JobManager, JobRecord } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { configPath, writeSecrets } from '../server/secrets'
import { isOwnClaudeChild, parseUtcPsLine, readProcessInfo } from '../server/process-info'
import { initScratchGitRepo } from './support/scratch-git-repo'

let configDir: string
let testRoot: string
let home: string
let outside: string

const echoResolver: EngineResolver = ({ prompt }) => ({ cmd: 'echo', args: [prompt], env: {} })
const failResolver: EngineResolver = () => ({
  cmd: 'ls',
  args: ['/definitely-does-not-exist-shikidan-jobs-test'],
  env: {},
})
const sleepResolver: EngineResolver = () => ({ cmd: 'sleep', args: ['30'], env: {} })
const initGitRepo = initScratchGitRepo

async function waitForStatus(
  manager: JobManager,
  id: string,
  timeoutMs = 3000,
): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const job = manager.getJob(id)
    if (job !== undefined && job.status !== 'running') return job
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle within ${timeoutMs}ms`)
    await new Promise((resolveWait) => setTimeout(resolveWait, 20))
  }
}

const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'
const hasProc = existsSync(BOOT_ID_PATH)

function realIdentity(pid: number): { bootId: string; procStart: number } {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  return { bootId: readFileSync(BOOT_ID_PATH, 'utf8').trim(), procStart: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]) }
}

const procError = (code: string): Error => Object.assign(new Error(code), { code })

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-jobs-config-'))
  process.env.SKD_CONFIG_DIR = configDir

  testRoot = await mkdtemp(join(tmpdir(), 'mc-jobs-root-'))
  home = join(testRoot, 'home')
  outside = join(testRoot, 'outside')
  await mkdir(home, { recursive: true })
  await mkdir(outside, { recursive: true })
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(testRoot, { recursive: true, force: true })
})

describe('validateJobCwd', () => {
  test('rejects a directory that does not exist', async () => {
    const result = await validateJobCwd(join(home, 'nope'), home)
    expect(result.ok).toBe(false)
  })

  test('rejects an existing directory that is not a git repo', async () => {
    const plain = join(home, 'plain')
    await mkdir(plain, { recursive: true })
    const result = await validateJobCwd(plain, home)
    expect(result.ok).toBe(false)
  })

  test('rejects a git repo outside HOME', async () => {
    await initGitRepo(outside)
    const result = await validateJobCwd(outside, home)
    expect(result.ok).toBe(false)
  })

  test('rejects `..` traversal that escapes HOME', async () => {
    await initGitRepo(outside)
    const nested = join(home, 'nested')
    await mkdir(nested, { recursive: true })
    const traversal = join(nested, '..', '..', 'outside')
    const result = await validateJobCwd(traversal, home)
    expect(result.ok).toBe(false)
  })

  test('rejects a symlink under HOME that escapes to outside HOME', async () => {
    await initGitRepo(outside)
    const escapeLink = join(home, 'escape')
    await symlink(outside, escapeLink)
    const result = await validateJobCwd(escapeLink, home)
    expect(result.ok).toBe(false)
  })

  test('accepts a git repo under HOME', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const result = await validateJobCwd(repo, home)
    expect(result.ok).toBe(true)
  })
})

describe('job lifecycle', () => {
  test('only workflow step jobs are resolved as headless steps', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const seen: Array<boolean | undefined> = []
    const recording: EngineResolver = ({ step, prompt }) => { seen.push(step); return { cmd: 'echo', args: [prompt], env: {} } }

    const plain = await manager.createJob({ engine: 'glm', cwd: repo, prompt: 'plain', label: 'plain' }, recording)
    if (plain.ok) await waitForStatus(manager, plain.job.id)
    const step = await manager.createJob({ engine: 'glm', cwd: repo, prompt: 'step', label: 'step', workflowRunId: 'run-1', workflowNodeId: 'execute', workflowAttempt: 0 }, recording)
    if (step.ok) await waitForStatus(manager, step.job.id)

    expect(seen).toEqual([undefined, true])
  })

  test('a resolver that throws keeps its real error after the engine resolver failed prefix', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const throwing: EngineResolver = () => { throw new Error('glm engine requested but zaiAuthToken is not configured') }
    const result = await manager.createJob({ engine: 'glm', cwd: repo, prompt: 'hi', label: 'glm' }, throwing)
    expect(result).toEqual({ ok: false, status: 400, error: 'engine resolver failed: glm engine requested but zaiAuthToken is not configured' })
  })

  test('a gone folder reads in plain words for a chat and keeps the raw text for other jobs', async () => {
    const manager = createJobManager({ home })
    const gone = join(home, 'gone')
    const job = await manager.createJob({ engine: 'glm', cwd: gone, prompt: 'hi', label: 'job' }, () => { throw new Error('not reached') })
    const chat = await manager.createJob({ engine: 'claude', cwd: gone, prompt: 'hi', label: 'chat', purpose: 'chat' }, () => { throw new Error('not reached') })
    expect(job).toEqual({ ok: false, status: 400, error: 'cwd does not exist' })
    expect(chat).toEqual({ ok: false, status: 400, error: 'That folder no longer exists.' })
  })

  test('a job runs to completion and is recorded as done', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })

    const result = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'hello-world', label: 'smoke' },
      echoResolver,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.job.status).toBe('running')

    const finished = await waitForStatus(manager, result.job.id)
    expect(finished?.status).toBe('done')
    expect(finished?.exitCode).toBe(0)
    expect(finished?.endedAt).not.toBeNull()

    const log = await readFile(manager.logPath(result.job.id), 'utf8')
    expect(log).toContain('hello-world')

    const jsonl = await readFile(configPath(JOBS_FILE), 'utf8')
    const lines = jsonl.trim().split('\n').map((line) => JSON.parse(line))
    const lastRecordForJob = [...lines].reverse().find((record) => record.id === result.job.id)
    expect(lastRecordForJob.status).toBe('done')
  })

  test('a job that exits non-zero is recorded as failed with a null diffStat', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })

    const result = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'fail' },
      failResolver,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const finished = await waitForStatus(manager, result.job.id)
    expect(finished?.status).toBe('failed')
    expect(finished?.exitCode).not.toBe(0)
    expect(finished?.diffStat).toBeNull()
  })

  test('killJob sends SIGTERM and the job settles as failed', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })

    const result = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'kill-me' },
      sleepResolver,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const killResult = await manager.killJob(result.job.id)
    expect(killResult.ok).toBe(true)

    const finished = await waitForStatus(manager, result.job.id)
    expect(finished?.status).toBe('failed')
  })

  test('killJob marks the job stopped and tells onJobStopping before the process is signalled', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const seen: Array<{ id: string; stoppedAt: number | undefined; status: string | undefined }> = []
    const manager: JobManager = createJobManager({ home, onJobStopping: record => seen.push({ id: record.id, stoppedAt: manager.getJob(record.id)?.stoppedAt, status: manager.getJob(record.id)?.status }) })
    const result = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'kill-me' }, sleepResolver)
    if (!result.ok) throw new Error(result.error)
    const killing = manager.killJob(result.job.id)
    expect(seen).toEqual([{ id: result.job.id, stoppedAt: expect.any(Number), status: 'running' }])
    expect((await killing).ok).toBe(true)
    await waitForStatus(manager, result.job.id)
    expect(seen).toHaveLength(1)
  })

  test('a job whose finalize fails still settles through onJobSettled', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const settled: Array<Pick<JobRecord, 'id' | 'status'>> = []
    const manager = createJobManager({ home, onJobSettled: record => settled.push({ id: record.id, status: record.status }) })
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'broken-log' }, sleepResolver)
    if (!created.ok) throw new Error(created.error)
    await rm(manager.logPath(created.job.id), { force: true })
    await mkdir(join(manager.logPath(created.job.id), 'not-a-log'), { recursive: true })
    process.kill(created.job.pid, 'SIGTERM')
    expect(await waitForStatus(manager, created.job.id)).toMatchObject({ status: 'failed', exitCode: null })
    expect(settled).toEqual([{ id: created.job.id, status: 'failed' }])
  })

  test('a job whose save fails as it settles still settles through onJobSettled, once', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const settled: string[] = []
    const manager = createJobManager({ home, onJobSettled: record => settled.push(record.id) })
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'full-disk' }, sleepResolver)
    if (!created.ok) throw new Error(created.error)
    const jobsFile = join(configDir, 'jobs.jsonl')
    await rm(jobsFile, { force: true })
    await mkdir(jobsFile)
    process.kill(created.job.pid, 'SIGTERM')
    expect((await waitForStatus(manager, created.job.id)).status).toBe('failed')
    await Bun.sleep(100)
    expect(settled).toEqual([created.job.id])
  })

  test('killJob reports an error for an id that is not running', async () => {
    const manager = createJobManager({ home })
    const result = await manager.killJob('does-not-exist')
    expect(result.ok).toBe(false)
  })

  test('diffStat captures an uncommitted change in the job cwd once the job is done', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    await writeFile(join(repo, 'README.md'), 'initial\nchanged\n')
    const manager = createJobManager({ home })

    const result = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'diff' },
      echoResolver,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const finished = await waitForStatus(manager, result.job.id)
    expect(finished?.status).toBe('done')
    expect(finished?.diffStat).not.toBeNull()
    expect(finished?.diffStat).toContain('README.md')
  })

  // The child writes its log raw (direct fd, so it survives a server restart); the guarantee
  // moved to serving time — redactSecrets is what every log-serving route applies.
  test('a token echoed into the raw log is stripped by the serving-time redaction', async () => {
    const TOKEN = 'super-secret-zai-token-abcdef123456'
    await writeSecrets({ zaiAuthToken: TOKEN })

    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const echoTokenResolver: EngineResolver = () => ({
      cmd: 'echo',
      args: [`leaking ${TOKEN} in verbose output`],
      env: {},
    })

    const result = await manager.createJob(
      { engine: 'glm', cwd: repo, prompt: 'irrelevant', label: 'redact' },
      echoTokenResolver,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const finished = await waitForStatus(manager, result.job.id)
    expect(finished?.status).toBe('done')

    const raw = await readFile(manager.logPath(result.job.id), 'utf8')
    expect(raw).toContain(TOKEN)
    const served = redactSecrets(raw, TOKEN)
    expect(served).toContain('[REDACTED]')
    expect(served).not.toContain(TOKEN)
  })

  test('jobs created in the same millisecond get rising start times, listed newest first', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const sameMillisecond = () => 1_700_000_000_000
    const manager = createJobManager({ home, now: sameMillisecond })

    const first = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'one', label: 'first' },
      echoResolver,
    )
    const second = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'two', label: 'second' },
      echoResolver,
    )
    if (!first.ok || !second.ok) throw new Error('expected both jobs to be created')

    await waitForStatus(manager, first.job.id)
    await waitForStatus(manager, second.job.id)

    const order = (jobs: JobRecord[]) => jobs.map((job) => job.id).filter((id) => id === first.job.id || id === second.job.id)
    expect(manager.getJob(second.job.id)!.startedAt).toBe(manager.getJob(first.job.id)!.startedAt + 1)
    expect(order(manager.listJobs())).toEqual([second.job.id, first.job.id])
    expect(order(createJobManager({ home, now: sameMillisecond }).listJobs())).toEqual([second.job.id, first.job.id])
  })

  test('the job list follows each saved change, and editing a returned list changes nothing', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const result = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'one', label: 'first' }, echoResolver)
    if (!result.ok) throw new Error('expected the job to be created')
    manager.listJobs().length = 0

    await waitForStatus(manager, result.job.id)

    expect(manager.listJobs().find((job) => job.id === result.job.id)).toBe(manager.getJob(result.job.id))
  })
})

describe('createLogRedactor', () => {
  const TOKEN = 'zai-token-1234567890'

  test('redacts a token fully contained within one chunk', () => {
    const redactor = createLogRedactor(TOKEN)
    const out = redactor.redact(`before ${TOKEN} after`) + redactor.flush()
    expect(out).toBe('before [REDACTED] after')
    expect(out).not.toContain(TOKEN)
  })

  test('redacts a token split across two chunk writes', () => {
    const redactor = createLogRedactor(TOKEN)
    const splitAt = Math.floor(TOKEN.length / 2)
    const first = redactor.redact(`before ${TOKEN.slice(0, splitAt)}`)
    const second = redactor.redact(`${TOKEN.slice(splitAt)} after`)
    const out = first + second + redactor.flush()
    expect(out).toBe('before [REDACTED] after')
    expect(out).not.toContain(TOKEN)
  })

  test('leaves a chunk with no token untouched', () => {
    const redactor = createLogRedactor(TOKEN)
    const text = 'nothing sensitive in this line\n'
    const out = redactor.redact(text) + redactor.flush()
    expect(out).toBe(text)
  })

  test('disables redaction when the secret is shorter than the minimum length', () => {
    const redactor = createLogRedactor('short1')
    const text = 'contains short1 verbatim'
    const out = redactor.redact(text) + redactor.flush()
    expect(out).toBe(text)
  })

  test('passes chunks through unchanged when no secret is configured', () => {
    const redactor = createLogRedactor(null)
    const text = 'anything goes here'
    const out = redactor.redact(text) + redactor.flush()
    expect(out).toBe(text)
  })
})

describe('log stream failures', () => {
  test('an unopenable log path refuses the job upfront instead of crashing the process', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })

    const fixedId = 'fixed-log-stream-error-id'
    const originalRandomUUID = crypto.randomUUID
    crypto.randomUUID = (() => fixedId) as typeof crypto.randomUUID
    try {
      await mkdir(join(configDir, LOGS_DIR, `${fixedId}.log`), { recursive: true })

      const result = await manager.createJob(
        { engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'log-error' },
        echoResolver,
      )
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.status).toBe(500)
    } finally {
      crypto.randomUUID = originalRandomUUID
    }
  })
})

describe('jsonl reload', () => {
  test('compacts ten lines to the latest three jobs in first-seen order on startup', async () => {
    const ids = ['b', 'a', 'c', 'a', 'b', 'c', 'b', 'a', 'c', 'a']
    const records = ids.map((id, turns) => ({ id, status: 'done', turns, label: `turn ${turns}` }))
    const path = join(configDir, JOBS_FILE)
    await writeFile(path, records.map((record) => JSON.stringify(record) + '\n').join(''))
    await writeFile(`${path}.tmp`, 'stale temporary file', { mode: 0o644 })
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      const manager = createJobManager({ home })
      const saved = (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
      expect(saved.map((record) => record.id)).toEqual(['b', 'a', 'c'])
      expect(saved.map((record) => record.turns)).toEqual([6, 9, 8])
      expect(saved).toEqual(['b', 'a', 'c'].map((id) => manager.getJob(id)))
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      expect(await Bun.file(`${path}.tmp`).exists()).toBe(false)
      expect(log).toHaveBeenCalledWith('jobs: compacted 10 lines → 3')
      expect(log).toHaveBeenCalledTimes(1)
    } finally {
      log.mockRestore()
    }
  })

  test('compacts queued runtime appends only after passing 5000 lines', async () => {
    const records = Array.from({ length: 4999 }, (_, index) => ({ id: `job-${index}`, status: 'done' }))
    const path = join(configDir, JOBS_FILE)
    await writeFile(path, records.map((record) => JSON.stringify(record) + '\n').join(''))
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      const manager = createJobManager({ home })
      await manager.markReviewed('job-0', 10)
      expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(5000)
      expect(log).not.toHaveBeenCalled()
      await Promise.all([manager.markReviewed('job-1', 11), manager.markReviewed('job-2', 12)])
      const saved = (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
      expect(saved).toHaveLength(5000)
      expect(saved.slice(0, 4999).map((record) => record.id)).toEqual(records.map((record) => record.id))
      expect(saved[0].reviewedAt).toBe(10)
      expect(saved[1].reviewedAt).toBe(11)
      expect(saved.at(-1).id).toBe('job-2')
      expect(saved.at(-1).reviewedAt).toBe(12)
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      expect(log).toHaveBeenCalledWith('jobs: compacted 5001 lines → 4999')
      expect(log).toHaveBeenCalledTimes(1)
      await manager.markReviewed('job-3', 13)
      expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(4999)
      expect(log).toHaveBeenCalledTimes(2)
    } finally {
      log.mockRestore()
    }
  })

  test('a fresh manager instance loads jobs persisted by an earlier instance', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const first = createJobManager({ home })

    const result = await first.createJob(
      { engine: 'claude', cwd: repo, prompt: 'hello-again', label: 'reload' },
      echoResolver,
    )
    if (!result.ok) throw new Error('expected job to be created')
    await waitForStatus(first, result.job.id)

    const second = createJobManager({ home })
    const reloaded = second.getJob(result.job.id)
    expect(reloaded).toBeDefined()
    expect(reloaded?.status).toBe('done')
    expect(reloaded?.reviewedAt).toBeNull()
    expect(second.listJobs().some((job) => job.id === result.job.id)).toBe(true)
  })

  test('a running record whose pid is gone is adopted on boot and settled from its log', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)

    const gone = Bun.spawn(['/usr/bin/true'])
    await gone.exited

    const running = {
      id: 'adopted-1',
      engine: 'glm',
      cwd: repo,
      label: 'orphan',
      prompt: 'work',
      pid: gone.pid,
      status: 'running',
      startedAt: Date.now() - 60_000,
      endedAt: null,
      exitCode: null,
      diffStat: null,
      reviewedAt: null,
      sessionId: null,
      parentJobId: null,
      threadRoot: 'adopted-1',
      terminalId: null,
      reviewOf: null,
    }
    await mkdir(join(configDir, LOGS_DIR), { recursive: true })
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(running)}\n`)
    await writeFile(join(configDir, LOGS_DIR, 'adopted-1.log'), '{"type":"result","subtype":"success"}\n')

    const manager = createJobManager({ home })
    const settled = await waitForStatus(manager, 'adopted-1')
    expect(settled.status).toBe('done')
    expect(settled.exitCode).toBeNull()
  })

  test('a running record with no result marker in its log settles as failed on adoption', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)

    const gone = Bun.spawn(['/usr/bin/true'])
    await gone.exited

    const running = {
      id: 'adopted-2',
      engine: 'glm',
      cwd: repo,
      label: 'orphan-crashed',
      prompt: 'work',
      pid: gone.pid,
      status: 'running',
      startedAt: Date.now() - 60_000,
      endedAt: null,
      exitCode: null,
      diffStat: null,
      reviewedAt: null,
      sessionId: null,
      parentJobId: null,
      threadRoot: 'adopted-2',
      terminalId: null,
      reviewOf: null,
    }
    await mkdir(join(configDir, LOGS_DIR), { recursive: true })
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(running)}\n`)
    await writeFile(join(configDir, LOGS_DIR, 'adopted-2.log'), 'partial output, then nothing\n')

    const manager = createJobManager({ home })
    const settled = await waitForStatus(manager, 'adopted-2')
    expect(settled.status).toBe('failed')
  })

  async function writeOrphan(id: string, pid: number, startedAt: number): Promise<void> {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const running = {
      id, engine: 'glm', cwd: repo, label: 'orphan', prompt: 'work', pid, status: 'running', startedAt,
      endedAt: null, exitCode: null, diffStat: null, reviewedAt: null, sessionId: null, parentJobId: null,
      threadRoot: id, terminalId: null, reviewOf: null,
    }
    await mkdir(join(configDir, LOGS_DIR), { recursive: true })
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(running)}\n`)
    await writeFile(join(configDir, LOGS_DIR, `${id}.log`), '{"type":"result","subtype":"success"}\n')
  }

  const eperm = (): never => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }) }

  test('a running record started before the last boot is settled on load even when its pid now answers', async () => {
    const reused = Bun.spawn(['sleep', '30'])
    try {
      await writeOrphan('before-boot', reused.pid, Date.now() - 60_000)
      const manager = createJobManager({ home, bootTime: Date.now() })
      expect((await waitForStatus(manager, 'before-boot')).status).toBe('done')
    } finally {
      reused.kill()
      await reused.exited
    }
  })

  test('a running record whose pid belongs to another user is settled on load', async () => {
    const reused = Bun.spawn(['sleep', '30'])
    try {
      await writeOrphan('foreign-pid', reused.pid, Date.now() - 60_000)
      const manager = createJobManager({ home, bootTime: 0, signalProcess: eperm })
      expect((await waitForStatus(manager, 'foreign-pid')).status).toBe('done')
    } finally {
      reused.kill()
      await reused.exited
    }
  })

  test('killing a running record whose process died in a reboot settles it without signalling the reused pid', async () => {
    const reused = Bun.spawn(['sleep', '30'])
    const signals: Array<NodeJS.Signals | 0> = []
    try {
      await writeOrphan('stuck-after-reboot', reused.pid, Date.now() - 60_000)
      const manager = createJobManager({
        home,
        bootTime: Date.now(),
        signalProcess: (pid, signal) => { signals.push(signal); process.kill(pid, signal) },
      })
      expect(await manager.killJob('stuck-after-reboot')).toEqual({ ok: true })
      expect(manager.getJob('stuck-after-reboot')?.status).toBe('done')
      await Bun.sleep(100)
      expect(reused.exitCode).toBeNull()
      expect(signals.filter(signal => signal !== 0)).toEqual([])
    } finally {
      reused.kill()
      await reused.exited
    }
  })

  test('a running record started after boot whose own process still runs stays adopted until it exits', async () => {
    const exited = Bun.spawn(['/usr/bin/true'])
    await exited.exited
    let alive = true
    await writeOrphan('still-ours', exited.pid, Date.now() - 60_000)
    const manager = createJobManager({ home, bootTime: 0, signalProcess: () => { if (!alive) eperm() } })
    await Bun.sleep(300)
    expect(manager.getJob('still-ours')?.status).toBe('running')
    alive = false
    expect((await waitForStatus(manager, 'still-ours', 5000)).status).toBe('done')
  })

  const fakeStat = (pid: number, start: number): string => `${pid} (claude (x) y) S ${Array(18).fill('0').join(' ')} ${start} 0 0\n`

  function fakeProc(bootId: string | Error, starts: Map<number, number | Error>): (path: string) => string {
    return (path) => {
      if (path === BOOT_ID_PATH) {
        if (bootId instanceof Error) throw bootId
        return `${bootId}\n`
      }
      const pid = Number(/^\/proc\/(\d+)\/stat$/.exec(path)?.[1])
      const start = starts.get(pid)
      if (start === undefined) throw procError('ENOENT')
      if (start instanceof Error) throw start
      return fakeStat(pid, start)
    }
  }

  async function writeIdentifiedOrphan(id: string, pid: number, identity: { bootId: string; procStart: number }, log = '{"type":"result","subtype":"success"}\n'): Promise<void> {
    await writeOrphan(id, pid, Date.now() - 60_000)
    const record = JSON.parse(await readFile(join(configDir, JOBS_FILE), 'utf8'))
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify({ ...record, ...identity })}\n`)
    await writeFile(join(configDir, LOGS_DIR, `${id}.log`), log)
  }

  const neverSignal = (): void => {}

  test('a record with a saved identity is never signalled or settled while the boot id cannot be read', async () => {
    const signals: Array<NodeJS.Signals | 0> = []
    await writeIdentifiedOrphan('boot-id-unreadable', 4242, { bootId: 'boot-a', procStart: 100 })
    const manager = createJobManager({ home, bootTime: 0, signalProcess: (_pid, signal) => { signals.push(signal) }, readProcFile: fakeProc(procError('EACCES'), new Map([[4242, 100]])) })
    await Bun.sleep(2_300)
    expect(manager.getJob('boot-id-unreadable')?.status).toBe('running')
    expect(await manager.killJob('boot-id-unreadable')).toMatchObject({ ok: false, status: 409 })
    expect(manager.getJob('boot-id-unreadable')?.status).toBe('running')
    expect(signals).toEqual([])
  }, 10000)

  test('a process whose stat cannot be read stays running and unsignalled until a later tick confirms it gone', async () => {
    const starts = new Map<number, number | Error>([[4242, procError('EIO')]])
    const signals: Array<NodeJS.Signals | 0> = []
    await writeIdentifiedOrphan('stat-unreadable', 4242, { bootId: 'boot-a', procStart: 100 })
    const manager = createJobManager({ home, bootTime: 0, signalProcess: (_pid, signal) => { signals.push(signal) }, readProcFile: fakeProc('boot-a', starts) })
    await Bun.sleep(2_300)
    expect(manager.getJob('stat-unreadable')?.status).toBe('running')
    expect(await manager.killJob('stat-unreadable')).toMatchObject({ ok: false, status: 409 })
    expect(manager.getJob('stat-unreadable')?.status).toBe('running')
    expect(signals).toEqual([])
    starts.delete(4242)
    expect((await waitForStatus(manager, 'stat-unreadable', 5000)).status).toBe('done')
    expect(signals).toEqual([])
  }, 15000)

  test.skipIf(!hasProc)('a dead parent never signals a logged child pid now held by an unrelated process', async () => {
    const sentinel = join(testRoot, 'claude-review-sentinel')
    await copyFile('/usr/bin/sleep', sentinel)
    await chmod(sentinel, 0o755)
    const unrelated = Bun.spawn([sentinel, '60'], { stdout: 'ignore', stderr: 'ignore' })
    const exited = Bun.spawn(['/usr/bin/true'])
    await exited.exited
    try {
      const identity = realIdentity(unrelated.pid)
      const child = JSON.stringify({ type: 'skd_child', skd: true, pid: unrelated.pid, startedAt: Date.now() - 1000, bootId: identity.bootId, procStart: identity.procStart - 1 })
      await writeIdentifiedOrphan('reused-child', exited.pid, { bootId: identity.bootId, procStart: 1 }, `${child}\n{"type":"result","subtype":"success"}\n`)
      const manager = createJobManager({ home })
      await waitForStatus(manager, 'reused-child')
      await Bun.sleep(600)
      expect(unrelated.exitCode).toBeNull()
      expect(unrelated.signalCode).toBeNull()
    } finally {
      unrelated.kill('SIGKILL')
      await unrelated.exited
    }
  }, 20000)

  test('a settle whose final write fails leaves the job running in memory and on disk, and the next kill settles it once', async () => {
    const starts = new Map<number, number | Error>([[4242, 100]])
    const settled: JobRecord[] = []
    await writeIdentifiedOrphan('durable-settle', 4242, { bootId: 'boot-a', procStart: 100 })
    const manager = createJobManager({ home, bootTime: 0, signalProcess: neverSignal, readProcFile: fakeProc('boot-a', starts), onJobSettled: (record) => { settled.push(record) } })
    const lastOnDisk = async (): Promise<JobRecord> => JSON.parse((await readFile(join(configDir, JOBS_FILE), 'utf8')).trim().split('\n').at(-1)!)
    starts.delete(4242)
    await chmod(join(configDir, JOBS_FILE), 0o444)
    expect(await manager.killJob('durable-settle')).toMatchObject({ ok: false, status: 500 })
    expect(manager.getJob('durable-settle')?.status).toBe('running')
    expect((await lastOnDisk()).status).toBe('running')
    expect(settled).toEqual([])
    await chmod(join(configDir, JOBS_FILE), 0o644)
    expect(await manager.killJob('durable-settle')).toEqual({ ok: true })
    expect(manager.getJob('durable-settle')?.status).toBe('done')
    expect((await lastOnDisk()).status).toBe('done')
    expect(settled.map(record => record.id)).toEqual(['durable-settle'])
  })

  test('a spawned job records the boot id and its process start time from /proc', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const asked: string[] = []
    const readProcFile = (path: string): string => {
      asked.push(path)
      return path === BOOT_ID_PATH ? 'boot-test\n' : fakeStat(1, 4321)
    }
    const manager = createJobManager({ home, readProcFile })
    const created = await manager.createJob({ engine: 'glm', cwd: repo, prompt: 'x', label: 'identity' }, sleepResolver)
    if (!created.ok) throw new Error(created.error)
    try {
      expect(asked).toContain(`/proc/${created.job.pid}/stat`)
      expect(created.job.bootId).toBe('boot-test')
      expect(created.job.procStart).toBe(4321)
      expect(JSON.parse((await readFile(join(configDir, JOBS_FILE), 'utf8')).trim().split('\n')[0])).toMatchObject({ bootId: 'boot-test', procStart: 4321 })
    } finally {
      await manager.killJob(created.job.id)
      await waitForStatus(manager, created.job.id, 8000)
    }
  }, 15000)

  test('a running record from another boot id is settled on load even when its pid and start time answer', async () => {
    await writeIdentifiedOrphan('other-boot', 4242, { bootId: 'boot-old', procStart: 100 })
    const manager = createJobManager({ home, bootTime: 0, signalProcess: neverSignal, readProcFile: fakeProc('boot-new', new Map([[4242, 100]])) })
    expect((await waitForStatus(manager, 'other-boot')).status).toBe('done')
  })

  test('a running record whose pid now has another start time is settled on load', async () => {
    await writeIdentifiedOrphan('restarted-pid', 4242, { bootId: 'boot-a', procStart: 100 })
    const manager = createJobManager({ home, bootTime: 0, signalProcess: neverSignal, readProcFile: fakeProc('boot-a', new Map([[4242, 200]])) })
    expect((await waitForStatus(manager, 'restarted-pid')).status).toBe('done')
  })

  test('a running record with the same boot id and start time stays adopted, whatever its command name, until its stat is gone', async () => {
    const starts = new Map([[4242, 100]])
    await writeIdentifiedOrphan('same-identity', 4242, { bootId: 'boot-a', procStart: 100 })
    const gone = (): never => { throw Object.assign(new Error('no such process'), { code: 'ESRCH' }) }
    const manager = createJobManager({ home, bootTime: Date.now(), signalProcess: gone, readProcFile: fakeProc('boot-a', starts) })
    await Bun.sleep(300)
    expect(manager.getJob('same-identity')?.status).toBe('running')
    starts.delete(4242)
    expect((await waitForStatus(manager, 'same-identity', 5000)).status).toBe('done')
  })

  test('kill re-checks the process right before SIGTERM and sends nothing once the pid is no longer ours', async () => {
    const starts = new Map([[4242, 100]])
    const signals: Array<NodeJS.Signals | 0> = []
    await writeIdentifiedOrphan('turned-foreign', 4242, { bootId: 'boot-a', procStart: 100 })
    const manager = createJobManager({
      home,
      bootTime: 0,
      signalProcess: (_pid, signal) => { signals.push(signal) },
      readProcFile: fakeProc('boot-a', starts),
      onJobStopping: () => { starts.set(4242, 200) },
    })
    expect(await manager.killJob('turned-foreign')).toEqual({ ok: true })
    expect(manager.getJob('turned-foreign')?.status).toBe('done')
    expect(signals.filter(signal => signal !== 0)).toEqual([])
  })

  test('the SIGKILL escalation is skipped when the pid stopped being ours after SIGTERM', async () => {
    const starts = new Map([[4242, 100]])
    const signals: Array<NodeJS.Signals | 0> = []
    await writeIdentifiedOrphan('escalation', 4242, { bootId: 'boot-a', procStart: 100 })
    const manager = createJobManager({
      home,
      bootTime: 0,
      signalProcess: (_pid, signal) => {
        signals.push(signal)
        if (signal === 'SIGTERM') starts.set(4242, 200)
      },
      readProcFile: fakeProc('boot-a', starts),
    })
    expect(await manager.killJob('escalation')).toEqual({ ok: true })
    await Bun.sleep(5_500)
    expect(signals.filter(signal => signal !== 0)).toEqual(['SIGTERM'])
    await waitForStatus(manager, 'escalation', 5000)
  }, 20000)

  test('settling a record lost in a reboot never touches a newer claude process that took a logged child pid', async () => {
    const newer = Bun.spawn(['sleep', '60'], { stdout: 'ignore', stderr: 'ignore' })
    try {
      const child = JSON.stringify({ type: 'skd_child', skd: true, pid: newer.pid, startedAt: Date.now() - 50_000, bootId: 'boot-old', procStart: 300 })
      await writeIdentifiedOrphan('rebooted-children', 4242, { bootId: 'boot-old', procStart: 100 }, `${child}\n{"type":"result","subtype":"success"}\n`)
      const manager = createJobManager({ home, bootTime: 0, readProcFile: fakeProc('boot-new', new Map([[newer.pid, 300]])) })
      await waitForStatus(manager, 'rebooted-children')
      await Bun.sleep(600)
      expect(newer.exitCode).toBeNull()
      expect(newer.signalCode).toBeNull()
    } finally {
      newer.kill('SIGKILL')
      await newer.exited
    }
  }, 20000)

  test('the child SIGKILL escalation skips a logged child whose start time changed since SIGTERM', async () => {
    const child = Bun.spawn(['sh', '-c', 'trap "" TERM; sleep 60'], { stdout: 'ignore', stderr: 'ignore' })
    const starts = new Map<number, number | Error>([[child.pid, 100]])
    try {
      await writeOrphan('child-escalation', 999_999, Date.now() - 1000)
      await writeFile(join(configDir, LOGS_DIR, 'child-escalation.log'), `${JSON.stringify({ type: 'skd_child', skd: true, pid: child.pid, startedAt: Date.now() - 1000, bootId: 'boot-a', procStart: 100 })}\n{"type":"result","subtype":"success"}\n`)
      const manager = createJobManager({ home, bootTime: 0, readProcFile: fakeProc('boot-a', starts) })
      await waitForStatus(manager, 'child-escalation')
      await Bun.sleep(1000)
      starts.set(child.pid, 200)
      await Bun.sleep(5_000)
      expect(child.exitCode).toBeNull()
      expect(child.signalCode).toBeNull()
    } finally {
      child.kill('SIGKILL')
      await child.exited
    }
  }, 20000)

  test('a settle that failed on a write error is retried by the next kill', async () => {
    await writeOrphan('retry-settle', 4242, Date.now() - 60_000)
    await chmod(join(configDir, JOBS_FILE), 0o444)
    const manager = createJobManager({ home, bootTime: Date.now(), signalProcess: neverSignal })
    await Bun.sleep(300)
    expect(manager.getJob('retry-settle')?.status).toBe('running')
    await chmod(join(configDir, JOBS_FILE), 0o644)
    expect(await manager.killJob('retry-settle')).toEqual({ ok: true })
    expect(manager.getJob('retry-settle')?.status).toBe('done')
  })

  test('a reviewedAt stamp survives a manager reload', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const first = createJobManager({ home })

    const result = await first.createJob(
      { engine: 'claude', cwd: repo, prompt: 'review-me', label: 'reviewed' },
      echoResolver,
    )
    if (!result.ok) throw new Error('expected job to be created')
    await waitForStatus(first, result.job.id)

    const marked = await first.markReviewed(result.job.id, 1_700_000_000_000)
    expect(marked.ok).toBe(true)

    const second = createJobManager({ home })
    expect(second.getJob(result.job.id)?.reviewedAt).toBe(1_700_000_000_000)
  })

  test('updateJob persists a chat title and project across a reload', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const first = createJobManager({ home })
    const result = await first.createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: 'hi', purpose: 'chat' }, echoResolver)
    if (!result.ok) throw new Error('expected job to be created')
    expect(result.job.project).toBeNull()
    expect(result.job.titleLocked).toBe(false)
    await waitForStatus(first, result.job.id)

    const updated = await first.updateJob(result.job.id, { label: 'Login fix', titleLocked: true, project: repo })
    expect(updated?.label).toBe('Login fix')
    expect(await first.updateJob('nope', { label: 'x' })).toBeUndefined()

    const second = createJobManager({ home })
    expect(second.getJob(result.job.id)).toMatchObject({ label: 'Login fix', titleLocked: true, project: repo, status: 'done' })
  })

  test('a chat may run in a Chat home that is not a git repository, a worker may not', async () => {
    const chatHomeDir = join(home, 'work')
    await mkdir(chatHomeDir, { recursive: true })
    const manager = createJobManager({ home })
    expect((await manager.createJob({ engine: 'claude', cwd: chatHomeDir, prompt: 'hi', label: 'hi', purpose: 'chat' }, echoResolver)).ok).toBe(true)
    expect((await manager.createJob({ engine: 'claude', cwd: chatHomeDir, prompt: 'hi', label: 'hi' }, echoResolver)).ok).toBe(false)
  })

  test('saved text handed to an engine is redacted once at launch: prompt, core rules and chat memory', async () => {
    const code = 'sk-ant-oat01-TESTlaunchtext0123456789abcdef'
    await createClaudeAccounts(configDir).add('palm', code)
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const seen: EngineResolverParams[] = []
    const capture: EngineResolver = params => { seen.push(params); return { cmd: 'true', args: [], env: {} } }
    const worker = await manager.createJob({ engine: 'claude', cwd: repo, prompt: `Fix ${code}`, label: 'w', coreRules: `Rules ${code}` }, capture)
    const chat = await manager.createJob({ engine: 'claude', cwd: repo, prompt: `Hi ${code}`, label: 'c', purpose: 'chat', memory: `Earlier ${code}` }, capture)
    expect(worker.ok && chat.ok).toBe(true)
    expect(seen.map(params => JSON.stringify([params.prompt, params.coreRules])).filter(text => text.includes(code))).toEqual([])
    expect(seen[0]).toMatchObject({ prompt: 'Fix [REDACTED]', coreRules: 'Rules [REDACTED]' })
    expect(seen[1]!.coreRules).toContain('Earlier [REDACTED]')
    expect(worker.ok ? worker.job.prompt : null).toBe('Fix [REDACTED]')
  })

  test('a job label that holds a code is saved as [REDACTED], and a worktree job names its branch from that', async () => {
    const code = 'sk-ant-oat01-TESTjoblabel0123456789abcdef'
    await createClaudeAccounts(configDir).add('palm', code)
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'p', label: `Ship ${code}`, worktree: true }, () => ({ cmd: 'true', args: [], env: {} }))
    if (!created.ok) throw new Error(created.error)
    expect(created.job.label).toBe('Ship [REDACTED]')
    expect(created.job.cwd).not.toContain('TESTjoblabel')
  })

  test('markReviewed 404s for an unknown id and is idempotent for a known one', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })

    const missing = await manager.markReviewed('nope')
    expect(missing).toEqual({ ok: false, status: 404, error: 'job not found' })

    const result = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'once', label: 'idempotent' },
      echoResolver,
    )
    if (!result.ok) throw new Error('expected job to be created')
    await waitForStatus(manager, result.job.id)

    const first = await manager.markReviewed(result.job.id, 1_700_000_000_000)
    const again = await manager.markReviewed(result.job.id, 1_800_000_000_000)
    expect(first.ok && again.ok && again.job.reviewedAt).toBe(1_700_000_000_000)
  })

  test('a record persisted before reviewedAt existed loads as unreviewed', async () => {
    const legacy = {
      id: 'legacy-1',
      engine: 'glm',
      cwd: home,
      label: 'legacy',
      pid: 42,
      status: 'done',
      startedAt: 1,
      endedAt: 2,
      exitCode: 0,
      diffStat: '1 file changed',
    }
    await mkdir(configDir, { recursive: true })
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(legacy)}\n`)

    const manager = createJobManager({ home })
    expect(manager.getJob('legacy-1')?.reviewedAt).toBeNull()
  })
})

describe('session id capture', () => {
  const sessionLine = '{"type":"system","subtype":"init","session_id":"sess-42"}'
  const streamResolver: EngineResolver = () => ({ cmd: 'echo', args: [sessionLine], env: {} })

  test('pulls the session id out of the stream and persists it on the record', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })

    const created = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'say alpha', label: 'thread' },
      streamResolver,
    )
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.job.sessionId).toBeNull()

    const settled = await waitForStatus(manager, created.job.id)
    expect(settled.sessionId).toBe('sess-42')
    expect(settled.status).toBe('done')

    const lines = (await readFile(configPath(JOBS_FILE), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as JobRecord)
    expect(lines[lines.length - 1]?.sessionId).toBe('sess-42')
  })

  test('records the prompt and its own id as the thread root for an original dispatch', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })

    const created = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'say alpha', label: 'thread' },
      streamResolver,
    )
    expect(created.ok).toBe(true)
    if (!created.ok) return

    expect(created.job.prompt).toBe('say alpha')
    expect(created.job.parentJobId).toBeNull()
    expect(created.job.threadRoot).toBe(created.job.id)
  })

  test('carries the reply thread fields through and hands the resolver the session to resume', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const seen: Array<string | undefined> = []
    const capturing: EngineResolver = (params) => {
      seen.push(params.resumeSessionId)
      return { cmd: 'echo', args: [sessionLine], env: {} }
    }

    const created = await manager.createJob(
      {
        engine: 'claude',
        cwd: repo,
        prompt: 'what word did you say?',
        label: 'thread',
        parentJobId: 'parent-1',
        threadRoot: 'root-1',
        resumeSessionId: 'sess-42',
      },
      capturing,
    )
    expect(created.ok).toBe(true)
    if (!created.ok) return

    expect(seen).toEqual(['sess-42'])
    expect(created.job.parentJobId).toBe('parent-1')
    expect(created.job.threadRoot).toBe('root-1')
  })

  test('leaves sessionId null when the engine never prints one', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })

    const created = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'plain text', label: 'thread' },
      echoResolver,
    )
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect((await waitForStatus(manager, created.job.id)).sessionId).toBeNull()
  })

  test('a record written before threads existed loads as its own single-turn thread', async () => {
    const legacy = {
      id: 'legacy-2',
      engine: 'glm',
      cwd: home,
      label: 'legacy',
      pid: 42,
      status: 'done',
      startedAt: 1,
      endedAt: 2,
      exitCode: 0,
      diffStat: null,
    }
    await mkdir(configDir, { recursive: true })
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(legacy)}\n`)

    const loaded = createJobManager({ home }).getJob('legacy-2')
    expect(loaded?.prompt).toBe('')
    expect(loaded?.sessionId).toBeNull()
    expect(loaded?.parentJobId).toBeNull()
    expect(loaded?.threadRoot).toBe('legacy-2')
    expect(loaded?.turns).toBe(0)
    expect(loaded?.lastTool).toBeNull()
  })
})

describe('activity throttle trailing recompute', () => {
  // `exec` at the end replaces the shell with `sleep` in place (same pid, same stdout/stderr
  // fds), so killing the spawned process closes the pipe immediately instead of leaving a
  // forked `sleep` child holding it open for its full duration.
  const throttledActivityResolver: EngineResolver = () => ({
    cmd: 'sh',
    args: [
      '-c',
      [
        'printf \'%s\\n\' \'{"type":"assistant","message":{"content":[{"type":"text","text":"first"}]}}\'',
        'printf \'%s\\n\' \'{"type":"assistant","message":{"content":[{"type":"text","text":"second"}]}}\'',
        'exec sleep 2',
      ].join('; '),
    ],
    env: {},
  })

  test('a chunk dropped by the throttle is still parsed once its window elapses, with no further chunk arriving', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home, activityIntervalMs: 100 })

    const created = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: 'irrelevant', label: 'throttle-trailing' },
      throttledActivityResolver,
    )
    expect(created.ok).toBe(true)
    if (!created.ok) return

    // The two lines print back to back, so the second is throttled and dropped without the
    // trailing-timer fix. Check well after the 100ms window but well before the 2s sleep ends.
    await new Promise((resolveWait) => setTimeout(resolveWait, 400))
    expect(manager.currentActivity(created.job.id)).toBe('second')
    expect(manager.getJob(created.job.id)?.status).toBe('running')

    await manager.killJob(created.job.id)
    await waitForStatus(manager, created.job.id)
  })
})

describe('log tail/offset reader', () => {
  test('readLogTail returns only the last N bytes and the total size as offset', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-jobs-log-'))
    const path = join(dir, 'sample.log')
    await writeFile(path, '0123456789')

    const tail = await readLogTail(path, 4)
    expect(tail.content).toBe('6789')
    expect(tail.offset).toBe(10)

    await rm(dir, { recursive: true, force: true })
  })

  test('readLogTail returns the whole file when it is smaller than the requested window', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-jobs-log-'))
    const path = join(dir, 'sample.log')
    await writeFile(path, 'short')

    const tail = await readLogTail(path, 4096)
    expect(tail.content).toBe('short')
    expect(tail.offset).toBe(5)

    await rm(dir, { recursive: true, force: true })
  })

  test('readLogTail on a missing file returns empty content and zero offset', async () => {
    const tail = await readLogTail(join(tmpdir(), 'mc-jobs-log-missing.log'))
    expect(tail.content).toBe('')
    expect(tail.offset).toBe(0)
  })

  test('readLogSince returns only bytes appended after the given offset', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-jobs-log-'))
    const path = join(dir, 'sample.log')
    await writeFile(path, 'abc')

    const first = await readLogTail(path)
    expect(first.content).toBe('abc')

    await writeFile(path, 'abcdef')
    const since = await readLogSince(path, first.offset)
    expect(since.content).toBe('def')
    expect(since.offset).toBe(6)

    await rm(dir, { recursive: true, force: true })
  })

  test('readLogSince returns empty content when nothing new has been written', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-jobs-log-'))
    const path = join(dir, 'sample.log')
    await writeFile(path, 'stable')

    const tail = await readLogTail(path)
    const since = await readLogSince(path, tail.offset)
    expect(since.content).toBe('')
    expect(since.offset).toBe(tail.offset)

    await rm(dir, { recursive: true, force: true })
  })
})

describe('job loop progress', () => {
  test('counts complete assistant messages once across appends and persists progress', async () => {
    const repo = join(home, 'progress')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const created = await manager.createJob(
      { engine: 'claude', cwd: repo, prompt: '', label: 'progress' }, sleepResolver,
    )
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const id = created.job.id
    const line = JSON.stringify({ type: 'assistant', message: { content: [
      { type: 'text', text: 'checking' },
      { type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } },
      { type: 'tool_use', name: 'Bash', input: { command: 'bun test' } },
    ] } })
    const pause = () => Bun.sleep(350)
    try {
      await appendFile(manager.logPath(id), line.slice(0, 45))
      await pause()
      expect(manager.getJob(id)?.turns).toBe(0)
      await appendFile(manager.logPath(id), line.slice(45) + '\n')
      await pause()
      expect(manager.getJob(id)?.turns).toBe(1)
      expect(manager.getJob(id)?.lastTool).toBe('Bash')
      await appendFile(manager.logPath(id), [
        'not json', '{"type":"user"}', '{"type":"result"}',
        '{"type":"item.started","item":{"type":"agent_message","text":"start"}}',
        '{"type":"item.completed","item":{"type":"error","message":"oops"}}',
        '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
        '{"type":"item.completed","item":{"type":"agent_message","text":""}}',
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(20_000) }] } }),
        '',
      ].join('\n'))
      await pause()
      expect(manager.getJob(id)?.turns).toBe(4)
      expect(manager.getJob(id)?.lastTool).toBe('Bash')
      await pause()
      expect(manager.getJob(id)?.turns).toBe(4)
      const saved = JSON.parse((await readFile(join(configDir, JOBS_FILE), 'utf8')).trim().split('\n').at(-1)!)
      expect(saved.turns).toBe(4)
      await appendFile(manager.logPath(id), line)
    } finally {
      await manager.killJob(id)
      await waitForStatus(manager, id)
    }
    expect(manager.getJob(id)?.turns).toBe(5)
    const reloaded = createJobManager({ home }).getJob(id)
    expect(reloaded?.turns).toBe(5)
    expect(reloaded?.lastTool).toBe('Bash')
  })

  test('counts each top-level Agent or Task call once as a sub-agent, persists it and reports progress', async () => {
    const repo = join(home, 'sub-agents')
    await initGitRepo(repo)
    const progress: JobRecord[] = []
    const manager = createJobManager({ home, onJobProgress: (record) => { progress.push(record) } })
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: '', label: 'sub-agents' }, sleepResolver)
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const id = created.job.id
    const call = (toolId: string, name: string, parent: string | null = null) => JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id: toolId, name, input: {} }] } })
    try {
      await appendFile(manager.logPath(id), [call('t1', 'Agent'), call('t2', 'Task'), call('t1', 'Agent'), call('t3', 'Read'), call('t4', 'Agent', 't1'), ''].join('\n'))
      await Bun.sleep(350)
      expect(manager.getJob(id)?.subAgents).toBe(2)
      expect(progress.at(-1)?.subAgents).toBe(2)
      const saved = JSON.parse((await readFile(join(configDir, JOBS_FILE), 'utf8')).trim().split('\n').at(-1)!)
      expect(saved.subAgents).toBe(2)
    } finally {
      await manager.killJob(id)
      await waitForStatus(manager, id)
    }
    expect(createJobManager({ home }).getJob(id)?.subAgents).toBe(2)
  })

  test('replays an adopted live log without counting persisted turns twice', async () => {
    const repo = join(home, 'adopt-progress')
    await initGitRepo(repo)
    const proc = Bun.spawn(['sleep', '30'])
    const id = 'replayed'
    const line = '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read"}]}}\n'
    await mkdir(join(configDir, LOGS_DIR), { recursive: true })
    await writeFile(join(configDir, LOGS_DIR, id + '.log'), line.repeat(2))
    await writeFile(join(configDir, JOBS_FILE), JSON.stringify({
      id, engine: 'glm', cwd: repo, pid: proc.pid, status: 'running',
      startedAt: 1000, turns: 2, lastTool: 'Read', slowAt: 901001,
    }) + '\n')
    const notifications: JobRecord[] = []
    const manager = createJobManager({ home, bootTime: 0, onJobSlow: (record) => { notifications.push(record) } })
    try {
      await Bun.sleep(350)
      expect(manager.getJob(id)?.turns).toBe(2)
      await appendFile(manager.logPath(id), line)
      await Bun.sleep(350)
      expect(manager.getJob(id)?.turns).toBe(3)
    } finally {
      proc.kill()
      await proc.exited
      await waitForStatus(manager, id)
    }
    expect(manager.getJob(id)?.turns).toBe(3)
    expect(manager.getJob(id)?.slowAt).toBe(901001)
    expect(notifications).toHaveLength(0)
  })
})


describe('slow jobs', () => {
  test('normalizes missing and invalid slow timestamps', () => {
    for (const slowAt of [undefined, null, '123', NaN, Infinity]) {
      expect(normalizeJobRecord({ slowAt }).slowAt).toBeNull()
    }
    expect(normalizeJobRecord({ slowAt: 0 }).slowAt).toBe(0)
  })

  test('a slow test chat raises no alert', async () => {
    const repo = join(home, 'slow-test-chat')
    await initGitRepo(repo)
    const startedAt = 1_700_000_000_000
    let now = startedAt
    const notifications: JobRecord[] = []
    const manager = createJobManager({ home, now: () => now, onJobSlow: (record) => { notifications.push(record) } })
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: '', label: 'Test chat', ephemeral: true }, sleepResolver)
    if (!created.ok) throw new Error(created.error)
    try {
      now = startedAt + 16 * 60_000
      await appendFile(manager.logPath(created.job.id), '{"type":"assistant","message":{"content":[{"type":"text","text":"checking"}]}}\n')
      await Bun.sleep(350)
      expect(manager.getJob(created.job.id)?.slowAt).toBe(now)
      expect(notifications).toHaveLength(0)
    } finally {
      await manager.killJob(created.job.id)
    }
  })

  for (const trigger of ['turns', 'elapsed']) {
    test(`notifies once when ${trigger} crosses its threshold and persists slowAt`, async () => {
      const repo = join(home, 'slow')
      await initGitRepo(repo)
      const startedAt = 1_700_000_000_000
      let now = startedAt
      const notifications: JobRecord[] = []
      const manager = createJobManager({ home, now: () => now, onJobSlow: (record) => { notifications.push(record) } })
      const created = await manager.createJob(
        { engine: 'claude', cwd: repo, prompt: '', label: 'slow' }, sleepResolver,
      )
      expect(created.ok).toBe(true)
      if (!created.ok) return
      const id = created.job.id
      const line = '{"type":"assistant","message":{"content":[{"type":"text","text":"checking"}]}}\n'
      let slowAt = 0
      try {
        expect(created.job.startedAt).toBe(startedAt)
        expect(created.job.slowAt).toBeNull()
        await appendFile(manager.logPath(id), line.repeat(80))
        now = startedAt + 15 * 60_000
        await Bun.sleep(350)
        expect(manager.getJob(id)?.turns).toBe(80)
        expect(notifications).toHaveLength(0)
        if (trigger === 'turns') await appendFile(manager.logPath(id), line)
        else now += 1
        slowAt = now
        await Bun.sleep(350)
        expect(notifications).toHaveLength(1)
        expect(notifications[0]?.slowAt).toBe(slowAt)
        expect(notifications[0]?.turns).toBe(trigger === 'turns' ? 81 : 80)
        const saved = (await readFile(configPath(JOBS_FILE), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).at(-1)
        expect(saved.slowAt).toBe(slowAt)
        now += 60_000
        await appendFile(manager.logPath(id), line)
        await Bun.sleep(350)
        expect(notifications).toHaveLength(1)
        expect(manager.getJob(id)?.slowAt).toBe(slowAt)
      } finally {
        await manager.killJob(id)
        await waitForStatus(manager, id)
      }
      const reloaded = createJobManager({ home, now: () => now, onJobSlow: (record) => { notifications.push(record) } })
      expect(reloaded.getJob(id)?.slowAt).toBe(slowAt)
      await Bun.sleep(350)
      expect(notifications).toHaveLength(1)
    })
  }
})

describe('job worktrees', () => {
  test('creates a sanitized branch, runs there, persists metadata, and reuses it', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    const params = { engine: 'claude', cwd: repo, prompt: '', label: 'ticket / one', worktree: true }
    const resolver: EngineResolver = () => ({ cmd: 'pwd', args: [], env: {} })
    const created = await manager.createJob(params, resolver)
    if (!created.ok) throw new Error(created.error)
    const job = await waitForStatus(manager, created.job.id)
    expect(job.worktree).toBe(join(job.baseRepo!, '.worktree', 'ticket---one'))
    expect(job.cwd).toBe(job.worktree!)
    expect(job.baseRepo).toBe(await realpath(repo))
    expect(job.baseBranch).toBe(await gitOutput(repo, 'rev-parse', '--abbrev-ref', 'HEAD'))
    expect((await readFile(manager.logPath(job.id), 'utf8')).trim()).toBe(job.cwd)
    await writeFile(join(job.cwd, 'retained.txt'), 'keep this')
    const again = await manager.createJob(params, resolver)
    if (!again.ok) throw new Error(again.error)
    await waitForStatus(manager, again.job.id)
    expect(again.job.cwd).toBe(job.cwd)
    expect(await readFile(join(again.job.cwd, 'retained.txt'), 'utf8')).toBe('keep this')
    const reloaded = createJobManager({ home }).getJob(job.id)
    expect(reloaded?.worktree).toBe(job.worktree)
    expect(reloaded?.baseRepo).toBe(job.baseRepo)
    expect(reloaded?.baseBranch).toBe(job.baseBranch)
  })

  test('reuses an existing branch without an attached worktree', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    await gitOutput(repo, 'branch', 'existing')
    const manager = createJobManager({ home })
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: '', label: 'existing', worktree: true }, echoResolver)
    if (!created.ok) throw new Error(created.error)
    await waitForStatus(manager, created.job.id)
    expect(await gitOutput(created.job.cwd, 'branch', '--show-current')).toBe('existing')
  })

  test('normalizes legacy worktree fields to null', () => {
    const job = normalizeJobRecord({ id: 'old' })
    expect(job.worktree).toBeNull()
    expect(job.baseRepo).toBeNull()
    expect(job.baseBranch).toBeNull()
  })

  test('rejects invalid branch labels without creating a job', async () => {
    const repo = join(home, 'repo')
    await initGitRepo(repo)
    const manager = createJobManager({ home })
    for (const label of ['..', '-bad', '', 'bad..name']) {
      const result = await manager.createJob({ engine: 'claude', cwd: repo, prompt: '', label, worktree: true }, echoResolver)
      expect(result.ok).toBe(false)
    }
    expect(manager.listJobs()).toHaveLength(0)
  })
})

async function gitOutput(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' })
  const [output, error, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(error)
  return output.trim()
}

describe('chat turns and workflow workspaces', () => {
  test('a running chat turn does not stop a workflow run from claiming its folder', async () => {
    const project = join(home, 'project')
    await mkdir(project)
    const manager = createJobManager({ home })
    const turn = await manager.createJob({ engine: 'claude', cwd: project, prompt: 'hi', label: 'Chat', purpose: 'chat' }, sleepResolver)
    expect(turn.ok).toBe(true)
    expect(manager.claimWorkspace(await realpath(project), 'run-1')).toBe(true)
    if (turn.ok) await manager.killJob(turn.job.id)
  })

  test('a chat turn can start in a folder a workflow run holds; other jobs still cannot', async () => {
    const project = join(home, 'project')
    await mkdir(project)
    const manager = createJobManager({ home })
    expect(manager.claimWorkspace(await realpath(project), 'run-1')).toBe(true)
    const turn = await manager.createJob({ engine: 'claude', cwd: project, prompt: 'hi', label: 'Chat', purpose: 'chat' }, echoResolver)
    expect(turn.ok).toBe(true)
    const worker = await manager.createJob({ engine: 'claude', cwd: project, prompt: 'hi', label: 'Work' }, echoResolver)
    expect(worker.ok).toBe(false)
  })
})

describe('bridge control channel', () => {
  const catResolver: EngineResolver = () => ({ cmd: 'cat', args: [], env: {}, control: true, stdin: JSON.stringify({ hello: 'launch' }) })

  test('a control spawn keeps stdin open and later lines reach the child', async () => {
    const project = join(home, 'project')
    await mkdir(project)
    const manager = createJobManager({ home })
    const result = await manager.createJob({ engine: 'claude', cwd: project, prompt: 'hi', label: 'Chat', purpose: 'chat' }, catResolver)
    if (!result.ok) throw new Error(result.error)
    expect(manager.sendControl(result.job.id, { type: 'permission', requestId: 'r1', decision: 'allow_once' })).toBe(true)
    expect(manager.sendControl(result.job.id, { type: 'permission', requestId: 'r2', decision: 'deny' })).toBe(true)
    for (let attempt = 0; attempt < 40; attempt++) {
      const log = await readFile(manager.logPath(result.job.id), 'utf8').catch(() => '')
      if (log.includes('"requestId":"r2"')) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const log = await readFile(manager.logPath(result.job.id), 'utf8')
    expect(log).toContain('"hello":"launch"')
    expect(log).toContain('"requestId":"r1"')
    expect(log).toContain('"requestId":"r2"')
    const kill = await manager.killJob(result.job.id)
    expect(kill.ok).toBe(true)
    await waitForStatus(manager, result.job.id)
    expect(manager.sendControl(result.job.id, { type: 'permission', requestId: 'r3', decision: 'deny' })).toBe(false)
  })

  test('sendControl is false for an unknown job', () => {
    const manager = createJobManager({ home })
    expect(manager.sendControl('missing', { type: 'permission', requestId: 'r1', decision: 'deny' })).toBe(false)
  })


  async function waitPidGone(pid: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      try {
        process.kill(pid, 0)
      } catch {
        return true
      }
      if (Date.now() > deadline) return false
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }

  test.skipIf(!hasProc)('a bridge child that ignores SIGTERM is killed even after the bridge exited', async () => {
    const project = join(home, 'project')
    await mkdir(project)
    const script = `sh -c 'trap "" TERM; sleep 60' & child=$!; boot=$(cat ${BOOT_ID_PATH}); start=$(cut -d' ' -f22 /proc/$child/stat); echo "{\\"type\\":\\"skd_child\\",\\"skd\\":true,\\"pid\\":$child,\\"bootId\\":\\"$boot\\",\\"procStart\\":$start}"; sleep 0.3`
    const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', script], env: {} })
    const manager = createJobManager({ home })
    const result = await manager.createJob({ engine: 'claude', cwd: project, prompt: 'hi', label: 'Chat', purpose: 'chat' }, resolver)
    if (!result.ok) throw new Error(result.error)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const log = await readFile(manager.logPath(result.job.id), 'utf8')
    const childPid = Number(JSON.parse(log.trim().split('\n')[0]).pid)
    expect(Number.isInteger(childPid)).toBe(true)
    await manager.killJob(result.job.id).catch(() => undefined)
    await waitForStatus(manager, result.job.id, 8000).catch(() => undefined)
    expect(await waitPidGone(childPid, 7000)).toBe(true)
  }, 20000)

  function adoptedBridgeRecord(id: string) {
    return {
      id,
      engine: 'claude',
      cwd: join(home, 'project'),
      worktree: null,
      baseRepo: null,
      baseBranch: null,
      label: 'Chat',
      prompt: 'hi',
      pid: 999_999,
      status: 'running' as const,
      startedAt: Date.now() - 1000,
      turns: 0,
      slowAt: null,
      lastTool: null,
      endedAt: null,
      exitCode: null,
      diffStat: null,
      reviewedAt: null,
      sessionId: null,
      parentJobId: null,
      threadRoot: id,
      terminalId: null,
      reviewOf: null,
      model: null,
      purpose: 'chat' as const,
    }
  }

  const WEEKLY_LIMIT_LOG = [
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1796893200, rateLimitType: 'seven_day', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false } },
    { type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: "You've hit your weekly limit · resets 4pm (Asia/Bangkok)" }] }, error: 'rate_limit' },
    { type: 'result', subtype: 'error_during_execution', is_error: true, result: "Claude Code returned an error result: You've hit your weekly limit · resets 4pm (Asia/Bangkok)" },
  ].map(event => JSON.stringify(event)).join('\n')

  async function settleAdoptedChat(id: string, engine: string, log: string): Promise<JobRecord> {
    await mkdir(join(home, 'project'), { recursive: true })
    await mkdir(join(configDir, LOGS_DIR), { recursive: true })
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify({ ...adoptedBridgeRecord(id), engine })}\n`)
    await writeFile(join(configDir, LOGS_DIR, `${id}.log`), `${log}\n`)
    const manager = createJobManager({ home })
    return waitForStatus(manager, id, 5000)
  }

  test('a failed Claude chat turn stopped by a usage limit is marked with its reset time', async () => {
    const settled = await settleAdoptedChat('limit-claude', 'claude', WEEKLY_LIMIT_LOG)
    expect(settled.status).toBe('failed')
    expect(settled.limit).toEqual({ resetsAt: 1796893200000 })
  })

  test('a failed GLM chat turn is never marked as a Claude limit', async () => {
    const settled = await settleAdoptedChat('limit-glm', 'glm', WEEKLY_LIMIT_LOG)
    expect(settled.status).toBe('failed')
    expect(settled.limit).toBeUndefined()
  })

  test('a failed Claude chat turn for another reason has no limit', async () => {
    const settled = await settleAdoptedChat('limit-abort', 'claude', JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Operation aborted' }))
    expect(settled.status).toBe('failed')
    expect(settled.limit).toBeUndefined()
  })

  test('an adopted dead bridge job never signals a logged child without a saved identity', async () => {
    const child = Bun.spawn(['sleep', '60'], { stdout: 'ignore', stderr: 'ignore' })
    const childPid = child.pid as number
    try {
      await mkdir(join(home, 'project'), { recursive: true })
      await mkdir(join(configDir, LOGS_DIR), { recursive: true })
      await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(adoptedBridgeRecord('adopted-bridge-2'))}\n`)
      await writeFile(join(configDir, LOGS_DIR, 'adopted-bridge-2.log'), `${JSON.stringify({ type: 'skd_child', skd: true, pid: childPid, startedAt: Date.now() })}\n{"type":"result","subtype":"success","is_error":false}\n`)
      const manager = createJobManager({ home })
      await waitForStatus(manager, 'adopted-bridge-2', 5000)
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(child.exitCode).toBeNull()
      expect(child.signalCode).toBeNull()
    } finally {
      child.kill('SIGKILL')
    }
  }, 20000)

  test.skipIf(!hasProc)('a logged child saved under another boot id is not signalled', async () => {
    const child = Bun.spawn(['sleep', '60'], { stdout: 'ignore', stderr: 'ignore' })
    try {
      await mkdir(join(home, 'project'), { recursive: true })
      await mkdir(join(configDir, LOGS_DIR), { recursive: true })
      await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(adoptedBridgeRecord('adopted-bridge-3'))}\n`)
      await writeFile(join(configDir, LOGS_DIR, 'adopted-bridge-3.log'), `${JSON.stringify({ type: 'skd_child', skd: true, pid: child.pid, ...realIdentity(child.pid), bootId: 'another-boot' })}\n`)
      const manager = createJobManager({ home })
      await waitForStatus(manager, 'adopted-bridge-3', 5000)
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(child.exitCode).toBeNull()
      expect(child.signalCode).toBeNull()
    } finally {
      child.kill('SIGKILL')
    }
  }, 20000)

  test.skipIf(!hasProc)('an adopted dead bridge job kills a live child from its log', async () => {
    const child = Bun.spawn(['sh', '-c', 'trap "" TERM; sleep 60'], { stdout: 'ignore', stderr: 'ignore' })
    const childPid = child.pid as number
    const running = {
      id: 'adopted-bridge-1',
      engine: 'claude',
      cwd: join(home, 'project'),
      worktree: null,
      baseRepo: null,
      baseBranch: null,
      label: 'Chat',
      prompt: 'hi',
      pid: 999_999,
      status: 'running' as const,
      startedAt: Date.now() - 1000,
      turns: 0,
      slowAt: null,
      lastTool: null,
      endedAt: null,
      exitCode: null,
      diffStat: null,
      reviewedAt: null,
      sessionId: null,
      parentJobId: null,
      threadRoot: 'adopted-bridge-1',
      terminalId: null,
      reviewOf: null,
      model: null,
      purpose: 'chat' as const,
    }
    await mkdir(join(home, 'project'), { recursive: true })
    await mkdir(join(configDir, LOGS_DIR), { recursive: true })
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(running)}\n`)
    await writeFile(join(configDir, LOGS_DIR, 'adopted-bridge-1.log'), `${JSON.stringify({ type: 'skd_child', skd: true, pid: childPid, ...realIdentity(childPid) })}\n{"type":"result","subtype":"success","is_error":false}\n`)
    createJobManager({ home })
    expect(await waitPidGone(childPid, 8000)).toBe(true)
  }, 20000)

  test('a settled chat turn merges allow_always rules into the chat root', async () => {
    const project = join(home, 'project')
    await mkdir(project)
    const script = `echo '{"type":"skd_permission_resolved","skd":true,"requestId":"r1","decision":"allow_always","rules":["Bash(bun test:*)"]}' && echo '{"type":"skd_permission_resolved","skd":true,"requestId":"r2","decision":"allow_always","rules":["Bash(bun test:*)","Read(//tmp/x.md)"]}'`
    const resolver: EngineResolver = () => ({ cmd: '/bin/sh', args: ['-c', script], env: {} })
    const manager = createJobManager({ home })
    const root = await manager.createJob({ engine: 'claude', cwd: project, prompt: 'hi', label: 'Chat', purpose: 'chat' }, resolver)
    if (!root.ok) throw new Error(root.error)
    await waitForStatus(manager, root.job.id)
    const turn = await manager.createJob({ engine: 'claude', cwd: project, prompt: 'again', label: 'Chat', purpose: 'chat', threadRoot: root.job.id, parentJobId: root.job.id }, resolver)
    if (!turn.ok) throw new Error(turn.error)
    await waitForStatus(manager, turn.job.id)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(manager.getJob(root.job.id)?.allowRules).toEqual(['Bash(bun test:*)', 'Read(//tmp/x.md)'])
  })

  test('an allow rule that holds a stored Claude account code is never kept on the chat', async () => {
    const code = 'sk-ant-oat01-allow-rule-leak-0123456789abcdef'
    await createClaudeAccounts(configDir).add('palm', code)
    const project = join(home, 'project')
    await mkdir(project)
    const script = `echo '{"type":"skd_permission_resolved","skd":true,"requestId":"r1","decision":"allow_always","rules":["Bash(echo ${code})","Bash(bun test:*)"]}'`
    const manager = createJobManager({ home })
    const root = await manager.createJob({ engine: 'claude', cwd: project, prompt: 'hi', label: 'Chat', purpose: 'chat' }, () => ({ cmd: '/bin/sh', args: ['-c', script], env: {} }))
    if (!root.ok) throw new Error(root.error)
    await waitForStatus(manager, root.job.id)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(manager.getJob(root.job.id)?.allowRules).toEqual(['Bash(bun test:*)'])
  })
})

describe('child process identity', () => {
  test('ps output parses into a start time and a command, padded days included', () => {
    expect(parseUtcPsLine('Wed Sep  3 10:12:33 2026     /usr/local/bin/claude --print\n')).toEqual({ command: '/usr/local/bin/claude --print', startedAt: Date.UTC(2026, 8, 3, 10, 12, 33) })
    expect(parseUtcPsLine('')).toBeNull()
    expect(parseUtcPsLine('not a date at all, really   sleep 60')).toBeNull()
  })

  test('only a claude command started no earlier than 5 s before the job counts as ours', () => {
    const since = Date.parse('2026-09-30T10:00:00Z')
    expect(isOwnClaudeChild({ command: '/opt/claude/bin/claude -p', startedAt: since - 4_000 }, since)).toBe(true)
    expect(isOwnClaudeChild({ command: '/opt/claude/bin/claude -p', startedAt: since - 6_000 }, since)).toBe(false)
    expect(isOwnClaudeChild({ command: '/bin/sleep 60', startedAt: since }, since)).toBe(false)
    expect(isOwnClaudeChild(null, since)).toBe(false)
  })

  test('the real ps reader describes a process it is given', async () => {
    const child = Bun.spawn(['sleep', '5'], { stdout: 'ignore', stderr: 'ignore' })
    try {
      await new Promise((resolve) => setTimeout(resolve, 200))
      const info = await readProcessInfo(child.pid as number)
      expect(info?.command).toContain('sleep 5')
      expect(Math.abs((info?.startedAt ?? 0) - Date.now())).toBeLessThan(3_000)
      expect(await readProcessInfo(999_999)).toBeNull()
    } finally {
      child.kill('SIGKILL')
    }
  })
})


test('history previews settled chat turns as plain text and picks the newest available one', async () => {
  const manager = createJobManager({ home })
  const start = async (reply: string | null, parent?: JobRecord, exitCode = 0) => {
    const lines = reply === null ? [] : [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Earlier assistant update' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: reply }] } },
    ]
    const result = await manager.createJob({
      engine: 'claude', cwd: home, prompt: 'User message', label: 'Chat', purpose: 'chat',
      ...(parent && { parentJobId: parent.id, threadRoot: parent.threadRoot }),
    }, () => ({ cmd: process.execPath, args: ['-e', 'console.log(process.argv[1]); process.exit(Number(process.argv[2]))', lines.map(line => JSON.stringify(line)).join('\n'), String(exitCode)], env: {} }))
    if (!result.ok) throw new Error(result.error)
    return waitForStatus(manager, result.job.id)
  }
  const root = await start('Initial reply')
  const failed = await start(['# **Latest**', '', '- [reply](https://example.test/a_(b)) with `inline code`', '', '<div>Hidden HTML</div>', '', '~~~js', 'hiddenCode()', '~~~', '', 'word '.repeat(40)].join('\n'), root, 1)
  await start(null, failed)
  expect(failed.status).toBe('failed')
  const plain = 'Latest reply with inline code ' + 'word '.repeat(40)
  const preview = plain.slice(0, 159).trimEnd() + '…'
  const latestReplies = createLatestReplies(manager.logPath)
  expect(await latestReplies([root])).toEqual(new Map([[root.id, 'Initial reply']]))
  expect(await latestReplies([root, failed])).toEqual(new Map([[root.id, preview]]))
  const reloaded = createJobManager({ home })
  expect(buildHistory({ jobs: reloaded.listJobs(), terminals: [], ended: [], sessions: [], replies: await latestReplies(reloaded.listJobs()) })).toEqual([
    expect.objectContaining({ id: root.id, reply: preview }),
  ])
  expect(reloaded.listJobs().some(job => 'replyPreview' in job)).toBe(false)
})


test('a connected agent’s reply preview uses the final reply result instead of progress or errors', async () => {
  const progress = { type: 'assistant', message: { content: [{ type: 'text', text: 'Agent is responding…' }] } }
  const reply = { type: 'result', subtype: 'error', is_error: true, result: '**Partial reply**', replyResult: true }
  const diagnostic = { type: 'result', subtype: 'error', is_error: true, result: 'Provider connection closed' }
  const log = (...lines: unknown[]) => lines.map(line => JSON.stringify(line)).join('\n')
  expect(await replyPreviewFrom(log(progress, reply, diagnostic), 'custom-cli')).toBe('Partial reply')
  expect(await replyPreviewFrom(log(progress, diagnostic), 'custom-cli')).toBeUndefined()
})


test('reply previews keep emoji whole at the length limit', async () => {
  const reply = 'a'.repeat(158) + '😀'
  const log = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
  expect(await replyPreviewFrom(log(reply), 'claude')).toBe(reply)
  expect(await replyPreviewFrom(log(reply + ' beyond the limit'), 'claude')).toBe(reply + '…')
})
