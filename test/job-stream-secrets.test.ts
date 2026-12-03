import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { appendFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'

import { attentionKey, createAttentionStore } from '../server/attention'
import { createClaudeAccounts } from '../server/claude-accounts'
import { createJobManager, JOBS_FILE, LOGS_DIR, type JobManager, type JobRecord } from '../server/jobs'
import type { EngineResolver, EngineResolverParams } from '../server/jobs-engine-iface'
import { logSecrets, streamRedactor } from '../server/log-redaction'
import { attentionRoutes } from '../server/routes/attention'
import { createLogStreamResponse, jobsRoutes, SSE_TAIL_BYTES } from '../server/routes/jobs'
import { leakedRun } from './support/account-code'

let configDir: string
let home: string
const running: Array<{ manager: JobManager; id: string }> = []

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-stream-secrets-config-'))
  process.env.SKD_CONFIG_DIR = configDir
  home = await mkdtemp(join(tmpdir(), 'skd-stream-secrets-home-'))
})

afterEach(async () => {
  await Promise.all(running.splice(0).map(({ manager, id }) => manager.killJob(id)))
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(home, { recursive: true, force: true })
})

const unusedResolver: EngineResolver = () => ({ cmd: 'true', args: [], env: {} })
const serve = (manager: JobManager) => new Elysia().use(jobsRoutes(manager, unusedResolver))
const get = (path: string) => new Request(`http://localhost${path}`)

async function runningJob(manager: JobManager): Promise<string> {
  const result = await manager.createJob(
    { engine: 'claude', cwd: home, prompt: 'User message', label: 'Chat', purpose: 'chat' },
    () => ({ cmd: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'], env: {} }),
  )
  if (!result.ok) throw new Error(result.error)
  running.push({ manager, id: result.job.id })
  return result.job.id
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, marker: string): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + 3000
  while (!text.includes(marker)) {
    if (Date.now() > deadline) throw new Error(`stream never served ${marker}: ${text}`)
    const next = await Promise.race([reader.read(), Bun.sleep(3000).then(() => ({ done: true as const, value: undefined }))])
    if (next.done) break
    text += decoder.decode(next.value)
  }
  return text
}

function expectNoRunOf(served: string, code: string): void {
  for (let at = 0; at + 8 <= code.length; at += 1) expect(served).not.toContain(code.slice(at, at + 8))
}

const eventWith = (served: string, marker: string): string => served.split('\n\n').find(event => event.includes(marker)) ?? ''

describe('job log streams only send whole lines, so a code finished later is redacted whole', () => {
  test('(a) an unfinished last line longer than the opening window', async () => {
    const code = 'sk-ant-oat01-TESTlongwindow0123456789abcdef'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const id = await runningJob(manager)
    const cut = code.length - 12
    await writeFile(manager.logPath(id), `first line\nmarker-A ${'y'.repeat(SSE_TAIL_BYTES + 100)} ${code.slice(0, cut)}`)
    const reader = (await serve(manager).handle(get(`/api/jobs/${id}/stream`))).body!.getReader()
    await Bun.sleep(100)
    await appendFile(manager.logPath(id), `${code.slice(cut)} after\nend-marker\n`)
    const served = await readUntil(reader, 'end-marker')
    await reader.cancel()
    expect(served).not.toContain(code)
    expectNoRunOf(served, code)
    expect(served).toContain('[REDACTED]')
  })

  test('(b) an unfinished last line shorter than the opening window', async () => {
    const code = 'sk-ant-oat01-TESTshortwindow0123456789abcde'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const id = await runningJob(manager)
    const cut = code.length - 12
    await writeFile(manager.logPath(id), `first line\nmarker-B ${code.slice(0, cut)}`)
    const reader = (await serve(manager).handle(get(`/api/jobs/${id}/stream`))).body!.getReader()
    await Bun.sleep(100)
    await appendFile(manager.logPath(id), `${code.slice(cut)} after\nend-marker\n`)
    const served = await readUntil(reader, 'end-marker')
    await reader.cancel()
    expect(served).not.toContain(code)
    expectNoRunOf(served, code)
    expect(eventWith(served, 'marker-B')).toContain('[REDACTED]')
  })

  test('(c) a worker writes a code across two appends with no newline between them', async () => {
    const code = 'sk-ant-oat01-TESTsplitappend0123456789abcde'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await runningJob(manager)
    await writeFile(manager.logPath(id), 'first line\n')
    const size = (await stat(manager.logPath(id))).size
    const readers = await Promise.all(['stream', `live?turns=${id}:${size}`].map(async route => (await app.handle(get(`/api/jobs/${id}/${route}`))).body!.getReader()))
    await Bun.sleep(100)
    const cut = code.length - 12
    await appendFile(manager.logPath(id), `marker-C ${code.slice(0, cut)}`)
    await Bun.sleep(150)
    await appendFile(manager.logPath(id), `${code.slice(cut)} after\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      expect(served).not.toContain(code)
      expectNoRunOf(served, code)
      expect(eventWith(served, 'marker-C')).toContain('[REDACTED]')
    }
  })

  test('an unfinished last line is still sent, redacted, once the job ends', async () => {
    const code = 'sk-ant-oat01-TESTjobended0123456789abcdefgh'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const id = await runningJob(manager)
    await writeFile(manager.logPath(id), `first line\nlast words ${code} no newline`)
    const reader = (await serve(manager).handle(get(`/api/jobs/${id}/stream`))).body!.getReader()
    await Bun.sleep(100)
    running.splice(0)
    await manager.killJob(id)
    const served = await readUntil(reader, 'no newline')
    await reader.cancel()
    expect(served).not.toContain(code)
    expect(eventWith(served, 'no newline')).toContain('last words [REDACTED] no newline')
  })
})

const chatRecord = (id: string, extra: Partial<JobRecord> = {}): JobRecord => ({ id, engine: 'claude', cwd: home, worktree: null, baseRepo: null, baseBranch: null, label: 'Seeded chat', prompt: 'x', pid: 4242, status: 'done', startedAt: 1_000, turns: 1, slowAt: null, lastTool: null, endedAt: 2_000, exitCode: 0, diffStat: null, reviewedAt: null, sessionId: null, parentJobId: null, threadRoot: id, terminalId: null, reviewOf: null, model: null, purpose: 'chat', ...extra })

async function seed(record: JobRecord, log: string): Promise<void> {
  await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(record)}\n`)
  await mkdir(join(configDir, LOGS_DIR), { recursive: true })
  await writeFile(join(configDir, LOGS_DIR, `${record.id}.log`), `${log}\n`)
}

describe('parsed job events are redacted after JSON decoding', () => {
  test('(d) a code spelled with a \\u002d escape never comes back decoded', async () => {
    const code = 'sk-ant-oat01-TESTescaped0123456789abcdefgh'
    const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `detail ${code} end` }] } })
    const escaped = line.replace('oat01-', 'oat01\\u002d')
    expect(escaped).not.toContain(code)
    await seed(chatRecord('escaped-chat'), escaped)
    await createClaudeAccounts(configDir).add('palm', code)
    const app = serve(createJobManager({ home }))
    for (const route of ['activity', 'thread', 'export.md']) {
      const response = await app.handle(get(`/api/jobs/escaped-chat/${route}`))
      expect(response.status).toBe(200)
      const body = await response.text()
      expect(body).not.toContain(code)
      expect(body).toContain('[REDACTED]')
    }
  })
})

