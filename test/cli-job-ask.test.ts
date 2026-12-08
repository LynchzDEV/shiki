import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-cli-job-ask-config-'))
  process.env.SKD_CONFIG_DIR = configDir
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
})

type Json = Record<string, unknown>
type Call = { method: string; path: string; body: Json | undefined }
type World = { messages: Json[]; jobs: Json[]; running?: boolean; canReply?: boolean; queue?: Json[]; leaf?: string; settled?: boolean }

const ASK = '```ask\n{"question":"Ship today?","choices":["Yes","No"]}\n```'
const prompt = (jobId: string, text: string): Json => ({ role: 'user', kind: 'prompt', jobId, ts: 1000, text })
const said = (jobId: string, text: string): Json => ({ role: 'assistant', kind: 'text', jobId, text })
const job = (id: string): Json => ({ id, threadRoot: 'c1', purpose: 'chat', engine: 'claude', status: 'done', startedAt: 1000, endedAt: 2000 })
const world = (extra: Partial<World> = {}): World => ({ messages: [prompt('c1', 'Hi'), said('c1', 'Hello.'), prompt('t2', 'Plan it'), said('t2', 'Intro.'), said('t2', ASK)], jobs: [job('c1'), job('t2')], ...extra })

function harness(state: World, stdin: string | (() => string) = '') {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const reply = (call: Call): Response => {
    if (call.method === 'GET' && call.path === '/api/jobs/c1/thread') {
      const turnIds = [...new Set(state.messages.map(message => String(message.jobId)))]
      return Response.json({ rootId: 'c1', running: state.running === true, canReply: state.canReply ?? true, messages: state.messages, turns: turnIds.map(id => ({ id, rev: 'r', settled: id === turnIds.at(-1) ? state.settled ?? true : true })), from: 0, leaf: state.leaf ?? turnIds.at(-1) })
    }
    if (call.method === 'GET' && call.path === '/api/jobs') return Response.json({ jobs: state.jobs })
    if (call.method === 'GET' && call.path === '/api/jobs/c1/queue') return Response.json({ items: state.queue ?? [] })
    if (call.method === 'POST' && call.path === '/api/jobs/c1/reply') return Response.json({ ok: true, id: 't3' })
    return Response.json({ error: 'unexpected' }, { status: 500 })
  }
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: url.pathname, body: text === '' ? undefined : JSON.parse(text) as Json }
      calls.push(call)
      return reply(call)
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    stdin: async () => typeof stdin === 'string' ? stdin : stdin(),
    cwd: '/work',
  }
  return { deps, calls, out: () => out, err: () => err, posts: () => calls.filter(call => call.method === 'POST').map(call => call.body) }
}

