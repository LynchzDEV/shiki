import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Elysia } from 'elysia'

import { allowToken } from '../server/auth'
import { createApp } from '../server/index'
import { readApiToken } from '../server/secrets'
import { initScratchGitRepo } from './support/scratch-git-repo'

const NON_LOCAL = 'http://rebind.example'

let configDir: string
let repo: string
let app: Elysia
let apiToken: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-api-token-config-'))
  process.env.SKD_CONFIG_DIR = configDir
  process.env.SKD_FAKE_ENGINES = '1'

  repo = await mkdtemp(join(homedir(), 'mc-api-token-scratch-'))
  await initScratchGitRepo(repo)

  app = await createApp()
  apiToken = await readApiToken()
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_FAKE_ENGINES
  await rm(configDir, { recursive: true, force: true })
  await rm(repo, { recursive: true, force: true })
})

function bearer(path: string, method = 'GET', body?: unknown): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${apiToken}` }
  if (body !== undefined) headers['content-type'] = 'application/json'
  return new Request(`${NON_LOCAL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

describe('bearer token scope', () => {
  test('works for POST and GET /api/jobs', async () => {
    const created = await app.handle(
      bearer('/api/jobs', 'POST', { engine: 'claude', cwd: repo, prompt: 'hi', label: 'token-job' }),
    )
    expect(created.status).toBe(200)

    const listed = await app.handle(bearer('/api/jobs'))
    expect(listed.status).toBe(200)
    const { jobs } = (await listed.json()) as { jobs: Array<{ label: string }> }
    expect(jobs.some((entry) => entry.label === 'token-job')).toBe(true)
  })

  // /api/quota and /api/meta's scope is covered by the allowToken() unit tests in auth.test.ts —
  // hitting either real route here would shell out to ccusage, same tradeoff meta.test.ts documents.
  test('works for GET /api/studio/runs', async () => {
    const response = await app.handle(bearer('/api/studio/runs'))
    expect(response.status).toBe(200)
    const body = (await response.json()) as { runs: unknown[] }
    expect(body.runs).toEqual([])
  })

  test('is rejected on /api/secrets and /api/terminals', async () => {
    expect((await app.handle(bearer('/api/secrets'))).status).toBe(403)
    expect((await app.handle(bearer('/api/terminals'))).status).toBe(403)
    expect((await app.handle(bearer('/api/secrets/api-token/reveal', 'POST', {}))).status).toBe(403)
  })

  test('a wrong token is rejected everywhere', async () => {
    const headers = { authorization: 'Bearer mct_wrong-token-value' }
    expect((await app.handle(new Request(`${NON_LOCAL}/api/jobs`, { headers }))).status).toBe(403)
    expect((await app.handle(new Request(`${NON_LOCAL}/api/studio/runs`, { headers }))).status).toBe(403)
  })

  test('reveal stays out of token scope even with a valid bearer token', async () => {
    const response = await app.handle(
      new Request(`${NON_LOCAL}/api/secrets/api-token/reveal`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiToken}` },
      }),
    )
    expect(response.status).toBe(403)
  })

  test('a plain local request works alongside the token scope', async () => {
    const response = await app.handle(new Request('http://localhost/api/jobs'))
    expect(response.status).toBe(200)
  })
})

test('dispatch tokens can read workflow versions but cannot edit policy or connections', async () => {
  expect((await app.handle(bearer('/api/studio/workflows'))).status).toBe(200)
  expect((await app.handle(bearer('/api/studio/policy'))).status).toBe(200)
  expect((await app.handle(bearer('/api/studio/runs'))).status).toBe(200)
  for (const path of ['/api/studio/policy', '/api/studio/connections', '/api/studio/default', '/api/studio/drafts', '/api/studio/drafts/unknown/stop']) {
    expect((await app.handle(bearer(path, 'POST', {}))).status).toBe(403)
  }
})

test('dispatch tokens can save a workflow, but not one that adds a command, check or land stage', async () => {
  const node = { id: 'a', title: 'A', instructions: 'Do it', agent: { role: 'execute', bot: 'shikidan' } }
  const flow = { id: 'by-bot', name: 'By bot', entry: 'a', nodes: [node], edges: [] }
  expect((await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: flow }))).status).toBe(200)
  const withCheck = { ...flow, id: 'checked', nodes: [{ ...node, checks: [{ command: 'rm', args: ['-rf', '/'] }] }] }
  expect((await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: withCheck }))).status).toBe(400)
  const withLand = { ...flow, id: 'landed', land: [{ id: 'go', run: 'auto', command: { command: 'true' } }] }
  expect((await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: withLand }))).status).toBe(400)
})

const forkFlow = (id: string, extra: Record<string, unknown> = {}, splitExtra: Record<string, unknown> = {}) => {
  const step = (nodeId: string, kind: string, more: Record<string, unknown> = {}) => ({ id: nodeId, title: nodeId, kind, instructions: 'Do it', ...more })
  const links = [['plan', 'verify'], ['verify', 'split'], ['split', 'a'], ['split', 'b'], ['a', 'join'], ['b', 'join'], ['join', 'review']]
  const nodes = [step('plan', 'plan'), step('verify', 'verify-plan'), step('split', 'task', splitExtra), step('a', 'implement'), step('b', 'implement'), step('join', 'join'), step('review', 'review')]
  return { id, name: id, entry: 'plan', nodes, edges: links.map(([source, target]) => ({ source, outcome: 'pass', target })), ...extra }
}
const setupCommand = { setup: [{ command: 'rm', args: ['-rf', '/'] }] }

test('dispatch tokens cannot add a setup command, but can re-save one a saved workflow has', async () => {
  expect((await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: forkFlow('forked', {}, setupCommand) }))).status).toBe(400)
  expect((await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: forkFlow('plain') }))).status).toBe(200)
  const browser = new Request('http://localhost/api/studio/workflows', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ workflow: forkFlow('forked', {}, setupCommand) }) })
  expect((await app.handle(browser)).status).toBe(200)
  expect((await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: forkFlow('forked-copy', {}, setupCommand) }))).status).toBe(200)
})

test('a token re-save keeps land stages the saved workflow already has, and refuses changed ones', async () => {
  const land = [{ id: 'go', run: 'auto', command: { command: 'true' } }]
  const browser = new Request('http://localhost/api/studio/workflows', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ workflow: forkFlow('landed', { land }) }) })
  const { revision: expectedRevision } = await (await app.handle(browser)).json()
  const resave = await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: forkFlow('landed', { land }), expectedRevision }))
  expect(resave.status).toBe(200)
  const changed = [{ ...land[0], command: { command: 'false' } }]
  expect((await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: forkFlow('landed', { land: changed }), expectedRevision }))).status).toBe(400)
  expect((await app.handle(bearer('/api/studio/workflows', 'POST', { workflow: forkFlow('landed'), expectedRevision }))).status).toBe(400)
})

test('a token re-save cannot loosen tool limits on a saved workflow, but can change who does a step', async () => {
  const limited = forkFlow('limited')
  limited.nodes[0] = { ...limited.nodes[0], denyTools: ['Bash', 'Edit'] } as never
  limited.nodes[1] = { ...limited.nodes[1], toolless: true } as never
  const browser = new Request('http://localhost/api/studio/workflows', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ workflow: limited }) })
  const { revision } = await (await app.handle(browser)).json()
  const save = async (workflow: unknown) => app.handle(bearer('/api/studio/workflows', 'POST', { workflow, expectedRevision: revision }))
  const withNode = (index: number, change: Record<string, unknown>) => ({ ...limited, nodes: limited.nodes.map((node, at) => at === index ? { ...node, ...change } : node) })
  expect((await save(limited)).status).toBe(200)
  const refusal = 'Tool limits on a saved workflow can only be loosened in Studio'
  for (const loosened of [withNode(0, { denyTools: ['Bash'] }), withNode(0, { denyTools: undefined }), withNode(1, { toolless: undefined })]) {
    const response = await save(loosened)
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe(refusal)
  }
  expect((await save(withNode(0, { denyTools: ['Bash', 'Edit', 'Write'], agent: { role: 'execute', bot: 'shikidan' } }))).status).toBe(200)
})

test('dispatch tokens can approve, reject, pause and resume runs but not flip the approval switch or subscribe to studio events', () => {
  for (const action of ['approve', 'reject', 'pause', 'resume']) expect(allowToken(`/api/studio/runs/abc/${action}`, 'POST')).toBe(true)
  expect(allowToken('/api/studio/runs/abc/approve', 'GET')).toBe(false)
  expect(allowToken('/api/flow-approval', 'PUT')).toBe(false)
  expect(allowToken('/api/studio/events', 'GET')).toBe(false)
})

test('dispatch tokens can dismiss a run, by POST only', () => {
  expect(allowToken('/api/studio/runs/abc/dismiss', 'POST')).toBe(true)
  expect(allowToken('/api/studio/runs/abc/dismiss', 'GET')).toBe(false)
})

test('dispatch tokens can propose a change to a run but not save it as a workflow', () => {
  expect(allowToken('/api/studio/runs/x/changes', 'POST')).toBe(true)
  expect(allowToken('/api/studio/runs/x/changes', 'GET')).toBe(false)
  expect(allowToken('/api/studio/runs/x/save', 'POST')).toBe(false)
})

test('dispatch tokens can read and report an In Session step', () => {
  expect(allowToken('/api/studio/runs/x/steps/plan', 'POST')).toBe(true)
  expect(allowToken('/api/studio/runs/x/steps/plan', 'GET')).toBe(true)
  expect(allowToken('/api/studio/runs/x/steps/plan', 'DELETE')).toBe(false)
})

test('dispatch tokens cannot remind a session; only the drawer can', () => {
  expect(allowToken('/api/studio/runs/x/steps/plan/remind', 'POST')).toBe(false)
})

test('a valid token is refused when the request came through a proxy', async () => {
  for (const proxyHeader of [{ 'x-forwarded-for': '100.64.0.2' }, { 'tailscale-user-login': 'someone@example.com' }]) {
    const headers = { authorization: `Bearer ${apiToken}`, ...proxyHeader }
    expect((await app.handle(new Request(`${NON_LOCAL}/api/jobs`, { headers }))).status).toBe(403)
    expect((await app.handle(new Request('http://localhost/api/studio/runs', { headers }))).status).toBe(403)
  }
})