describe('job records are served without worker fields that hold a code', () => {
  test('(e) a sessionId and lastTool saved before the account was added are left out', async () => {
    const code = 'sk-ant-oat01-TESTsavedrecord0123456789abcde'
    await seed(chatRecord('saved-chat', { sessionId: `session-${code}`, lastTool: `Bash ${code}` }), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } }))
    const manager = createJobManager({ home })
    await createClaudeAccounts(configDir).add('palm', code)
    const app = serve(manager)

    const list = await app.handle(get('/api/jobs'))
    expect(list.status).toBe(200)
    const listed = (await list.json() as { jobs: Array<Record<string, unknown>> }).jobs.find(job => job.id === 'saved-chat')
    expect(listed).toMatchObject({ id: 'saved-chat', label: 'Seeded chat' })
    expect(listed).not.toHaveProperty('sessionId')
    expect(listed).not.toHaveProperty('lastTool')

    const thread = await app.handle(get('/api/jobs/saved-chat/thread'))
    expect(thread.status).toBe(200)
    expect(await thread.text()).not.toContain(code)

    const patched = await app.handle(new Request('http://localhost/api/jobs/saved-chat', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Renamed' }) }))
    expect(patched.status).toBe(200)
    const record = await patched.json() as Record<string, unknown>
    expect(record).toMatchObject({ id: 'saved-chat', label: 'Renamed' })
    expect(record).not.toHaveProperty('sessionId')
    expect(record).not.toHaveProperty('lastTool')
  })
})

const textDeltaAt = (index: number, text: string) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } }, session_id: 'session-1', parent_tool_use_id: null, uuid: 'uuid-1' })
const textDelta = (text: string) => textDeltaAt(0, text)
const blockStopAt = (index: number) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index } })
const blockStop = blockStopAt(0)
const assistantSays = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const dataLines = (served: string): string[] => served.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice('data: '.length))

function deltaTexts(served: string): string[] {
  return dataLines(served).flatMap(line => {
    try {
      const parsed = JSON.parse(line) as { type?: string; event?: { delta?: { type?: string; text?: string } } }
      return parsed.type === 'stream_event' && parsed.event?.delta?.type === 'text_delta' ? [parsed.event.delta.text ?? ''] : []
    } catch {
      return []
    }
  })
}

async function openBothStreams(manager: JobManager): Promise<{ id: string; readers: Array<ReadableStreamDefaultReader<Uint8Array>> }> {
  const app = serve(manager)
  const id = await runningJob(manager)
  await writeFile(manager.logPath(id), 'first line\n')
  const size = (await stat(manager.logPath(id))).size
  const readers = await Promise.all(['stream', `live?turns=${id}:${size}`].map(async route => (await app.handle(get(`/api/jobs/${id}/${route}`))).body!.getReader()))
  await Bun.sleep(100)
  return { id, readers }
}

