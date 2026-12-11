import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  DEFAULT_COLS,
  MAX_TITLE_LENGTH,
  MAX_DIMENSION,
  clampDimension,
  createRingBuffer,
  createTerminalRegistry,
  pushToRingBuffer,
  replayRingBuffer,
  terminalArgs,
  terminalInstructions,
  type TerminalRegistry,
} from '../server/terminals'
import { flowDesignRules } from '../server/flow-design'
import { createTerminalLog } from '../server/terminal-log'
import { OPEN_ELSEWHERE } from '../server/terminals'
import { initScratchGitRepo } from './support/scratch-git-repo'
import { createClaudeAccounts } from '../server/claude-accounts'
import { createWorkflowStore, defaultWorkflow } from '../server/workflows'
import { createBotStore } from '../server/bots'
import type { JobRecord } from '../server/jobs'
import { terminalLinkOf } from '../server/ownership'
import { CLOSE_SIGNED_OUT, terminalsRoutes } from '../server/routes/terminals'
import { readPolicy } from '../server/tool-policy'
import { projectSlug } from '../server/transcripts'
import { holdReads } from './support/fifo-hold'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

let configDir: string
let repo: string
let plain: string
let registry: TerminalRegistry

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-terminals-config-'))
  process.env.SKD_CONFIG_DIR = configDir
  process.env.SKD_FAKE_ENGINES = '1'

  repo = await mkdtemp(join(homedir(), 'skd-terminals-scratch-'))
  await initScratchGitRepo(repo)
  plain = await mkdtemp(join(homedir(), 'skd-terminals-plain-'))

  registry = createTerminalRegistry()
})

afterEach(async () => {
  registry.shutdown()
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_FAKE_ENGINES
  delete process.env.SKD_PORT
  await rm(configDir, { recursive: true, force: true })
  await rm(repo, { recursive: true, force: true })
  await rm(plain, { recursive: true, force: true })
})

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met within timeout')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

test('terminals independently pin default or custom workflows and inherit their own service address', async () => {
  process.env.SKD_PORT = '7778'
  const store = createWorkflowStore()
  const custom = await store.save({ ...defaultWorkflow(), id: 'research', name: 'Research workflow' })
  const standard = await registry.createTerminal({ engine: 'claude', cwd: repo })
  const chosen = await registry.createTerminal({ engine: 'claude', cwd: repo, workflowId: custom.id, revision: custom.revision })
  if (!standard.ok || !chosen.ok) throw new Error('Could not open fixture terminals')
  expect(standard.terminal.workflow).toMatchObject({ id: 'default', selectedDefault: true })
  expect(chosen.terminal.workflow).toMatchObject({ id: custom.id, revision: custom.revision, selectedDefault: false })
  const changed = await store.save({ ...custom, name: 'Changed research workflow' }, custom.revision)
  await store.setDefault(changed.id, changed.revision)
  const nextDefault = await registry.createTerminal({ engine: 'claude', cwd: repo })
  const originalDefault = await registry.createTerminal({ engine: 'claude', cwd: repo, workflowId: 'default' })
  if (!nextDefault.ok || !originalDefault.ok) throw new Error('Could not open fixture terminals')
  expect(nextDefault.terminal.workflow).toMatchObject({ id: changed.id, revision: changed.revision, selectedDefault: true })
  expect(originalDefault.terminal.workflow?.id).toBe('default')
  expect(registry.get(chosen.terminal.id)?.workflow?.revision).toBe(custom.revision)
  expect(registry.get(standard.terminal.id)?.workflow?.id).toBe('default')
  registry.write(chosen.terminal.id, 'printf "__SKD_ENV__%s\\n" "$SKD_URL|$SKD_WORKFLOW_ID|$SKD_WORKFLOW_REVISION|$SKD_CONFIG_DIR"\r')
  await waitFor(() => registry.replay(chosen.terminal.id).includes(`__SKD_ENV__http://127.0.0.1:7778|research|${custom.revision}|${configDir}`))
  const count = registry.list().length
  expect((await registry.createTerminal({ engine: 'claude', cwd: repo, workflowId: 'missing' })).ok).toBe(false)
  expect(registry.list()).toHaveLength(count)
})

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('clampDimension', () => {
  test('falls back for non-numeric input and clamps to the allowed range', () => {
    expect(clampDimension('80', DEFAULT_COLS)).toBe(DEFAULT_COLS)
    expect(clampDimension(Number.NaN, DEFAULT_COLS)).toBe(DEFAULT_COLS)
    expect(clampDimension(0, DEFAULT_COLS)).toBe(1)
    expect(clampDimension(99999, DEFAULT_COLS)).toBe(MAX_DIMENSION)
    expect(clampDimension(120.4, DEFAULT_COLS)).toBe(120)
  })
})

describe('terminalArgs', () => {
  test('no flags without a model or resume target', () => {
    expect(terminalArgs('claude', undefined, undefined)).toEqual([])
    expect(terminalArgs('claude', undefined, undefined, 'sid-1')).toEqual(['--session-id', 'sid-1'])
    expect(terminalArgs('glm', 'glm-5', undefined, 'sid-2')).toEqual(['--session-id', 'sid-2', '--model', 'glm-5'])
    expect(terminalArgs('codex', undefined, undefined, 'ignored')).toEqual(['--dangerously-bypass-approvals-and-sandbox'])
  })

  test('resume flag comes before the model flag', () => {
    expect(terminalArgs('claude', 'opus', 'abc')).toEqual(['--resume', 'abc', '--model', 'opus'])
    expect(terminalArgs('claude', 'opus', 'abc', 'abc')).toEqual(['--resume', 'abc', '--model', 'opus'])
    expect(terminalArgs('claude', 'opus', 'abc', 'abc', 'Use this terminal’s workflow')).toEqual(['--resume', 'abc', '--model', 'opus', '--append-system-prompt', 'Use this terminal’s workflow'])
  })

  test('codex bypasses approvals and sandboxing and keeps its -m form', () => {
    expect(terminalArgs('codex', undefined, undefined)).toEqual(['--dangerously-bypass-approvals-and-sandbox'])
    expect(terminalArgs('codex', 'x', undefined)).toEqual(['--dangerously-bypass-approvals-and-sandbox', '-m', 'x'])
    const instructions = 'Workflow "Default"\nUse the selected version'
    expect(terminalArgs('codex', 'x', undefined, undefined, instructions)).toEqual(['--dangerously-bypass-approvals-and-sandbox', '-m', 'x', '-c', `developer_instructions=${JSON.stringify(instructions)}`])
  })
})

