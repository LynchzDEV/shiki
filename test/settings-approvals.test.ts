import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { removeAppEverywhere } from '../server/app-grant'
import { createBotStore, type Bot } from '../server/bots'
import { createGroupStore, newGroupRecord } from '../server/groups'
import { createProjectStore } from '../server/projects'
import type { ActionDeps, SettingsChange } from '../server/settings-actions'
import { CHANGED_SINCE, MAX_OPEN_PER_CHAT, TOO_MANY_OPEN, createSettingsApprovals, type SettingsApproval, type SettingsApprovalOptions } from '../server/settings-approvals'
import { SettingsFrozen, withSettingsLock } from '../server/settings-lock'
import { readPolicy, setReadProjects } from '../server/tool-policy'

let base: string
const previous = process.env.SKD_CONFIG_DIR

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'skd-settings-approvals-'))
  process.env.SKD_CONFIG_DIR = base
})

afterEach(async () => {
  process.env.SKD_CONFIG_DIR = previous
  await rm(base, { recursive: true, force: true })
})

const bot = (overrides: Partial<Bot> & Pick<Bot, 'id' | 'name'>): Bot => ({
  description: '', kind: 'general', ownerId: 'owner', presetId: null, look: { kind: 'mochi', palette: 'paper' }, engine: 'claude', model: 'sonnet',
  allowedModels: [], instructions: '', starters: [], tools: { read: true, edit: false, web: false }, apps: [], projects: [], roles: ['admin'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...overrides,
})

type Ended = { asks: string[]; groups: string[]; people: Array<[string, string]> }

function depsFor(ended: Ended): ActionDeps {
  return {
    base, bots: createBotStore(base), projects: createProjectStore(base), groups: createGroupStore(base),
    personName: async id => ({ 'u-1': 'Aiko Sato', 'u-2': 'Mai Tan' } as Record<string, string>)[id] ?? null,
    endAsksTo: async id => { ended.asks.push(id) },
    endGroup: async id => { ended.groups.push(id) },
    endGroupPerson: async (id, person) => { ended.people.push([id, person]) },
    checkGroup: async () => null,
    checkProject: async () => null,
  }
}

async function approvalsWith(options: Partial<SettingsApprovalOptions> = {}, ended: Ended = { asks: [], groups: [], people: [] }) {
  return createSettingsApprovals({ base, deps: depsFor(ended), ...options })
}

const ask = (change: SettingsChange, chatId = 'chat-1') => ({ chatId, jobId: 'turn-1', askedBy: 'shikidan', change })

async function opened(approvals: Awaited<ReturnType<typeof approvalsWith>>, change: SettingsChange, chatId?: string): Promise<SettingsApproval> {
  const result = await approvals.open(ask(change, chatId))
  if ('refused' in result) throw new Error(result.error)
  return result
}

async function auditFor(id: string): Promise<Array<Record<string, unknown>>> {
  const raw = await readFile(join(base, 'queue-audit', '_settings.jsonl'), 'utf8').catch(() => '')
  return raw.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as Record<string, unknown>).filter(line => line.approvalId === id)
}

async function seedProject(id: string, repos: string[] = ['/home/x/repo-a']) {
  return createProjectStore(base).save({ id, name: id, description: '', repos })
}