describe('live text deltas never piece a code together', () => {
  test('(a) a code split across two text deltas reaches neither stream, and the final message is redacted', async () => {
    const code = 'sk-ant-oat01-TESTdeltasplit0123456789abcdef'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${textDelta('The code is ')}\n${textDelta(code.slice(0, 12))}\n`)
    await Bun.sleep(150)
    await appendFile(manager.logPath(id), `${[textDelta(`${code.slice(12)} and more`), textDelta(' in the same block'), blockStop, assistantSays(`The code is ${code} and more in the same block`), textDelta('Next reply')].join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      const live = deltaTexts(served).join('')
      expect(leakedRun(live, code)).toBeUndefined()
      expect(live).toBe('The code is [REDACTED] and more in the same blockNext reply')
      expect(served).not.toContain(code)
      expect(eventWith(served, '"assistant"')).toContain('The code is [REDACTED] and more in the same block')
    }
  })

  test('(b) text deltas with no code arrive byte for byte, in order', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTplaintext0123456789abcdefg')
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    const first = ['Hello', ' — สวัสดี', ' keys start with sk-ant- and so on', ' "quoted"\nnext line']
    const second = ['Second message', ' after the first']
    await appendFile(manager.logPath(id), `${[...first.map(textDelta), blockStop, assistantSays(first.join('')), ...second.map(textDelta)].join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      expect(deltaTexts(served)).toEqual([...first, ...second])
      expect(dataLines(served).filter(line => line.includes('text_delta'))).toEqual([...first, ...second].map(textDelta))
    }
  })

  test('(b2) a delta ending in the first characters of a code moves them to the next delta, same text, same lines in the same order', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTplaintext0123456789abcdefg')
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    const sent = ['This is', ' fine', ' keys start with sk-ant-', ' and stop']
    await appendFile(manager.logPath(id), `${sent.map(textDelta).join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      expect(deltaTexts(served)).toEqual(['This i', 's fine', ' keys start with ', 'sk-ant- and stop'])
    }
  })

  test('(c) a delta ending in a harmless 10-character code start is held, then sent whole with the next delta', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESToatmeal0123456789abcdefghi')
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${textDelta('Breakfast is sk-ant-oat')}\n`)
    await Bun.sleep(150)
    await appendFile(manager.logPath(id), `${textDelta('meal with honey')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      expect(deltaTexts(served)).toEqual(['Breakfast is ', 'sk-ant-oatmeal with honey'])
    }
  })

  test('(f) a code whose first 7 characters end one block and whose rest starts the next never joins up in the live text', async () => {
    const code = 'sk-ant-oat01-TESTacrossblocks0123456789abc'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${[textDeltaAt(0, `The code is ${code.slice(0, 7)}`), blockStopAt(0), textDeltaAt(1, `${code.slice(7)} and more`), textDeltaAt(1, ' still more'), blockStopAt(1), assistantSays(`The code is ${code} and more still more`), textDelta('Next reply')].join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      const live = deltaTexts(served).join('')
      expect(leakedRun(live, code)).toBeUndefined()
      expect(live).toBe('The code is [REDACTED] and more still moreNext reply')
      expect(served).not.toContain(code)
    }
  })

  test('(g) a harmless 10-character code start at the end of a block waits with its block stop until the next block shows it is no code, then goes out in its own block', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESToatmeal0123456789abcdefghi')
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${textDeltaAt(0, 'Breakfast is sk-ant-oat')}\n${blockStopAt(0)}\nstop-marker\n`)
    await Bun.sleep(150)
    await appendFile(manager.logPath(id), `${textDeltaAt(1, 'meal with honey')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      const lines = dataLines(served)
      expect(deltaTexts(served)).toEqual(['Breakfast is ', 'sk-ant-oat', 'meal with honey'])
      const heldAt = lines.findIndex(line => line.includes('"sk-ant-oat"'))
      expect(lines.indexOf(blockStopAt(0))).toBeGreaterThan(heldAt)
      expect(lines.indexOf('stop-marker')).toBeGreaterThan(heldAt)
    }
  })

  test('(h) a code spread over three deltas in two blocks is caught', async () => {
    const code = 'sk-ant-oat01-TESTthreedeltas0123456789abc'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${[textDeltaAt(0, `Look: ${code.slice(0, 7)}`), blockStopAt(0), textDeltaAt(1, code.slice(7, 11)), textDeltaAt(1, `${code.slice(11)} and more`), blockStopAt(1), assistantSays(`Look: ${code} and more`), textDelta('Next reply')].join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      const live = deltaTexts(served).join('')
      expect(leakedRun(live, code)).toBeUndefined()
      expect(live).toBe('Look: [REDACTED] and moreNext reply')
      expect(served).not.toContain(code)
    }
  })

  test('(i) a held harmless code start is sent when the job log ends without a block stop', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESToatmeal0123456789abcdefghi')
    const path = join(configDir, 'ended.log')
    await writeFile(path, `${textDelta('Breakfast is sk-ant-oat')}\n`)
    const controller = new AbortController()
    const reader = createLogStreamResponse(path, controller.signal, streamRedactor(await logSecrets()), undefined, () => false).body!.getReader()
    const served = await readUntil(reader, '"sk-ant-oat"')
    controller.abort()
    expect(deltaTexts(served)).toEqual(['Breakfast is ', 'sk-ant-oat'])
  })

  test('(j) /live sends a held harmless code start when the job dies without a final line', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESToatmeal0123456789abcdefghi')
    const manager = createJobManager({ home })
    const id = await runningJob(manager)
    await writeFile(manager.logPath(id), 'first line\n')
    const size = (await stat(manager.logPath(id))).size
    const reader = (await serve(manager).handle(get(`/api/jobs/${id}/live?turns=${id}:${size}`))).body!.getReader()
    await appendFile(manager.logPath(id), `${textDelta('Breakfast is sk-ant-oat')}\n`)
    const before = await readUntil(reader, 'Breakfast is ')
    await manager.killJob(id)
    const served = before + await readUntil(reader, '"sk-ant-oat"')
    await reader.cancel()
    expect(deltaTexts(served)).toEqual(['Breakfast is ', 'sk-ant-oat'])
  })
})