describe('createTerminal cwd validation', () => {
  test('rejects a cwd outside $HOME', async () => {
    const result = await registry.createTerminal({ engine: 'claude', cwd: '/tmp' })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('unreachable')
    expect(result.status).toBe(400)
    expect(result.error).toBe('cwd must be under $HOME')
  })

  test('accepts a non-git directory (terminals need no repo)', async () => {
    const result = await registry.createTerminal({ engine: 'claude', cwd: plain })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('unreachable')
    registry.kill(result.terminal.id)
  })

  test('rejects a cwd that does not exist', async () => {
    const result = await registry.createTerminal({ engine: 'claude', cwd: join(repo, 'nope') })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('unreachable')
    expect(result.error).toBe('cwd does not exist')
  })

  test('rejects an unknown engine', async () => {
    const result = await registry.createTerminal({ engine: 'nonsense', cwd: repo })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('unreachable')
    expect(result.error).toBe('unknown engine')
  })
})

describe('registry lifecycle over a real pty', () => {
  test('spawns, echoes a written command into the ring buffer, then kills the process', async () => {
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo, cols: 100, rows: 30 })
    expect(created.ok).toBe(true)
    if (!created.ok) throw new Error('unreachable')

    const { id, pid, engine, cwd, title } = created.terminal
    expect(engine).toBe('claude')
    expect(cwd).toBe(repo)
    expect(title.startsWith('CLAUDE · ')).toBe(true)
    expect(pid).toBeGreaterThan(0)
    expect(registry.list().map((entry) => entry.id)).toEqual([id])
    expect(registry.get(id)?.pid).toBe(pid)

    expect(registry.write(id, 'echo ring-buffer-hi\n')).toBe(true)
    await waitFor(() => registry.replay(id).includes('ring-buffer-hi'))
    expect(registry.replay(id)).toContain('ring-buffer-hi')

    expect(registry.kill(id)).toBe(true)
    await waitFor(() => !processAlive(pid))
    expect(processAlive(pid)).toBe(false)
    expect(registry.get(id)).toBeUndefined()
    expect(registry.list()).toEqual([])
  })

  test('drops the session from the registry when the shell exits on its own', async () => {
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo })
    if (!created.ok) throw new Error('unreachable')
    registry.write(created.terminal.id, 'exit\n')
    await waitFor(() => registry.get(created.terminal.id) === undefined)
    expect(registry.list()).toEqual([])
  })

  test('resize applies to the pty as seen by stty inside the session', async () => {
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo, cols: 80, rows: 24 })
    if (!created.ok) throw new Error('unreachable')
    const { id } = created.terminal

    expect(registry.resize(id, 132, 43)).toBe(true)
    registry.write(id, 'stty size\n')
    await waitFor(() => registry.replay(id).includes('43 132'))
    expect(registry.replay(id)).toContain('43 132')
  })

  test('subscribers receive live output and stop after unsubscribing', async () => {
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo })
    if (!created.ok) throw new Error('unreachable')
    const { id } = created.terminal

    let seen = ''
    const unsubscribe = registry.subscribe(id, (chunk) => {
      seen += chunk
    })
    registry.write(id, 'echo live-subscriber\n')
    await waitFor(() => seen.includes('live-subscriber'))

    unsubscribe()
    const frozen = seen
    registry.write(id, 'echo after-unsubscribe\n')
    await waitFor(() => registry.replay(id).includes('after-unsubscribe'))
    expect(seen).toBe(frozen)
  })

  test('close listeners fire once when the shell exits and again on kill', async () => {
    const exited = await registry.createTerminal({ engine: 'claude', cwd: repo })
    if (!exited.ok) throw new Error('unreachable')
    let exitClosed = 0
    registry.subscribe(
      exited.terminal.id,
      () => {},
      () => {
        exitClosed += 1
      },
    )
    registry.write(exited.terminal.id, 'exit\n')
    await waitFor(() => exitClosed === 1)

    const killed = await registry.createTerminal({ engine: 'claude', cwd: repo })
    if (!killed.ok) throw new Error('unreachable')
    let killClosed = 0
    registry.subscribe(
      killed.terminal.id,
      () => {},
      () => {
        killClosed += 1
      },
    )
    registry.kill(killed.terminal.id)
    expect(killClosed).toBe(1)
  })

  test('rename replaces the title and rejects blank, oversized, or unknown targets', async () => {
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo })
    if (!created.ok) throw new Error('spawn failed')
    const id = created.terminal.id

    expect(registry.rename(id, '  api worktree  ')).toBe(true)
    expect(registry.get(id)?.title).toBe('api worktree')
    expect(registry.rename(id, '   ')).toBe(false)
    expect(registry.rename(id, 'x'.repeat(MAX_TITLE_LENGTH + 1))).toBe(false)
    expect(registry.get(id)?.title).toBe('api worktree')
    expect(registry.rename('missing', 'anything')).toBe(false)
    registry.kill(id)
  })

  test('remove ends a live terminal and marks it removed in the log; an ended one is only marked; unknown ids are refused', async () => {
    const log = createTerminalLog(join(configDir, 'terminals.jsonl'))
    const logged = createTerminalRegistry({ log })
    const live = await logged.createTerminal({ engine: 'claude', cwd: repo })
    const ended = await logged.createTerminal({ engine: 'claude', cwd: repo })
    if (!live.ok || !ended.ok) throw new Error('spawn failed')
    logged.kill(ended.terminal.id)

    expect(logged.remove(live.terminal.id)).toBe(true)
    expect(logged.remove(ended.terminal.id)).toBe(true)
    expect(logged.remove('missing')).toBe(false)
    expect(logged.list()).toEqual([])
    expect(log.list().map(entry => [entry.id, entry.endedAt !== null, typeof entry.dismissedAt])).toEqual([[live.terminal.id, true, 'number'], [ended.terminal.id, true, 'number']])
  })

  describe('automatic names', () => {
    const ownConfigDir = process.env.CLAUDE_CONFIG_DIR
    beforeEach(() => { process.env.CLAUDE_CONFIG_DIR = join(configDir, 'claude') })
    afterEach(() => {
      if (ownConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = ownConfigDir
    })
    const userLine = (content: string): string => JSON.stringify({ type: 'user', entrypoint: 'cli', cwd: repo, message: { role: 'user', content }, timestamp: '2026-10-11T00:00:00.000Z' })
    const writeTranscript = async (id: string, lines: string[]): Promise<void> => {
      const path = await registry.transcriptPath(id)
      if (path === null) throw new Error('no transcript path')
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, `${lines.join('\n')}\n`)
    }
    test('transcripts are written under the test config, never the real ~/.claude', async () => {
      const id = await open()
      expect(await registry.transcriptPath(id)).toStartWith(join(configDir, 'claude', 'projects'))
      registry.kill(id)
    })

    const open = async (title?: string): Promise<string> => {
      const created = await registry.createTerminal({ engine: 'claude', cwd: repo, ...(title === undefined ? {} : { title }) })
      if (!created.ok) throw new Error('spawn failed')
      return created.terminal.id
    }

    test('an unnamed terminal takes its first prompt as its name, collapsed and cut to the title limit', async () => {
      const id = await open()
      const before = registry.get(id)?.title
      await registry.refreshTitles()
      expect(registry.get(id)?.title).toBe(before)
      await writeTranscript(id, [userLine(`fix the   export\nbutton ${'x'.repeat(80)}`)])
      await registry.refreshTitles()
      expect(registry.get(id)?.title).toBe(`fix the export button ${'x'.repeat(MAX_TITLE_LENGTH - 'fix the export button '.length)}`)
      registry.kill(id)
    })

    test("Claude's own session title wins over the first prompt", async () => {
      const id = await open()
      await writeTranscript(id, [JSON.stringify({ type: 'ai-title', aiTitle: 'export-button-fix' }), userLine('fix the export button')])
      await registry.refreshTitles()
      expect(registry.get(id)?.title).toBe('export-button-fix')
      registry.kill(id)
    })

    test('a name given at launch or by a rename is never replaced, and an automatic name is set only once', async () => {
      const given = await open('deploy box')
      const renamed = await open()
      const named = await open()
      registry.rename(renamed, 'mine')
      for (const id of [given, renamed, named]) await writeTranscript(id, [userLine('first ask')])
      await registry.refreshTitles()
      await writeTranscript(named, [userLine('another ask')])
      await registry.refreshTitles()
      expect([given, renamed, named].map(id => registry.get(id)?.title)).toEqual(['deploy box', 'mine', 'first ask'])
      for (const id of [given, renamed, named]) registry.kill(id)
    })
  })

  test('write, resize, kill, replay and subscribe are no-ops for unknown ids', () => {
    expect(registry.write('missing', 'x')).toBe(false)
    expect(registry.resize('missing', 80, 24)).toBe(false)
    expect(registry.kill('missing')).toBe(false)
    expect(registry.replay('missing')).toBe('')
    expect(() => registry.subscribe('missing', () => {})()).not.toThrow()
  })
})

