import { describe, expect, test } from 'bun:test'
import { appendFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { claudeTranscriptPath, findCodexRollout, transcriptPeers, parseClaudeTranscript, parseCodexTranscript, readTranscriptTail } from '../server/session-transcript'

const line = (value: unknown) => JSON.stringify(value)

describe('parseClaudeTranscript', () => {
  const session = [
    line({ type: 'queue-operation', operation: 'enqueue', content: 'ignored' }),
    line({ type: 'user', message: { role: 'user', content: 'Inspect the terminal workspace' } }),
    line({ type: 'user', isMeta: true, message: { role: 'user', content: 'caveman mode' } }),
    line({ type: 'user', message: { role: 'user', content: '<local-command-stdout>noise</local-command-stdout>' } }),
    line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Look at the deck first.' }, { type: 'text', text: 'Reading the layout.' }, { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'client/terminal.ts' } }] } }),
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'export const x = 1', is_error: false }] } }),
    line({ type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'subagent chatter' }] } }),
    line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-2', name: 'Bash', input: { command: 'bun test', description: 'Run tests' } }] } }),
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-2', content: [{ type: 'text', text: 'boom' }], is_error: true }] } }),
    line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Session layout mapped.' }] } }),
    '{"broken json',
  ].join('\n')

  test('keeps prompts, text, thinking and tools in order and attaches tool results by id', () => {
    const rows = parseClaudeTranscript(session)
    expect(rows.map((row) => row.kind)).toEqual(['prompt', 'thinking', 'text', 'tool', 'tool', 'text'])
    expect(rows[0]!.text).toBe('Inspect the terminal workspace')
    expect(rows[3]).toMatchObject({ title: 'Read', detail: 'client/terminal.ts', result: 'export const x = 1', isError: false })
    expect(rows[4]).toMatchObject({ title: 'Bash', detail: 'Run tests', result: 'boom', isError: true })
    expect(rows[4]!.input).toContain('bun test')
  })

  test('drops meta, sidechain and injected lines and survives an empty file', () => {
    const rows = parseClaudeTranscript(session)
    expect(rows.some((row) => row.text.includes('caveman') || row.text.includes('noise') || row.text.includes('subagent'))).toBe(false)
    expect(parseClaudeTranscript('')).toEqual([])
  })
})

