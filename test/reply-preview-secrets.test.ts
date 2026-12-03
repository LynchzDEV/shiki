import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Elysia } from 'elysia'

import { writeConnector } from '../server/connectors/token-store'
import { createJobManager, JOBS_FILE, LOGS_DIR, type JobManager, type JobRecord } from '../server/jobs'
import type { EngineResolver } from '../server/jobs-engine-iface'
import { createMcpStore } from '../server/mcp-store'
import { createClaudeAccounts } from '../server/claude-accounts'
import { rememberSecrets } from '../server/remembered-secrets'
import { createLatestReplies, replyPreviewFrom } from '../server/reply-preview'
import { historyRoutes } from '../server/routes/history'
import { jobsRoutes, SSE_TAIL_BYTES } from '../server/routes/jobs'
import { redactedTailReader } from '../server/log-redaction'
import { writeSecrets } from '../server/secrets'
import { leakedRun } from './support/account-code'

let configDir: string
let home: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-preview-secrets-config-'))
  process.env.SKD_CONFIG_DIR = configDir
  home = await mkdtemp(join(tmpdir(), 'mc-preview-secrets-home-'))
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
  await rm(home, { recursive: true, force: true })
})

const unusedResolver: EngineResolver = () => ({ cmd: 'true', args: [], env: {} })
const assistantLine = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

function serve(manager: JobManager): Elysia {
  return new Elysia().use(jobsRoutes(manager, unusedResolver)).use(historyRoutes({ manager, registry: { list: () => [], ended: () => [] } }))
}

async function finishedChat(manager: JobManager, reply: string): Promise<string> {
  const result = await manager.createJob(
    { engine: 'claude', cwd: home, prompt: 'User message', label: 'Chat', purpose: 'chat' },
    () => ({ cmd: process.execPath, args: ['-e', 'console.log(process.argv[1])', assistantLine(reply)], env: {} }),
  )
  if (!result.ok) throw new Error(result.error)
  const deadline = Date.now() + 3000
  while (manager.getJob(result.job.id)?.status === 'running') {
    if (Date.now() > deadline) throw new Error('chat turn did not settle')
    await Bun.sleep(20)
  }
  return result.job.id
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, marker: string): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + 3000
  while (!text.includes(marker)) {
    if (Date.now() > deadline) throw new Error(`stream never served ${marker}: ${text}`)
    const next = await Promise.race([reader.read(), Bun.sleep(3000).then(() => ({ done: true, value: undefined }))])
    if (next.done) break
    text += decoder.decode(next.value)
  }
  return text
}

async function read(app: Elysia) {
  const history = await (await app.handle(new Request('http://localhost/api/history'))).text()
  const jobs = await (await app.handle(new Request('http://localhost/api/jobs'))).text()
  return { history, jobs, everything: history + jobs }
}

async function replyOf(app: Elysia, id: string): Promise<string | undefined> {
  const { items } = await (await app.handle(new Request('http://localhost/api/history'))).json() as { items: Array<{ id: string; reply?: string }> }
  return items.find(item => item.id === id)?.reply
}

const chatRecord = (id: string): JobRecord => ({ id, engine: 'claude', cwd: home, worktree: null, baseRepo: null, baseBranch: null, label: 'Seeded chat', prompt: 'x', pid: 4242, status: 'done', startedAt: 1_000, turns: 1, slowAt: null, lastTool: null, endedAt: 2_000, exitCode: 0, diffStat: null, reviewedAt: null, sessionId: null, parentJobId: null, threadRoot: id, terminalId: null, reviewOf: null, model: null, purpose: 'chat' })
const logOf = (id: string) => join(configDir, LOGS_DIR, `${id}.log`)

async function writeLog(id: string, log: string): Promise<void> {
  await mkdir(join(configDir, LOGS_DIR), { recursive: true })
  await writeFile(logOf(id), `${log}\n`)
}

async function seedChat(id: string, extra: Record<string, unknown>, log: string | null): Promise<void> {
  await writeFile(join(configDir, JOBS_FILE), `${JSON.stringify({ ...chatRecord(id), ...extra })}\n`)
  await mkdir(join(configDir, LOGS_DIR), { recursive: true })
  if (log !== null) await writeLog(id, log)
}

