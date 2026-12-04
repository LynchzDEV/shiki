import { afterEach, describe, expect, spyOn, test } from 'bun:test'

import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { clearConnector, updateConnector, writeConnector } from '../server/connectors/token-store'
import { createSecretsRedactor, logSecrets, messageRedactor, redactAll, redactedHead, redactedTailReader, redactLine, redactProviderText, refreshSecretsIfChanged, shortSecretWarning, streamRedactor } from '../server/log-redaction'
import { chatCredential } from '../server/connectors/actor'
import { clearPersonal, writePersonal } from '../server/connectors/people-store'
import { setServerSetting } from '../server/plugins/settings'
import { rememberSecrets } from '../server/remembered-secrets'
import * as remembered from '../server/remembered-secrets'
import { createLiveStreamResponse, createLogStreamResponse } from '../server/routes/jobs'
import { createMcpStore } from '../server/mcp-store'
import * as jobLogs from '../server/jobs'

const TOKEN = 'mct_0123456789abcdef0123456789abcdef'

describe('redactLine', () => {
  test('redacts every named secret in a line', () => {
    expect(redactAll(`a=${TOKEN} b=zai-secret-value`, [TOKEN, 'zai-secret-value', null])).toBe('a=[REDACTED] b=[REDACTED]')
  })
  test('redacts a secret cut off by a clipped preview', () => {
    expect(redactLine(`token=${TOKEN.slice(0, 20)}…`, [TOKEN])).toBe('token=[REDACTED]…')
  })
  test('leaves short look-alikes and unclipped lines alone', () => {
    expect(redactLine('token=mct_01…', [TOKEN])).toBe('token=mct_01…')
    expect(redactLine(`token=${TOKEN.slice(0, 20)}`, [TOKEN])).toBe(`token=${TOKEN.slice(0, 20)}`)
  })
})

