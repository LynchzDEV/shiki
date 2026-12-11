import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { handoverPrompt } from '../server/handover'
import type { JobRecord } from '../server/jobs'
import { rememberSecrets } from '../server/remembered-secrets'

let configDir: string
beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'skd-handover-'))
  process.env.SKD_CONFIG_DIR = configDir
})
afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
})

const turn = (id: string, prompt: string): JobRecord => ({ id, prompt, engine: 'claude' } as JobRecord)
const line = (value: unknown) => JSON.stringify(value)
const text = (said: string) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }] } })
const tool = (name: string, input: unknown) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${name}`, name, input }] } })
const reader = (logs: Record<string, string[]>) => async (id: string) => (logs[id] ?? []).join('\n')

describe('handoverPrompt', () => {
  test('lays out each earlier turn with its final reply and the tools it ran, oldest first', async () => {
    const logs = {
      one: [text('Looking.'), tool('Edit', { file_path: 'server/x.ts' }), tool('Bash', { command: 'bun test' }), text('Fixed the test.')],
      two: [text('Sure, here it is.')],
    }
    const prompt = await handoverPrompt([turn('one', 'Fix the test'), turn('two', 'Show me the diff')], reader(logs), { botName: 'Mochi' })
    expect(prompt).toBe([
      'Earlier in this chat, on another AI:',
      '',
      '## Person',
      'Fix the test',
      '',
      '## Mochi',
      'Fixed the test.',
      'Tools: Edit server/x.ts, Bash bun test',
      '',
      '## Person',
      'Show me the diff',
      '',
      '## Mochi',
      'Sure, here it is.',
      '',
      'Continue the conversation from here.',
    ].join('\n'))
  })

  test('past the budget the oldest turns are left out whole, and it says how many', async () => {
    const logs = { one: [text('a'.repeat(60))], two: [text('b'.repeat(60))], three: [text('short')] }
    const prompt = await handoverPrompt([turn('one', 'first'), turn('two', 'second'), turn('three', 'third')], reader(logs), { botName: 'Mochi', budget: 100 })
    expect(prompt.split('\n').slice(0, 3)).toEqual(['Earlier in this chat, on another AI:', '', '(2 earlier messages left out)'])
    expect(prompt).not.toContain('first')
    expect(prompt).not.toContain('second')
    expect(prompt).toContain('## Person\nthird\n\n## Mochi\nshort')
  })

  test('a reply cut off by a usage limit comes last with its partial text and tools, and a warning about the files', async () => {
    const logs = {
      one: [text('Done.')],
      cut: [text('Starting the edit.'), tool('Edit', { file_path: 'client/chat.ts' }), text('You’ve hit your weekly limit')],
    }
    const prompt = await handoverPrompt([turn('one', 'Hello'), turn('cut', 'Change the header')], reader(logs), { botName: 'Mochi', cutOff: turn('cut', 'Change the header') })
    expect(prompt).toBe([
      'Earlier in this chat, on another AI:',
      '',
      '## Person',
      'Hello',
      '',
      '## Mochi',
      'Done.',
      '',
      '## Mochi (cut off by a usage limit)',
      'Starting the edit.',
      '',
      'You’ve hit your weekly limit',
      'Tools: Edit client/chat.ts',
      '',
      'Check the files’ current state before redoing an edit.',
      '',
      'Continue the conversation from here.',
    ].join('\n'))
  })

  test('a known secret never reaches the other AI', async () => {
    const secret = 'sk-secret-handover-0123456789'
    rememberSecrets(configDir, [secret])
    const prompt = await handoverPrompt([turn('one', `use ${secret}`)], reader({ one: [text(`I used ${secret}.`)] }), { botName: 'Mochi' })
    expect(prompt).not.toContain(secret)
    expect(prompt).toContain('[REDACTED]')
  })
})