describe('sidebar reply previews follow the current secret list', () => {
  test('a Settings secret added after the turn disappears from history and jobs, in plain text and Markdown', async () => {
    const secret = 'settings-leak-Q7mZ2vK1'
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await finishedChat(manager, `Plain ${secret} then **${secret}** and [${secret}](https://example.test/${secret}) and \`${secret}\``)
    expect(await replyOf(app, id)).toContain(secret)

    await writeSecrets({ zaiAuthToken: secret })

    const after = await read(app)
    expect(after.everything).not.toContain(secret)
    expect(await replyOf(app, id)).toBe('Plain [REDACTED] then [REDACTED] and [REDACTED] and [REDACTED]')
  })

  test('a connector token clipped by the 159-character cut is gone once it becomes a secret', async () => {
    const secret = 'cnx9Lk2Pq8Rt5Vw3Yz7B'
    const clipped = secret.slice(0, 9)
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await finishedChat(manager, `${'word '.repeat(30)}${secret} trailing words`)
    expect(await replyOf(app, id)).toEndWith(`${clipped}…`)

    await writeConnector('github', { token: secret, as: 'octo', what: 'acme org · 1 repo', by: 'u-1', connectedAt: 1 }, configDir)

    const after = await read(app)
    expect(after.everything).not.toContain(clipped)
    expect(await replyOf(app, id)).toBe(`${'word '.repeat(30)}[REDACTED…`)
  })

  test('an MCP secret inside bold, a link and a code span is gone once it becomes a secret', async () => {
    const secret = 'Bearer mcp-leak-W4nX8c'
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await finishedChat(manager, `Use **${secret}** or [${secret}](https://example.test) or \`${secret}\``)
    expect(await replyOf(app, id)).toContain(secret)

    await createMcpStore(configDir).add({ name: 'Army', line: 'army-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'header', name: 'Authorization', value: secret }] })

    expect((await read(app)).everything).not.toContain('mcp-leak-W4nX8c')
    expect(await replyOf(app, id)).toBe('Use [REDACTED] or [REDACTED] or [REDACTED]')
  })

  test('a Claude account code, even one rotated away, is gone from the log, the stream and the reply preview', async () => {
    const code = 'sk-ant-oat01-route-leak-0123456789abcdef'
    const accounts = createClaudeAccounts(configDir)
    await accounts.add('palm', code)
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await finishedChat(manager, `The code is ${code} ok`)
    await accounts.add('palm', 'sk-ant-oat01-route-next-0123456789abcdef')
    const log = await (await app.handle(new Request(`http://localhost/api/jobs/${id}/log`))).text()
    expect(log).not.toContain(code)
    expect(log).toContain('[REDACTED]')
    const stream = await app.handle(new Request(`http://localhost/api/jobs/${id}/stream`))
    const reader = stream.body!.getReader()
    const first = new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    expect(first).not.toContain(code)
    expect(first).toContain('[REDACTED]')
    expect((await read(app)).everything).not.toContain(code)
    expect(await replyOf(app, id)).toBe('The code is [REDACTED] ok')
  })

  test('a Claude account code printed as the session id or a tool name never reaches the job list', async () => {
    const code = 'sk-ant-oat01-metadata-leak-0123456789abcdef'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const app = serve(manager)
    const lines = [JSON.stringify({ type: 'system', session_id: code }), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: code, input: {} }] } })]
    const result = await manager.createJob({ engine: 'claude', cwd: home, prompt: 'User message', label: 'Chat', purpose: 'chat' }, () => ({ cmd: process.execPath, args: ['-e', 'console.log(process.argv.slice(1).join("\\n"))', ...lines], env: {} }))
    if (!result.ok) throw new Error(result.error)
    const deadline = Date.now() + 3000
    while (manager.getJob(result.job.id)?.status === 'running') {
      if (Date.now() > deadline) throw new Error('chat turn did not settle')
      await Bun.sleep(20)
    }
    const { jobs } = await read(app)
    expect(jobs).toContain(result.job.id)
    expect(jobs).not.toContain(code)
  })

  test('a stream left open hides a Claude account code added or rotated in after it opened', async () => {
    const accounts = createClaudeAccounts(configDir)
    await accounts.add('palm', 'sk-ant-oat01-stream-first-0123456789abcdef')
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await finishedChat(manager, 'hello')
    const size = (await stat(manager.logPath(id))).size
    const streams = await Promise.all([`stream?offset=${size}`, `live?turns=${id}:${size}`].map(async route => (await app.handle(new Request(`http://localhost/api/jobs/${id}/${route}`))).body!.getReader()))
    await Bun.sleep(50)
    const added = 'sk-ant-oat01-stream-added-0123456789abcdef'
    const rotated = 'sk-ant-oat01-stream-rotated-0123456789abcd'
    await accounts.add('mac', added)
    await accounts.add('palm', rotated)
    await appendFile(manager.logPath(id), `${assistantLine(`new ${added} and ${rotated} end`)}\n`)
    for (const reader of streams) {
      const served = await readUntil(reader, 'end')
      await reader.cancel()
      expect(served).not.toContain(added)
      expect(served).not.toContain(rotated)
      expect(served).toContain('[REDACTED]')
    }
  })

  test('a stream started inside a Claude account code never serves the rest of it', async () => {
    const code = 'sk-ant-oat01-offset-leak-0123456789abcdef'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await finishedChat(manager, `secret ${code} end`)
    const log = await Bun.file(manager.logPath(id)).text()
    const inside = Buffer.byteLength(log.slice(0, log.indexOf(code))) + 'sk-ant-oat'.length
    for (const route of [`stream?offset=${inside}`, `live?turns=${id}:${inside}`]) {
      const reader = (await app.handle(new Request(`http://localhost/api/jobs/${id}/${route}`))).body!.getReader()
      const served = await readUntil(reader, 'end')
      await reader.cancel()
      expect(served).not.toContain(code.slice('sk-ant-oat'.length))
      expect(served).toContain('[REDACTED]')
    }
  })

  test('a log tail that starts inside a Claude account code never serves the rest of it', async () => {
    const code = 'sk-ant-oat01-tail-leak-0123456789abcdefgh'
    await createClaudeAccounts(configDir).add('palm', code)
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await finishedChat(manager, 'hello')
    const head = `${assistantLine(`secret ${code} end`).slice(0, -2)}`
    const cut = head.indexOf(code) + 'sk-ant-oat'.length
    const rest = `${head.slice(cut)}"}\n`
    const filler = `${'x'.repeat(SSE_TAIL_BYTES - Buffer.byteLength(rest) - 1)}\n`
    await writeFile(manager.logPath(id), `${head.slice(0, cut)}${rest}${filler}`)
    const reader = (await app.handle(new Request(`http://localhost/api/jobs/${id}/stream`))).body!.getReader()
    const served = await readUntil(reader, 'xxx')
    await reader.cancel()
    expect(served).not.toContain(code.slice('sk-ant-oat'.length))
    const tail = await (await redactedTailReader(Buffer.byteLength(rest) + Buffer.byteLength(filler)))(manager.logPath(id))
    expect(tail).not.toContain(code.slice('sk-ant-oat'.length))
  })

  test('a preview stored before version markers existed is rebuilt from the log', async () => {
    await seedChat('legacy-chat', { replyPreview: 'Stale stored preview' }, assistantLine('Rebuilt from the log'))
    const app = serve(createJobManager({ home }))

    expect(await replyOf(app, 'legacy-chat')).toBe('Rebuilt from the log')
    expect((await read(app)).everything).not.toContain('Stale stored preview')
  })

  test('a chat whose log is missing has no preview at all', async () => {
    await seedChat('lost-log-chat', { replyPreview: 'Stored preview without a log' }, null)
    const app = serve(createJobManager({ home }))

    const { items } = await (await app.handle(new Request('http://localhost/api/history'))).json() as { items: Array<{ id: string; title: string; reply?: string }> }
    expect(items.find(item => item.id === 'lost-log-chat')).toMatchObject({ title: 'Seeded chat' })
    expect(items.find(item => item.id === 'lost-log-chat')).not.toHaveProperty('reply')
    expect((await read(app)).everything).not.toContain('Stored preview without a log')
  })

  test('after a restart with the same secrets the preview is still served, redacted', async () => {
    const secret = 'webhook-leak-H3s8Jd0q'
    const manager = createJobManager({ home })
    const id = await finishedChat(manager, `Rotated ${secret} today`)
    await writeSecrets({ notifyWebhookKey: secret })
    expect(await replyOf(serve(manager), id)).toBe('Rotated [REDACTED] today')

    const restarted = serve(createJobManager({ home }))

    expect(await replyOf(restarted, id)).toBe('Rotated [REDACTED] today')
    expect((await read(restarted)).everything).not.toContain(secret)
  })

  test('swapping two overlapping Settings secrets rebuilds the preview in the new redaction order', async () => {
    const short = 'ovl-secret-Kq81'
    const long = `${short}-and-suffix`
    const manager = createJobManager({ home })
    const app = serve(manager)
    const id = await finishedChat(manager, `Key ${long}`)
    await writeSecrets({ zaiAuthToken: short, notifyWebhookKey: long })
    expect(await replyOf(app, id)).toBe('Key [REDACTED]-and-suffix')

    await writeSecrets({ zaiAuthToken: long, notifyWebhookKey: short })

    expect(await replyOf(app, id)).toBe('Key [REDACTED]')
  })

  test('a preview is dropped once its log is deleted, even after it was cached', async () => {
    await seedChat('deleted-log-chat', {}, assistantLine('Cached before the log went away'))
    const app = serve(createJobManager({ home }))
    expect(await replyOf(app, 'deleted-log-chat')).toBe('Cached before the log went away')

    await rm(logOf('deleted-log-chat'))

    expect(await replyOf(app, 'deleted-log-chat')).toBeUndefined()
  })
})