describe('logSecrets', () => {
  afterEach(() => { delete process.env.SKD_CONFIG_DIR })

  test('includes the webhook key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await Bun.write(join(dir, 'secrets.json'), JSON.stringify({ notifyWebhookKey: 'whk-secret-key' }))
    expect(await logSecrets()).toContain('whk-secret-key')
    await rm(dir, { recursive: true, force: true })
  })

  test('includes the Resend key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await Bun.write(join(dir, 'secrets.json'), JSON.stringify({ resendApiKey: 're_secret_key_1' }))
    expect(await logSecrets()).toContain('re_secret_key_1')
    await rm(dir, { recursive: true, force: true })
  })

  test('settings are never redacted, and secrets are', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    const settings = [{ kind: 'env' as const, name: 'DEBUG', value: 'true' }, { kind: 'env' as const, name: 'LEVEL', value: '1' }, { kind: 'env' as const, name: 'NODE_ENV', value: 'production' }]
    await createMcpStore(dir).add({ name: 'Army', line: 'army-mcp', tools: [], by: 'u-1', secrets: [...settings, { kind: 'header', name: 'Authorization', value: 'Bearer hdr-secret-1' }] })
    const secrets = await logSecrets()
    expect(redactAll('{"ok":true,"n":1,"env":"production"}', secrets)).toBe('{"ok":true,"n":1,"env":"production"}')
    expect(redactAll('auth Bearer hdr-secret-1', secrets)).toBe('auth [REDACTED]')
    await rm(dir, { recursive: true, force: true })
  })

  test('an all-digit secret is redacted without breaking JSON, however the stream is cut', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await createMcpStore(dir).add({ name: 'Pins', line: 'pins-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'env', name: 'PIN', value: '48213579', treatAs: 'secret' }, { kind: 'env', name: 'WIDE_TOKEN', value: 'xx48213579yy' }] })
    const secrets = await logSecrets()
    const line = '{"pin":48213579,"neg":-48213579,"twice":4821357948213579,"ts":1764448213579,"cost":0.48213579,"note":"pin \\"48213579\\"","wide":"xx48213579yy"}\n'
    const redacted = redactAll(line, secrets)
    expect(JSON.parse(redacted)).toEqual({ pin: 0, neg: -0, twice: 0, ts: 0, cost: 0, note: 'pin "[REDACTED]"', wide: '[REDACTED]' })
    for (let cut = 1; cut < line.length; cut += 1) {
      const redactor = createSecretsRedactor(secrets)
      expect(redactor.redact(line.slice(0, cut)) + redactor.redact(line.slice(cut)) + redactor.flush()).toBe(redacted)
    }
    await rm(dir, { recursive: true, force: true })
  })

  test('an odd quote on one line never changes how the next line is masked', () => {
    expect(redactAll('she said "hi\n{"pin":48213579}\n', ['48213579'])).toBe('she said "hi\n{"pin":0}\n')
  })

  test('a number mask never equals the secret it hides, and the line stays valid JSON', () => {
    expect(redactAll('echo 10000000', ['10000000'])).not.toContain('10000000')
    const line = JSON.stringify({ pin: 10000000, after: 900000000 })
    const redacted = redactAll(line, ['10000000', '00000000'])
    expect(redacted).not.toContain('10000000')
    expect(JSON.parse(redacted)).toEqual({ pin: expect.any(Number), after: expect.any(Number) })
  })

  test('a number mask never equals or contains another number secret, whichever comes first', () => {
    for (const secrets of [['10000000', '20000000'], ['20000000', '10000000'], ['10000000', '123456789'], ['123456789', '10000000']]) {
      const line = JSON.stringify({ a: Number(secrets[0]), b: Number(secrets[1]) })
      const redacted = redactAll(line, secrets)
      for (const secret of secrets) expect(redacted).not.toContain(secret)
      expect(JSON.parse(redacted)).toEqual({ a: expect.any(Number), b: expect.any(Number) })
    }
  })

  describe('a number secret masks its whole run of digits', () => {
    const both = ['20000000', '12345678']

    test('the digits around a secret never join the mask into another secret', () => {
      expect(redactAll('echo 212345678', both)).toBe('echo 0')
      expect(redactAll('echo 212345678', [...both].reverse())).toBe('echo 0')
    })

    test('a JSON number holding a secret stays a valid number', () => {
      expect(JSON.parse(redactAll('{"n":212345678}', both))).toEqual({ n: 0 })
      expect(JSON.parse(redactAll('{"n":2.12345678}', both))).toEqual({ n: 2 })
    })

    test('a run split across two chunks is judged whole', () => {
      const redactor = createSecretsRedactor(both)
      expect(redactor.redact('echo 2123') + redactor.redact('45678 done') + redactor.flush()).toBe('echo 0 done')
    })

    test('no mix of both secrets, digits and JSON leaves a registered secret in the output, however it is cut', () => {
      const inputs = [
        'echo 212345678', 'echo 120000000', '2000000012345678', '1234567820000000', '9912345678 and 20000000x',
        '{"n":212345678,"m":120000000,"s":"2123456789","t":"x20000000y"}', '{"a":[20000000,12345678,2.12345678,-120000000]}',
        '{"s":"2000000\\"12345678"}', 'pin=12345678\n{"pin":220000000}', '1'.repeat(3) + '12345678' + '0'.repeat(3),
      ]
      for (const order of [both, [...both].reverse()]) {
        for (const input of inputs) {
          for (let cut = 0; cut <= input.length; cut += 1) {
            const redactor = createSecretsRedactor(order)
            const out = redactor.redact(input.slice(0, cut)) + redactor.redact(input.slice(cut)) + redactor.flush()
            for (const secret of both) expect(out).not.toContain(secret)
            if (input.startsWith('{')) expect(() => JSON.parse(out)).not.toThrow()
          }
        }
      }
    })
  })

  test('an all-digit secret under 8 characters is left alone', () => {
    expect(redactAll('{"pin":4821,"id":"4821"}', ['4821'])).toBe('{"pin":4821,"id":"4821"}')
  })

  test('a line with a turn token and MCP secrets redacts all of them and stays valid JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await createMcpStore(dir).add({ name: 'Army', line: 'army-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'header', name: 'Authorization', value: 'Bearer mcp-hdr-secret' }, { kind: 'env', name: 'PIN_TOKEN', value: '48213579' }] })
    const turn = `skt_123e4567-e89b-12d3-a456-426614174000_${'a'.repeat(64)}`
    const line = JSON.stringify({ type: 'tool', env: `SKD_TOKEN=${turn}`, auth: 'Bearer mcp-hdr-secret', pin: 48213579 })
    expect(JSON.parse(redactAll(line, await logSecrets()))).toEqual({ type: 'tool', env: 'SKD_TOKEN=[REDACTED]', auth: '[REDACTED]', pin: 0 })
    await rm(dir, { recursive: true, force: true })
  })

  test('a value shorter than 8 characters gets a warning', () => {
    expect(shortSecretWarning('4f2a9')).toBe('Values shorter than 8 characters aren’t hidden from logs or bots.')
    expect(shortSecretWarning('48213579')).toBeNull()
  })

  test('a removed, rotated or disconnected value stays redacted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    const store = createMcpStore(dir)
    const { id } = await store.add({ name: 'Sentry', line: 'sentry-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'env', name: 'TOKEN', value: 'mcp-old-value' }] })
    await store.setSecret(id, { kind: 'env', name: 'TOKEN', value: 'mcp-new-value' })
    await store.remove(id)
    await writeConnector('github', { token: 'ghp_old_token', as: 'octo', what: 'acme org · 1 repo', by: 'u-1', connectedAt: 1 }, dir)
    await clearConnector('github', dir)
    await writeConnector('drive', { clientId: 'c', clientSecret: 'drive-client-secret', refreshToken: 'drive-refresh', accessToken: 'drive-access-old', expiresAt: 1, as: 'a@b.c', drives: [], by: 'u-1', connectedAt: 1 }, dir)
    await updateConnector('drive', record => ({ ...record, accessToken: 'drive-access-new' }), dir)
    expect(await logSecrets()).toEqual(expect.arrayContaining(['mcp-old-value', 'mcp-new-value', 'ghp_old_token', 'drive-access-old', 'drive-access-new']))
    await rm(dir, { recursive: true, force: true })
  })
})

