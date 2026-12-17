import { afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBotStore, SHIKIDAN_BOT, type Bot } from '../server/bots'
import { createClaudeAccounts } from '../server/claude-accounts'
import { createJobManager, type JobManager } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { createWorkflowRunner, type WorkflowRun, type WorkflowRunner } from '../server/workflow-runner'
import { botStartable } from '../server/routes/studio'
import type { Principal } from '../server/gate'
import { createWorkflowStore, validateWorkflow, workflowSchema, type Workflow } from '../server/workflows'
import { sweepHomeScratch } from './support/home-scratch'
import { initScratchGitRepo } from './support/scratch-git-repo'

let dir: string, repo: string, manager: JobManager, runner: WorkflowRunner
let seen: EngineResolverParams[]
const report = JSON.stringify({ type: 'result', result: `SKD_RESULT ${JSON.stringify({ outcome: 'pass', summary: 'done', evidence: ['fixture'] })}` })
const resolver: EngineResolver = params => { seen.push(params); return { cmd: '/bin/echo', args: [report], env: {} } }

beforeAll(sweepHomeScratch)
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mc-bot-steps-'))
  repo = await mkdtemp(join(homedir(), 'mc-bot-steps-repo-'))
  process.env.SKD_CONFIG_DIR = dir
  seen = []
  await initScratchGitRepo(repo)
})
afterEach(async () => {
  for (const job of manager?.listJobs() ?? []) if (job.status === 'running') await manager.killJob(job.id)
  delete process.env.SKD_CONFIG_DIR
  await rm(dir, { recursive: true, force: true })
  await rm(repo, { recursive: true, force: true })
})

const bot = (overrides: Partial<Bot> = {}): Bot => ({ ...SHIKIDAN_BOT, id: 'reviewer', name: 'Reviewer', kind: 'general', ownerId: 'o', engine: 'claude', engines: ['claude', 'codex'], model: 'opus', instructions: 'Review like a skeptic.', ...overrides })
const oneStep = (agent: Workflow['nodes'][number]['agent']): Workflow => workflowSchema.parse({ id: 'one', name: 'One', entry: 'only', nodes: [{ id: 'only', title: 'Only', kind: 'task', agent, instructions: 'Say hello.' }], edges: [] })

async function build() {
  const store = createWorkflowStore(dir)
  manager = createJobManager({ onJobSettled: job => { void runner.onJobSettled(job) }, botStepEngine: (id, node, engine) => runner.botStepEngine(id, node, engine) })
  runner = createWorkflowRunner({ manager, resolver, store, base: dir, requireApproval: async () => false })
  return store
}
async function runOne(agent: Workflow['nodes'][number]['agent']): Promise<WorkflowRun> {
  await build()
  const run = await runner.start({ graph: oneStep(agent), cwd: repo, request: 'Greet', label: 'bot step' }, { startedByUser: true })
  for (let i = 0; i < 200; i++) {
    const current = runner.get(run.id)!
    if (current.status !== 'running') return current
    await Bun.sleep(20)
  }
  throw new Error('Run did not settle')
}

test('a bot step runs on the bot\'s default AI with the bot\'s model', async () => {
  await createBotStore(dir).save(bot())
  const run = await runOne({ role: 'execute', bot: 'reviewer' })
  expect(run.status).toBe('done')
  expect(run.agents.only).toMatchObject({ engine: 'claude', model: 'opus', bot: { id: 'reviewer', name: 'Reviewer' } })
  expect(seen.at(-1)).toMatchObject({ engine: 'claude', model: 'opus' })
})

test('a bot step on another AI of the bot uses that AI and not the bot\'s model', async () => {
  await createBotStore(dir).save(bot())
  const run = await runOne({ role: 'execute', bot: 'reviewer', engine: 'codex' })
  expect(run.agents.only).toMatchObject({ engine: 'codex', model: null })
  expect(seen.at(-1)!.engine).toBe('codex')
})

test('the step prompt starts with the bot\'s name and instructions', async () => {
  await createBotStore(dir).save(bot())
  const run = await runOne({ role: 'execute', bot: 'reviewer' })
  const prompt = run.attempts[0]!.prompt
  expect(prompt).toContain('You are Reviewer.')
  expect(prompt).toContain('Review like a skeptic.')
  expect(prompt.indexOf('Review like a skeptic.')).toBeLessThan(prompt.indexOf('Say hello.'))
})