describe('ring buffer byte-exact trimming', () => {
  const GLYPH = '─' // U+2500, 3 bytes in UTF-8, 1 UTF-16 code unit

  test('trims to an exact byte count when the boundary lands on a character edge', () => {
    const buffer = createRingBuffer()
    pushToRingBuffer(buffer, GLYPH.repeat(5), 9)
    const replayed = replayRingBuffer(buffer)
    expect(replayed).toBe(GLYPH.repeat(3))
    expect(Buffer.byteLength(replayed, 'utf-8')).toBe(9)
  })

  test('a mid-character boundary yields one lossy leading replacement char, never a blanked replay', () => {
    const buffer = createRingBuffer()
    pushToRingBuffer(buffer, GLYPH.repeat(5), 10)
    const replayed = replayRingBuffer(buffer)
    expect(replayed).toBe(`�${GLYPH.repeat(3)}`)
    expect(replayed.length).toBeGreaterThan(0)
  })

  test('evicts whole chunks across the boundary before trimming the remainder', () => {
    const buffer = createRingBuffer()
    pushToRingBuffer(buffer, GLYPH.repeat(2), 9)
    pushToRingBuffer(buffer, GLYPH.repeat(4), 9)
    const replayed = replayRingBuffer(buffer)
    expect(replayed).toBe(GLYPH.repeat(3))
    expect(replayed).not.toContain('�')
  })
})

test("a person's terminal keeps Codex's folder and its session database in their own folder, even when the server sets a shared database folder", async () => {
  const shared = process.env.CODEX_SQLITE_HOME
  process.env.CODEX_SQLITE_HOME = join(configDir, 'shared-codex-db')
  try {
    const started = await registry.createTerminal({ engine: 'claude', cwd: plain, owner: 'u-3', codexPerson: 'u-3' })
    if (!started.ok) throw new Error(started.error)
    const home = join(configDir, 'codex-people', 'u-3')
    registry.write(started.terminal.id, 'echo "codex=$CODEX_HOME db=$CODEX_SQLITE_HOME"\n')
    await waitFor(() => registry.replay(started.terminal.id).includes(`codex=${home} db=${home}`))
    registry.kill(started.terminal.id)
  } finally {
    if (shared === undefined) delete process.env.CODEX_SQLITE_HOME
    else process.env.CODEX_SQLITE_HOME = shared
  }
})

test('terminal cwd does not require a git repository', async () => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const scratchHome = await mkdtemp(join(tmpdir(), 'mc-term-nogit-'))
  const dir = join(scratchHome, 'plain')
  await mkdir(dir)
  try {
    const { validateWorkspaceCwd } = await import('../server/workspace')
    const res = await validateWorkspaceCwd(dir, scratchHome, { requireGit: false })
    expect(res.ok).toBe(true)
    const strict = await validateWorkspaceCwd(dir, scratchHome)
    expect(strict.ok).toBe(false)
  } finally {
    await rm(scratchHome, { recursive: true, force: true })
  }
})