describe('messages cleaned once per set of secrets', () => {
  afterEach(() => { delete process.env.SKD_CONFIG_DIR })

  test('the same message is cleaned once, and a secret added later is cleaned out of it too', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-messageredactor-'))
    process.env.SKD_CONFIG_DIR = dir
    await Bun.write(join(dir, 'secrets.json'), JSON.stringify({ notifyWebhookKey: 'whk-first-secret' }))
    const message = { role: 'assistant', kind: 'tool', jobId: 'j-1', input: '{"key":"whk-first-secret"}', result: 'later mcp-added-later-value' }
    const first = (await messageRedactor())(message)
    expect(first).toEqual({ ...message, input: '{"key":"[REDACTED]"}' })
    expect((await messageRedactor())(message)).toBe(first)
    await createMcpStore(dir).add({ name: 'Sentry', line: 'sentry-mcp', tools: [], by: 'u-1', secrets: [{ kind: 'env', name: 'TOKEN', value: 'mcp-added-later-value' }] })
    expect((await messageRedactor())(message)).toEqual({ ...message, input: '{"key":"[REDACTED]"}', result: 'later [REDACTED]' })
    await rm(dir, { recursive: true, force: true })
  })
})

describe('personal connector tokens', () => {
  afterEach(() => { delete process.env.SKD_CONFIG_DIR })

  test('live and retired personal tokens and the ClickUp plugin token are redacted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-logsecrets-'))
    process.env.SKD_CONFIG_DIR = dir
    await writePersonal('u-2', 'github', { token: 'github_pat_mai-live-1', as: 'mai', what: '', by: 'u-2', connectedAt: 1 }, dir)
    await writePersonal('u-3', 'github', { token: 'github_pat_ravi-old-1', as: 'ravi', what: '', by: 'u-3', connectedAt: 1 }, dir)
    await clearPersonal('u-3', 'github', dir)
    await setServerSetting('clickup-board', 'token', 'pk_plugin_token_1234')
    const secrets = await logSecrets()
    expect(secrets).toEqual(expect.arrayContaining(['github_pat_mai-live-1', 'github_pat_ravi-old-1', 'pk_plugin_token_1234']))
    await rm(dir, { recursive: true, force: true })
  })
})

