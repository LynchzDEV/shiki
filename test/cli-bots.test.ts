import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-cli-bots-config-'))
})

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true })
})

type Call = { method: string; path: string; body: Record<string, unknown> | undefined }

const BOT = {
  id: 'bot-1', name: 'Grill', description: '', kind: 'preset', ownerId: 'owner', presetId: null,
  look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [],
  tools: { read: true, edit: false, web: false }, projects: [], roles: ['biz'], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
  power: 'read', usable: true, unavailable: null,
}
const PROJECTS = [{ id: 'proj-kt', name: 'KlangTech', description: '', repos: ['/h/kt/api'], missing: [], bots: [], roles: [] }, { id: 'proj-moni', name: 'MoNi', description: '', repos: ['/h/kt/moni'], missing: [], bots: [], roles: [] }]
const POLICY = {
  biz: { read: 'allowed', edit: 'off', web: 'ask', readProjects: [] },
  po: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: ['/p'] },
  dev: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [], terminal: 'off' },
}

function harness(reply: (call: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: url.pathname, body: text === '' ? undefined : JSON.parse(text) as Record<string, unknown> }
      calls.push(call)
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

describe('shiki bots', () => {
  test('bots list prints a table with power labels', async () => {
    const h = harness(() => Response.json({
      bots: [BOT, { ...BOT, id: 'shikidan', name: 'Shiki', kind: 'general', model: null, power: 'full', roles: ['admin', 'biz', 'po', 'dev'] }, { ...BOT, id: 'gone', name: 'Old', power: 'talk', unavailable: 'x' }],
      recent: ['bot-1'], lastBotId: null,
    }))
    expect(await main(['bots'], h.deps)).toBe(0)
    const lines = h.out().split('\n')
    expect(lines[0]).toMatch(/^ID\s+NAME\s+KIND\s+AI\s+POWER\s+ROLES$/)
    expect(lines[1]).toMatch(/^bot-1 \*\s+Grill\s+preset\s+claude · sonnet\s+Reads files\s+biz$/)
    expect(lines[2]).toMatch(/^shikidan\s+Shiki\s+general\s+claude\s+Full access\s+admin,biz,po,dev$/)
    expect(lines[3]).toMatch(/^gone\s+Old \(no longer available\)\s+preset\s+claude · sonnet\s+Talk only/)
  })

  test('bots list marks pinned bots with their place, and --json carries the pinned list', async () => {
    const reply = (call: Call): Response => call.path === '/api/roster'
      ? Response.json({ pinned: ['shikidan', 'bot-1'] })
      : Response.json({ bots: [BOT, { ...BOT, id: 'shikidan', name: 'Shiki', kind: 'general' }, { ...BOT, id: 'bot-2', name: 'Other' }], recent: [], lastBotId: null })
    const h = harness(reply)
    expect(await main(['bots', 'list'], h.deps)).toBe(0)
    const lines = h.out().split('\n')
    expect(lines[1]).toMatch(/^bot-1\s+Grill \(pinned 2\)\s+preset/)
    expect(lines[2]).toMatch(/^shikidan\s+Shiki \(pinned 1\)\s+general/)
    expect(lines[3]).toMatch(/^bot-2\s+Other\s+preset/)
    const json = harness(reply)
    expect(await main(['bots', '--json'], json.deps)).toBe(0)
    expect((JSON.parse(json.out()) as { pinned: string[]; bots: unknown[] })).toMatchObject({ pinned: ['shikidan', 'bot-1'], bots: [{ id: 'bot-1' }, { id: 'shikidan' }, { id: 'bot-2' }] })
  })

  test('shiki bots pin/unpin/order send the expected body', async () => {
    let pinned = ['a', 'b']
    const h = harness((call) => {
      if (call.method === 'PUT') pinned = call.body!.pinned as string[]
      return Response.json({ pinned })
    })
    expect(await main(['bots', 'pin', 'c'], h.deps)).toBe(0)
    expect(h.calls).toEqual([{ method: 'GET', path: '/api/roster', body: undefined }, { method: 'PUT', path: '/api/roster', body: { pinned: ['a', 'b', 'c'] } }])
    expect(h.out()).toBe('Bot c pinned.\n')
    expect(await main(['bots', 'pin', 'a'], h.deps)).toBe(0)
    expect(h.calls[3]!.body).toEqual({ pinned: ['a', 'b', 'c'] })
    expect(await main(['bots', 'unpin', 'b'], h.deps)).toBe(0)
    expect(h.calls[5]).toEqual({ method: 'PUT', path: '/api/roster', body: { pinned: ['a', 'c'] } })
    expect(await main(['bots', 'order', 'c', 'shikidan'], h.deps)).toBe(0)
    expect(h.calls[6]).toEqual({ method: 'PUT', path: '/api/roster', body: { pinned: ['c', 'shikidan'] } })
    expect(h.calls).toHaveLength(7)
    expect(await main(['bots', 'order'], h.deps)).toBe(0)
    expect(h.calls[7]!.body).toEqual({ pinned: [] })
    expect(h.out()).toBe('Bot c pinned.\nBot a pinned.\nBot b unpinned.\nPinned: c, shikidan.\nNo bots are pinned.\n')
  })

  test("bots pin prints the server's refusal", async () => {
    const h = harness((call) => call.method === 'PUT' ? Response.json({ error: 'Unknown bot ghost.' }, { status: 400 }) : Response.json({ pinned: [] }))
    expect(await main(['bots', 'pin', 'ghost'], h.deps)).toBe(1)
    expect(h.err()).toContain('Unknown bot ghost.')
  })

  test('bots add sends the expected body', async () => {
    const h = harness((call) => call.path === '/api/projects' ? Response.json({ projects: PROJECTS }) : Response.json({ bot: { ...BOT, id: 'bot-9' } }))
    expect(await main(['bots', 'add', 'Grill', '--kind', 'preset', '--tools', 'read,web', '--role', 'biz', '--project', 'KlangTech'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')).toEqual({
      method: 'POST', path: '/api/bots',
      body: {
        name: 'Grill', description: '', kind: 'preset', presetId: null, look: { kind: 'mochi', palette: 'sky' },
        engine: 'claude', model: null, allowedModels: [], instructions: '', starters: [],
        tools: { read: true, edit: false, web: true }, projects: ['proj-kt'], roles: ['biz'], canAsk: [],
        limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
      },
    })
    expect(h.out()).toBe('Bot bot-9 added.\n')
  })

  test('bots add personal without --from makes a bot from Blank with no tools unless asked', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, id: 'bot-10' } }))
    expect(await main(['bots', 'add', 'Mine', '--kind', 'personal'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')?.body).toMatchObject({ kind: 'personal', presetId: null, tools: { read: false, edit: false, web: false } })
    expect(await main(['bots', 'add', 'Copy', '--kind', 'personal', '--from', 'preset-one'], h.deps)).toBe(0)
    expect(h.calls.filter(call => call.method === 'POST')[1]?.body).toMatchObject({ kind: 'personal', presetId: 'preset-one', tools: { read: true, edit: true, web: true } })
  })

  test('bots duplicate of a bot from Blank keeps its own settings', async () => {
    const own = { ...BOT, id: 'bot-own', kind: 'personal', presetId: null, engine: 'glm', tools: { read: true, edit: false, web: false }, projects: ['proj-kt'], roles: [] }
    const h = harness((call) => call.method === 'GET' ? Response.json({ bot: own }) : Response.json({ bot: { ...own, id: 'bot-11' } }))
    expect(await main(['bots', 'duplicate', 'bot-own', 'Twin'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'POST')?.body).toMatchObject({ name: 'Twin', kind: 'personal', presetId: null, engine: 'glm', tools: { read: true, edit: false, web: false }, projects: ['proj-kt'] })
  })

  test('bots add rejects an unknown tool', async () => {
    const h = harness()
    expect(await main(['bots', 'add', 'X', '--kind', 'preset', '--tools', 'read,fly'], h.deps)).toBe(2)
    expect(h.calls).toEqual([])
  })

  test('bots add takes the character, colour, model and instructions the New bot dialog sets', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, id: 'bot-9' } }))
    expect(await main(['bots', 'add', 'Grill', '--kind', 'personal', '--from', 'biz', '--model', 'opus', '--character', 'kitsune', '--colour', 'peach', '--instructions', 'Be tough.'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toMatchObject({ kind: 'personal', presetId: 'biz', model: 'opus', look: { kind: 'kitsune', palette: 'peach' }, instructions: 'Be tough.' })
  })

  test('bots add gives a personal bot every tool its preset allows, and --tools turns the rest off', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, id: 'bot-9' } }))
    expect(await main(['bots', 'add', 'Grill', '--kind', 'personal', '--from', 'biz'], h.deps)).toBe(0)
    expect(await main(['bots', 'add', 'Grill', '--kind', 'personal', '--from', 'biz', '--tools', 'read'], h.deps)).toBe(0)
    expect(await main(['bots', 'add', 'Notes', '--kind', 'general'], h.deps)).toBe(0)
    expect(h.calls.map(call => call.body!.tools)).toEqual([{ read: true, edit: true, web: true }, { read: true, edit: false, web: false }, { read: false, edit: false, web: false }])
  })

  test('bots add refuses an unknown character or colour, and both instruction options at once', async () => {
    const h = harness()
    expect(await main(['bots', 'add', 'X', '--kind', 'preset', '--character', 'dragon'], h.deps)).toBe(2)
    expect(await main(['bots', 'add', 'X', '--kind', 'preset', '--colour', 'teal'], h.deps)).toBe(2)
    expect(await main(['bots', 'add', 'X', '--kind', 'preset', '--instructions', 'a', '--instructions-file', 'b.md'], h.deps)).toBe(2)
    expect(h.calls).toEqual([])
  })

  test('bots add and edit take --bots and --no-bots for a preset or general bot only, and bots show prints the choice', async () => {
    const h = harness((call) => Response.json({ bot: { ...BOT, kind: 'general', roles: ['admin'], botsCanAsk: call.method === 'PUT' ? false : true } }))
    expect(await main(['bots', 'add', 'Asker', '--kind', 'general', '--no-bots', '--role', 'biz'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toMatchObject({ kind: 'general', roles: ['biz'], botsCanAsk: false })
    expect(await main(['bots', 'edit', 'bot-1', '--no-bots'], h.deps)).toBe(0)
    expect(h.calls[2]!.body).toMatchObject({ kind: 'general', botsCanAsk: false })
    expect(await main(['bots', 'edit', 'bot-1', '--bots'], h.deps)).toBe(0)
    expect(h.calls[4]!.body).toMatchObject({ botsCanAsk: true })
    const before = h.calls.length
    expect(await main(['bots', 'add', 'X', '--kind', 'personal', '--bots'], h.deps)).toBe(2)
    expect(await main(['bots', 'add', 'X', '--kind', 'general', '--bots', '--no-bots'], h.deps)).toBe(2)
    expect(h.calls).toHaveLength(before)
    expect(await main(['bots', 'show', 'bot-1'], h.deps)).toBe(0)
    expect(h.out()).toContain('bots can ask: yes\n')
  })

  test('bots edit changes one part of the look and keeps the other', async () => {
    const h = harness(() => Response.json({ bot: BOT }))
    expect(await main(['bots', 'edit', 'bot-1', '--colour', 'peach'], h.deps)).toBe(0)
    expect(h.calls[1]!.body).toMatchObject({ look: { kind: 'mochi', palette: 'peach' } })
  })

  test('bots edit takes a new character or a c- kind and drops the old shape; a colour-only change keeps it', async () => {
    const shape = { d: 'M10 10L90 10L50 90Z', f: [50, 50], e: 10, es: 1, spec: [40, 30], parts: [] }
    const custom = { ...BOT, look: { kind: 'c-0123456789abcdef', palette: 'sky', shape } }
    const h = harness(() => Response.json({ bot: custom }))
    expect(await main(['bots', 'edit', 'bot-1', '--character', 'usagi'], h.deps)).toBe(0)
    expect(h.calls[1]!.body!.look).toEqual({ kind: 'usagi', palette: 'sky' })
    expect(await main(['bots', 'edit', 'bot-1', '--character', 'c-fedcba9876543210'], h.deps)).toBe(0)
    expect(h.calls[3]!.body!.look).toEqual({ kind: 'c-fedcba9876543210', palette: 'sky' })
    expect(await main(['bots', 'edit', 'bot-1', '--colour', 'mint'], h.deps)).toBe(0)
    expect(h.calls[5]!.body!.look).toEqual({ kind: 'c-0123456789abcdef', palette: 'mint', shape })
    expect(await main(['bots', 'edit', 'bot-1', '--character', 'c-nothex'], h.deps)).toBe(2)
  })

  test("bots add prints the server's duplicate-name refusal", async () => {
    const h = harness(() => Response.json({ error: 'You already have a bot called Grill.', field: 'name' }, { status: 400 }))
    expect(await main(['bots', 'add', 'Grill', '--kind', 'personal', '--from', 'biz'], h.deps)).toBe(1)
    expect(h.err()).toContain('You already have a bot called Grill.')
  })

  test('bots add --engines sends the list with the first as engine, and --engine alone sends a list of one', async () => {
    const reply = (call: Call) => call.path === '/api/projects' ? Response.json({ projects: PROJECTS }) : Response.json({ bot: { ...BOT, id: 'bot-9' } })
    const several = harness(reply)
    expect(await main(['bots', 'add', 'Multi', '--kind', 'preset', '--engines', 'claude,claude:personal,glm'], several.deps)).toBe(0)
    expect(several.calls.find(call => call.method === 'POST')?.body).toMatchObject({ engine: 'claude', engines: ['claude', 'claude:personal', 'glm'] })
    const single = harness(reply)
    expect(await main(['bots', 'add', 'Solo', '--kind', 'preset', '--engine', 'glm'], single.deps)).toBe(0)
    expect(single.calls.find(call => call.method === 'POST')?.body).toMatchObject({ engine: 'glm', engines: ['glm'] })
  })

  test('bots edit --engine moves that AI first and keeps the rest; --engines replaces the list', async () => {
    const saved = { ...BOT, engines: ['claude', 'claude:personal', 'glm'] }
    const moved = harness(() => Response.json({ bot: saved }))
    expect(await main(['bots', 'edit', 'bot-1', '--engine', 'glm'], moved.deps)).toBe(0)
    expect(moved.calls[1]!.body).toMatchObject({ engine: 'glm', engines: ['glm', 'claude', 'claude:personal'] })
    const replaced = harness(() => Response.json({ bot: saved }))
    expect(await main(['bots', 'edit', 'bot-1', '--engines', 'codex,claude'], replaced.deps)).toBe(0)
    expect(replaced.calls[1]!.body).toMatchObject({ engine: 'codex', engines: ['codex', 'claude'] })
  })

  test('bots list shows every AI with the model, and bots show prints the list', async () => {
    const listed = harness(() => Response.json({ bots: [{ ...BOT, engines: ['claude', 'glm'] }], recent: [], lastBotId: null }))
    expect(await main(['bots'], listed.deps)).toBe(0)
    expect(listed.out().split('\n')[1]).toMatch(/claude, glm · sonnet/)
    const shown = harness(() => Response.json({ bot: { ...BOT, engines: ['claude', 'glm'] } }))
    expect(await main(['bots', 'show', 'bot-1'], shown.deps)).toBe(0)
    expect(shown.out()).toMatch(/engines\s*:?\s+claude, glm/)
  })

  test('bots edit overlays only the given options onto the saved bot', async () => {
    const h = harness(() => Response.json({ bot: BOT }))
    expect(await main(['bots', 'edit', 'bot-1', '--model', 'opus', '--tools', 'read,edit'], h.deps)).toBe(0)
    expect(h.calls[1]!.method).toBe('PUT')
    expect(h.calls[1]!.path).toBe('/api/bots/bot-1')
    expect(h.calls[1]!.body).toMatchObject({ name: 'Grill', model: 'opus', engine: 'claude', roles: ['biz'], tools: { read: true, edit: true, web: false } })
    expect(h.calls[1]!.body).not.toHaveProperty('power')
    expect(h.out()).toBe('Bot bot-1 saved.\n')
  })

  test('bots remove needs --yes', async () => {
    const h = harness()
    expect(await main(['bots', 'remove', 'bot-1'], h.deps)).toBe(2)
    expect(h.err()).toContain('This deletes bot bot-1; chats with it become read-only. Re-run with --yes.')
    expect(h.calls).toEqual([])
    expect(await main(['bots', 'remove', 'bot-1', '--yes'], h.deps)).toBe(0)
    expect(h.calls[0]).toEqual({ method: 'DELETE', path: '/api/bots/bot-1', body: undefined })
    expect(h.out()).toBe('Bot bot-1 removed.\n')
  })

  test.each([['bot-1', 'bot-1'], ['shikidan', 'shikidan'], ['shiki', 'shikidan']])('bots chat with %s sends purpose chat, the bot %s and its engine, never the shell\'s folder', async (id, sent) => {
    const h = harness((call) => (call.method === 'GET' ? Response.json({ bot: { ...BOT, id: sent } }) : Response.json({ id: 'job-4', status: 'running' })))
    expect(await main(['bots', 'chat', id, 'hello'], { ...h.deps, cwd: '/w' })).toBe(0)
    expect(h.calls[1]).toEqual({ method: 'POST', path: '/api/jobs', body: { purpose: 'chat', bot: sent, engine: 'claude', prompt: 'hello' } })
    expect(h.out()).toBe(`Chat job-4 started with ${id}. Follow it with: shiki job follow job-4\n`)
  })

  test.each(['chat', 'test'])('bots %s has no --project or --cwd: the server works out where the chat starts', async (command) => {
    for (const option of ['--project', '--cwd']) {
      const h = harness((call) => (call.method === 'GET' ? Response.json({ bot: BOT }) : Response.json({ id: 'job-5', status: 'running' })))
      expect(await main(['bots', command, 'bot-1', 'hello', option, 'army'], { ...h.deps, cwd: '/w' })).toBe(2)
      expect(h.err()).toContain(option)
      expect(h.calls).toHaveLength(0)
    }
  })

  test('bots chat --follow streams the reply and exits 0', async () => {
    const h = harness((call) => {
      if (call.path === '/api/bots/bot-1') return Response.json({ bot: BOT })
      if (call.method === 'POST') return Response.json({ id: 'job-4' })
      if (call.path === '/api/jobs') return Response.json({ jobs: [{ id: 'job-4', status: 'done' }] })
      if (call.path.endsWith('/stream')) return new Response('data: hi back\n\n')
      if (call.path.endsWith('/log')) return new Response('hi back')
      return undefined
    })
    expect(await main(['bots', 'chat', 'bot-1', 'hello', '--follow'], h.deps)).toBe(0)
    expect(h.out()).toBe('hi back')
    expect(h.err()).toBe('Started chat job-4\n')
  })

  test('bots show shiki shows the built-in bot by its name', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, id: 'shikidan', name: 'Shiki', kind: 'general', roles: ['admin', 'biz', 'po', 'dev'] } }))
    expect(await main(['bots', 'show', 'shiki'], h.deps)).toBe(0)
    expect(h.calls[0]).toMatchObject({ method: 'GET', path: '/api/bots/shikidan' })
    expect(h.out()).toContain('name: Shiki\n')
    expect(h.out()).toContain('roles: admin, biz, po, dev\n')
  })

  test('bots show lists the bots it may ask now, which are the ones @ offers in its chats', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, canAsk: ['moni', 'quiet'], askable: ['moni'] } }))
    expect(await main(['bots', 'show', 'bot-1'], h.deps)).toBe(0)
    expect(h.out()).toContain('canAsk: moni, quiet\n')
    expect(h.out()).toContain('can ask now: moni\n')
    const none = harness(() => Response.json({ bot: { ...BOT, askable: [] } }))
    expect(await main(['bots', 'show', 'bot-1'], none.deps)).toBe(0)
    expect(none.out()).toContain('can ask now: none\n')
  })

  test('bots show prints nested values readably', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, tools: { read: true, edit: false, web: true }, projects: ['proj-a', 'proj-b'], projectNames: ['Army', 'Backoffice'], hasRepos: true, updatedAt: '2026-11-27T06:00:00.000Z' } }))
    expect(await main(['bots', 'show', 'bot-1'], h.deps)).toBe(0)
    expect(h.out()).toContain('tools: read, web\n')
    expect(h.out()).toContain('look: mochi · sky\n')
    expect(h.out()).toContain('roles: biz\n')
    expect(h.out()).toContain('projects: Army, Backoffice\n')
    expect(h.out()).not.toContain('hasRepos')
    expect(h.out()).toContain('starters: none\n')
    expect(h.out()).toContain('limits: 5 min · no daily cap · 3 asks\n')
    expect(h.out()).toContain('updatedAt: 2026-11-27T06:00:00.000Z\n')
  })

  test('bots edit on a personal bot sends back none of what it gets from its preset, and the model only with --model', async () => {
    const mine = { ...BOT, id: 'mine', kind: 'personal', presetId: 'biz', model: 'sonnet', engine: 'claude', projects: ['/work/eiz'], tools: { read: true, edit: false, web: true }, roles: [] }
    const h = harness((call) => (call.method === 'GET' ? Response.json({ bot: mine }) : Response.json({ bot: mine })))
    expect(await main(['bots', 'edit', 'mine', '--description', 'Grills pitches'], h.deps)).toBe(0)
    const body = h.calls[1]!.body!
    expect(body).toMatchObject({ name: 'Grill', description: 'Grills pitches', kind: 'personal', presetId: 'biz' })
    for (const field of ['model', 'engine', 'projects', 'tools']) expect(body).not.toHaveProperty(field)
    expect(await main(['bots', 'edit', 'mine', '--model', 'opus', '--tools', 'read'], h.deps)).toBe(0)
    expect(h.calls[3]!.body).toMatchObject({ model: 'opus', tools: { read: true, edit: false, web: false } })
    expect(h.calls[3]!.body).not.toHaveProperty('engine')
  })

  test('bots show marks projects that were removed, and edit leaves the server-made fields out of the save', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, projects: ['proj-a', 'proj-b'], projectNames: ['Army'], hasRepos: true, missingProjects: ['proj-b'] } }))
    expect(await main(['bots', 'show', 'bot-1'], h.deps)).toBe(0)
    expect(h.out()).toContain('projects: Army\n')
    expect(h.out()).toContain('no longer exists: proj-b\n')
    expect(h.out()).not.toContain('missingProjects')
    expect(await main(['bots', 'edit', 'bot-1', '--tools', 'read'], h.deps)).toBe(0)
    for (const field of ['missingProjects', 'projectNames', 'hasRepos']) expect(h.calls[2]!.body).not.toHaveProperty(field)
    expect(h.calls[2]!.body).toMatchObject({ tools: { read: true, edit: false, web: false } })
  })

  test('bots edit reaches starters, allowed models, can ask, limits and kind', async () => {
    const h = harness(() => Response.json({ bot: BOT }))
    expect(await main(['bots', 'edit', 'bot-1', '--starter', 'Hi', '--starter', 'Price?', '--allowed-model', 'sonnet', '--allowed-model', 'opus', '--can-ask', 'super-dev', '--max-minutes', '10', '--answers-per-day', '50', '--kind', 'general'], h.deps)).toBe(0)
    expect(h.calls[1]!.body).toMatchObject({ starters: ['Hi', 'Price?'], allowedModels: ['sonnet', 'opus'], canAsk: ['super-dev'], limits: { maxRunMinutes: 10, answersPerDay: 50, generalAsks: 3 }, kind: 'general' })
  })

  test('bots edit renames with --name, clears projects and roles with an empty value, and --model default sends no model', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, projects: ['/work/eiz'], roles: ['biz', 'po'] } }))
    expect(await main(['bots', 'edit', 'bot-1', '--name', 'Grill master', '--project', '', '--role', '', '--model', 'default'], h.deps)).toBe(0)
    expect(h.calls[1]!.body).toMatchObject({ name: 'Grill master', projects: [], roles: [], model: null })
    const kept = harness((call) => call.path === '/api/projects' ? Response.json({ projects: PROJECTS }) : Response.json({ bot: { ...BOT, projects: ['proj-eiz'], roles: ['biz', 'po'] } }))
    expect(await main(['bots', 'edit', 'bot-1', '--project', 'klangtech', '--role', 'dev'], kept.deps)).toBe(0)
    expect(kept.calls.find(call => call.method === 'PUT')!.body).toMatchObject({ name: 'Grill', projects: ['proj-kt'], roles: ['dev'], model: 'sonnet' })
  })

  test('bots edit clears a list with an empty value and refuses limits out of range', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, starters: ['Old'] } }))
    expect(await main(['bots', 'edit', 'bot-1', '--starter', '', '--general-asks', '0'], h.deps)).toBe(0)
    expect(h.calls[1]!.body).toMatchObject({ starters: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 0 } })
    for (const [option, value, message] of [['--max-minutes', '31', '--max-minutes must be 1 to 30'], ['--general-asks', '11', '--general-asks must be 0 to 10'], ['--kind', 'personal', '--kind must be one of preset, general']]) {
      const refused = harness(() => Response.json({ bot: BOT }))
      expect(await main(['bots', 'edit', 'bot-1', option!, value!], refused.deps)).toBe(2)
      expect(refused.err()).toContain(message)
    }
  })

  test('bots duplicate copies a personal bot the way the New bot dialog does', async () => {
    const mine = { ...BOT, id: 'mine', name: 'Grill', kind: 'personal', presetId: 'biz', look: { kind: 'kitsune', palette: 'peach' }, model: 'opus', instructions: 'Grill me.', starters: ['Go'], canAsk: ['super-dev'], roles: [], projects: ['/work/eiz'], toolsOff: ['web'], updatedAt: '2026-11-01T00:00:00.000Z' }
    const h = harness((call) => (call.method === 'GET' ? Response.json({ bot: mine }) : Response.json({ bot: { ...mine, id: 'bot-copy', name: 'Grill two' } })))
    expect(await main(['bots', 'duplicate', 'mine', 'Grill two'], h.deps)).toBe(0)
    expect(h.calls[1]!.method).toBe('POST')
    expect(h.calls[1]!.path).toBe('/api/bots')
    expect(h.calls[1]!.body).toEqual({
      name: 'Grill two', description: '', kind: 'personal', presetId: 'biz', look: { kind: 'kitsune', palette: 'peach' }, engine: 'claude', model: 'opus',
      allowedModels: [], instructions: 'Grill me.', starters: [], tools: { read: true, edit: true, web: true }, projects: [], roles: [], canAsk: ['super-dev'],
      limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
    })
    expect(h.out()).toBe('Bot bot-copy added as a copy of mine.\n')
  })

  test('bots duplicate copies a preset or general bot the way bot settings does', async () => {
    const preset = { ...BOT, allowedModels: ['sonnet'], starters: ['Hi'], projects: ['/work/eiz'], canAsk: ['super-dev'], toolsOff: [], updatedAt: '2026-11-01T00:00:00.000Z', missingProjects: [] }
    const h = harness((call) => (call.method === 'GET' ? Response.json({ bot: preset }) : Response.json({ bot: { ...preset, id: 'bot-copy' } })))
    expect(await main(['bots', 'duplicate', 'bot-1', 'Grill copy'], h.deps)).toBe(0)
    expect(h.calls[1]!.body).toEqual({
      name: 'Grill copy', description: '', kind: 'preset', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: 'sonnet', allowedModels: ['sonnet'],
      instructions: '', starters: ['Hi'], tools: { read: true, edit: false, web: false }, projects: ['/work/eiz'], roles: ['biz'], canAsk: ['super-dev'],
      limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 },
    })
  })

  test('bots test --chat continues a test chat with the saved bot as the draft', async () => {
    const h = harness((call) => (call.method === 'GET' ? Response.json({ bot: BOT }) : Response.json({ id: 'job-6' })))
    expect(await main(['bots', 'test', 'bot-1', 'and now?', '--chat', 'job-5', '--as', 'biz'], h.deps)).toBe(0)
    expect(h.calls[1]!.method).toBe('POST')
    expect(h.calls[1]!.path).toBe('/api/jobs/job-5/reply')
    expect(h.calls[1]!.body).toEqual({ message: 'and now?', draft: { ...Object.fromEntries(Object.entries(BOT).filter(([key]) => !['power', 'usable', 'unavailable'].includes(key))), id: 'bot-1' }, role: 'biz' })
    expect(h.out()).toBe('Reply job-6 started in test chat job-5. Follow it with: shiki job follow job-6\n')
    const busy = harness((call) => (call.method === 'GET' ? Response.json({ bot: BOT }) : Response.json({ queued: true, item: { id: 'q1' } }, { status: 202 })))
    expect(await main(['bots', 'test', 'bot-1', 'one more', '--chat', 'job-5'], busy.deps)).toBe(0)
    expect(busy.calls[1]!.body).not.toHaveProperty('role')
    expect(busy.out()).toBe('Message queued in test chat job-5; it sends when the current reply finishes.\n')
  })

  test('bots test --as runs the test as that role', async () => {
    const h = harness((call) => (call.method === 'GET' ? Response.json({ bot: BOT }) : Response.json({ id: 'job-5' })))
    expect(await main(['bots', 'test', 'bot-1', 'hi', '--as', 'biz'], h.deps)).toBe(0)
    expect(h.calls[1]!.body).toMatchObject({ role: 'biz', message: 'hi' })
  })

  test('bots test posts the saved bot as the draft', async () => {
    const h = harness((call) => (call.method === 'GET' ? Response.json({ bot: BOT }) : Response.json({ id: 'job-5' })))
    expect(await main(['bots', 'test', 'bot-1', 'hi'], h.deps)).toBe(0)
    expect(h.calls[1]!.path).toBe('/api/bots/test')
    expect(h.calls[1]!.body).toMatchObject({ message: 'hi', draft: { id: 'bot-1', name: 'Grill' } })
    expect(h.calls[1]!.body).not.toHaveProperty('cwd')
    expect(h.out()).toBe('Test chat job-5 started (not saved to history). Follow it with: shiki job follow job-5\n')
  })
})