test('terminal instructions explain when to use a flow and how to relay approval', async () => {
  const { createConnectionStore } = await import('../server/agent-connections')
  const store = createConnectionStore(configDir)
  await store.save({ id: 'flow-echo', name: 'Flow echo', adapter: 'acp', command: '/bin/sh', args: [], terminalArgs: ['-c', 'printf %s "$1"; exec cat', 'sh', '{{instructions}}'] })
  const started = await registry.createTerminal({ engine: 'flow-echo', cwd: plain })
  expect(started.ok).toBe(true)
  if (!started.ok) return
  await waitFor(() => registry.replay(started.terminal.id).includes('Never approve without the user saying so'))
  const output = registry.replay(started.terminal.id)
  for (const phrase of ['more than one step that changes code', '/approve', '"terminalId"', 'Never approve without the user saying so', '"graph" instead of "workflowId"', '/changes', 'Never mark scopeGrew false to avoid approval', 'kind "join"', 'its own git worktree', '"setup" commands', 'Keep fail edges inside their own path', '"In Session"', '/steps/', '/steps/<nodeId> returns its assignment', 'Shikidan runs the other steps.', 'keep a background command that exits when a step waits for you', 'until-loop']) expect(output).toContain(phrase)
  expect(output).not.toContain('pinned workflow')
  expect(output).not.toContain('Shikidan owns the steps; do not also do them yourself')
  registry.kill(started.terminal.id)
})

test('configured agents can open interactive terminals without changing the built-in engines', async () => {
  const { createConnectionStore } = await import('../server/agent-connections')
  const store = createConnectionStore(configDir)
  await store.save({ id: 'custom-shell', name: 'Custom shell', adapter: 'acp', command: '/bin/sh', args: [], terminalArgs: [] })
  const started = await registry.createTerminal({ engine: 'custom-shell', cwd: plain })
  expect(started.ok).toBe(true)
  if (!started.ok) return
  registry.write(started.terminal.id, 'echo custom-terminal-ready\n')
  await waitFor(() => registry.replay(started.terminal.id).includes('custom-terminal-ready'))
  expect(await registry.transcriptPath(started.terminal.id)).toBeNull()
})

test('a terminal opened with the In Session instructions is marked aware of them', async () => {
  const { createConnectionStore } = await import('../server/agent-connections')
  await createConnectionStore(configDir).save({ id: 'aware-shell', name: 'Aware shell', adapter: 'acp', command: '/bin/sh', args: [], terminalArgs: [] })
  const started = await registry.createTerminal({ engine: 'aware-shell', cwd: plain })
  expect(started.ok).toBe(true)
  if (!started.ok) return
  expect(started.terminal.inSessionAware).toBe(true)
  expect(registry.get(started.terminal.id)?.inSessionAware).toBe(true)
  registry.kill(started.terminal.id)
})

test('a terminal pins AI flow design by default or when chosen, and its instructions say how to design', async () => {
  const store = createWorkflowStore()
  const designed = await registry.createTerminal({ engine: 'claude', cwd: repo })
  if (!designed.ok) throw new Error('Could not open fixture terminal')
  expect(designed.terminal.workflow).toMatchObject({ id: 'default', design: true, selectedDefault: true })
  const custom = await store.save({ ...defaultWorkflow(), id: 'research', name: 'Research workflow' })
  await store.setDefault(custom.id, custom.revision)
  const saved = await registry.createTerminal({ engine: 'claude', cwd: repo })
  const chosen = await registry.createTerminal({ engine: 'claude', cwd: repo, design: true })
  if (!saved.ok || !chosen.ok) throw new Error('Could not open fixture terminals')
  expect(saved.terminal.workflow).toMatchObject({ id: custom.id, design: false, selectedDefault: true })
  expect(chosen.terminal.workflow).toMatchObject({ id: 'default', design: true, selectedDefault: false })
  expect((await registry.createTerminal({ engine: 'claude', cwd: repo, design: true, workflowId: custom.id })).ok).toBe(false)
  const url = 'http://127.0.0.1:7777'
  const designing = terminalInstructions({ id: 't1', workflow: chosen.terminal.workflow!, mcUrl: url, cwd: repo })
  expect(designing).toContain(flowDesignRules(url))
  expect(designing).not.toContain('the default above when unsure')
  const picking = terminalInstructions({ id: 't2', workflow: saved.terminal.workflow!, mcUrl: url, cwd: repo })
  expect(picking).not.toContain(flowDesignRules(url))
  expect(picking).toContain('the default above when unsure')
})

describe('resuming a chat someone else has open', () => {
  test('in-flight and open resumes are shared only with the same person', async () => {
    const session = crypto.randomUUID()
    const mine = registry.createTerminal({ engine: 'claude', cwd: repo, resumeSessionId: session, owner: 'u-2', claimant: 'u-2' })
    const theirs = await registry.createTerminal({ engine: 'claude', cwd: repo, resumeSessionId: session, owner: 'u-5', claimant: 'u-5' })
    const again = registry.createTerminal({ engine: 'claude', cwd: repo, resumeSessionId: session, owner: 'u-2', claimant: 'u-2' })
    expect(theirs).toEqual({ ok: false, status: 409, error: OPEN_ELSEWHERE })
    const [first, second] = await Promise.all([mine, again])
    expect(first.ok && second.ok && first.terminal.id === second.terminal.id).toBe(true)
    expect(registry.list()).toHaveLength(1)
    expect(await registry.createTerminal({ engine: 'claude', cwd: repo, resumeSessionId: session, owner: 'u-5', claimant: 'u-5' })).toEqual({ ok: false, status: 409, error: OPEN_ELSEWHERE })
    const shared = await registry.createTerminal({ engine: 'claude', cwd: repo, resumeSessionId: session })
    expect(shared.ok && first.ok && shared.terminal.id === first.terminal.id).toBe(true)
  })
})

