import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-cli-groups-config-'))
})

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true })
})

type Call = { method: string; path: string; body: Record<string, unknown> | undefined; search?: string }

const GROUP = {
  id: 'g-1', name: 'Q3 launch review', bots: ['m', 'b'], lead: 'm', people: ['u-2', 'u-5'], role: 'biz', owner: 'u-2', createdAt: 1, updatedAt: 1,
  botViews: [{ id: 'm', name: 'Market research', look: { kind: 'kumo', palette: 'sky' }, awake: true }, { id: 'b', name: 'Biz grill bot', look: { kind: 'kitsune', palette: 'peach' }, awake: true }],
  peopleNames: { 'u-2': 'Mai Tan', 'u-5': 'Lena Park' }, chats: 1, canEdit: true, addable: [],
}

function harness(reply: (call: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: url.pathname, body: text === '' ? undefined : JSON.parse(text) as Record<string, unknown>, ...(url.search === '' ? {} : { search: url.search }) }
      calls.push(call)
      if (call.path === '/api/auth/me') return Response.json({ userId: 'u-2' })
      return reply(call) ?? Response.json({ ok: true })
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    stdin: async () => 'from stdin\n',
    cwd: '/work/here',
  }
  return { deps, calls, out: () => out, err: () => err }
}

describe('shiki groups', () => {
  test('shiki groups lists id, name, bots, people and chats', async () => {
    const h = harness(call => call.path === '/api/groups' ? Response.json({ groups: [GROUP], peopleChoices: [] }) : undefined)
    expect(await main(['groups'], h.deps)).toBe(0)
    const [head, row] = h.out().split('\n')
    expect(head).toMatch(/^ID\s+NAME\s+BOTS\s+PEOPLE\s+CHATS$/)
    for (const part of [String(GROUP.id), 'Q3 launch review', 'Market research, Biz grill bot', 'you and Lena', '1 chat']) expect(row).toContain(part)
  })

  test('shiki groups lists deleted groups only with --deleted', async () => {
    const h = harness(call => call.path === '/api/groups' ? Response.json({ groups: call.search === '?deleted=1' ? [{ ...GROUP, deletedAt: 5 }] : [], peopleChoices: [] }) : undefined)
    expect(await main(['groups', 'list'], h.deps)).toBe(0)
    expect(h.out()).not.toContain('Q3 launch review')
    expect(await main(['groups', '--deleted'], h.deps)).toBe(0)
    expect(h.out()).toContain('Q3 launch review')
    expect(h.calls.filter(call => call.path === '/api/groups').map(call => call.search ?? '')).toEqual(['', '?deleted=1'])
  })

  test('shiki groups add sends bots, people and name', async () => {
    const h = harness(call => call.method === 'POST' ? Response.json(GROUP, { status: 201 }) : undefined)
    expect(await main(['groups', 'add', '--bots', 'm,b', '--people', 'lena@kumo.co', '--name', 'Q3 launch review'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')).toEqual({ method: 'POST', path: '/api/groups', body: { bots: ['m', 'b'], people: ['lena@kumo.co'], name: 'Q3 launch review' } })
    expect(h.out()).toBe('Added Q3 launch review (g-1).\n')
  })

  test('shiki groups add sends only the bots when nothing else is given', async () => {
    const h = harness(call => call.method === 'POST' ? Response.json(GROUP, { status: 201 }) : undefined)
    expect(await main(['groups', 'add', '--bots', 'm, b'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')?.body).toEqual({ bots: ['m', 'b'] })
  })

  test("shiki groups add shows the server's refusal", async () => {
    const h = harness(() => Response.json({ error: 'Pick two or more bots.' }, { status: 400 }))
    expect(await main(['groups', 'add', '--bots', 'm'], h.deps)).toBe(1)
    expect(h.err()).toContain('Pick two or more bots.')
  })

  test('shiki groups add needs --bots', async () => {
    const h = harness()
    expect(await main(['groups', 'add'], h.deps)).toBe(2)
    expect(h.err()).toContain('--bots')
    expect(h.calls).toEqual([])
  })

  test('shiki groups show prints the group', async () => {
    const h = harness(call => call.path === '/api/groups/g-1' ? Response.json(GROUP) : undefined)
    expect(await main(['groups', 'show', 'g-1'], h.deps)).toBe(0)
    for (const line of ['name: Q3 launch review', 'role: biz', 'lead: Market research', 'bots: Market research, Biz grill bot', 'people: Mai Tan, Lena Park', 'chats: 1']) expect(h.out()).toContain(line)
  })

  test('shiki groups edit sends only the given fields', async () => {
    const h = harness(call => call.method === 'PUT' ? Response.json({ ...GROUP, name: 'Q4' }) : undefined)
    expect(await main(['groups', 'edit', 'g-1', '--name', 'Q4', '--lead', 'b', '--people', 'lena@kumo.co,ken@kumo.co'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'PUT')).toEqual({ method: 'PUT', path: '/api/groups/g-1', body: { name: 'Q4', lead: 'b', people: ['lena@kumo.co', 'ken@kumo.co'] } })
    expect(h.out()).toBe('Changed Q4 (g-1).\n')
  })

  test('shiki groups edit with an empty --people clears the people', async () => {
    const h = harness(call => call.method === 'PUT' ? Response.json(GROUP) : undefined)
    expect(await main(['groups', 'edit', 'g-1', '--people', ''], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'PUT')?.body).toEqual({ people: [] })
  })

  test('shiki groups chat prints the chat id', async () => {
    const h = harness(call => call.path === '/api/groups/g-1/chats' ? Response.json({ chat: '7f3a0000-0000-4000-8000-000000000001' }, { status: 201 }) : undefined)
    expect(await main(['groups', 'chat', 'g-1', '@Biz grill bot hi'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')?.body).toEqual({ message: '@Biz grill bot hi' })
    expect(h.out()).toBe('Started chat 7f3a0000-0000-4000-8000-000000000001.\n')
  })

  test('shiki groups say queues a reply', async () => {
    const h = harness(call => call.method === 'POST' ? Response.json({ queued: true, item: { id: 'q-1' } }, { status: 202 }) : undefined)
    expect(await main(['groups', 'say', 'chat-1', 'and for enterprise?'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'POST', path: '/api/jobs/chat-1/reply', body: { message: 'and for enterprise?' } }])
    expect(h.out()).toBe('Queued.\n')
  })

  test('shiki groups remove needs --yes', async () => {
    const h = harness(call => call.path === '/api/groups/g-1' && call.method === 'GET' ? Response.json(GROUP) : undefined)
    expect(await main(['groups', 'remove', 'g-1'], h.deps)).toBe(1)
    expect(h.err()).toContain('Add --yes to remove Q3 launch review.')
    expect(h.calls.filter(call => call.method === 'DELETE')).toEqual([])
  })

  test('shiki groups remove --yes deletes it', async () => {
    const h = harness(call => call.method === 'GET' ? Response.json(GROUP) : undefined)
    expect(await main(['groups', 'remove', 'g-1', '--yes'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'DELETE')?.path).toBe('/api/groups/g-1')
    expect(h.out()).toBe('Removed Q3 launch review.\n')
  })
})
