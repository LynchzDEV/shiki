import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { maybeAutoReview } from '../server/auto-review'
import { createBotStore, type Bot } from '../server/bots'
import { createClaudeAccounts } from '../server/claude-accounts'
import { createJobManager, type JobManager, type JobRecord } from '../server/jobs'
import { realEngineResolver, type EngineResolver, type EngineResolverParams } from '../server/jobs-engine-iface'
import type { QuotaComposite } from '../server/quota'
import { DEFAULT_ROLES, type EngineRoles } from '../server/secrets'
import { initScratchGitRepo } from './support/scratch-git-repo'

const CODE_A = 'sk-ant-oat01-active-account-a-0123456789abcdef'
const CODE_B = 'sk-ant-oat01-pinned-account-b-0123456789abcdef'
const MISSING = 'Active Claude account a was removed. Switch accounts in Studio → Manage AIs or run shiki claude-accounts use.'
const SERVER_CREDENTIALS = { ANTHROPIC_API_KEY: 'sk-ant-api03-server', ANTHROPIC_AUTH_TOKEN: 'server-auth', ANTHROPIC_BASE_URL: 'https://example.invalid' }

let dir: string
let repo: string
const saved: Record<string, string | undefined> = {}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skd-active-account-'))
  repo = await realpath(await mkdtemp(join(homedir(), 'skd-active-account-repo-')))
  await initScratchGitRepo(repo)
  process.env.SKD_CONFIG_DIR = dir
  process.env.SKD_FAKE_ENGINES = '1'
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_FAKE_ENGINES
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await rm(dir, { recursive: true, force: true })
  await rm(repo, { recursive: true, force: true })
})

function withServerCredentials(): void {
  for (const [name, value] of Object.entries(SERVER_CREDENTIALS)) {
    saved[name] = process.env[name]
    process.env[name] = value
  }
}

async function activate(name: string, code = CODE_A): Promise<void> {
  const accounts = createClaudeAccounts(dir)
  await accounts.add(name, code)
  await accounts.use(name)
}

const bot = (id: string, engine: string): Bot => ({
  id, name: id, description: '', kind: 'general', ownerId: 'o', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine, model: null, allowedModels: [],
  instructions: '', starters: [], tools: { read: false, edit: false, web: false }, apps: [], projects: [], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
})

const capture = (calls: EngineResolverParams[]): EngineResolver => (params) => {
  calls.push(params)
  return { cmd: 'echo', args: ['ok'], env: {} }
}

const envProbe = (expected: string): EngineResolver => async (params) => ({
  ...(await realEngineResolver(params)),
  cmd: '/bin/sh',
  args: ['-c', `[ "$CLAUDE_CODE_OAUTH_TOKEN" = "${expected}" ] && echo token-match:true || echo token-match:false; env | cut -d= -f1 | grep '^ANTHROPIC_' || echo no-anthropic`],
  stdin: undefined,
  control: undefined,
})

async function finishedLog(manager: JobManager, id: string): Promise<string> {
  const deadline = Date.now() + 5000
  while (manager.getJob(id)?.status === 'running') {
    if (Date.now() > deadline) throw new Error('job did not finish')
    await Bun.sleep(20)
  }
  return readFile(manager.logPath(id), 'utf8')
}