describe('a session follows the record it belongs to', () => {
  async function settledJob(team: TeamApp, id: string): Promise<void> {
    for (let tries = 0; tries < 300 && team.team.getJob(id)?.status === 'running'; tries++) await Bun.sleep(25)
  }

  test("a dev can't list or resume an agent's session, even one started from their own chat", async () => {
    const claude = await mkdtemp(join(tmpdir(), 'skd-claude-'))
    const previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = claude
    const team = await teamApp()
    try {
      await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
      const ravi = await team.signIn('ravi@kumo.co', 'long-password-3')
      const chat = await (await team.call('POST', '/api/jobs', { cookie: ravi, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
      await settledJob(team, chat.id)
      const agentRepo = join(team.home, 'repo')
      await mkdir(agentRepo)
      await initScratchGitRepo(agentRepo)
      const agent = await (await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { engine: 'claude', cwd: agentRepo, prompt: 'p', label: 'agent' } })).json() as JobRecord
      await settledJob(team, agent.id)
      const chatSession = crypto.randomUUID()
      const agentSession = crypto.randomUUID()
      Object.assign(team.team.getJob(chat.id)!, { sessionId: chatSession })
      Object.assign(team.team.getJob(agent.id)!, { chatId: chat.id, sessionId: agentSession })
      const folder = join(claude, 'projects', projectSlug(team.home))
      await mkdir(folder, { recursive: true })
      for (const id of [chatSession, agentSession]) await writeFile(join(folder, `${id}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: `OKAPI ${id}` } })}\n`)
      const listed = await team.call('GET', `/api/terminals/sessions?cwd=${encodeURIComponent(team.home)}`, { cookie: ravi })
      const ids = ((await listed.json()) as { sessions: Array<{ id: string }> }).sessions.map(session => session.id)
      expect({ own: ids.includes(chatSession), agent: ids.includes(agentSession) }).toEqual({ own: true, agent: false })
      const resumed = await team.call('POST', '/api/terminals', { cookie: ravi, body: { engine: 'claude', cwd: team.home, resumeSessionId: agentSession } })
      expect({ status: resumed.status, body: await resumed.json() }).toEqual({ status: 404, body: { error: 'session not found' } })
    } finally {
      const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
      for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
      await closeTeamApps()
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = previous
      await rm(claude, { recursive: true, force: true })
    }
  })

  test("a team member's Codex terminal keeps its sessions in their own Codex folder, and the owner's terminal in the same folder never shows them", async () => {
    const team = await teamApp()
    try {
      await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
      const ravi = await team.signIn('ravi@kumo.co', 'long-password-3')
      const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
      const open = async (cookie: string) => (await (await team.call('POST', '/api/terminals', { cookie, body: { engine: 'codex', cwd: team.home } })).json()) as { id: string; cwd: string; createdAt: number }
      const own = await open(ravi)
      const owners = await open(aiko)
      const startedAt = new Date(own.createdAt + 1000)
      const day = join(team.dir, 'codex-people', 'u-3', 'sessions', String(startedAt.getUTCFullYear()), String(startedAt.getUTCMonth() + 1).padStart(2, '0'), String(startedAt.getUTCDate()).padStart(2, '0'))
      await mkdir(day, { recursive: true })
      await writeFile(join(day, 'rollout-ravi.jsonl'), [
        { type: 'session_meta', payload: { cwd: own.cwd, timestamp: startedAt.toISOString() } },
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'OKAPI ravi' }] } },
      ].map(line => JSON.stringify(line)).join('\n') + '\n')
      const thread = async (id: string, cookie: string) => { const response = await team.call('GET', `/api/terminals/${id}/thread`, { cookie }); const text = await response.text(); if (response.status !== 200) throw new Error(`${response.status} ${text}`); return (JSON.parse(text) as { messages: Array<{ text: string }> }).messages.map(message => message.text) }
      expect(await thread(own.id, ravi)).toEqual(['OKAPI ravi'])
      expect(await thread(owners.id, aiko)).toEqual([])
    } finally {
      const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
      for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
      await closeTeamApps()
    }
  })

  test("a dev's own terminal running an agent's session is private to them, even when the agent came from their own chat", async () => {
    const team = await teamApp()
    try {
      await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
      const ravi = await team.signIn('ravi@kumo.co', 'long-password-3')
      const chat = await (await team.call('POST', '/api/jobs', { cookie: ravi, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
      await settledJob(team, chat.id)
      const agentRepo = join(team.home, 'repo')
      await mkdir(agentRepo)
      await initScratchGitRepo(agentRepo)
      const agent = await (await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { engine: 'claude', cwd: agentRepo, prompt: 'p', label: 'agent' } })).json() as JobRecord
      await settledJob(team, agent.id)
      const agentSession = crypto.randomUUID()
      Object.assign(team.team.getJob(agent.id)!, { chatId: chat.id, sessionId: agentSession })
      const opened = await team.call('POST', '/api/terminals', { cookie: ravi, body: { engine: 'claude', cwd: team.home } })
      expect(opened.status).toBe(200)
      const terminal = (await opened.json() as { id: string }).id
      Object.assign(terminalLinkOf(terminal)!, { sessionId: agentSession })
      const listed = ((await (await team.call('GET', '/api/terminals', { cookie: ravi })).json()) as { sessions: Array<{ id: string; private?: boolean }> }).sessions
      expect(listed.find(entry => entry.id === terminal)?.private).toBe(true)
      expect((await team.call('GET', `/api/terminals/${terminal}/thread`, { cookie: ravi })).status).toBe(404)
      const history = ((await (await team.call('GET', '/api/history', { cookie: ravi })).json()) as { items: Array<{ id: string; private?: boolean }> }).items
      expect(history.find(item => item.id === terminal)?.private).toBe(true)
    } finally {
      const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
      for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
      await closeTeamApps()
    }
  })

  test("a terminal resumed from an agent's session while team mode was off stays closed to the dev whose chat started the agent", async () => {
    const team = await teamApp()
    try {
      await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
      const chat = await (await team.call('POST', '/api/jobs', { cookie: await team.signIn('ravi@kumo.co', 'long-password-3'), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
      await settledJob(team, chat.id)
      const agentRepo = join(team.home, 'repo')
      await mkdir(agentRepo)
      await initScratchGitRepo(agentRepo)
      const agent = await (await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { engine: 'claude', cwd: agentRepo, prompt: 'p', label: 'agent' } })).json() as JobRecord
      await settledJob(team, agent.id)
      const agentSession = crypto.randomUUID()
      Object.assign(team.team.getJob(agent.id)!, { chatId: chat.id, sessionId: agentSession })
      expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
      const resumed = await team.call('POST', '/api/terminals', { body: { engine: 'claude', cwd: team.home, resumeSessionId: agentSession } })
      expect(resumed.status).toBe(200)
      const terminal = await resumed.json() as { id: string; sourceChat?: string }
      expect(terminal.sourceChat).toBe(chat.id)
      expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
      const ravi = await team.signIn('ravi@kumo.co', 'long-password-3')
      expect((await team.call('GET', `/api/terminals/${terminal.id}/thread`, { cookie: ravi })).status).toBe(404)
    } finally {
      const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
      for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
      await closeTeamApps()
    }
  })

  test("an admin who can't read an agent can't read a terminal resumed from its session, though the terminal saved only the admin's chat", async () => {
    const team = await teamApp()
    try {
      const chat = await (await team.call('POST', '/api/jobs', { cookie: await team.signIn('kenji@kumo.co', 'long-password-4'), body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
      await settledJob(team, chat.id)
      const machineOnly = ((await (await team.call('POST', '/api/terminals', { bearer: team.bearer, body: { engine: 'claude', cwd: team.home } })).json()) as { id: string }).id
      Object.assign(terminalLinkOf(machineOnly)!, { sourceChat: 'machine' })
      const agentRepo = join(team.home, 'repo')
      await mkdir(agentRepo)
      await initScratchGitRepo(agentRepo)
      const agent = await (await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { engine: 'claude', cwd: agentRepo, prompt: 'p', label: 'agent' } })).json() as JobRecord
      await settledJob(team, agent.id)
      const agentSession = crypto.randomUUID()
      Object.assign(team.team.getJob(agent.id)!, { chatId: chat.id, sessionId: agentSession, terminalId: machineOnly })
      expect((await team.call('POST', '/api/auth/off', { bearer: team.bearer })).status).toBe(200)
      const resumed = await team.call('POST', '/api/terminals', { body: { engine: 'claude', cwd: team.home, resumeSessionId: agentSession } })
      const terminal = await resumed.json() as { id: string; sourceChat?: string }
      expect({ status: resumed.status, sourceChat: terminal.sourceChat }).toEqual({ status: 200, sourceChat: chat.id })
      expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
      const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
      expect((await team.call('GET', `/api/jobs/${agent.id}/thread`, { cookie: kenji })).status).toBe(404)
      expect((await team.call('GET', `/api/terminals/${terminal.id}/thread`, { cookie: kenji })).status).toBe(404)
    } finally {
      const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
      for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
      await closeTeamApps()
    }
  })

  test("resuming a terminal that came from a chat with its own terminal keeps that chat, and another admin can't read it", async () => {
    const team = await teamApp()
    try {
      const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
      const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
      const chat = await (await team.call('POST', '/api/jobs', { cookie: aiko, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi' } })).json() as JobRecord
      await settledJob(team, chat.id)
      const openTerminal = async (): Promise<string> => ((await (await team.call('POST', '/api/terminals', { cookie: aiko, body: { engine: 'claude', cwd: team.home } })).json()) as { id: string }).id
      const chatTerminal = await openTerminal()
      const fromChat = await openTerminal()
      Object.assign(team.team.getJob(chat.id)!, { terminalId: chatTerminal })
      const session = crypto.randomUUID()
      Object.assign(terminalLinkOf(fromChat)!, { sessionId: session, sourceChat: chat.id })
      expect((await team.call('DELETE', `/api/terminals/${fromChat}`, { cookie: aiko })).status).toBe(200)
      const resumed = await team.call('POST', '/api/terminals', { cookie: aiko, body: { engine: 'claude', cwd: team.home, resumeSessionId: session } })
      expect(resumed.status).toBe(200)
      const terminal = await resumed.json() as { id: string; sourceChat?: string }
      expect(terminal.sourceChat).toBe(chat.id)
      expect((await team.call('GET', `/api/terminals/${terminal.id}/thread`, { cookie: kenji })).status).toBe(404)
      expect((await team.call('GET', `/api/terminals/${terminal.id}/thread`, { cookie: aiko })).status).toBe(200)
    } finally {
      const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
      for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
      await closeTeamApps()
    }
  })
})

describe('a terminal request let in before team mode turned on', () => {
  const turnOn = (team: TeamApp) => team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })

  async function acrossActivation(team: TeamApp, send: () => Promise<Response>): Promise<Response> {
    const saved = JSON.stringify(await readPolicy(team.dir))
    const policy = await holdReads(join(team.dir, 'tool-policy.json'))
    const answer = send()
    await policy.parked()
    expect((await turnOn(team)).status).toBe(200)
    await policy.release(saved)
    return answer
  }

  async function withMachineSession(run: (team: TeamApp, session: string) => Promise<void>): Promise<void> {
    const claude = await mkdtemp(join(tmpdir(), 'skd-claude-'))
    const previous = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = claude
    const team = await teamApp({ on: false })
    try {
      const session = crypto.randomUUID()
      const folder = join(claude, 'projects', projectSlug(team.home))
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, `${session}.jsonl`), `${JSON.stringify({ type: 'user', message: { content: 'ZEBRA-MACHINE' } })}\n`)
      await run(team, session)
    } finally {
      if (team.team.mode().on) {
        const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
        for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
      }
      await closeTeamApps()
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = previous
      await rm(claude, { recursive: true, force: true })
    }
  }

  test('reads no transcript once team mode is on', async () => {
    const team = await teamApp({ on: false })
    try {
      const transcript = join(team.dir, 'transcript.jsonl')
      await writeFile(transcript, `${JSON.stringify({ type: 'user', message: { content: 'ZEBRA-TRANSCRIPT' } })}\n`)
      const record = { id: 't-open', owner: 'u-1', engine: 'claude', cwd: team.home, title: 'shell', createdAt: Date.now(), sessionId: null }
      let release = (): void => {}
      const held = new Promise<void>(resolve => { release = resolve })
      let asked = (): void => {}
      const reading = new Promise<void>(resolve => { asked = resolve })
      const fake = { get: (id: string) => id === record.id ? record : undefined, ended: () => [], transcriptPath: async () => { asked(); await held; return transcript } } as unknown as TerminalRegistry
      const answer = terminalsRoutes(fake).handle(new Request(`http://127.0.0.1:7777/api/terminals/${record.id}/thread`))
      await reading
      expect((await turnOn(team)).status).toBe(200)
      release()
      const response = await answer
      const text = await response.text()
      expect({ status: response.status, leaked: text.includes('ZEBRA') }).toEqual({ status: 404, leaked: false })
    } finally {
      await closeTeamApps()
    }
  })

  test('lists no sessions once team mode is on', async () => {
    await withMachineSession(async (team, session) => {
      const list = () => team.call('GET', `/api/terminals/sessions?cwd=${encodeURIComponent(team.home)}`)
      expect(((await (await list()).json()) as { sessions: Array<{ id: string }> }).sessions.map(entry => entry.id)).toEqual([session])
      const listed = await acrossActivation(team, list)
      expect({ status: listed.status, body: await listed.json() }).toEqual({ status: 200, body: { sessions: [] } })
    })
  })

  test('resumes nothing once team mode is on', async () => {
    await withMachineSession(async (team, session) => {
      const resumed = await acrossActivation(team, () => team.call('POST', '/api/terminals', { body: { engine: 'claude', cwd: team.home, resumeSessionId: session } }))
      expect({ status: resumed.status, body: await resumed.json() }).toEqual({ status: 404, body: { error: 'session not found' } })
    })
  })
})