test('a run keeps the bot as it was when the run started', async () => {
  const store = createBotStore(dir)
  await store.save(bot())
  const run = await runOne({ role: 'execute', bot: 'reviewer' })
  await store.save(bot({ instructions: 'Changed later.' }))
  expect(runner.get(run.id)!.agents.only!.bot!.instructions).toBe('Review like a skeptic.')
})

test('an AI that is not on the bot\'s list refuses the run', async () => {
  await createBotStore(dir).save(bot())
  await build()
  await expect(runner.start({ graph: oneStep({ role: 'execute', bot: 'reviewer', engine: 'glm' }), cwd: repo, request: 'Greet', label: 'x' }, { startedByUser: true })).rejects.toThrow('glm is not one of Reviewer')
})

test('a removed bot refuses the run', async () => {
  await build()
  await expect(runner.start({ graph: oneStep({ role: 'execute', bot: 'gone' }), cwd: repo, request: 'Greet', label: 'x' }, { startedByUser: true })).rejects.toThrow('Only: bot "gone" is missing or unavailable')
})

test('Shiki takes any signed-in AI and defaults to claude', async () => {
  process.env.SKD_FAKE_ENGINES = '1'
  try {
    const run = await runOne({ role: 'execute', bot: 'shikidan', engine: 'glm' })
    expect(run.agents.only).toMatchObject({ engine: 'glm', bot: { id: 'shikidan', name: 'Shiki' } })
    const fallback = await runOne({ role: 'execute', bot: 'shikidan' })
    expect(fallback.agents.only!.engine).toBe('claude')
  } finally { delete process.env.SKD_FAKE_ENGINES }
})

test('a named Claude account on the bot\'s list runs the step job, and a plain step may not', async () => {
  await createClaudeAccounts(dir).add('work', 'sk-ant-oat01-work-account-0123456789abcdef')
  await createBotStore(dir).save(bot({ engine: 'claude:work', engines: ['claude:work', 'codex'] }))
  const run = await runOne({ role: 'execute', bot: 'reviewer' })
  expect(run.status).toBe('done')
  expect(run.agents.only!.engine).toBe('claude:work')
  expect(seen.at(-1)).toMatchObject({ engine: 'claude', claudeAccount: 'work' })
  expect(manager.listJobs().at(-1)!.ranOn).toBe('claude:work')
  const plain = await manager.createJob({ engine: 'claude:work', cwd: repo, label: 'plain', prompt: 'x', workflowRunId: run.id, workflowNodeId: 'other' }, resolver)
  expect(plain).toMatchObject({ ok: false, status: 400 })
})

test('a plain workflow step on a Claude account is still refused', async () => {
  await createClaudeAccounts(dir).add('work', 'sk-ant-oat01-work-account-0123456789abcdef')
  await build()
  const refused = await manager.createJob({ engine: 'claude:work', cwd: repo, label: 'plain', prompt: 'x', workflowRunId: 'r', workflowNodeId: 'only' }, resolver)
  expect(refused).toMatchObject({ ok: false, status: 400 })
})

test('a bot step that cannot start tries the bot\'s other AIs first', async () => {
  await createBotStore(dir).save(bot({ engines: ['glm', 'codex', 'claude'], engine: 'glm', model: null }))
  const store = createWorkflowStore(dir)
  manager = createJobManager({ onJobSettled: job => { void runner.onJobSettled(job) } })
  runner = createWorkflowRunner({ manager, resolver, store, base: dir, requireApproval: async () => false, availability: async ({ engine }) => engine === 'glm' ? { reason: 'glm is down', until: null } : null })
  const run = await runner.start({ graph: oneStep({ role: 'execute', bot: 'reviewer' }), cwd: repo, request: 'Greet', label: 'x' }, { startedByUser: true })
  for (let i = 0; i < 200 && runner.get(run.id)!.status === 'running'; i++) await Bun.sleep(20)
  const done = runner.get(run.id)!
  expect(done.agents.only).toMatchObject({ engine: 'codex', bot: { name: 'Reviewer' }, swappedFrom: { engine: 'glm' } })
})