describe('jobs pick up the active account', () => {
  test('a plain job, a Shiki chat, a workflow step and a review on Claude all carry it', async () => {
    await activate('a')
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    const plain = { engine: 'claude', cwd: repo, prompt: 'hi', label: 'Job' }
    for (const params of [plain, { ...plain, purpose: 'chat' as const }, { ...plain, workflowRunId: 'run-1' }, { ...plain, reviewOf: 'job-0' }]) {
      const created = await manager.createJob(params, capture(calls))
      expect(created.ok).toBe(true)
    }
    expect(calls.map(call => call.activeClaudeAccount)).toEqual(['a', 'a', 'a', 'a'])
  })

  test('GLM and Codex never get it', async () => {
    await activate('a')
    const calls: EngineResolverParams[] = []
    const manager = createJobManager()
    for (const engine of ['glm', 'codex']) await manager.createJob({ engine, cwd: repo, prompt: 'hi', label: 'Job' }, capture(calls))
    expect(calls.map(call => call.activeClaudeAccount)).toEqual([undefined, undefined])
  })

  test('a bot pinned to another account keeps its own', async () => {
    await createClaudeAccounts(dir).add('b', CODE_B)
    await activate('a')
    await createBotStore().save(bot('b-bot', 'claude:b'))
    const calls: EngineResolverParams[] = []
    const created = await createJobManager().createJob({ purpose: 'chat', bot: 'b-bot', engine: 'claude:b', cwd: repo, prompt: 'hi', label: 'Chat' }, capture(calls))
    expect(created.ok).toBe(true)
    expect(calls[0]).toMatchObject({ engine: 'claude', claudeAccount: 'b' })
    expect(calls[0]?.activeClaudeAccount).toBeUndefined()
  })

  test('on main nothing changes', async () => {
    await createClaudeAccounts(dir).add('a', CODE_A)
    const calls: EngineResolverParams[] = []
    await createJobManager().createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: 'Job' }, capture(calls))
    expect('activeClaudeAccount' in calls[0]!).toBe(false)
  })

  test('a job request can’t name the active account itself', async () => {
    await createClaudeAccounts(dir).add('a', CODE_A)
    const calls: EngineResolverParams[] = []
    const asked = { engine: 'claude', cwd: repo, prompt: 'hi', label: 'Job', activeClaudeAccount: 'a' }
    await createJobManager().createJob(asked as Parameters<JobManager['createJob']>[0], capture(calls))
    expect(calls[0]?.activeClaudeAccount).toBeUndefined()
  })

  test('a removed active account stops the job with a clear message', async () => {
    await writeFile(join(dir, 'claude-accounts.json'), JSON.stringify({ accounts: {}, active: 'a', retired: [] }))
    const created = await createJobManager().createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: 'Job' }, realEngineResolver)
    expect(created).toEqual({ ok: false, status: 409, error: MISSING, code: 'active-account-missing' })
  })
})

describe('resolver with the active account', () => {
  test('runs on the account’s code and drops the other Claude credentials', async () => {
    await activate('a')
    withServerCredentials()
    const spawn = await realEngineResolver({ engine: 'claude', prompt: 'hi', activeClaudeAccount: 'a' })
    expect(spawn.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(CODE_A)
    for (const name of Object.keys(SERVER_CREDENTIALS)) expect(spawn.env[name]).toBeUndefined()
  })

  test('a missing account fails instead of using the main login', async () => {
    await expect(realEngineResolver({ engine: 'claude', prompt: 'hi', activeClaudeAccount: 'a' })).rejects.toThrow(MISSING)
  })
})

describe('the spawned process sees only the account’s code', () => {
  test('a plain job on the active account', async () => {
    await activate('a')
    withServerCredentials()
    const manager = createJobManager()
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: 'Job' }, envProbe(CODE_A))
    if (!created.ok) throw new Error(created.error)
    const log = await finishedLog(manager, created.job.id)
    expect(log).toContain('token-match:true')
    expect(log).toContain('no-anthropic')
  })

  test('a chat with a bot pinned to its account', async () => {
    await createClaudeAccounts(dir).add('b', CODE_B)
    await createBotStore().save(bot('b-bot', 'claude:b'))
    withServerCredentials()
    saved.SKD_FAKE_CHAT_BRIDGE = process.env.SKD_FAKE_CHAT_BRIDGE
    process.env.SKD_FAKE_CHAT_BRIDGE = '1'
    const manager = createJobManager()
    const created = await manager.createJob({ purpose: 'chat', bot: 'b-bot', engine: 'claude:b', cwd: repo, prompt: 'hi', label: 'Chat' }, envProbe(CODE_B))
    if (!created.ok) throw new Error(created.error)
    const log = await finishedLog(manager, created.job.id)
    expect(log).toContain('token-match:true')
    expect(log).toContain('no-anthropic')
  })

  test('on main the server’s own credentials stay', async () => {
    withServerCredentials()
    const manager = createJobManager()
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: 'Job' }, envProbe(CODE_A))
    if (!created.ok) throw new Error(created.error)
    expect(await finishedLog(manager, created.job.id)).toContain('ANTHROPIC_API_KEY')
  })
})