describe('saved text is checked for codes when it is served', () => {
  test('(d) a saved chat allow rule holding a code is left out of the job record', async () => {
    const code = 'sk-ant-oat01-TESTallowrule0123456789abcdefg'
    await seed(chatRecord('rules-chat', { allowRules: ['Bash(ls:*)', `Bash(curl -H "x-api-key: ${code}":*)`] }), assistantSays('hello'))
    const manager = createJobManager({ home })
    await createClaudeAccounts(configDir).add('palm', code)
    const response = await serve(manager).handle(get('/api/jobs'))
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).not.toContain(code)
    const listed = (JSON.parse(body) as { jobs: Array<Record<string, unknown>> }).jobs.find(job => job.id === 'rules-chat')
    expect(listed?.allowRules).toEqual(['Bash(ls:*)'])
  })

  test('(f) a saved chat allow rule holding a code is not handed to the next turn as an allowed tool, even before anything loaded the codes', async () => {
    const code = 'sk-ant-oat01-TESTlaunchrule0123456789abcdef'
    await seed(chatRecord('launch-chat', { sessionId: 'session-1', allowRules: ['Bash(ls:*)', `Bash(curl -H "x-api-key: ${code}":*)`] }), assistantSays('hello'))
    await writeFile(join(configDir, 'claude-accounts.json'), JSON.stringify({ accounts: { palm: { token: code, addedAt: '2026-12-01T00:00:00.000Z' } }, active: null }))
    const manager = createJobManager({ home })
    const calls: EngineResolverParams[] = []
    const result = await manager.createJob({ engine: 'claude', cwd: home, prompt: 'again', label: 'Chat', purpose: 'chat', threadRoot: 'launch-chat' }, params => { calls.push(params); return { cmd: 'true', args: [], env: {} } })
    if (result.ok) running.push({ manager, id: result.job.id })
    expect(result.ok).toBe(true)
    expect(calls[0]!.allowedTools).toEqual(['Bash(ls:*)'])
  })

  test('(d) an attention item holding a code is served with the code replaced, listed and streamed', async () => {
    const code = 'sk-ant-oat01-TESTattention0123456789abcdefg'
    await createClaudeAccounts(configDir).add('palm', code)
    const store = createAttentionStore(join(configDir, 'attention.json'))
    const key = attentionKey.permission('j1', 'r1')
    await store.raise({ key, kind: 'permission', title: 'Chat', detail: `Wants to run curl with ${code}`, command: `curl -H "x-api-key: ${code}"`, chatId: 'c1', jobId: 'j1', requestId: 'r1', fields: { header: code } })
    const app = new Elysia().use(attentionRoutes(store))
    const local = (path: string, init: RequestInit = {}) => app.handle(new Request(`http://127.0.0.1:7777${path}`, { ...init, headers: { host: '127.0.0.1:7777' } }))

    const listed = await (await local('/api/attention')).text()
    expect(listed).not.toContain(code)
    expect((JSON.parse(listed) as { items: unknown[] }).items[0]).toMatchObject({ key, detail: 'Wants to run curl with [REDACTED]', command: 'curl -H "x-api-key: [REDACTED]"', fields: { header: '[REDACTED]' } })

    const controller = new AbortController()
    const reader = (await local('/api/attention/stream', { signal: controller.signal })).body!.getReader()
    const streamed = new TextDecoder().decode((await reader.read()).value)
    controller.abort()
    expect(streamed).not.toContain(code)
    expect(streamed).toContain('Wants to run curl with [REDACTED]')
  })

  test('(g) an attention item whose fields key holds a code is served without that entry, listed and streamed', async () => {
    const code = 'sk-ant-oat01-TESTattentionkey0123456789abcd'
    await createClaudeAccounts(configDir).add('palm', code)
    const store = createAttentionStore(join(configDir, 'attention.json'))
    const key = attentionKey.permission('j1', 'r1')
    await store.raise({ key, kind: 'permission', title: 'Chat', detail: 'Wants to run curl', chatId: 'c1', jobId: 'j1', requestId: 'r1', fields: { [`x-api-key: ${code}`]: 'header', tool: 'Bash' } })
    const app = new Elysia().use(attentionRoutes(store))
    const local = (path: string, init: RequestInit = {}) => app.handle(new Request(`http://127.0.0.1:7777${path}`, { ...init, headers: { host: '127.0.0.1:7777' } }))

    const listed = await (await local('/api/attention')).text()
    expect(listed).not.toContain(code)
    expect((JSON.parse(listed) as { items: Array<{ fields?: unknown }> }).items[0]?.fields).toEqual({ tool: 'Bash' })

    const controller = new AbortController()
    const reader = (await local('/api/attention/stream', { signal: controller.signal })).body!.getReader()
    const streamed = new TextDecoder().decode((await reader.read()).value)
    controller.abort()
    expect(streamed).not.toContain(code)
    expect(streamed).toContain('"fields":{"tool":"Bash"}')
  })
})

