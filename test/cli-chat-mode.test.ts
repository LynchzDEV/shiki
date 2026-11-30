import { afterEach, expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { main } from '../cli/shiki'
import { closeTeamApps, teamApp } from './support/team-app'

afterEach(closeTeamApps)

test('chat-mode CLI reads and writes the server setting', async () => {
  const team = await teamApp({ on: false })
  const previous = process.env.CLAUDE_CONFIG_DIR
  await writeFile(join(team.dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }))
  process.env.CLAUDE_CONFIG_DIR = team.dir
  try {
    let output = ''
    const run = (...args: string[]) => main(args, {
      fetch: request => team.app.handle(request),
      stdout: chunk => { output += chunk },
      stderr: () => {},
      env: { SKD_CONFIG_DIR: team.dir, SKD_URL: 'http://127.0.0.1:1' },
    })
    expect(await run('chat-mode', 'set', 'never-ask')).toBe(0)
    output = ''
    expect(await run('chat-mode')).toBe(0)
    expect(output).toContain('never-ask')
    expect(output).toContain('auto')
    expect(await run('chat-mode', 'set', 'settings')).toBe(0)
    output = ''
    expect(await run('chat-mode')).toBe(0)
    expect(output).toContain('Command prompts: settings')
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
  }
})
