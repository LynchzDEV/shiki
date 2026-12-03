import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectionSchema } from '../server/agent-connections'
import { parseThread } from '../server/activity'
import { leakedRun } from './support/account-code'

async function bridge(overrides = {}, extra = {}, env = {}) {
  const connection = connectionSchema.parse({ id: 'fixture', name: 'Fixture', adapter: 'acp', command: process.execPath, args: [join(import.meta.dir, 'fixtures/agents/acp.ts')], ...overrides })
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, '../server/agent-bridge.ts')], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...env } })
  proc.stdin.write(JSON.stringify({ connection, prompt: 'Test', ...extra }))
  proc.stdin.end()
  const [output, errors, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { output, errors, exit }
}

test('ACP bridge negotiates a session, selects a model and normalizes output', async () => {
  const result = await bridge({}, { model: 'fixture-model' })
  expect(result).toMatchObject({ exit: 0 })
  expect(result.output).toContain('fixture-session')
  expect(parseThread(result.output).some(event => event.replyResult === true && event.detail.includes('Fixture ran'))).toBe(true)
})

test('permission refusal and incomplete protocol stops cannot look successful', async () => {
  expect((await bridge({}, {}, { FIXTURE_PERMISSION: '1' })).exit).not.toBe(0)
  expect((await bridge({ autoApprove: true }, { readOnly: true }, { FIXTURE_PERMISSION: '1' })).exit).not.toBe(0)
  expect((await bridge({}, {}, { FIXTURE_STOP: 'max_tokens' })).exit).not.toBe(0)
})

test('an ACP terminal command given as one shell line runs through the shell', async () => {
  const result = await bridge({ autoApprove: true }, {}, { FIXTURE_TERMINAL: 'echo hello && echo world' })
  expect(result).toMatchObject({ exit: 0 })
  expect(parseThread(result.output).some(event => event.detail.includes('hello\\nworld'))).toBe(true)
})

test('plain CLI output is normalized and nonzero exits remain failures', async () => {
  const result = await bridge({ adapter: 'cli', command: '/bin/echo', args: ['{{prompt}}'] }, { prompt: 'hello' })
  expect(result).toMatchObject({ exit: 0 })
  expect(parseThread(result.output).some(event => event.replyResult === true && event.detail === 'hello')).toBe(true)
  expect((await bridge({ adapter: 'cli', command: '/usr/bin/false', args: ['{{prompt}}'] })).exit).not.toBe(0)
})

test('capability probing never sends a task and resume uses the advertised session lifecycle', async () => {
  const probe = await bridge({}, { probe: true })
  expect(probe.exit).toBe(0)
  expect(probe.output).toContain('skd_capabilities')
  expect(probe.output).not.toContain('Fixture ran')
  const resumed = await bridge({}, { resumeSessionId: 'fixture-session' })
  expect(resumed.exit).toBe(0)
  expect(resumed.output).toContain('Fixture ran')
})

test('ACP file operations reject symlink and parent escapes from the workspace', async () => {
  const { workspaceFile } = await import('../server/agent-bridge')
  const { mkdtemp, mkdir, writeFile, symlink, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'mc-acp-paths-'))
  try {
    await mkdir(join(dir, 'workspace'))
    await writeFile(join(dir, 'outside.md'), 'private')
    await symlink(join(dir, 'outside.md'), join(dir, 'workspace/link.md'))
    await expect(workspaceFile('link.md', join(dir, 'workspace'))).rejects.toThrow('outside')
    await expect(workspaceFile('../outside.md', join(dir, 'workspace'), true)).rejects.toThrow('outside')
    expect(await workspaceFile('new.md', join(dir, 'workspace'), true)).toEndWith('/workspace/new.md')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('model discovery reports the session models without sending a task, closing the session only when the agent supports it', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'mc-acp-discovery-'))
  try {
    const log = join(dir, 'methods.log')
    const closing = await bridge({}, { discoverModels: true }, { FIXTURE_LOG: log, FIXTURE_CLOSE: '1' })
    expect(closing.exit).toBe(0)
    const reported = closing.output.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(event => event.type === 'skd_models')
    expect(reported).toEqual({ type: 'skd_models', models: ['fixture-model'], current: 'fixture-model' })
    expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual(['initialize', 'session/new', 'session/close'])
    await rm(log)
    const plain = await bridge({}, { discoverModels: true }, { FIXTURE_LOG: log })
    expect(plain.exit).toBe(0)
    expect(plain.output).toContain('skd_models')
    expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual(['initialize', 'session/new'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('output and errors kept from their tail drop a code joined to a long run of letters that the cut lands in', async () => {
  const code = 'sk-ant-oat01-TESTqzxr9k9m0123456789bcdfgh'
  const shell = (script: string) => bridge({ adapter: 'cli', command: '/bin/sh', args: ['-c', script, '{{prompt}}'] }, { prompt: code })
  const stdout = await shell(`printf "%s" "$0"; head -c 2000 /dev/zero | tr '\\0' z; printf ' '; head -c ${2_000_000 + 21 - code.length - 2001} /dev/zero | tr '\\0' y`)
  const stderr = await shell(`printf "%s" "$0" >&2; head -c 2000 /dev/zero | tr '\\0' z >&2; printf ' ' >&2; head -c ${32_000 + 21 - code.length - 2001} /dev/zero | tr '\\0' y >&2; exit 1`)
  expect(stdout.exit).toBe(0)
  expect(stderr.exit).not.toBe(0)
  expect(leakedRun(stdout.output, code)).toBeUndefined()
  expect(leakedRun(stderr.output, code)).toBeUndefined()
  expect(stdout.output).toContain(' yyy')
  expect(stderr.output).toContain(' yyy')
})

test('an ACP reply kept from its tail drops a code joined to a long run of letters that the cut lands in', async () => {
  const code = 'sk-ant-oat01-TESTqzxs1k9m0123456789bcdfgh'
  const dir = await mkdtemp(join(tmpdir(), 'skd-acp-tail-'))
  try {
    const file = join(dir, 'reply.txt')
    await writeFile(file, `${code}${'z'.repeat(2000)} ${'y'.repeat(2_000_000 + 21 - code.length - 2001)}`)
    const result = await bridge({ autoApprove: true }, {}, { FIXTURE_TEXT_FILE: file })
    expect(leakedRun(result.output, code)).toBeUndefined()
    expect(result.output).toContain(' yyy')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