describe('a job that stops while its stream opens', () => {
  test('(e) still sends its unfinished last line, redacted, to a stream opened at an offset', async () => {
    const code = 'sk-ant-oat01-TESTsettled0123456789abcdefgh'
    await createClaudeAccounts(configDir).add('palm', code)
    const head = 'first line\n'
    await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify(chatRecord('settled-chat'))}\n`)
    await mkdir(join(configDir, LOGS_DIR), { recursive: true })
    await writeFile(join(configDir, LOGS_DIR, 'settled-chat.log'), `${head}last words ${code} no newline`)
    const response = await serve(createJobManager({ home })).handle(get(`/api/jobs/settled-chat/stream?offset=${Buffer.byteLength(head)}`))
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    const served = await readUntil(reader, 'no newline')
    await reader.cancel()
    expect(served).not.toContain(code)
    expect(eventWith(served, 'no newline')).toContain('last words [REDACTED] no newline')
  })

  test('(f) still sends its unfinished last line, redacted, when the job stops while a stream with no offset opens', async () => {
    const code = 'sk-ant-oat01-TESTsetupstop0123456789abcdefg'
    await createClaudeAccounts(configDir).add('palm', code)
    const path = join(configDir, 'setup-stop.log')
    await writeFile(path, `first line\nlast words ${code} no newline`)
    let checks = 0
    const controller = new AbortController()
    const reader = createLogStreamResponse(path, controller.signal, streamRedactor(await logSecrets()), undefined, () => ++checks <= 2).body!.getReader()
    const served = await readUntil(reader, 'no newline')
    controller.abort()
    expect(checks).toBeGreaterThanOrEqual(3)
    expect(served).not.toContain(code)
    expect(eventWith(served, 'no newline')).toContain('last words [REDACTED] no newline')
  })
})

const resultLine = JSON.stringify({ type: 'result', subtype: 'success', result: 'done' })

function logDeltaTexts(log: string): string[] {
  return deltaTexts(log.split('\n').map(line => `data: ${line}`).join('\n'))
}

type ThreadSnapshot = { messages: Array<{ role: string; kind?: string; jobId?: string; text?: string }>; live: { jobId: string; offset: number; partial: boolean } | null }

describe('one delta-aware view serves every log reader', () => {
  for (const route of ['stream', 'live'] as const) {
    test(`a chat opened mid-reply shows no part of a code across its /thread snapshot and /${route} from that offset`, async () => {
      const code = 'sk-ant-oat01-TESTmidreply0123456789abcdefgh'
      await createClaudeAccounts(configDir).add('palm', code)
      const manager = createJobManager({ home })
      const app = serve(manager)
      const id = await runningJob(manager)
      await writeFile(manager.logPath(id), `${textDelta('The code is ')}\n${textDelta(code.slice(0, 12))}\n`)
      const thread = await (await app.handle(get(`/api/jobs/${id}/thread`))).json() as ThreadSnapshot
      expect(thread.live?.jobId).toBe(id)
      const snapshot = thread.messages.filter(message => message.role === 'assistant' && message.kind === 'text' && message.jobId === id).map(message => message.text ?? '').join('')
      const offset = thread.live!.offset
      const reader = (await app.handle(get(route === 'stream' ? `/api/jobs/${id}/stream?offset=${offset}` : `/api/jobs/${id}/live?turns=${id}:${offset}`))).body!.getReader()
      await Bun.sleep(100)
      await appendFile(manager.logPath(id), `${textDelta(`${code.slice(12)} and more`)}\nend-marker\n`)
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      const shown = snapshot + deltaTexts(served).join('')
      expect(leakedRun(shown, code)).toBeUndefined()
      expect(shown).toContain('[REDACTED] and more')
    })
  }

  const splits: Array<[string, (code: string) => string[]]> = [
    ['two adjacent text deltas', code => [textDelta('A: '), textDelta(code.slice(0, 20)), textDelta(`${code.slice(20)} end`)]],
    ['three adjacent text deltas', code => [textDelta('A: '), textDelta(code.slice(0, 14)), textDelta(code.slice(14, 28)), textDelta(`${code.slice(28)} end`)]],
    ['two content blocks', code => [textDeltaAt(0, `A: ${code.slice(0, 20)}`), blockStopAt(0), textDeltaAt(1, `${code.slice(20)} end`), blockStopAt(1)]],
  ]
  for (const [where, lines] of splits) {
    test(`the full log route hides a code split across ${where}`, async () => {
      const code = 'sk-ant-oat01-TESTfulllog0123456789abcdefghij'
      await seed(chatRecord('split-chat'), [...lines(code), resultLine].join('\n'))
      await createClaudeAccounts(configDir).add('palm', code)
      const response = await serve(createJobManager({ home })).handle(get('/api/jobs/split-chat/log'))
      expect(response.status).toBe(200)
      const body = await response.text()
      const joined = logDeltaTexts(body).join('')
      expect(leakedRun(body, code)).toBeUndefined()
      expect(leakedRun(joined, code)).toBeUndefined()
      expect(joined).toBe('A: [REDACTED] end')
    })
  }

  test('a harmless 16-character code start never mutes the rest of a reply that ends with a result and no assistant line', async () => {
    const code = 'sk-ant-oat01-TESTharmless0123456789abcdefgh'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    const text = [`Here is ${code.slice(0, 16)}`, 'z'.repeat(200)]
    await appendFile(manager.logPath(id), `${[...text.map(textDelta), resultLine].join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      expect(deltaTexts(served).join('')).toBe(text.join(''))
    }
  })

  test('a code sent one character per delta for its first 20 characters leaves no 12-character run in the log route or either stream', async () => {
    const code = 'sk-ant-oat01-TESTonebyone0123456789abcdefgh'
    const lines = [...[...code.slice(0, 20)].map(textDelta), textDelta(`${code.slice(20)} tail`)]
    await seed(chatRecord('onebyone-chat'), [...lines, resultLine].join('\n'))
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const logged = logDeltaTexts(await (await serve(manager).handle(get('/api/jobs/onebyone-chat/log'))).text()).join('')
    expect(leakedRun(logged, code)).toBeUndefined()
    expect(logged).toBe('[REDACTED] tail')
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${lines.join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      const live = deltaTexts(served).join('')
      expect(leakedRun(live, code)).toBeUndefined()
    }
  })
})