describe('streams follow secrets registered after they open', () => {
  const sseText = async (response: Response, abort: AbortController, until: string): Promise<string> => {
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const deadline = Date.now() + 4000
    while (!text.includes(until) && Date.now() < deadline) {
      const { value, done } = await Promise.race([reader.read(), Bun.sleep(100).then(() => ({ value: undefined, done: false }))])
      if (done) break
      if (value !== undefined) text += decoder.decode(value)
    }
    abort.abort()
    return text
  }

  test('a token split across two chunks, registered after the stream opened, never shows', async () => {
    const dir = join(tmpdir(), `mc-live-${crypto.randomUUID()}`)
    process.env.SKD_CONFIG_DIR = dir
    const redact = streamRedactor(['old-secret-value-1'])
    const before = await redact('start ')
    rememberSecrets(dir, ['xoxp-brand-new-token-1'])
    const out = before + await redact('posted xoxp-brand-') + await redact('new-token-1 done') + await redact('', true)
    expect(out).not.toContain('xoxp-brand-new-token-1')
    expect(out).toContain('posted [REDACTED] done')
  })

  for (const [name, open] of [
    ['the job stream', (path: string, signal: AbortSignal, secrets: string[] = []) => createLogStreamResponse(path, signal, streamRedactor(secrets), 0)],
    ['the live chat stream', (path: string, signal: AbortSignal, secrets: string[] = []) => createLiveStreamResponse([{ id: 't1', path, offset: 0, isRunning: () => true }], signal, () => streamRedactor(secrets))],
  ] as const) {
    test(`${name} redacts a personal token connected after it opened`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'mc-live-sse-'))
      process.env.SKD_CONFIG_DIR = dir
      const path = join(dir, 'job.log')
      await writeFile(path, '')
      const abort = new AbortController()
      const response = open(path, abort.signal)
      await Bun.sleep(50)
      rememberSecrets(dir, ['github_pat_after-open-1'])
      await appendFile(path, 'first github_pat_after-')
      await Bun.sleep(80)
      await appendFile(path, 'open-1 end\n')
      const text = await sseText(response, abort, 'end')
      expect(text).not.toContain('github_pat_after-open-1')
      expect(text).toContain('[REDACTED]')
      await rm(dir, { recursive: true, force: true })
    })

    test(`${name} redacts, in its first chunk, a token remembered after the caller collected its list and before it opened`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'mc-live-sse-gap-'))
      process.env.SKD_CONFIG_DIR = dir
      const path = join(dir, 'job.log')
      await writeFile(path, 'first github_pat_between-collect-1 end\n')
      await refreshSecretsIfChanged(dir)
      const collected = (await logSecrets()).filter(value => value !== null)
      rememberSecrets(dir, ['github_pat_between-collect-1'])
      const abort = new AbortController()
      const response = open(path, abort.signal, collected)
      const text = await sseText(response, abort, 'end')
      expect(text).toContain('first [REDACTED] end')
      expect(text).not.toContain('github_pat_between-collect-1')
      await rm(dir, { recursive: true, force: true })
    })
  }
})