describe('auto-review on Claude', () => {
  const quotaDown = { claude: { available: false, reason: 'claude limit reached' } } as unknown as QuotaComposite
  const roles: EngineRoles = { ...DEFAULT_ROLES, review: { engine: 'claude', model: null } }
  const source = (): JobRecord => ({
    id: 'glm-1', engine: roles.execute.engine, cwd: repo, label: 'ticket', prompt: 'implement', pid: 1, status: 'done', startedAt: 1, endedAt: 2, exitCode: 0,
    diffStat: '1 file changed', reviewedAt: null, sessionId: null, parentJobId: null, threadRoot: 'glm-1', terminalId: null, reviewOf: null, model: null,
  } as JobRecord)
  const review = (manager: JobManager, log: string[]) =>
    maybeAutoReview(source(), manager, { resolver: envProbe(CODE_A), roles: async () => roles, autoReview: async () => true, probeQuota: async () => quotaDown, log: line => log.push(line) })

  test('a named active account reviews even when the main login’s quota is out', async () => {
    await activate('a')
    const manager = createJobManager()
    await review(manager, [])
    const started = manager.listJobs().find(job => job.reviewOf === 'glm-1')
    expect(started).toBeDefined()
    expect(await finishedLog(manager, started!.id)).toContain('token-match:true')
  })

  test('on main the quota check stays', async () => {
    const manager = createJobManager()
    const log: string[] = []
    await review(manager, log)
    expect(manager.listJobs()).toEqual([])
    expect(log[0]).toContain('claude limit reached')
  })

  test('a missing active account skips the review', async () => {
    await writeFile(join(dir, 'claude-accounts.json'), JSON.stringify({ accounts: {}, active: 'a', retired: [] }))
    const manager = createJobManager()
    const log: string[] = []
    await review(manager, log)
    expect(manager.listJobs()).toEqual([])
    expect(log[0]).toContain('active Claude account a is missing')
  })
})

describe('pinned bot status', () => {
  test('a pinned bot’s account shows the same whichever account is active', async () => {
    const { engineStatus } = await import('../server/bot-validation')
    await createClaudeAccounts(dir).add('b', CODE_B)
    const before = (await engineStatus())
    const pinned = before('claude:b')
    const removed = before('claude:c')
    await activate('a')
    const after = await engineStatus()
    expect(after('claude:b')).toEqual(pinned)
    expect(after('claude:b').name).toBe('Claude · b')
    expect(after('claude:c')).toEqual(removed)
    expect(after('claude:c').signedIn).toBe(false)
  })
})

describe('job metadata read from worker output', () => {
  const printing = (lines: unknown[]): EngineResolver => () => ({
    cmd: '/bin/sh',
    args: ['-c', `printf '%s\\n' ${lines.map(line => `'${JSON.stringify(line)}'`).join(' ')}`],
    env: {},
  })

  test('never keeps a stored account code in the session id, last tool or a permission notice', async () => {
    await activate('a')
    const notices: Array<{ title: string; body: string }> = []
    const manager = createJobManager({ onPermissionRequest: (_record, request) => notices.push(request) })
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: 'Job' }, printing([
      { type: 'system', session_id: CODE_A },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: `Run ${CODE_A}`, input: {} }] } },
      { type: 'skd_permission_request', requestId: 'r1', title: `Allow ${CODE_A}?`, input: { command: `echo ${CODE_A}` } },
      { type: 'skd_permission_request', requestId: `id-${CODE_A}`, title: 'Allow?', input: { command: 'ls' } },
    ]))
    if (!created.ok) throw new Error(created.error)
    await finishedLog(manager, created.job.id)
    await Bun.sleep(50)
    const record = manager.getJob(created.job.id)!
    expect(JSON.stringify(record)).not.toContain(CODE_A)
    expect(record.sessionId).toBeNull()
    expect(notices).toHaveLength(1)
    expect(JSON.stringify(notices)).not.toContain(CODE_A)
  })

  test('keeps an ordinary session id', async () => {
    await activate('a')
    const manager = createJobManager()
    const created = await manager.createJob({ engine: 'claude', cwd: repo, prompt: 'hi', label: 'Job' }, printing([{ type: 'system', session_id: 'f1c2d3e4-0000-4000-8000-000000000001' }]))
    if (!created.ok) throw new Error(created.error)
    await finishedLog(manager, created.job.id)
    await Bun.sleep(50)
    expect(manager.getJob(created.job.id)?.sessionId).toBe('f1c2d3e4-0000-4000-8000-000000000001')
  })
})