const deltaOf = (type: string, field: string, text: string) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type, [field]: text } }, session_id: 'session-1' })

function fieldTexts(lines: string[], type: string, field: string): string[] {
  return lines.flatMap(line => {
    try {
      const parsed = JSON.parse(line) as { type?: string; event?: { delta?: Record<string, unknown> } }
      const delta = parsed.event?.delta
      return parsed.type === 'stream_event' && delta?.type === type && typeof delta[field] === 'string' ? [delta[field] as string] : []
    } catch {
      return []
    }
  })
}

describe('every delta type goes through the view', () => {
  const kinds: Array<[string, string]> = [['thinking_delta', 'thinking'], ['input_json_delta', 'partial_json']]
  for (const [type, field] of kinds) {
    test(`a code split across two ${type} records never comes out joined in the full log route, /stream or /live`, async () => {
      const code = 'sk-ant-oat01-TESTpieces0123456789abcdefghij'
      const lines = [deltaOf(type, field, `A: ${code.slice(0, 20)}`), deltaOf(type, field, `${code.slice(20)} end`)]
      await seed(chatRecord('pieces-chat'), [...lines, resultLine].join('\n'))
      await createClaudeAccounts(configDir).add('palm', code)
      const manager = createJobManager({ home })
      const logged = fieldTexts((await (await serve(manager).handle(get('/api/jobs/pieces-chat/log'))).text()).split('\n'), type, field).join('')
      expect(leakedRun(logged, code)).toBeUndefined()
      expect(logged).toBe('A: [REDACTED] end')
      const { id, readers } = await openBothStreams(manager)
      await appendFile(manager.logPath(id), `${lines.join('\n')}\nend-marker\n`)
      for (const reader of readers) {
        const served = await readUntil(reader, 'end-marker')
        await reader.cancel()
        const live = fieldTexts(dataLines(served), type, field).join('')
        expect(leakedRun(live, code)).toBeUndefined()
        expect(live).toBe('A: [REDACTED] end')
      }
    })
  }

  test('harmless thinking text reaches the full log route and both streams byte for byte', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTplainthink0123456789abcdef')
    const lines = [deltaOf('thinking_delta', 'thinking', 'Let me think — สวัสดี'), deltaOf('thinking_delta', 'thinking', ' "quoted" ok.')]
    await seed(chatRecord('think-chat'), [...lines, resultLine].join('\n'))
    const manager = createJobManager({ home })
    const logged = (await (await serve(manager).handle(get('/api/jobs/think-chat/log'))).text()).split('\n')
    expect(logged.filter(line => line.includes('thinking_delta'))).toEqual(lines)
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${lines.join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      expect(dataLines(served).filter(line => line.includes('thinking_delta'))).toEqual(lines)
    }
  })
})

describe('SSE snapshots wait for their redactor', () => {
  test('an attention stream never serializes a code whose account store read is still running when the debounce fires', async () => {
    const code = 'sk-ant-oat01-TESTslowstore0123456789abcdefg'
    const store = createAttentionStore(join(configDir, 'attention.json'))
    const app = new Elysia().use(attentionRoutes(store))
    const controller = new AbortController()
    const reader = (await app.handle(new Request('http://127.0.0.1:7777/api/attention/stream', { signal: controller.signal, headers: { host: '127.0.0.1:7777' } }))).body!.getReader()
    await reader.read()
    const accounts = join(configDir, 'claude-accounts.json')
    expect(Bun.spawnSync(['mkfifo', accounts]).exitCode).toBe(0)
    await store.raise({ key: attentionKey.permission('j1', 'r1'), kind: 'permission', title: 'Chat', detail: `Wants to run curl with ${code}`, chatId: 'c1', jobId: 'j1', requestId: 'r1' })
    await Bun.sleep(300)
    const file = JSON.stringify({ accounts: { palm: { token: code, addedAt: '2026-12-01T00:00:00.000Z' } }, active: null })
    await writeFile(join(configDir, 'accounts.tmp'), file)
    await writeFile(accounts, file)
    await rename(join(configDir, 'accounts.tmp'), accounts)
    const served = await readUntil(reader, 'Wants to run curl')
    controller.abort()
    expect(served).not.toContain(code)
    expect(served).toContain('Wants to run curl with [REDACTED]')
  })
})