describe('terminal access ends everywhere it reads', () => {
  type Group = { team: TeamApp; aiko: string; kenji: string; group: string; chat: string }

  async function kenjiInAikosGroup(): Promise<Group> {
    const team = await teamApp()
    for (const [id, name] of [['m', 'Market research'], ['b', 'Biz grill bot']] as const) {
      await createBotStore().save({
        id, name, description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
        allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['biz'], canAsk: [],
        limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
      })
    }
    const aiko = await team.signIn('aiko@kumo.co', 'long-password-1')
    const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
    const made = await team.call('POST', '/api/groups', { cookie: aiko, body: { bots: ['m', 'b'], people: ['u-4'], name: 'Ops review' } })
    expect(made.status).toBe(201)
    const group = (await made.json() as { id: string }).id
    const opened = await team.call('POST', `/api/groups/${group}/chats`, { cookie: aiko, body: { message: '@Market research hi' } })
    expect(opened.status).toBe(201)
    return { team, aiko, kenji, group, chat: (await opened.json() as { chat: string }).chat }
  }

  const leaveGroup = (t: Group) => t.team.call('PUT', `/api/groups/${t.group}`, { cookie: t.aiko, body: { people: [] } })

  test('a terminal with two sources, one in a group, closes its open socket when the viewer leaves the group', async () => {
    const t = await kenjiInAikosGroup()
    const listening = t.team.app.listen({ hostname: '127.0.0.1', port: 0 })
    const port = listening.server!.port!
    const openTerminal = async (): Promise<string> => ((await (await t.team.call('POST', '/api/terminals', { cookie: t.kenji, body: { engine: 'claude', cwd: t.team.home } })).json()) as { id: string }).id
    const watched = await openTerminal()
    const other = await openTerminal()
    try {
      const repo = join(t.team.home, 'repo')
      await mkdir(repo)
      await initScratchGitRepo(repo)
      const agent = await (await t.team.call('POST', '/api/jobs', { cookie: t.aiko, body: { engine: 'claude', cwd: repo, prompt: 'p', label: 'two sources' } })).json() as JobRecord
      for (let tries = 0; tries < 200 && t.team.team.getJob(agent.id)?.status === 'running'; tries++) await Bun.sleep(25)
      const session = crypto.randomUUID()
      Object.assign(t.team.team.getJob(agent.id)!, { sessionId: session, chatId: t.chat, terminalId: other })
      Object.assign(terminalLinkOf(watched)!, { sessionId: session })
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal/${watched}`, { headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie: t.kenji } } as unknown as string[])
      const closed = new Promise<number>(resolve => socket.addEventListener('close', event => resolve(event.code)))
      await new Promise<void>((resolve, reject) => { socket.addEventListener('open', () => resolve()); socket.addEventListener('error', () => reject(new Error('socket refused'))) })
      expect((await leaveGroup(t)).status).toBe(200)
      expect(await Promise.race([closed, Bun.sleep(2000).then(() => 'still open')])).toBe(CLOSE_SIGNED_OUT)
    } finally {
      for (const id of [watched, other]) await t.team.call('DELETE', `/api/terminals/${id}`, { bearer: t.team.bearer })
      void listening.stop(true)
      await closeTeamApps()
    }
  })

  test('a transcript read during which access ends sends nothing', async () => {
    const t = await kenjiInAikosGroup()
    try {
      const transcript = join(t.team.dir, 'transcript.jsonl')
      await writeFile(transcript, `${JSON.stringify({ type: 'user', message: { content: 'ZEBRA-TRANSCRIPT' } })}\n`)
      const record = { id: 't-group', owner: 'u-1', engine: 'claude', cwd: t.team.home, title: 'shell', createdAt: Date.now(), sessionId: null, sourceChat: t.chat }
      let release = (): void => {}
      const held = new Promise<void>(resolve => { release = resolve })
      let asked = (): void => {}
      const reading = new Promise<void>(resolve => { asked = resolve })
      const fake = { get: (id: string) => id === record.id ? record : undefined, ended: () => [], transcriptPath: async () => { asked(); await held; return transcript } } as unknown as TerminalRegistry
      const app = terminalsRoutes(fake)
      const answer = app.handle(new Request(`http://127.0.0.1:7777/api/terminals/${record.id}/thread`, { headers: { cookie: t.kenji } }))
      await reading
      expect((await leaveGroup(t)).status).toBe(200)
      release()
      const response = await answer
      const text = await response.text()
      expect({ status: response.status, leaked: text.includes('ZEBRA') }).toEqual({ status: 404, leaked: false })
    } finally {
      await closeTeamApps()
    }
  })
})