describe('the tail reader starts stale', () => {
  afterEach(() => { delete process.env.SKD_CONFIG_DIR })

  test('a secret remembered while the reader collected its list is redacted by its next read at the latest', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-tail-gap-'))
    process.env.SKD_CONFIG_DIR = dir
    const path = join(dir, 'job.log')
    await writeFile(path, 'used github_pat_tail-gap-1 end\n')
    await refreshSecretsIfChanged(dir)
    const note = remembered.noteSecretOrder
    const spy = spyOn(remembered, 'noteSecretOrder').mockImplementation((at, ordered) => {
      spy.mockImplementation(note)
      note(at, ordered)
      rememberSecrets(dir, ['github_pat_tail-gap-1'])
    })
    try {
      const read = await redactedTailReader()
      await read(path, true)
      expect(await read(path, true)).toBe('used [REDACTED] end\n')
    } finally {
      spy.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('a credential written straight to disk is redacted', () => {
  afterEach(() => { delete process.env.SKD_CONFIG_DIR })

  const peopleFile = (token: string) => JSON.stringify({ version: 1, people: { 'u-2': { github: { token, as: 'mai', what: '', by: 'u-2', connectedAt: 1 } } }, retired: [], migratedAt: null })
  const sseText = async (response: Response, abort: AbortController, until: string): Promise<string> => {
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const deadline = Date.now() + 4000
    while (!text.includes(until) && Date.now() < deadline) {
      const { value, done } = await Promise.race([reader.read(), Bun.sleep(100).then(() => ({ value: undefined, done: false }))])
      if (done) break
      if (value !== undefined) text += decoder.decode(value)
    }
    abort.abort()
    return text
  }

  test('reading a personal login remembers it, so provider text echoing it is redacted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-disk-read-'))
    process.env.SKD_CONFIG_DIR = dir
    await writeFile(join(dir, 'connector-people.json'), peopleFile('github_pat_disk-only-read-1'))
    expect('record' in await chatCredential({ kind: 'person', slot: 'u-2', owner: false }, 'github', { on: true, firstAdmin: 'u-1' }, dir)).toBe(true)
    expect(redactProviderText('GitHub said: bad github_pat_disk-only-read-1')).toBe('GitHub said: bad [REDACTED]')
    await rm(dir, { recursive: true, force: true })
  })

  for (const [name, open] of [
    ['the job stream', (path: string, signal: AbortSignal) => createLogStreamResponse(path, signal, undefined, 0)],
    ['the live chat stream', (path: string, signal: AbortSignal) => createLiveStreamResponse([{ id: 't1', path, offset: 0, isRunning: () => true }], signal, () => streamRedactor([]))],
  ] as const) {
    test(`${name} redacts a token written to the people file after it opened`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'mc-disk-sse-'))
      process.env.SKD_CONFIG_DIR = dir
      const token = `github_pat_disk-sse-${crypto.randomUUID()}`
      const path = join(dir, 'job.log')
      await writeFile(path, '')
      const abort = new AbortController()
      const response = open(path, abort.signal)
      await Bun.sleep(50)
      await writeFile(join(dir, 'connector-people.json'), peopleFile(token))
      await appendFile(path, `used ${token} end\n`)
      const text = await sseText(response, abort, 'end')
      expect(text).toContain('used [REDACTED] end')
      expect(text).not.toContain(token)
      await rm(dir, { recursive: true, force: true })
    })

    test(`${name} redacts a ClickUp plugin token written to its settings file after it opened, split across two chunks`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'mc-disk-clickup-'))
      process.env.SKD_CONFIG_DIR = dir
      const token = `pk_disk_${crypto.randomUUID()}`
      const path = join(dir, 'job.log')
      await writeFile(path, '')
      const abort = new AbortController()
      const response = open(path, abort.signal)
      await Bun.sleep(50)
      await mkdir(join(dir, 'plugin-settings'), { recursive: true })
      await writeFile(join(dir, 'plugin-settings', 'clickup-board.json'), JSON.stringify({ token }))
      await appendFile(path, `used ${token.slice(0, 16)}`)
      await Bun.sleep(80)
      await appendFile(path, `${token.slice(16)} end\n`)
      const text = await sseText(response, abort, 'end')
      expect(text).toContain('used [REDACTED] end')
      expect(text).not.toContain(token)
      await rm(dir, { recursive: true, force: true })
    })
  }

  test('the tail reader redacts a token written to the people file after it was made', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-disk-tail-'))
    process.env.SKD_CONFIG_DIR = dir
    const token = `github_pat_disk-tail-${crypto.randomUUID()}`
    const path = join(dir, 'job.log')
    const read = await redactedTailReader()
    await writeFile(join(dir, 'connector-people.json'), peopleFile(token))
    await writeFile(path, `used ${token} end\n`)
    expect(await read(path, true)).toBe('used [REDACTED] end\n')
    await rm(dir, { recursive: true, force: true })
  })
})