describe('a stopped job whose log still grows', () => {
  test('a code cut between two reads of an unfinished last line is still redacted whole', async () => {
    const code = 'sk-ant-oat01-TESTgrowsafterstop0123456789ab'
    await createClaudeAccounts(configDir).add('palm', code)
    const path = join(configDir, 'grows.log')
    await writeFile(path, `first line\nx ${code.slice(0, 20)}`)
    const controller = new AbortController()
    const reader = createLogStreamResponse(path, controller.signal, streamRedactor(await logSecrets()), undefined, () => false).body!.getReader()
    const first = new TextDecoder().decode((await reader.read()).value)
    await Bun.sleep(100)
    await appendFile(path, `${code.slice(20)} after\nend-marker\n`)
    const served = first + await readUntil(reader, 'end-marker')
    controller.abort()
    expect(leakedRun(served, code)).toBeUndefined()
    expect(served).toContain('[REDACTED] after')
  })
})

describe('job end releases held text once', () => {
  test('a job whose last output is Checks pass with no newline streams Checks pass whole when it ends', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTcheckspass0123456789abcde')
    const manager = createJobManager({ home })
    const id = await runningJob(manager)
    await writeFile(manager.logPath(id), 'first line\nChecks pass')
    const reader = (await serve(manager).handle(get(`/api/jobs/${id}/stream`))).body!.getReader()
    const before = await readUntil(reader, 'first line')
    running.splice(0)
    await manager.killJob(id)
    const served = before + await readUntil(reader, 'Checks pass')
    await reader.cancel()
    expect(dataLines(served).join('')).toBe('first lineChecks pass')
  })

  test('a stream opened after the job stopped sends the held end of Checks pass once its log stays quiet', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTcheckspass0123456789abcde')
    const path = join(configDir, 'stopped.log')
    await writeFile(path, 'first line\nChecks pass')
    const controller = new AbortController()
    const reader = createLogStreamResponse(path, controller.signal, streamRedactor(await logSecrets()), undefined, () => false).body!.getReader()
    const served = await readUntil(reader, 'data: s\n')
    controller.abort()
    const payloads = served.split('\n\n').filter(event => event.startsWith('data: ')).map(event => dataLines(event).join('\n'))
    expect(payloads.join('')).toBe('first line\nChecks pass')
  })
})

describe('piece-wise bridge records and running reads', () => {
  test('a code split across two stderr chunks never comes out joined in the full log route', async () => {
    const code = 'sk-ant-oat01-TESTstderrsplit0123456789abcde'
    const stderrOf = (text: string) => JSON.stringify({ type: 'skd_stderr', skd: true, text })
    await seed(chatRecord('stderr-chat'), [stderrOf(`warn: ${code.slice(0, 20)}`), stderrOf(`${code.slice(20)} done\n`), resultLine].join('\n'))
    await createClaudeAccounts(configDir).add('palm', code)
    const body = await (await serve(createJobManager({ home })).handle(get('/api/jobs/stderr-chat/log'))).text()
    const joined = body.split('\n').flatMap(line => { try { const parsed = JSON.parse(line) as { type?: string; text?: string }; return parsed.type === 'skd_stderr' ? [parsed.text ?? ''] : [] } catch { return [] } }).join('')
    expect(leakedRun(joined, code)).toBeUndefined()
    expect(joined).toBe('warn: [REDACTED] done\n')
  })

  test('the log of a running job never sends the start of a code that ends its unfinished last line', async () => {
    const code = 'sk-ant-oat01-TESTrunningread0123456789abcde'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const id = await runningJob(manager)
    await writeFile(manager.logPath(id), `first line\nkey: ${code.slice(0, 20)}`)
    const before = await (await serve(manager).handle(get(`/api/jobs/${id}/log`))).text()
    await appendFile(manager.logPath(id), `${code.slice(20)} after\n`)
    const after = await (await serve(manager).handle(get(`/api/jobs/${id}/log`))).text()
    expect(leakedRun(before + after, code)).toBeUndefined()
    expect(before).toBe('first line\nkey: ')
    expect(after).toBe('first line\nkey: [REDACTED] after\n')
  })
})

describe('a final record without a newline', () => {
  const code = 'sk-ant-oat01-TESTqzxe5k9m0123456789bcdfgh'

  async function servedThroughEnd(route: (id: string, size: number) => string): Promise<string> {
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const id = await runningJob(manager)
    await writeFile(manager.logPath(id), 'first line\n')
    const size = (await stat(manager.logPath(id))).size
    const reader = (await serve(manager).handle(get(route(id, size)))).body!.getReader()
    await appendFile(manager.logPath(id), `${textDelta(`Key ${code.slice(0, 20)}`)}\n`)
    const before = await readUntil(reader, 'Key ')
    await appendFile(manager.logPath(id), textDelta(`${code.slice(20)} done`))
    running.splice(0)
    await manager.killJob(id)
    const served = before + await readUntil(reader, ' done')
    await reader.cancel()
    return served
  }

  test('/live reads it before its end flush, so a code it completes is sent as [REDACTED]', async () => {
    const served = await servedThroughEnd((id, size) => `/api/jobs/${id}/live?turns=${id}:${size}`)
    expect(deltaTexts(served).join('')).toBe('Key [REDACTED] done')
    expect(leakedRun(served, code, 4)).toBeUndefined()
  })

  test('/stream reads it before its end flush, so a code it completes is sent as [REDACTED]', async () => {
    const served = await servedThroughEnd(id => `/api/jobs/${id}/stream`)
    expect(deltaTexts(served).join('')).toBe('Key [REDACTED] done')
    expect(leakedRun(served, code, 4)).toBeUndefined()
  })
})