describe('the active Claude account', () => {
  const CODE = 'sk-ant-oat01-active-account-a-0123456789abcdef'
  const probe = `[ "$CLAUDE_CODE_OAUTH_TOKEN" = "${CODE}" ] && echo ACCOUNT_$((40+2)) || echo ACCOUNT_$((40+3))\r`

  test('a new Claude terminal runs on it, and a running one keeps the account it started with', async () => {
    const accounts = createClaudeAccounts(configDir)
    await accounts.add('a', CODE)
    await accounts.use('a')
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo })
    if (!created.ok) throw new Error('spawn failed')
    await accounts.use(null)
    registry.write(created.terminal.id, probe)
    await waitFor(() => registry.replay(created.terminal.id).includes('ACCOUNT_42'))
    const plain = await registry.createTerminal({ engine: 'claude', cwd: repo })
    if (!plain.ok) throw new Error('spawn failed')
    registry.write(plain.terminal.id, probe)
    await waitFor(() => registry.replay(plain.terminal.id).includes('ACCOUNT_43'))
  })

  test('a missing active account refuses a new Claude terminal with the reason', async () => {
    await writeFile(join(configDir, 'claude-accounts.json'), JSON.stringify({ accounts: {}, active: 'a', retired: [] }))
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo })
    expect(created).toEqual({ ok: false, status: 409, error: 'Active Claude account a was removed. Switch accounts in Studio → Manage AIs or run shiki claude-accounts use.' })
    expect(registry.list()).toEqual([])
  })
})