describe('shiki job ask', () => {
  test('prints the open question of the leaf turn, read from a multi-message turn', async () => {
    const h = harness(world())
    expect(await main(['job', 'ask', 'c1'], h.deps)).toBe(0)
    expect(h.out()).toBe('? Ship today?\n  1) Yes\n  2) No\n')
    expect(h.posts()).toEqual([])
  })

  test('--json prints the question, its choices and the turn', async () => {
    const h = harness(world())
    expect(await main(['job', 'ask', 'c1', '--json'], h.deps)).toBe(0)
    expect(JSON.parse(h.out())).toEqual({ question: 'Ship today?', choices: ['Yes', 'No'], turnId: 't2' })
  })

  test('an "ask extra" fence is not a question', async () => {
    const h = harness(world({ messages: [prompt('c1', 'Hi'), said('c1', '```ask extra\n{"question":"x"}\n```')], jobs: [job('c1')] }))
    expect(await main(['job', 'ask', 'c1'], h.deps)).toBe(1)
    expect(h.out()).toBe('No open question. The last reply doesn’t ask anything.\n')
  })

  test('no open question while a reply runs, a message is queued, or the leaf is unsettled', async () => {
    const running = harness(world({ running: true }))
    expect(await main(['job', 'ask', 'c1'], running.deps)).toBe(1)
    expect(running.out()).toBe('No open question. A reply is still running.\n')
    const queued = harness(world({ queue: [{ id: 'q1', text: 'later' }] }))
    expect(await main(['job', 'ask', 'c1'], queued.deps)).toBe(1)
    expect(queued.out()).toBe('No open question. A message is waiting in the queue.\n')
    const unsettled = harness(world({ settled: false }))
    expect(await main(['job', 'ask', 'c1'], unsettled.deps)).toBe(1)
    expect(unsettled.out()).toBe('No open question. The last reply doesn’t ask anything.\n')
    const elsewhere = harness(world({ leaf: 'c1' }))
    expect(await main(['job', 'ask', 'c1'], elsewhere.deps)).toBe(1)
  })

  test('--json says why there is no open question', async () => {
    const readOnly = harness(world({ canReply: false }))
    expect(await main(['job', 'ask', 'c1', '--json'], readOnly.deps)).toBe(1)
    expect(JSON.parse(readOnly.out())).toEqual({ question: null, reason: 'read-only' })
    const queued = harness(world({ queue: [{ id: 'q1', text: 'later' }] }))
    expect(await main(['job', 'ask', 'c1', '--json'], queued.deps)).toBe(1)
    expect(JSON.parse(queued.out())).toEqual({ question: null, reason: 'queued' })
  })

  test('a number sends that choice after the question’s turn', async () => {
    const h = harness(world())
    expect(await main(['job', 'ask', 'c1', '2'], h.deps)).toBe(0)
    expect(h.posts()).toEqual([{ message: 'No', parentTurnId: 't2' }])
    expect(h.out()).toBe('ok: true\nid: t3\n')
  })

  test('a number out of range is refused with exit 2 and nothing is sent', async () => {
    const h = harness(world())
    expect(await main(['job', 'ask', 'c1', '3'], h.deps)).toBe(2)
    expect(h.err()).toBe('Pick 1 to 2, or type your answer.\n')
    expect(h.posts()).toEqual([])
  })

  test('other text, or - for stdin, is sent as is', async () => {
    const typed = harness(world())
    expect(await main(['job', 'ask', 'c1', 'Next week'], typed.deps)).toBe(0)
    expect(typed.posts()).toEqual([{ message: 'Next week', parentTurnId: 't2' }])
    const piped = harness(world(), 'From stdin\n')
    expect(await main(['job', 'ask', 'c1', '-'], piped.deps)).toBe(0)
    expect(piped.posts()).toEqual([{ message: 'From stdin', parentTurnId: 't2' }])
  })

  test('an answer to a chat with no open question is not sent', async () => {
    const h = harness(world({ running: true }))
    expect(await main(['job', 'ask', 'c1', '1'], h.deps)).toBe(1)
    expect(h.posts()).toEqual([])
  })

  test('an answer read from stdin is not sent when the question was answered meanwhile', async () => {
    const state = world()
    const h = harness(state, () => {
      state.messages.push(prompt('t3', 'Yes'), said('t3', 'Done.'))
      state.jobs.push(job('t3'))
      return 'Late answer\n'
    })
    expect(await main(['job', 'ask', 'c1', '-'], h.deps)).toBe(1)
    expect(h.posts()).toEqual([])
    expect(h.out()).toBe('No open question. The last reply doesn’t ask anything.\n')
  })

  test('an answer read from stdin is not sent when a reply started meanwhile', async () => {
    const state = world()
    const h = harness(state, () => { state.running = true; return 'Late answer\n' })
    expect(await main(['job', 'ask', 'c1', '-'], h.deps)).toBe(1)
    expect(h.posts()).toEqual([])
  })

  test('an answer read from stdin is not sent to a newer question that replaced the old one', async () => {
    const state = world()
    const h = harness(state, () => {
      state.messages.push(prompt('t3', 'Yes'), said('t3', ASK))
      state.jobs.push(job('t3'))
      return '2\n'
    })
    expect(await main(['job', 'ask', 'c1', '-'], h.deps)).toBe(1)
    expect(h.posts()).toEqual([])
    expect(h.out()).toBe('No open question. A newer question replaced the one you answered; run shiki job ask again.\n')
  })
})