describe('settings approvals', () => {
  test('a card names the change field by field, and Approve applies it with one audit line naming who approved', async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview', roles: ['admin'] }))
    await createBotStore(base).save(bot({ id: 'a', name: 'Alpha' }))
    const approvals = await approvalsWith()
    const change: SettingsChange = { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', engine: 'codex', model: 'gpt-6.2-sol', tools: { read: true, edit: true, web: true }, canAsk: ['a'] }) }
    const card = await opened(approvals, change)
    expect(card.title).toBe('Change Overview')
    expect(card.lines).toEqual(['AI: Claude sonnet → Codex gpt-6.2-sol', 'Tools: Reads files, no web search → Full access, web search', 'Tool switches: read → read, edit, web', 'Can ask: no bots → 1 bot (Alpha)', 'tools: {"read":true,"edit":false,"web":false} → {"read":true,"edit":true,"web":true}'])
    expect(card.affected).toEqual(['Roles that use it: Admin'])
    expect((await createBotStore(base).get('overview'))?.engine).toBe('claude')

    const approved = await approvals.decide(card.id, 'approve', 'u-1')
    expect(approved).toMatchObject({ state: 'approved', decidedBy: 'u-1' })
    expect(await createBotStore(base).get('overview')).toMatchObject({ engine: 'codex', model: 'gpt-6.2-sol', canAsk: ['a'] })
    expect(await auditFor(card.id)).toEqual([expect.objectContaining({ approvalId: card.id, askedBy: 'shikidan', approvedBy: 'u-1', action: 'approve-bot-edit', target: 'overview' })])
  })

  test('a card that makes a bot names every power it gets, including who may ask it', async () => {
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-create', bot: bot({ id: 'helper', name: 'Helper', ownerId: 'u-1', allowedModels: ['opus'], botsCanAsk: true }) })
    expect(card.lines).toEqual([
      'Kind: General', 'AI: Claude sonnet', 'Models people can pick: opus', 'Tools: Reads files, no web search', 'Tool switches: read', 'Owner: Aiko Sato',
      'Apps: none', 'Projects: none', 'Shared with: Admin', 'Other bots can ask it: yes', 'Can ask: no bots', 'Time limits: 5 min a run, 0 answers a day, 3 asks',
    ])
  })

  test('an edit that changes a shown field and a hidden one lists both with the new value', async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview' }))
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', model: 'opus', toolsOff: ['web'], instructions: 'Be brief.' }) })
    expect(card.lines).toEqual(['AI: Claude sonnet → Claude opus', 'Instructions: none → “Be brief.”', 'toolsOff: none → ["web"]'])
  })

  test('a hidden field that changes beside a shown sibling still gets its own line', async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview' }))
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', tools: { read: true, edit: true, web: false }, toolsOff: ['web'] }) })
    expect(card.lines).toEqual(['Tools: Reads files, no web search → Full access, no web search', 'Tool switches: read → read, edit', 'toolsOff: none → ["web"]'])
  })

  test('Skip leaves the target as it was, and a second answer is refused', async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview' }))
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', model: 'opus' }) })
    expect(await approvals.decide(card.id, 'skip', 'u-1')).toMatchObject({ state: 'skipped' })
    expect((await createBotStore(base).get('overview'))?.model).toBe('sonnet')
    expect(await approvals.decide(card.id, 'approve', 'u-1')).toEqual({ refused: 409, error: 'This change was already answered.' })
  })

  test('a target changed after the card was made fails the Approve and changes nothing', async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview' }))
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', model: 'opus' }) })
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview', roles: ['admin', 'biz'] }))
    expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'failed', error: CHANGED_SINCE })
    expect((await createBotStore(base).get('overview'))?.model).toBe('sonnet')
  })

  test(`at most ${MAX_OPEN_PER_CHAT} cards wait in one chat`, async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview' }))
    const approvals = await approvalsWith()
    for (let index = 0; index < MAX_OPEN_PER_CHAT; index += 1) await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', model: `m-${index}` }) })
    expect(await approvals.open(ask({ action: 'bot-remove', id: 'overview' }))).toEqual({ refused: 409, error: TOO_MANY_OPEN })
    expect('id' in await approvals.open(ask({ action: 'bot-remove', id: 'overview' }, 'chat-2'))).toBeTrue()
  })

  test('a card expires after a day, and survives a restart until then', async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview' }))
    const clock = { now: 1_000 }
    const first = await approvalsWith({ clock: () => clock.now })
    const card = await opened(first, { action: 'bot-remove', id: 'overview' })
    const restarted = await approvalsWith({ clock: () => clock.now })
    expect((await restarted.get(card.id))?.state).toBe('pending')
    clock.now += 24 * 60 * 60_000
    expect((await restarted.get(card.id))?.state).toBe('expired')
    expect(await restarted.decide(card.id, 'approve', 'u-1')).toMatchObject({ refused: 409 })
  })

  test('a read that crosses the expiry while Approve runs waits for the Approve and never marks it expired', async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview' }))
    const clock = { now: 1_000 }
    const store = createBotStore(base)
    let hold: Promise<void> | null = null
    let reached = () => {}
    const deps = { ...depsFor({ asks: [], groups: [], people: [] }), bots: { ...store, list: async () => { if (hold !== null) { reached(); await hold } return store.list() } } }
    const approvals = await createSettingsApprovals({ base, deps, clock: () => clock.now })
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', model: 'opus' }) })
    let release = () => {}
    hold = new Promise(resolve => { release = resolve })
    const inPreview = new Promise<void>(resolve => { reached = resolve })
    const decision = approvals.decide(card.id, 'approve', 'u-1')
    await inPreview
    hold = null
    clock.now += 24 * 60 * 60_000
    const read = approvals.get(card.id)
    release()
    expect(await decision).toMatchObject({ state: 'approved' })
    expect((await read)?.state).toBe('approved')
    const states = (await readFile(join(base, 'settings-approvals.jsonl'), 'utf8')).split('\n').filter(line => line !== '').map(line => JSON.parse(line) as SettingsApproval).filter(record => record.id === card.id).map(record => record.state)
    expect(states).toEqual(['pending', 'applying', 'approved'])
    expect((await createBotStore(base).get('overview'))?.model).toBe('opus')
  })

  test('a change card names a custom character plainly', async () => {
    const { shapeKind } = await import('../server/look-shape')
    const shape = { d: 'M10 10L90 10L50 90Z', f: [50, 50] as [number, number], e: 10, es: 1, spec: [40, 30] as [number, number], parts: [] }
    await createBotStore(base).save(bot({ id: 'cat', name: 'Cat' }))
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'cat', name: 'Cat', tools: { read: true, edit: false, web: true }, look: { kind: shapeKind(shape), palette: 'sky', shape } }) })
    expect(card.lines).toContain('Look: mochi, paper → custom character, sky')
  })

  test('a personal bot card shows the powers it takes from its preset, and a preset change while it waits fails the Approve', async () => {
    await createBotStore(base).save(bot({ id: 'wide', name: 'Wide', kind: 'preset', tools: { read: true, edit: true, web: true }, apps: ['clickup'], engine: 'codex', model: null }))
    const approvals = await approvalsWith()
    const mine = bot({ id: 'mine', name: 'Mine', kind: 'personal', presetId: 'wide', ownerId: 'u-1', roles: [], tools: { read: true, edit: true, web: true } })
    const card = await opened(approvals, { action: 'bot-create', bot: mine })
    expect(card.lines).toEqual(expect.arrayContaining(['Made from: Wide', 'AI: Codex default model', 'Tools: Full access, web search', 'Apps: clickup']))
    await createBotStore(base).save(bot({ id: 'wide', name: 'Wide', kind: 'preset', tools: { read: true, edit: true, web: true }, apps: ['clickup', 'slack'], engine: 'codex', model: null }))
    expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'failed', error: CHANGED_SINCE })
    expect(await createBotStore(base).get('mine')).toBeNull()

    const again = await opened(approvals, { action: 'bot-create', bot: mine })
    expect(await approvals.decide(again.id, 'approve', 'u-1')).toMatchObject({ state: 'approved' })
    expect(await createBotStore(base).get('mine')).toMatchObject({ kind: 'personal', presetId: 'wide' })
  })

  test('a preset card names the personal bots it changes, and they keep their model until someone approves', async () => {
    await createBotStore(base).save(bot({ id: 'helper', name: 'Helper', kind: 'preset', model: 'sonnet', allowedModels: ['sonnet', 'opus'] }))
    await createBotStore(base).save(bot({ id: 'mine', name: 'My helper', kind: 'personal', presetId: 'helper', ownerId: 'u-2', model: 'opus', roles: [] }))
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'helper', name: 'Helper', kind: 'preset', model: 'sonnet', allowedModels: ['sonnet'] }) })
    expect(card.affected).toContain('My helper (Mai Tan\'s): AI: Claude opus → Claude sonnet')
    expect((await createBotStore(base).get('helper'))?.allowedModels).toEqual(['sonnet', 'opus'])
  })

  describe('project cards name everyone whose access changes', () => {
    const addRepo = (): SettingsChange => ({ action: 'project-edit', project: { id: 'proj-a', name: 'proj-a', description: '', repos: ['/home/x/repo-a', '/home/x/repo-b'] } })

    beforeEach(async () => {
      await seedProject('proj-a')
      await createBotStore(base).save(bot({ id: 'reader', name: 'Reader', projects: ['proj-a'] }))
      await createBotStore(base).save(bot({ id: 'other', name: 'Other' }))
      await setReadProjects('biz', ['proj-a'], base)
    })

    test('nothing changes while it waits, so Approve applies and the card listed exactly who gains the repo', async () => {
      const approvals = await approvalsWith()
      const card = await opened(approvals, addRepo())
      expect(card.lines).toEqual(['Adds repo /home/x/repo-b'])
      expect(card.affected).toEqual(['Now reading the new repos: Reader.', 'Roles that can read them too: Biz.'])
      expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'approved' })
      expect((await createProjectStore(base).get('proj-a'))?.repos).toEqual(['/home/x/repo-a', '/home/x/repo-b'])
    })

    test('another bot gaining the project while it waits fails the Approve', async () => {
      const approvals = await approvalsWith()
      const card = await opened(approvals, addRepo())
      await createBotStore(base).save(bot({ id: 'other', name: 'Other', projects: ['proj-a'] }))
      expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'failed', error: CHANGED_SINCE })
      expect((await createProjectStore(base).get('proj-a'))?.repos).toEqual(['/home/x/repo-a'])
    })

    test('a role gaining a read grant while it waits fails the Approve', async () => {
      const approvals = await approvalsWith()
      const card = await opened(approvals, addRepo())
      await setReadProjects('dev', ['proj-a'], base)
      expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'failed', error: CHANGED_SINCE })
    })
  })

  describe('a half-applied change', () => {
    const boom = (failing: { at: string | null; times: number }) => async (name: string) => {
      if (failing.at !== null && name.startsWith(failing.at) && failing.times > 0) {
        failing.times -= 1
        throw new Error(`stopped at ${name}`)
      }
    }

    type Case = { name: string; seed: () => Promise<void>; change: () => SettingsChange; at: string; done: () => Promise<void> }
    const cases: Case[] = [
      {
        name: 'project delete', at: 'bot ',
        seed: async () => {
          await seedProject('proj-a')
          await createBotStore(base).save(bot({ id: 'reader', name: 'Reader', projects: ['proj-a'] }))
          await createBotStore(base).save(bot({ id: 'writer', name: 'Writer', projects: ['proj-a'] }))
          await setReadProjects('biz', ['proj-a'], base)
        },
        change: () => ({ action: 'project-remove', id: 'proj-a' }),
        done: async () => {
          expect(await createProjectStore(base).get('proj-a')).toBeNull()
          expect((await createBotStore(base).list()).some(entry => entry.projects.includes('proj-a'))).toBeFalse()
          expect((await readPolicy(base)).biz.readProjects).toEqual([])
        },
      },
      {
        name: 'group edit', at: 'group saved',
        seed: async () => { await createGroupStore(base).insert({ ...newGroupRecord({ bots: ['a', 'b'], people: ['u-2'] }, { userId: 'u-1', role: 'admin' }, ['A', 'B']), id: 'g-000000000001' }) },
        change: () => ({ action: 'group-edit', id: 'g-000000000001', patch: { people: [] }, before: { ...newGroupRecord({ bots: ['a', 'b'], people: ['u-2'] }, { userId: 'u-1', role: 'admin' }, ['A', 'B']), id: 'g-000000000001' } }),
        done: async () => expect((await createGroupStore(base).get('g-000000000001'))?.people).toEqual(['u-1']),
      },
      {
        name: 'group delete', at: 'group removed',
        seed: async () => { await createGroupStore(base).insert({ ...newGroupRecord({ bots: ['a', 'b'] }, { userId: 'u-1', role: 'admin' }, ['A', 'B']), id: 'g-000000000002' }) },
        change: () => ({ action: 'group-remove', id: 'g-000000000002' }),
        done: async () => expect(await createGroupStore(base).get('g-000000000002')).toBeNull(),
      },
      {
        name: 'bot create', at: 'steps done',
        seed: async () => {},
        change: () => ({ action: 'bot-create', bot: bot({ id: 'fresh', name: 'Fresh' }) }),
        done: async () => expect((await createBotStore(base).get('fresh'))?.name).toBe('Fresh'),
      },
      {
        name: 'group create', at: 'steps done',
        seed: async () => {},
        change: () => ({ action: 'group-create', group: { ...newGroupRecord({ bots: ['a', 'b'] }, { userId: 'u-1', role: 'admin' }, ['A', 'B']), id: 'g-000000000003' } }),
        done: async () => expect((await createGroupStore(base).get('g-000000000003'))?.bots).toEqual(['a', 'b']),
      },
    ]

    for (const entry of cases) {
      test(`${entry.name}: a fault that clears on its own is finished in the same request with one audit line`, async () => {
        await entry.seed()
        const failing = { at: entry.at, times: 1 }
        const approvals = await approvalsWith({ fault: boom(failing) })
        const card = await opened(approvals, entry.change())
        expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'approved' })
        await entry.done()
        expect(await auditFor(card.id)).toHaveLength(1)
      })

      test(`${entry.name}: a lasting fault freezes settings until retry, and a restart also finishes it`, async () => {
        await entry.seed()
        const failing = { at: 'steps done', times: 99 }
        const approvals = await approvalsWith({ fault: boom(failing) })
        const card = await opened(approvals, entry.change())
        expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'applying' })
        await expect(withSettingsLock(() => createBotStore(base).save(bot({ id: 'late', name: 'Late' })))).rejects.toBeInstanceOf(SettingsFrozen)
        expect(await createBotStore(base).get('late')).toBeNull()

        const restarted = await approvalsWith()
        await restarted.recover()
        expect((await restarted.get(card.id))?.state).toBe('approved')
        await entry.done()
        expect(await auditFor(card.id)).toEqual([expect.objectContaining({ recovered: true })])
        expect((await withSettingsLock(() => createBotStore(base).save(bot({ id: 'late', name: 'Late' })))).id).toBe('late')
      })
    }

    test('a failure after the audit line keeps the change half-applied, and retry finishes it with one audit line', async () => {
      await createBotStore(base).save(bot({ id: 'overview', name: 'Overview' }))
      const failing = { at: 'audited' as string | null, times: 99 }
      const approvals = await approvalsWith({ fault: boom(failing) })
      const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', model: 'opus' }) })
      expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'applying' })
      await expect(withSettingsLock(() => createBotStore(base).save(bot({ id: 'overview', name: 'Overview', model: 'haiku' })))).rejects.toBeInstanceOf(SettingsFrozen)
      failing.at = null
      expect(await approvals.retry(card.id)).toMatchObject({ state: 'approved' })
      expect(await auditFor(card.id)).toHaveLength(1)
      expect((await createBotStore(base).get('overview'))?.model).toBe('opus')
      expect((await withSettingsLock(() => createBotStore(base).save(bot({ id: 'overview', name: 'Overview', model: 'haiku' })))).model).toBe('haiku')
    })
  })

  test('removing an MCP server while a card edits the same bot keeps both changes', async () => {
    await createBotStore(base).save(bot({ id: 'overview', name: 'Overview', apps: ['mcp:notes', 'clickup'] }))
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'overview', name: 'Overview', model: 'opus', apps: ['mcp:notes', 'clickup'] }) })
    await Promise.all([approvals.decide(card.id, 'approve', 'u-1'), removeAppEverywhere('mcp:notes', base)])
    const saved = await createBotStore(base).get('overview')
    expect(saved?.model === 'opus' || (await approvals.get(card.id))?.state === 'failed').toBeTrue()
    expect(saved?.apps).not.toContain('mcp:notes')
  })

  test('removing a person’s personal bot while its card waits fails the card: the bot no longer exists', async () => {
    await createBotStore(base).save(bot({ id: 'wide', name: 'Wide', kind: 'preset' }))
    await createBotStore(base).save(bot({ id: 'mine', name: 'Mine', kind: 'personal', presetId: 'wide', ownerId: 'u-2', roles: [] }))
    const approvals = await approvalsWith()
    const card = await opened(approvals, { action: 'bot-edit', bot: bot({ id: 'mine', name: 'Mine', kind: 'personal', presetId: 'wide', ownerId: 'u-2', roles: [], limits: { maxRunMinutes: 30, answersPerDay: 0, generalAsks: 3 } }) })
    await withSettingsLock(() => createBotStore(base).remove('mine'))
    expect(await approvals.decide(card.id, 'approve', 'u-1')).toMatchObject({ state: 'failed', error: 'That bot no longer exists. Nothing was changed.' })
    expect(await createBotStore(base).get('mine')).toBeNull()
  })
})