describe('createLatestReplies', () => {
  test('a secret added while the request builds another chat is redacted in every chat it returns', async () => {
    const secret = 'midway-leak-P4rT9xLw'
    await writeLog('chat-a', assistantLine(`Token ${secret} here`))
    await writeLog('chat-b', assistantLine('Plain reply'))
    let addSecretOnB = false
    const latest = createLatestReplies(id => {
      if (id === 'chat-b' && addSecretOnB) rememberSecrets(configDir, [secret])
      return logOf(id)
    })
    expect(await latest([chatRecord('chat-a')])).toEqual(new Map([['chat-a', `Token ${secret} here`]]))

    addSecretOnB = true

    expect(await latest([chatRecord('chat-a'), chatRecord('chat-b')])).toEqual(new Map([['chat-a', 'Token [REDACTED] here'], ['chat-b', 'Plain reply']]))
  })

  test('a secret set that keeps changing during the request gives no previews at all', async () => {
    await writeLog('chat-a', assistantLine('Reply A'))
    let added = 0
    const latest = createLatestReplies(id => {
      rememberSecrets(configDir, [`moving-secret-${added++}-value`])
      return logOf(id)
    })

    expect(await latest([chatRecord('chat-a')])).toEqual(new Map())
  })

  test('a log path that throws gives no preview instead of failing the request', async () => {
    await writeLog('chat-a', assistantLine('Reply A'))
    const latest = createLatestReplies(() => { throw new Error('no log path') })

    expect(await latest([chatRecord('chat-a')])).toEqual(new Map())
  })
})

describe('replyPreviewFrom', () => {
  test('a preview cut at 159 characters carries no part of a Claude account code that straddles the cut', async () => {
    const code = 'sk-ant-oat01-TESTpreviewcut0123456789abcdefg'
    await createClaudeAccounts(configDir).add('palm', code)
    const preview = await replyPreviewFrom(assistantLine(`${'p'.repeat(139)}${code} then more words`), 'claude')
    expect(leakedRun(preview ?? '', code)).toBeUndefined()
    expect(preview).toBe(`${'p'.repeat(139)}[REDACTED] then more…`)
  })
})
