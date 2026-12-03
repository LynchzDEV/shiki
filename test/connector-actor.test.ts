import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { actorAtCreation, actorSlot, callerFor, chatCredential, legacyActor, queuedTextActor, turnActor } from '../server/connectors/actor'
import type { PluginCaller } from '../server/connectors/clickup'
import { disconnectPersonal } from '../server/connectors/disconnect'
import { migrateConnectors } from '../server/connectors/migrations'
import { personalViews } from '../server/connectors/personal-views'
import { createRunAction } from '../server/connectors/run'
import { clearPersonal, writePersonal } from '../server/connectors/people-store'
import { writeConnector } from '../server/connectors/token-store'
import type { JobRecord } from '../server/jobs'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skd-actor-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const ON = { on: true, firstAdmin: 'u-1' }
const OFF = { on: false, firstAdmin: 'u-1' }
const github = (token: string, by: string | null) => ({ token, as: 'x', what: '1 repo', by, connectedAt: 1 })
const job = (fields: Partial<JobRecord>) => ({ id: 'j', threadRoot: 'j', ...fields }) as JobRecord

describe('actorSlot', () => {
  test('a person uses their own slot in team mode, and the owner always uses the owner slot', () => {
    expect(actorSlot({ kind: 'person', id: 'u-2' }, ON)).toEqual({ kind: 'person', slot: 'u-2', owner: false })
    expect(actorSlot({ kind: 'person', id: 'u-1' }, ON)).toEqual({ kind: 'person', slot: 'owner', owner: true })
    expect(actorSlot({ kind: 'person', id: 'u-1' }, OFF)).toEqual({ kind: 'person', slot: 'owner', owner: true })
  })

  test('a member turn that survives team mode turning off fails closed', () => {
    expect(actorSlot({ kind: 'person', id: 'u-2' }, OFF)).toBeNull()
  })

  test('an open-mode actor works only while team mode stays off', () => {
    expect(actorSlot({ kind: 'open' }, OFF)).toEqual({ kind: 'person', slot: 'owner', owner: true })
    expect(actorSlot({ kind: 'open' }, ON)).toBeNull()
    expect(actorSlot(undefined, OFF)).toBeNull()
  })
})

describe('actorAtCreation', () => {
  test('team off: every turn is open, reaches the owner slot while team mode stays off and nobody’s once it turns on', () => {
    for (const person of [null, undefined, 'u-1', 'u-4']) {
      expect(actorAtCreation(person, OFF)).toEqual({ kind: 'open' })
      expect(actorSlot(actorAtCreation(person, OFF), OFF)).toEqual({ kind: 'person', slot: 'owner', owner: true })
      expect(actorSlot(actorAtCreation(person, OFF), ON)).toBeNull()
    }
  })

  test('team on: the sender, or the first admin when there is none', () => {
    expect(actorAtCreation('u-4', ON)).toEqual({ kind: 'person', id: 'u-4' })
    expect(actorAtCreation(null, ON)).toEqual({ kind: 'person', id: 'u-1' })
  })
})

describe('queuedTextActor', () => {
  test('a batch mixing senders, or with a sender Shikidan never recorded, has no actor in either mode', () => {
    for (const senders of [['u-2', null], [null, 'u-2'], ['u-2', 'u-3'], [undefined], ['u-2', undefined], [null, undefined]]) {
      const actor = queuedTextActor(senders, 'u-2')
      expect(actor).toEqual({ kind: 'none' })
      expect(actorSlot(actor, OFF)).toBeNull()
      expect(actorSlot(actor, ON)).toBeNull()
    }
  })

  test('one signed-in sender pins the chat owner, only open-mode senders stay open, and no batch keeps the default', () => {
    expect(queuedTextActor(['u-2', 'u-2'], 'u-2')).toEqual({ kind: 'person', id: 'u-2' })
    expect(queuedTextActor([null, null], 'u-2')).toEqual({ kind: 'open' })
    expect(queuedTextActor([], 'u-2')).toBeUndefined()
  })
})

