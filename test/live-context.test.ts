import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { createBotStore, type Bot } from '../server/bots'
import { liveContext } from '../server/live-context'
import { createProjectStore } from '../server/projects'
import type { SettingsApproval } from '../server/settings-approvals'
import { repoSkillsDir } from '../server/skill-install'

let base: string

beforeEach(async () => { base = await mkdtemp(join(tmpdir(), 'skd-live-context-')) })
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

const bot = (id: string, name: string, overrides: Partial<Bot> = {}): Bot => ({
  id, name, description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'mochi', palette: 'paper' }, engine: 'codex', model: 'gpt-6.2-sol',
  allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: true, web: true }, apps: [], projects: [], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})

const approval = (overrides: Partial<SettingsApproval>): SettingsApproval => ({
  id: 'sa-1', chatId: 'chat-1', jobId: 'turn-0', askedBy: 'shikidan', target: 'overview', change: { action: 'bot-remove', id: 'overview' },
  title: 'Change Overview', lines: [], affected: [], before: '', shown: '', state: 'approved', createdAt: 10, decidedAt: 20, decidedBy: 'u-1', ...overrides,
})

test('the owner’s projects, bots, Chat home, the clone path and the cards answered since the last turn', async () => {
  await createProjectStore(base).save({ id: 'proj-a', name: 'Alpha', description: '', repos: ['/home/me/alpha'] })
  await createBotStore(base).save(bot('overview', 'Overview'))
  const text = await liveContext({
    base, home: '/home/me/work', since: 15, personName: async () => 'Aiko',
    approvals: [approval({}), approval({ id: 'sa-old', decidedAt: 5, title: 'Older' }), approval({ id: 'sa-2', chatId: 'other', title: 'Elsewhere' }), approval({ id: 'sa-3', state: 'pending', createdAt: 16, decidedAt: undefined, decidedBy: undefined, title: 'Remove Reader' })],
    chatId: 'chat-1',
  })
  expect(text).toContain(`Shikidan clone: ${dirname(repoSkillsDir())}`)
  expect(text).toContain('Chat home: /home/me/work')
  expect(text).toContain('- Alpha (proj-a): /home/me/alpha')
  expect(text).toContain('- Overview (overview): general, Codex gpt-6.2-sol')
  expect(text).toContain('- Shiki (shikidan): general, Claude default model')
  expect(text).toContain('- Change Overview (sa-1): approved by Aiko')
  expect(text).toContain('- Remove Reader (sa-3): waiting for the owner')
  expect(text).not.toContain('Older')
  expect(text).not.toContain('Elsewhere')
})

test('long lists stop at 40 rows', async () => {
  for (let index = 0; index < 45; index += 1) await createBotStore(base).save(bot(`b-${index}`, `Bot ${String(index).padStart(2, '0')}`))
  const text = await liveContext({ base, home: '/h', since: null, personName: async () => null, approvals: [], chatId: 'chat-1' })
  expect(text).toContain('and 6 more')
  expect(text).not.toContain('Approvals since your last turn')
})