describe('shiki access', () => {
  test('access show prints the matrix', async () => {
    const h = harness(() => Response.json({ policy: POLICY }))
    expect(await main(['access', 'show'], h.deps)).toBe(0)
    const lines = h.out().split('\n')
    expect(lines[0]).toMatch(/^TOOL\s+ADMIN\s+BIZ\s+PO\s+DEV$/)
    expect(lines[1]).toMatch(/^read\s+allowed\s+allowed\s+allowed\s+allowed$/)
    expect(lines[3]).toMatch(/^web\s+allowed\s+asks first\s+allowed\s+allowed$/)
    expect(lines[4]).toMatch(/^terminal\s+allowed\s+—\s+—\s+off$/)
    expect(lines[5]).toMatch(/^slack-read\s+allowed\s+off\s+off\s+off$/)
    expect(h.out()).toContain('Read projects (biz): none')
    expect(h.out()).toContain('Read projects (po): /p')
  })

  test('shiki access lists app rows', async () => {
    const policy = { ...POLICY, biz: { ...POLICY.biz, apps: { 'slack-read': 'allowed', 'slack-post': 'ask' } }, dev: { ...POLICY.dev, apps: { 'mcp:army-db': 'allowed' } } }
    const h = harness((call) => call.path === '/api/mcp' ? Response.json({ servers: [{ id: 'army-db', name: 'army-db' }] }) : Response.json({ policy }))
    expect(await main(['access'], h.deps)).toBe(0)
    const rows = h.out().split('\n').slice(1).filter(line => line !== '' && !line.startsWith('Read projects'))
    expect(rows.map(line => line.split(/\s+/)[0])).toEqual(['read', 'edit', 'web', 'terminal', 'slack-read', 'slack-post', 'drive', 'clickup', 'github', 'mcp:army-db'])
    const biz = (row: string) => h.out().split('\n').find(line => line.startsWith(`${row} `))!.trim().split(/\s{2,}/)
    expect(['slack-read', 'slack-post', 'drive', 'clickup', 'github', 'mcp:army-db'].map(row => biz(row)[2])).toEqual(['allowed', 'asks first', 'off', 'off', 'off', 'off'])
    expect(biz('slack-post')[1]).toBe('asks first')
    expect(biz('mcp:army-db')[4]).toBe('allowed')
  })

  test('shiki access lists a row per plugin that offers bot tools, and the plugin rows the policy holds', async () => {
    const policy = { ...POLICY, biz: { ...POLICY.biz, apps: { 'plugin:computer': 'ask' } }, po: { ...POLICY.po, apps: { 'plugin:gone-one': 'allowed' } } }
    const plugins = [{ id: 'computer', enabled: true, tools: [{ name: 'screenshot' }] }, { id: 'board', enabled: true }, { id: 'quiet', enabled: false, tools: [{ name: 'x' }] }]
    const h = harness((call) => call.path === '/api/plugins' ? Response.json({ plugins }) : call.path === '/api/mcp' ? Response.json({ servers: [] }) : Response.json({ policy }))
    expect(await main(['access'], h.deps)).toBe(0)
    expect(h.out()).toMatch(/^plugin:computer\s+allowed\s+asks first\s+off\s+off$/m)
    expect(h.out()).toMatch(/^plugin:gone-one\s+allowed\s+off\s+allowed\s+off$/m)
    expect(h.out()).not.toContain('plugin:board')
    expect(h.out()).not.toContain('plugin:quiet')
  })

  test('access still lists the MCP rows it knows when the server list is refused', async () => {
    const policy = { ...POLICY, dev: { ...POLICY.dev, apps: { 'mcp:army-db': 'ask' } } }
    const h = harness((call) => call.path === '/api/mcp' ? Response.json({ error: "Bots can't connect apps or change MCP servers." }, { status: 403 }) : Response.json({ policy }))
    expect(await main(['access'], h.deps)).toBe(0)
    expect(h.out()).toMatch(/^mcp:army-db\s+allowed\s+off\s+off\s+asks first$/m)
  })

  test('access set refuses Allowed on Slack posting', async () => {
    const h = harness(() => Response.json({ error: 'Posting always asks first.' }, { status: 400 }))
    expect(await main(['access', 'set', 'biz', 'slack-post', 'allowed'], h.deps)).toBe(1)
    expect(h.err()).toContain('Posting always asks first.')
  })

  test('access set posts role, tool and access', async () => {
    const h = harness(() => Response.json({ policy: POLICY }))
    expect(await main(['access', 'set', 'biz', 'web', 'ask'], h.deps)).toBe(0)
    expect(h.calls[0]).toEqual({ method: 'PUT', path: '/api/policy', body: { role: 'biz', tool: 'web', access: 'ask' } })
  })

  test('access set dev terminal allowed needs --yes', async () => {
    const h = harness(() => Response.json({ policy: POLICY }))
    expect(await main(['access', 'set', 'dev', 'terminal', 'allowed'], h.deps)).toBe(2)
    expect(h.err()).toContain("A Dev terminal can read everything on this machine: other people's chats, saved secrets and the API token. Re-run with --yes.")
    expect(h.calls).toEqual([])
    expect(await main(['access', 'set', 'dev', 'terminal', 'allowed', '--yes'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toEqual({ role: 'dev', tool: 'terminal', access: 'allowed' })
  })

  test("access set prints the server's refusal", async () => {
    const h = harness(() => Response.json({ error: 'Terminals are for Dev only.' }, { status: 400 }))
    expect(await main(['access', 'set', 'biz', 'terminal', 'off'], h.deps)).toBe(1)
    expect(h.err()).toContain('Terminals are for Dev only.')
  })

  test('access projects sends the ids of the named projects, none clears', async () => {
    const h = harness((call) => call.path === '/api/projects' ? Response.json({ projects: PROJECTS }) : Response.json({ policy: POLICY }))
    expect(await main(['access', 'projects', 'po', 'KlangTech', 'proj-moni'], h.deps)).toBe(0)
    const puts = () => h.calls.filter(call => call.method === 'PUT')
    expect(puts()[0]!.body).toEqual({ role: 'po', readProjects: ['proj-kt', 'proj-moni'] })
    expect(await main(['access', 'projects', 'po'], h.deps)).toBe(0)
    expect(puts()[1]!.body).toEqual({ role: 'po', readProjects: [] })
  })
})

describe('bot app switches', () => {
  test('shiki bots edit takes --apps', async () => {
    const h = harness((call) => call.method === 'GET' ? Response.json({ bot: { ...BOT, id: 'biz-research', apps: ['github'] } }) : Response.json({ bot: BOT }))
    expect(await main(['bots', 'edit', 'biz-research', '--apps', 'slack,drive'], h.deps)).toBe(0)
    expect(h.calls[1]!.body).toMatchObject({ apps: ['slack', 'drive'] })
    expect(await main(['bots', 'edit', 'biz-research', '--apps', 'mcp:army-db'], h.deps)).toBe(0)
    expect(h.calls[3]!.body).toMatchObject({ apps: ['mcp:army-db'] })
    expect(await main(['bots', 'edit', 'biz-research', '--apps', ''], h.deps)).toBe(0)
    expect(h.calls[5]!.body).toMatchObject({ apps: [] })
    expect(await main(['bots', 'edit', 'biz-research', '--apps', 'plugin:computer'], h.deps)).toBe(0)
    expect(h.calls[7]!.body).toMatchObject({ apps: ['plugin:computer'] })
    expect(await main(['bots', 'edit', 'biz-research', '--apps', 'jira'], h.deps)).toBe(2)
    expect(h.err()).toContain('an app must be one of slack, drive, clickup, github, mcp:<id>, plugin:<id>')
  })

  test('a personal bot edit leaves the app switches alone unless --apps is given', async () => {
    const personal = { ...BOT, id: 'mine', kind: 'personal', presetId: 'bot-1', apps: ['slack'], appsOff: ['drive'] }
    const h = harness((call) => call.method === 'GET' ? Response.json({ bot: personal }) : Response.json({ bot: personal }))
    expect(await main(['bots', 'edit', 'mine', '--description', 'x'], h.deps)).toBe(0)
    expect(h.calls[1]!.body).not.toHaveProperty('apps')
    expect(await main(['bots', 'edit', 'mine', '--apps', 'slack,drive'], h.deps)).toBe(0)
    expect(h.calls[3]!.body).toMatchObject({ apps: ['slack', 'drive'] })
  })

  test('bots add takes --apps and bots show lists them', async () => {
    const h = harness((call) => call.method === 'POST' ? Response.json({ bot: { ...BOT, id: 'new' } }) : Response.json({ bot: { ...BOT, apps: ['slack', 'mcp:army-db'] } }))
    expect(await main(['bots', 'add', 'Research', '--kind', 'preset', '--apps', 'slack'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toMatchObject({ apps: ['slack'] })
    expect(await main(['bots', 'show', 'bot-1'], h.deps)).toBe(0)
    expect(h.out()).toContain("apps: slack, mcp:army-db\n")
  })
})

describe('presets that take questions', () => {
  test('bots edit --bots on a preset', async () => {
    const h = harness((call) => call.method === 'GET' ? Response.json({ bot: { ...BOT, id: 'moni', kind: 'preset' } }) : Response.json({ bot: { ...BOT, id: 'moni', kind: 'preset', botsCanAsk: true } }))
    expect(await main(['bots', 'edit', 'moni', '--bots'], h.deps)).toBe(0)
    expect(h.calls.find(call => call.method === 'PUT')?.body).toMatchObject({ botsCanAsk: true })
  })

  test('--bots is refused for a personal bot', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, kind: 'personal' } }))
    expect(await main(['bots', 'edit', 'bot-1', '--no-bots'], h.deps)).toBe(2)
    expect(h.err()).toContain('--bots and --no-bots are for preset and general bots')
  })

  test('bots show shikidan lists every bot it may ask', async () => {
    const h = harness(() => Response.json({ bot: { ...BOT, id: 'shikidan', name: 'Shiki', kind: 'general', botsCanAsk: true, canAsk: ['market-research', 'moni', 'super-dev'] } }))
    expect(await main(['bots', 'show', 'shikidan'], h.deps)).toBe(0)
    expect(h.out()).toContain('canAsk: market-research, moni, super-dev\n')
  })
})

describe('shiki bots ask', () => {
  const done = { status: 'done', name: 'Super Dev', answer: 'Mostly yes.', error: '', limit: false }
  const asking = (statuses: Array<Record<string, unknown>>, env: Record<string, string> = {}) => {
    let polls = 0
    const h = harness((call) => {
      if (call.method === 'POST' && call.path === '/api/bots/ask') return Response.json({ thread: 't1', turn: 'u1' })
      if (call.method === 'GET' && call.path === '/api/bots/asks/u1') return Response.json(statuses[Math.min(polls++, statuses.length - 1)])
      return undefined
    })
    h.deps.pollMs = 1
    h.deps.env = { ...h.deps.env, ...env }
    return h
  }

  test('bots ask posts the bot and question and prints the answer', async () => {
    const h = asking([{ ...done, status: 'running', answer: '' }, done])
    expect(await main(['bots', 'ask', 'super-dev', 'Can it import 40k rows?', '--chat', 'c1'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toEqual({ bot: 'super-dev', question: 'Can it import 40k rows?', chat: 'c1' })
    expect(h.out()).toBe('Mostly yes.\n')
    expect(h.err()).toBe('Turn u1\nAsking super-dev…\n')
  })

  test('bots ask takes the chat from SKD_CHAT_ID', async () => {
    const h = asking([done], { SKD_CHAT_ID: 'c9' })
    expect(await main(['bots', 'ask', 'super-dev', 'q'], h.deps)).toBe(0)
    expect(h.calls[0]!.body).toMatchObject({ chat: 'c9' })
  })

  test('bots ask --no-wait prints the thread and turn', async () => {
    const h = asking([done])
    expect(await main(['bots', 'ask', 'super-dev', 'q', '--chat', 'c1', '--no-wait'], h.deps)).toBe(0)
    expect(h.out()).toBe('Asked super-dev. Thread t1, turn u1.\n')
    expect(h.calls).toHaveLength(1)
  })

  test('bots ask --turn waits for an ask already started', async () => {
    const h = asking([{ ...done, status: 'running', answer: '' }, done])
    expect(await main(['bots', 'ask', '--turn', 'u1'], h.deps)).toBe(0)
    expect(h.calls.some(call => call.method === 'POST')).toBe(false)
    expect(h.out()).toBe('Mostly yes.\n')
  })

  test("bots ask prints the server's refusal and exits 1", async () => {
    const refusal = "Super Dev isn't in Biz grill's Can ask list. Only a person can add it, in Biz grill's settings."
    const h = harness(() => Response.json({ error: refusal }, { status: 403 }))
    expect(await main(['bots', 'ask', 'super-dev', 'q', '--chat', 'c1'], h.deps)).toBe(1)
    expect(h.err()).toContain(refusal)
  })

  test('bots ask reports a stopped answer', async () => {
    const h = asking([{ ...done, status: 'stopped', answer: '' }])
    expect(await main(['bots', 'ask', 'super-dev', 'q', '--chat', 'c1'], h.deps)).toBe(1)
    expect(h.err()).toEndWith('Super Dev was stopped before it answered.\n')
  })

  test('bots ais lists the AIs a chat with the bot can switch to, marking the default', async () => {
    const h = harness(() => Response.json({ ais: [{ engine: 'claude', name: 'Claude', isDefault: true }, { engine: 'claude:personal', name: 'Claude · personal', isDefault: false }, { engine: 'glm', name: 'GLM', isDefault: false }] }))
    expect(await main(['bots', 'ais', 'shiki'], h.deps)).toBe(0)
    expect(h.calls[0]).toMatchObject({ method: 'GET', path: '/api/bots/shikidan/ais' })
    expect(h.out()).toBe([
      'ENGINE           NAME',
      'claude           Claude             default',
      'claude:personal  Claude · personal',
      'glm              GLM',
      '',
    ].join('\n'))
  })

  test("bots asks lists a chat's questions", async () => {
    const h = harness(() => Response.json({ asks: [
      { thread: 't1', turn: 'u1', askedIn: 'u1', bot: 'super-dev', question: 'Can it import 40k rows?', status: 'done', permissions: [] },
      { thread: 't2', turn: 'u2', askedIn: null, bot: 'moni', question: 'Is the pitch clear?', status: 'running', permissions: [] },
    ] }))
    expect(await main(['bots', 'asks', '--chat', 'c1'], h.deps)).toBe(0)
    expect(h.calls[0]!.path).toBe('/api/bots/asks')
    expect(h.out()).toBe([
      'THREAD  BOT        ASKED IN  STATUS   QUESTION',
      't1      super-dev  u1        done     Can it import 40k rows?',
      't2      moni       -         running  Is the pitch clear?',
      '',
    ].join('\n'))
  })
})