test('an In Session step or a join cannot have a bot', () => {
  const session = oneStep({ role: 'plan', bot: 'reviewer', engine: 'session' })
  session.nodes[0]!.kind = 'plan'
  expect(validateWorkflow(session)).toContain('Only: an In Session step cannot be done by a bot')
  const join = workflowSchema.parse({ id: 'j', name: 'J', entry: 'a', nodes: [
    { id: 'a', title: 'A', instructions: 'a' }, { id: 'b', title: 'B', instructions: 'b' }, { id: 'c', title: 'C', instructions: 'c' },
    { id: 'j', title: 'Join', kind: 'join', agent: { role: 'execute', bot: 'reviewer' }, instructions: 'j' },
  ], edges: [{ source: 'a', target: 'b', outcome: 'pass' }, { source: 'a', target: 'c', outcome: 'pass' }, { source: 'b', target: 'j', outcome: 'pass' }, { source: 'c', target: 'j', outcome: 'pass' }] })
  expect(validateWorkflow(join)).toContain('Join: a join runs no agent')
})

test('a Claude account name is a valid step AI', () => {
  expect(validateWorkflow(oneStep({ role: 'execute', bot: 'reviewer', engine: 'claude:work' }))).toEqual([])
})


test('a Claude account without a bot is a validation error', () => {
  expect(validateWorkflow(oneStep({ role: 'execute', engine: 'claude:work' }))).toEqual(['Only: a Claude account can only be used through a bot that lists it'])
})

test('a bot on a removed Claude account refuses a new run with a clear message', async () => {
  const accounts = createClaudeAccounts(dir)
  await accounts.add('work', 'sk-ant-oat01-work-account-0123456789abcdef')
  await createBotStore(dir).save(bot({ engine: 'claude:work', engines: ['claude:work', 'codex'] }))
  expect((await runOne({ role: 'execute', bot: 'reviewer', engine: 'claude:work' })).status).toBe('done')
  const start = () => runner.start({ graph: oneStep({ role: 'execute', bot: 'reviewer', engine: 'claude:work' }), cwd: repo, request: 'Greet', label: 'x' }, { startedByUser: true })
  await accounts.remove('work')
  await expect(start()).rejects.toThrow('Only: Claude account work was removed, so Reviewer cannot run here. Pick another AI for the step or the bot.')
})

const person = (role: Principal['role'], userId: string): Principal => ({ via: 'session', role, userId, user: null, sessionId: null, turn: null, chatId: null })
const startAs = (principal: Principal, agent: Workflow['nodes'][number]['agent']) => runner.start({ graph: oneStep(agent), cwd: repo, request: 'Greet', label: 'x' }, { startedByUser: true, canUseBot: botStartable(principal) })

test('a run start refuses another person\'s personal bot and accepts your own', async () => {
  const store = createBotStore(dir)
  await store.save(bot({ id: 'preset', kind: 'preset', roles: ['dev'] }))
  await store.save(bot({ id: 'mine', kind: 'personal', ownerId: 'u1', presetId: 'preset', roles: [] }))
  await build()
  await expect(startAs(person('dev', 'u2'), { role: 'execute', bot: 'mine' })).rejects.toThrow('Only: bot "mine" is missing or unavailable')
  expect((await startAs(person('dev', 'u1'), { role: 'execute', bot: 'mine' })).id).toBeTruthy()
})

test('a preset not shared with the starter\'s role is refused', async () => {
  await createBotStore(dir).save(bot({ id: 'devs', kind: 'general', roles: ['dev'] }))
  await build()
  await expect(startAs(person('biz', 'u3'), { role: 'execute', bot: 'devs' })).rejects.toThrow('bot "devs" is missing or unavailable')
})

test('Shiki does not unlock a named Claude account', async () => {
  await createClaudeAccounts(dir).add('work', 'sk-ant-oat01-work-account-0123456789abcdef')
  await build()
  await expect(runner.start({ graph: oneStep({ role: 'execute', bot: 'shikidan', engine: 'claude:work' }), cwd: repo, request: 'Greet', label: 'x' }, { startedByUser: true })).rejects.toThrow('claude:work is not one of Shiki')
})