describe('legacyActor', () => {
  test('a private chat resolves to its owner', () => {
    const root = job({ owner: 'u-2' })
    expect(legacyActor(root, root, () => undefined, 'u-1')).toEqual({ kind: 'person', id: 'u-2' })
  })

  test('a group turn resolves only to the sender of its own message', () => {
    const root = job({ id: 'g', threadRoot: 'g', owner: 'u-1', group: 'grp', groupAsk: { by: 'u-1', text: 'later', at: 2 } })
    expect(legacyActor(job({ threadRoot: 'g', said: { by: 'u-2', text: 'hi' } }), root, () => undefined, 'u-1')).toEqual({ kind: 'person', id: 'u-2' })
    expect(legacyActor(job({ threadRoot: 'g' }), root, () => undefined, 'u-1')).toBeUndefined()
  })
})

describe('chatCredential', () => {
  test('a person gets only their own record, never another person’s', async () => {
    await writePersonal('u-2', 'github', github('github_pat_mai-1', 'u-2'), dir)
    expect(await chatCredential({ kind: 'person', slot: 'u-2', owner: false }, 'github', ON, dir)).toMatchObject({ source: 'personal', record: { token: 'github_pat_mai-1' } })
    expect(await chatCredential({ kind: 'person', slot: 'u-3', owner: false }, 'github', ON, dir)).toEqual({ source: 'none' })
  })

  test('team off: the owner falls back to their own shared login only', async () => {
    const owner = { kind: 'person', slot: 'owner', owner: true } as const
    await writeConnector('github', github('github_pat_kenji-1', 'u-4'), dir)
    expect(await chatCredential(owner, 'github', OFF, dir)).toEqual({ source: 'none' })
    await writeConnector('github', github('github_pat_owner-1', 'u-1'), dir)
    expect(await chatCredential(owner, 'github', OFF, dir)).toMatchObject({ source: 'shared-fallback', record: { token: 'github_pat_owner-1' } })
    expect(await chatCredential(owner, 'github', ON, dir)).toEqual({ source: 'none' })
  })

  test('disconnecting your own login stops the fallback until you connect again', async () => {
    const owner = { kind: 'person', slot: 'owner', owner: true } as const
    await writeConnector('github', github('github_pat_owner-1', null), dir)
    await writePersonal('owner', 'github', github('github_pat_owner-2', 'u-1'), dir)
    await clearPersonal('owner', 'github', dir)
    expect(await chatCredential(owner, 'github', OFF, dir)).toEqual({ source: 'none' })
    await writePersonal('owner', 'github', github('github_pat_owner-3', 'u-1'), dir)
    expect(await chatCredential(owner, 'github', OFF, dir)).toMatchObject({ source: 'personal' })
  })

  test('the server connection reads the shared record', async () => {
    await writeConnector('github', github('github_pat_shared-1', 'u-4'), dir)
    expect(await chatCredential({ kind: 'server' }, 'github', ON, dir)).toMatchObject({ source: 'shared', record: { token: 'github_pat_shared-1' } })
  })
})

describe('turns that outlive a team mode switch, and jobs from before actors', () => {
  const jobs = new Map<string, JobRecord>()
  const getJob = (id: string) => jobs.get(id)
  const add = (fields: Partial<JobRecord> & { id: string }) => { const made = job({ threadRoot: fields.id, ...fields }); jobs.set(made.id, made); return made }

  test('an open-mode turn still running when team mode turns on fails closed', () => {
    const turn = add({ id: 'open-turn', actor: { kind: 'open' } })
    expect(actorSlot(turnActor(turn, getJob, 'u-1'), ON)).toBeNull()
    expect(callerFor('mcp:docs', turnActor(turn, getJob, 'u-1'), ON)).toEqual({ kind: 'server' })
  })

  test('a legacy private job owned by a member fails closed in team-off mode, and the owner’s works', () => {
    expect(actorSlot(turnActor(add({ id: 'b-legacy', owner: 'u-2' }), getJob, 'u-1'), OFF)).toBeNull()
    expect(actorSlot(turnActor(add({ id: 'o-legacy', owner: 'u-1' }), getJob, 'u-1'), OFF)).toEqual({ kind: 'person', slot: 'owner', owner: true })
  })

  test('a legacy group turn resolves to its own sender, never the group owner, and fails closed without one', () => {
    add({ id: 'grp', owner: 'u-1', group: 'g1', groupAsk: { by: 'u-1', text: 'owner speaks last', at: 3 } })
    const byMember = add({ id: 'b-turn', threadRoot: 'grp', group: 'g1', said: { by: 'u-2', text: 'hi' } })
    const byOwner = add({ id: 'o-turn', threadRoot: 'grp', group: 'g1', said: { by: 'u-1', text: 'hi' } })
    const senderless = add({ id: 'open-turn-g', threadRoot: 'grp', group: 'g1', said: { by: null, text: 'hi' } })
    const extraSpeaker = add({ id: 'extra-turn', threadRoot: 'grp', group: 'g1' })
    expect(turnActor(senderless, getJob, 'u-1')).toBeUndefined()
    expect(actorSlot(turnActor(senderless, getJob, 'u-1'), OFF)).toBeNull()
    expect(actorSlot(turnActor(senderless, getJob, 'u-1'), ON)).toBeNull()
    expect(actorSlot(turnActor(byMember, getJob, 'u-1'), OFF)).toBeNull()
    expect(actorSlot(turnActor(byOwner, getJob, 'u-1'), OFF)).toEqual({ kind: 'person', slot: 'owner', owner: true })
    expect(turnActor(extraSpeaker, getJob, 'u-1')).toBeUndefined()
    expect(actorSlot(turnActor(extraSpeaker, getJob, 'u-1'), OFF)).toBeNull()
  })
})

