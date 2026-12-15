import { describe, expect, test } from 'bun:test'

import { ASK_PAUSE_CAP_MS, ASK_TOOL_TIMEOUT_MS, askBotCall, askToolDescription, scheduleTaskCall, taskToolDescription, type BridgeAsk } from '../server/ask-bot-tool'
import { botSchema } from '../server/bots'

const ASK: BridgeAsk = { url: 'http://127.0.0.1:7812', token: 'skt_token', bots: [] }
const DONE = { status: 'done', name: 'Super Dev', answer: 'Mostly yes.', error: '', limit: false }
const RUNNING = { ...DONE, status: 'running', answer: '' }

type Seen = { method: string; url: string; headers: Headers; body: string }

function fakeFetch(replies: Array<Response | Error>): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = []
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    seen.push({ method: init?.method ?? 'GET', url: String(input), headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : '' })
    const reply = replies.shift()
    if (reply === undefined) throw new Error('no more replies')
    if (reply instanceof Error) throw reply
    return reply
  }
  return { fetch: impl as typeof fetch, seen }
}

const call = (replies: Array<Response | Error>) => {
  const fake = fakeFetch([Response.json({ thread: 't1', turn: 'u1' }), ...replies])
  return { fake, result: askBotCall(ASK, { bot: 'super-dev', question: 'q' }, { fetch: fake.fetch, waitMs: async () => {} }) }
}

describe('askBotCall', () => {
  test('askBotCall returns the answer once the bot is done', async () => {
    const { fake, result } = call([Response.json(RUNNING), Response.json(DONE)])
    expect(await result).toEqual({ text: 'Mostly yes.', isError: false })
    expect(fake.seen[0]).toMatchObject({ method: 'POST', url: 'http://127.0.0.1:7812/api/bots/ask' })
    expect(fake.seen[0]!.headers.get('authorization')).toBe('Bearer skt_token')
    expect(JSON.parse(fake.seen[0]!.body)).toEqual({ bot: 'super-dev', question: 'q' })
    expect(fake.seen.slice(1).map(seen => seen.url)).toEqual(['http://127.0.0.1:7812/api/bots/asks/u1', 'http://127.0.0.1:7812/api/bots/asks/u1'])
  })

  test('a refusal comes back as a Not asked error', async () => {
    const fake = fakeFetch([Response.json({ error: "Legal check doesn't take questions from other bots." }, { status: 403 })])
    expect(await askBotCall(ASK, { bot: 'legal', question: 'q' }, { fetch: fake.fetch, waitMs: async () => {} }))
      .toEqual({ text: "Not asked: Legal check doesn't take questions from other bots.", isError: true })
  })

  test('a stopped answer tells the asking bot', async () => {
    expect(await call([Response.json({ ...DONE, status: 'stopped', answer: '' })]).result).toEqual({ text: 'Super Dev was stopped before it answered.', isError: true })
    expect(await call([Response.json({ ...DONE, status: 'stopped', answer: '', limit: true })]).result).toEqual({ text: 'Super Dev ran past its longest answer time and was stopped.', isError: true })
  })

  test('a failed answer gives the reason', async () => {
    expect(await call([Response.json({ ...DONE, status: 'failed', answer: '', error: 'Super Dev is no longer shared with Biz.' })]).result)
      .toEqual({ text: "Super Dev couldn't answer: Super Dev is no longer shared with Biz.", isError: true })
  })

  test('an empty answer is named, not passed on blank', async () => {
    expect(await call([Response.json({ ...DONE, answer: '' })]).result).toEqual({ text: 'Super Dev answered without any text.', isError: false })
  })

  test("a server that can't be reached when asking comes back as a Not asked error, so the owner still sees the call", async () => {
    const fake = fakeFetch([new Error('connection refused')])
    expect(await askBotCall(ASK, { bot: 'super-dev', question: 'q' }, { fetch: fake.fetch, waitMs: async () => {} }))
      .toEqual({ text: "Not asked: Shikidan didn't answer. Try again in a moment.", isError: true })
  })

  test('a server restart mid-wait is retried', async () => {
    const { result } = call([new Error('connection refused'), new Response('down', { status: 503 }), Response.json(DONE)])
    expect(await result).toEqual({ text: 'Mostly yes.', isError: false })
  })
})

describe('askToolDescription', () => {
  test('the description lists the bots it may ask', () => {
    const text = askToolDescription([{ id: 'super-dev', name: 'Super Dev', description: 'Answers technical questions' }, { id: 'ops', name: 'Ops', description: '' }])
    expect(text).toStartWith('Ask another bot in Shikidan a question and wait for its answer. It sees only your question, never this chat.')
    expect(text).toContain('- super-dev: Super Dev. Answers technical questions')
    expect(text).toEndWith('- ops: Ops')
  })
})

test("the ask tool waits longer than the longest answer plus the most time spent waiting for a person's OK", () => {
  const longestAnswerMinutes = botSchema.shape.limits.shape.maxRunMinutes.maxValue!
  expect(ASK_TOOL_TIMEOUT_MS).toBeGreaterThan(longestAnswerMinutes * 60_000 + ASK_PAUSE_CAP_MS)
})

describe('scheduleTaskCall', () => {
  const args = { name: 'Page stats', prompt: 'Report last week.', repeat: 'weekly' as const, time: '09:00', days: [1] }

  test('sends the task with its turn token and names the task it made', async () => {
    const nextAt = new Date(2026, 11, 21, 9).getTime()
    const fake = fakeFetch([Response.json({ task: { id: 'task-1', name: 'Page stats', when: 'Mondays 9:00', nextAt } })])
    const result = await scheduleTaskCall(ASK, args, { fetch: fake.fetch })
    expect(fake.seen[0]).toMatchObject({ method: 'POST', url: 'http://127.0.0.1:7812/api/bots/tasks' })
    expect(fake.seen[0]!.headers.get('authorization')).toBe('Bearer skt_token')
    expect(JSON.parse(fake.seen[0]!.body)).toEqual({ name: 'Page stats', prompt: 'Report last week.', timetable: { repeat: 'weekly', time: '09:00', days: [1] } })
    expect(result).toEqual({ text: 'Made task task-1 "Page stats": Mondays 9:00. Next run: Mon Dec 21 2026 09:00.', isError: false })
  })

  test('a refused or unanswered task says no task was made', async () => {
    expect(await scheduleTaskCall(ASK, args, { fetch: fakeFetch([Response.json({ error: 'Pick when the task runs.' }, { status: 400 })]).fetch }))
      .toEqual({ text: 'No task made: Pick when the task runs.', isError: true })
    expect((await scheduleTaskCall(ASK, args, { fetch: fakeFetch([new Error('down')]).fetch })).isError).toBe(true)
  })

  test('the description gives today and the time zone, so a once task gets the right date', () => {
    expect(taskToolDescription(new Date(2026, 11, 15, 14))).toContain('today is 2026-12-15')
  })
})