describe('switching one terminal’s Claude account', () => {
  const PERSONAL = 'sk-ant-oat01-switch-personal-0123456789abcdef'
  const ownConfigDir = process.env.CLAUDE_CONFIG_DIR
  beforeEach(() => { process.env.CLAUDE_CONFIG_DIR = join(configDir, 'claude') })
  afterEach(() => {
    if (ownConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = ownConfigDir
  })

  const probe = (token: string, mark: number): string => `[ "$CLAUDE_CODE_OAUTH_TOKEN" = "${token}" ] && echo ON_$((${mark}+1)) || echo OFF_$((${mark}+1))\r`
  const open = async (): Promise<string> => {
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo, title: 'keep me' })
    if (!created.ok) throw new Error('spawn failed')
    return created.terminal.id
  }
  const liveTranscript = async (id: string, session: string): Promise<void> => {
    const path = (await registry.transcriptPath(id))!.replace(/[^/]+\.jsonl$/, `${session}.jsonl`)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '{}\n')
  }

  test('restarts the same terminal on that account and resumes its live session', async () => {
    const accounts = createClaudeAccounts(configDir)
    await accounts.add('personal', PERSONAL)
    const id = await open()
    const before = registry.get(id)!
    expect(before.account).toBeNull()
    const live = crypto.randomUUID()
    await liveTranscript(id, live)
    const heard: string[] = []
    registry.subscribe(id, chunk => heard.push(chunk))

    const switched = await registry.switchAccount(id, 'personal')

    expect(switched.ok && switched.record).toMatchObject({ id, account: 'personal', sessionId: live, title: 'keep me', cwd: before.cwd })
    expect(registry.list().map(record => record.id)).toEqual([id])
    expect(await registry.transcriptPath(id)).toEndWith(`${live}.jsonl`)
    registry.write(id, probe(PERSONAL, 60))
    await waitFor(() => heard.join('').includes('ON_61'))
  })

  test('the old process ending does not close the terminal', async () => {
    await createClaudeAccounts(configDir).add('personal', PERSONAL)
    const id = await open()
    const pid = registry.get(id)!.pid
    await registry.switchAccount(id, 'personal')
    await waitFor(() => { try { process.kill(pid, 0); return false } catch { return true } })
    expect(registry.get(id)?.account).toBe('personal')
  })

  test('switching to main clears the account', async () => {
    const accounts = createClaudeAccounts(configDir)
    await accounts.add('personal', PERSONAL)
    await accounts.use('personal')
    const id = await open()
    expect(registry.get(id)?.account).toBe('personal')
    const switched = await registry.switchAccount(id, null)
    expect(switched.ok && switched.record.account).toBeNull()
    registry.write(id, probe(PERSONAL, 70))
    await waitFor(() => registry.replay(id).includes('OFF_71'))
  })

  test('a session another terminal in the same folder holds is not taken over', async () => {
    await createClaudeAccounts(configDir).add('personal', PERSONAL)
    const first = await open()
    const second = await open()
    const held = registry.get(second)!.sessionId!
    const own = crypto.randomUUID()
    await liveTranscript(first, own)
    await liveTranscript(first, held)
    const switched = await registry.switchAccount(first, 'personal')
    expect(switched.ok && switched.record.sessionId).toBe(own)
  })

  test('a Codex terminal can’t switch account', async () => {
    const created = await registry.createTerminal({ engine: 'codex', cwd: repo })
    if (!created.ok) throw new Error('spawn failed')
    expect(await registry.switchAccount(created.terminal.id, null)).toEqual({ ok: false, status: 400, error: 'Only Claude terminals can switch account.' })
  })

  test('an unknown terminal is a 404', async () => {
    expect(await registry.switchAccount('missing', null)).toMatchObject({ ok: false, status: 404 })
  })

  test('switching to a removed account is refused and the terminal stays as it was', async () => {
    const id = await open()
    expect(await registry.switchAccount(id, 'gone')).toEqual({ ok: false, status: 409, error: 'Claude account gone was removed.' })
    expect(registry.get(id)?.account).toBeNull()
  })

  test('a resumed process that exits right away is replaced by a fresh one that says so', async () => {
    await createClaudeAccounts(configDir).add('personal', PERSONAL)
    const id = await open()
    const resumed = registry.get(id)!.sessionId
    await registry.switchAccount(id, 'personal')
    registry.write(id, 'exit\r')
    await waitFor(() => registry.replay(id).includes('Couldn’t resume the conversation'))
    const record = registry.get(id)!
    expect(record.account).toBe('personal')
    expect(record.sessionId).not.toBe(resumed)
    registry.write(id, probe(PERSONAL, 80))
    await waitFor(() => registry.replay(id).includes('ON_81'))
  })

  test('the terminal keeps the model it was opened with', async () => {
    await createClaudeAccounts(configDir).add('personal', PERSONAL)
    const created = await registry.createTerminal({ engine: 'claude', cwd: repo, model: 'opus' })
    if (!created.ok) throw new Error('spawn failed')
    expect(created.terminal.model).toBe('opus')
    const switched = await registry.switchAccount(created.terminal.id, 'personal')
    expect(switched.ok && switched.record.model).toBe('opus')
  })
})