describe('tool input held at a block end stays in that block', () => {
  const toolDeltaAt = (index: number, json: string) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json } } })
  const blocks = [toolDeltaAt(0, '{"path":"docs'), blockStopAt(0), toolDeltaAt(1, '{"path":"src"}'), blockStopAt(1)]
  const toolInputByBlock = (lines: string[]): Record<number, string> => {
    const byBlock: Record<number, string> = {}
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as { event?: { type?: string; index?: number; delta?: { type?: string; partial_json?: string } } }
        if (parsed.event?.type === 'content_block_delta' && parsed.event.delta?.type === 'input_json_delta') byBlock[parsed.event.index!] = (byBlock[parsed.event.index!] ?? '') + parsed.event.delta.partial_json
      } catch {
        continue
      }
    }
    return byBlock
  }

  test('the full log route rebuilds each tool block\'s input as written', async () => {
    await seed(chatRecord('tool-chat'), [...blocks, resultLine].join('\n'))
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTqzxf6k9m0123456789bcdfgh')
    const body = await (await serve(createJobManager({ home })).handle(get('/api/jobs/tool-chat/log'))).text()
    expect(toolInputByBlock(body.split('\n'))).toEqual({ 0: '{"path":"docs', 1: '{"path":"src"}' })
  })

  test('/stream and /live rebuild each tool block\'s input as written', async () => {
    await createClaudeAccounts(configDir).add('palm', 'sk-ant-oat01-TESTqzxf6k9m0123456789bcdfgh')
    const manager = createJobManager({ home })
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${blocks.join('\n')}\nend-marker\n`)
    for (const reader of readers) {
      const served = await readUntil(reader, 'end-marker')
      await reader.cancel()
      expect(toolInputByBlock(dataLines(served))).toEqual({ 0: '{"path":"docs', 1: '{"path":"src"}' })
    }
  })
})

describe('a code split across two blocks of the same kind', () => {
  const deltaAt = (type: string, field: string, index: number, text: string) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type, [field]: text } }, session_id: 'session-1' })
  const recordOf = (kind: string, text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: kind, [kind]: text }] } })
  const parsedLines = (lines: string[]) => lines.flatMap(line => { try { return [JSON.parse(line) as { type?: string; event?: { type?: string; index?: number; delta?: Record<string, unknown> }; message?: { content?: Array<Record<string, unknown>> } }] } catch { return [] } })
  function byBlock(lines: string[], type: string, field: string): Record<number, string> {
    const blocks: Record<number, string> = {}
    for (const parsed of parsedLines(lines)) if (parsed.event?.type === 'content_block_delta' && parsed.event.delta?.type === type) blocks[parsed.event.index!] = (blocks[parsed.event.index!] ?? '') + String(parsed.event.delta[field])
    return blocks
  }
  const recordTexts = (lines: string[], kind: string): string[] => parsedLines(lines).flatMap(parsed => parsed.type === 'assistant' ? (parsed.message?.content ?? []).filter(block => block.type === kind).map(block => String(block[kind])) : [])

  async function servedEverywhere(chat: string, lines: string[], code: string): Promise<string[][]> {
    await seed(chatRecord(chat), [...lines, resultLine].join('\n'))
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const logged = (await (await serve(manager).handle(get(`/api/jobs/${chat}/log`))).text()).split('\n')
    const { id, readers } = await openBothStreams(manager)
    await appendFile(manager.logPath(id), `${lines.join('\n')}\nend-marker\n`)
    const streamed: string[][] = []
    for (const reader of readers) {
      streamed.push(dataLines(await readUntil(reader, 'end-marker')))
      await reader.cancel()
    }
    return [logged, ...streamed]
  }

  const kinds: Array<[string, string]> = [['text_delta', 'text'], ['thinking_delta', 'thinking']]
  for (const [type, kind] of kinds) {
    test(`${kind}: no part of the code reaches the full log route, /stream or /live, and each block keeps its own text`, async () => {
      const code = 'sk-ant-oat01-TESTtwoblocks0123456789abcdefg'
      const lines = [deltaAt(type, kind, 0, `Look: ${code.slice(0, 20)}`), blockStopAt(0), recordOf(kind, `Look: ${code.slice(0, 20)}`), deltaAt(type, kind, 1, `${code.slice(20)} and more`), blockStopAt(1), recordOf(kind, `${code.slice(20)} and more`)]
      for (const served of await servedEverywhere('blocks-chat', lines, code)) {
        expect(leakedRun(served.join('\n'), code, 6)).toBeUndefined()
        expect(byBlock(served, type, kind)).toEqual({ 0: 'Look: [REDACTED]', 1: ' and more' })
        expect(recordTexts(served, kind)).toEqual(['Look: [REDACTED]', ' and more'])
      }
    })

    test(`${kind}: a block ending in a code's first letters that the next block doesn't finish reaches every route with its own text and records byte for byte`, async () => {
      const code = 'sk-ant-oat01-TESToatmeal0123456789abcdefghi'
      const lines = [deltaAt(type, kind, 0, 'Breakfast is sk-ant-oat'), blockStopAt(0), recordOf(kind, 'Breakfast is sk-ant-oat'), deltaAt(type, kind, 1, 'meal with honey'), blockStopAt(1), recordOf(kind, 'meal with honey')]
      for (const served of await servedEverywhere('oat-chat', lines, code)) {
        expect(byBlock(served, type, kind)).toEqual({ 0: 'Breakfast is sk-ant-oat', 1: 'meal with honey' })
        expect(served.filter(line => line.includes('"assistant"'))).toEqual([lines[2], lines[5]])
      }
    })
  }
})