describe('parseCodexTranscript', () => {
  const rollout = [
    line({ type: 'session_meta', payload: { id: 's1', cwd: '/repo', timestamp: '2026-09-01T15:31:40.000Z' } }),
    line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>injected</environment_context>' }] } }),
    line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Review the current composition' }] } }),
    line({ type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Compare both panes.' }] } }),
    line({ type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"cmd":["git","status"]}' } }),
    line({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'clean' } }),
    line({ type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c2', name: 'exec', input: 'const r = await tools.exec_command({cmd:"ls"})\nprint(r)' } }),
    line({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c2', output: 'a.ts' } }),
    line({ type: 'event_msg', payload: { type: 'agent_reasoning', text: 'duplicate of reasoning' } }),
    line({ type: 'event_msg', payload: { type: 'token_count' } }),
    line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Three details to refine' }], phase: 'commentary' } }),
    line({ type: 'event_msg', payload: { type: 'error', message: 'rate limited' } }),
  ].join('\n')

  test('maps messages, reasoning, function and custom tool calls with their outputs', () => {
    const rows = parseCodexTranscript(rollout)
    expect(rows.map((row) => row.kind)).toEqual(['prompt', 'thinking', 'tool', 'tool', 'text', 'result'])
    expect(rows[0]!.text).toBe('Review the current composition')
    expect(rows[2]).toMatchObject({ title: 'shell', detail: 'git status', result: 'clean' })
    expect(rows[3]).toMatchObject({ title: 'exec', result: 'a.ts' })
    expect(rows[3]!.detail).toBe('const r = await tools.exec_command({cmd:"ls"})')
    expect(rows[5]).toMatchObject({ text: 'rate limited', isError: true })
  })
})

describe('transcript files', () => {
  test('claudeTranscriptPath slugs the cwd under the config dir projects folder', () => {
    expect(claudeTranscriptPath('/cfg', '/Users/me/code/app', 'sid')).toBe('/cfg/projects/-Users-me-code-app/sid.jsonl')
    expect(claudeTranscriptPath(undefined, '/x', 'sid')).toMatch(/\.claude\/projects\/-x\/sid\.jsonl$/)
  })

  test('readTranscriptTail returns null for a missing file and drops the partial first line of a long tail', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-transcript-'))
    try {
      expect(await readTranscriptTail(join(dir, 'missing.jsonl'))).toBeNull()
      const path = join(dir, 'a.jsonl')
      await writeFile(path, 'first line\nsecond line\nthird line\n')
      expect(await readTranscriptTail(path, 16)).toBe('third line\n')
      expect(await readTranscriptTail(path, 1000)).toBe('first line\nsecond line\nthird line\n')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  describe('findCodexRollout', () => {
    const at = (time: string) => Date.parse(`2026-09-01T${time}.000Z`)
    const terminal = (id: string, time: string, owner?: string, engine = 'codex') => ({ id, engine, cwd: '/repo', createdAt: at(time), ...(owner === undefined ? {} : { owner }) })
    const withRollouts = async (rollouts: Array<[name: string, cwd: string, time: string]>, check: (root: string, path: (name: string) => string) => Promise<void>) => {
      const root = await mkdtemp(join(tmpdir(), 'mc-codex-'))
      const day = join(root, '2026', '09', '01')
      try {
        await mkdir(day, { recursive: true })
        for (const [name, cwd, time] of rollouts) await writeFile(join(day, `rollout-${name}.jsonl`), line({ type: 'session_meta', payload: { cwd, timestamp: new Date(at(time)).toISOString() } }) + '\n')
        await check(root, (name) => join(day, `rollout-${name}.jsonl`))
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }

    test('picks the session that started right after the terminal in its folder, not the newest one', () => withRollouts([
      ['old', '/repo', '09:00:00'], ['other-folder', '/elsewhere', '10:00:02'], ['mine', '/repo', '10:00:03'], ['later', '/repo', '10:00:40'],
    ], async (root, path) => {
      expect(await findCodexRollout('/repo', terminal('a', '10:00:00'), [], root)).toBe(path('mine'))
      expect(await findCodexRollout('/nowhere', terminal('a', '10:00:00'), [], root)).toBeNull()
    }))

    test('a later Codex terminal of the same person in the folder claims the sessions started after it opened', () => withRollouts([
      ['second', '/repo', '10:00:21'],
    ], async (root, path) => {
      const first = terminal('a', '10:00:00', 'u-1')
      const second = terminal('b', '10:00:20', 'u-1')
      expect(await findCodexRollout('/repo', first, [second], root)).toBeNull()
      expect(await findCodexRollout('/repo', second, [first], root)).toBe(path('second'))
    }))

    test('finds a session whose file has grown far past its first line, as real Codex sessions do after one reply', () => withRollouts([
      ['long', '/repo', '10:00:03'],
    ], async (root, path) => {
      await appendFile(path('long'), `${line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'x'.repeat(300 * 1024) }] } })}\n`)
      expect(await findCodexRollout('/repo', terminal('a', '10:00:00'), [], root)).toBe(path('long'))
    }))

    test('a session that starts minutes after the terminal, as when someone sits on Codex’s sign-in or trust screen, is still its own; one past ten minutes is not', () => withRollouts([
      ['slow-start', '/repo', '10:05:00'], ['too-late', '/elsewhere', '10:10:30'],
    ], async (root, path) => {
      expect(await findCodexRollout('/repo', terminal('a', '10:00:00'), [], root)).toBe(path('slow-start'))
      expect(await findCodexRollout('/elsewhere', { ...terminal('b', '10:00:00'), cwd: '/elsewhere' }, [], root)).toBeNull()
    }))

    test('a terminal opened just after another one’s Codex started never takes that session', () => withRollouts([
      ['first', '/repo', '10:00:03'],
    ], async (root, path) => {
      const first = terminal('a', '10:00:00', 'u-1')
      const second = { ...terminal('b', '10:00:03', 'u-1'), createdAt: at('10:00:03') + 700 }
      expect(await findCodexRollout('/repo', first, [second], root)).toBe(path('first'))
      expect(await findCodexRollout('/repo', second, [first], root)).toBeNull()
    }))

    test('after its first seconds a Codex terminal yields later sessions to any terminal the same person opened in the folder since, so a slow start never shows a shell’s Codex', () => withRollouts([
      ['shell-codex-soon', '/repo', '10:00:30'], ['shell-codex-later', '/elsewhere', '10:05:30'],
    ], async (root) => {
      expect(await findCodexRollout('/repo', terminal('a', '10:00:00', 'u-1'), [terminal('s', '10:00:20', 'u-1', 'shell')], root)).toBeNull()
      const elsewhere = (id: string, time: string, engine = 'codex') => ({ ...terminal(id, time, 'u-1', engine), cwd: '/elsewhere' })
      expect(await findCodexRollout('/elsewhere', elsewhere('b', '10:00:00'), [elsewhere('t', '10:05:00', 'shell')], root)).toBeNull()
    }))

    test('only Codex terminals claim a session', () => withRollouts([
      ['session', '/repo', '10:00:05'],
    ], async (root, path) => {
      expect(await findCodexRollout('/repo', terminal('a', '10:00:00', 'u-1'), [terminal('c', '10:00:02', 'u-1', 'claude')], root)).toBe(path('session'))
    }))

    test('its peers are the same person’s other terminals in the folder, live or logged; other people’s Codex keeps its sessions in their own folder', () => {
      const self = terminal('a', '10:00:00', 'u-1')
      const live = [self, terminal('b', '10:00:01', 'u-1', 'claude'), terminal('c', '10:00:01', 'u-2'), { ...terminal('d', '10:00:01', 'u-1'), cwd: '/elsewhere' }]
      const logged = [{ ...terminal('b', '10:00:01', 'u-1', 'claude'), endedAt: null }, { ...terminal('e', '08:00:00', 'u-1'), endedAt: at('08:30:00') }, { ...terminal('f', '08:00:00', 'u-2'), endedAt: null }]
      expect(transcriptPeers(self, live, logged)).toEqual([live[1]!, logged[1]!])
    })
  })
})