describe('a credential saved and logged while a reader is between polls', () => {
  type LogRead = 'readCompleteTailLines' | 'readCompleteLinesSince' | 'readLogFile'
  const spies: Array<{ mockRestore(): void }> = []
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore()
    delete process.env.SKD_CONFIG_DIR
  })

  const peopleFile = (token: string) => JSON.stringify({ version: 1, people: { 'u-2': { github: { token, as: 'mai', what: '', by: 'u-2', connectedAt: 1 } } }, retired: [], migratedAt: null })
  const sseText = async (response: Response, abort: AbortController, until: string): Promise<string> => {
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const deadline = Date.now() + 4000
    while (!text.includes(until) && Date.now() < deadline) {
      const { value, done } = await Promise.race([reader.read(), Bun.sleep(100).then(() => ({ value: undefined, done: false }))])
      if (done) break
      if (value !== undefined) text += decoder.decode(value)
    }
    abort.abort()
    return text
  }

  async function savedAndLoggedOnFirstRead(read: LogRead): Promise<{ dir: string; path: string; token: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'mc-between-polls-'))
    process.env.SKD_CONFIG_DIR = dir
    const token = `github_pat_between-polls-${crypto.randomUUID()}`
    const path = join(dir, 'job.log')
    await writeFile(path, '')
    await logSecrets()
    const original = jobLogs[read] as (...args: unknown[]) => Promise<jobLogs.LogChunk>
    let fired = false
    spies.push(spyOn(jobLogs, read).mockImplementation((async (...args: unknown[]) => {
      if (!fired && args[0] === path) {
        fired = true
        await writeFile(join(dir, 'connector-people.json'), peopleFile(token))
        await appendFile(path, `used ${token} end\n`)
      }
      return original(...args)
    }) as never))
    return { dir, path, token }
  }

  for (const [name, read, open] of [
    ['the job stream from its tail, on the first read', 'readCompleteTailLines', (path: string, signal: AbortSignal) => createLogStreamResponse(path, signal)],
    ['the job stream from its tail, on a later read', 'readCompleteLinesSince', (path: string, signal: AbortSignal) => createLogStreamResponse(path, signal)],
    ['the job stream from an offset', 'readCompleteLinesSince', (path: string, signal: AbortSignal) => createLogStreamResponse(path, signal, undefined, 0)],
    ['the live chat stream', 'readCompleteLinesSince', (path: string, signal: AbortSignal) => createLiveStreamResponse([{ id: 't1', path, offset: 0, isRunning: () => true }], signal, () => streamRedactor([]))],
  ] as const) {
    test(`${name} redacts it`, async () => {
      const { dir, path, token } = await savedAndLoggedOnFirstRead(read)
      const abort = new AbortController()
      const text = await sseText(open(path, abort.signal), abort, 'end')
      expect(text).toContain('used [REDACTED] end')
      expect(text).not.toContain(token)
      await rm(dir, { recursive: true, force: true })
    })
  }

  test('the tail reader redacts it', async () => {
    const reader = await redactedTailReader()
    const { dir, path, token } = await savedAndLoggedOnFirstRead('readLogFile')
    expect(await reader(path, true)).toBe('used [REDACTED] end\n')
    await rm(dir, { recursive: true, force: true })
  })
})

describe('redactedHead', () => {
  const code = 'sk-ant-oat01-TESTredactedhead0123456789ab'

  test('a code whose [REDACTED] would straddle the cut ends the text with the whole marker, within the limit', () => {
    expect(redactedHead(`${'a'.repeat(55)} ${code} z`, 60, [code])).toBe(`${'a'.repeat(50)}[REDACTED]`)
  })

  test('text without a code is cut exactly at the limit', () => {
    expect(redactedHead('Fix the login bug today', 7, [code])).toBe('Fix the')
  })
})