describe('disconnecting your own Drive in team-off mode', () => {
  const OWNER = { kind: 'person', slot: 'owner', owner: true } as const
  const OPEN = () => ({ on: false, firstAdmin: 'u-1' })
  const plugin: PluginCaller = { installed: () => false, enabled: () => false, call: async () => ({}) }
  const drive = (refreshToken: string, by: string | null) => ({ clientId: 'client-1', clientSecret: 'client-secret-0001', refreshToken, accessToken: `at-${refreshToken}`, expiresAt: Date.now() + 3_600_000, as: 'aiko@kumo.co', drives: [{ id: 'd1', name: 'Sales' }], by, connectedAt: 1 })
  const saved = process.env.SKD_CONFIG_DIR
  afterEach(() => { if (saved === undefined) delete process.env.SKD_CONFIG_DIR; else process.env.SKD_CONFIG_DIR = saved })

  function google() {
    const tokens: Array<string | null> = []
    const fetch = (async (_url: string, init: RequestInit = {}) => {
      tokens.push(new Headers(init.headers).get('authorization'))
      return Response.json({ files: [] })
    }) as unknown as typeof globalThis.fetch
    return { fetch, tokens }
  }
  const OPEN_CHAT = { kind: 'open' } as const
  const search = (fetch: typeof globalThis.fetch, caller: typeof OPEN_CHAT | { kind: 'server' }) => createRunAction({ fetch, plugins: async () => plugin, dir, mode: OPEN })('drive', 'drive_search', { query: 'renewal' }, caller)
  const driveView = async () => (await personalViews(OWNER, OPEN(), plugin, dir)).find(view => view.id === 'drive')

  test('the chat stops falling back to the shared Drive, even after a restart, until the owner connects again', async () => {
    process.env.SKD_CONFIG_DIR = dir
    const { fetch, tokens } = google()
    await writeConnector('drive', drive('rt-shared-0001', 'u-1'), dir)
    await search(fetch, OPEN_CHAT)
    expect(tokens).toEqual(['Bearer at-rt-shared-0001'])
    await writePersonal('owner', 'drive', drive('rt-mine-0001', 'u-1'), dir)
    await disconnectPersonal('owner', 'drive', { fetch }, dir)
    tokens.length = 0
    await expect(search(fetch, OPEN_CHAT)).rejects.toThrow('Connect Google Drive first')
    await migrateConnectors('u-1', dir)
    await expect(search(fetch, OPEN_CHAT)).rejects.toThrow('Connect Google Drive first')
    expect(tokens).toEqual([])
    expect((await driveView())?.status).toBe('not-connected')
    await search(fetch, { kind: 'server' })
    expect(tokens).toEqual(['Bearer at-rt-shared-0001'])
    await writePersonal('owner', 'drive', drive('rt-mine-0002', 'u-1'), dir)
    tokens.length = 0
    await search(fetch, OPEN_CHAT)
    expect(tokens).toEqual(['Bearer at-rt-mine-0002'])
  })
})
