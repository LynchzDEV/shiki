import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string
beforeEach(async () => { configDir = await mkdtemp(join(tmpdir(), 'skd-cli-projects-config-')) })
afterEach(() => rm(configDir, { recursive: true, force: true }))

type Call = { method: string; path: string; body: Record<string, unknown> | undefined }
type Project = { id: string; name: string; description: string; repos: string[]; missing: string[]; bots: Array<{ id: string; name: string }>; roles: string[] }

const project = (fields: Partial<Project> = {}): Project => ({
  id: 'proj-1', name: 'KlangTech', description: 'Call center', repos: ['/h/kt/api', '/h/kt/klangtech-army'], missing: [], bots: [{ id: 'moni', name: 'moni bot' }], roles: [], ...fields,
})
const REPOS = { home: '/h/kt', truncated: false, repos: [{ name: 'api', path: '/h/kt/api' }, { name: 'backoffice', path: '/h/kt/backoffice' }, { name: 'klangtech-army', path: '/h/kt/klangtech-army' }] }
const BOT = {
  id: 'bot-1', name: 'Grill', description: '', kind: 'preset', ownerId: 'owner', presetId: null,
  look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: 'sonnet', allowedModels: [], instructions: '', starters: [],
  tools: { read: true, edit: false, web: false }, projects: ['proj-1'], projectNames: ['KlangTech'], hasRepos: true, roles: ['biz'], canAsk: [],
  limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, power: 'read', usable: true, unavailable: null, missingProjects: [],
}
const POLICY = {
  biz: { read: 'allowed', edit: 'off', web: 'ask', readProjects: ['proj-1'] },
  po: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: [] },
  dev: { read: 'allowed', edit: 'off', web: 'allowed', readProjects: ['proj-gone'], terminal: 'off' },
}

function harness(projects: Project[] = [project()], repos: typeof REPOS = REPOS, extra: (call: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: url.pathname, body: text === '' ? undefined : JSON.parse(text) as Record<string, unknown> }
      calls.push(call)
      const answer = extra(call)
      if (answer) return answer
      if (call.method === 'GET' && call.path === '/api/projects') return Response.json({ projects })
      if (call.method === 'GET' && call.path === '/api/projects/repos') return Response.json(repos)
      if (call.method === 'GET' && call.path === '/api/policy') return Response.json({ policy: POLICY })
      if (call.method === 'PUT' && call.path === '/api/policy') return Response.json({ policy: POLICY })
      if (call.method === 'DELETE') return Response.json({ ok: true, removedFrom: projects[0]?.bots ?? [] })
      if (call.path.startsWith('/api/projects')) return Response.json({ project: { ...projects[0], ...call.body } })
      return Response.json({ bot: BOT })
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    stdin: async () => '',
    cwd: '/work/here',
  }
  return { deps, calls, out: () => out, err: () => err, sent: (method: string) => calls.filter(call => call.method === method) }
}

describe('shiki projects', () => {
  test('projects list prints a table', async () => {
    const h = harness()
    expect(await main(['projects'], h.deps)).toBe(0)
    for (const text of ['NAME', 'REPOS', 'BOTS', 'DESCRIPTION', 'KlangTech', 'api, klangtech-army', 'Call center']) expect(h.out()).toContain(text)
    expect(h.out().split('\n')[1]).toMatch(/\b1\b/)
  })

  test('projects repos lists the repos in Chat home and the projects each one is in', async () => {
    const h = harness()
    expect(await main(['projects', 'repos'], h.deps)).toBe(0)
    expect(h.out()).toContain('REPO')
    expect(h.out().split('\n').find(line => line.startsWith('api'))).toContain('KlangTech')
    const truncated = harness([], { ...REPOS, truncated: true })
    expect(await main(['projects', 'repos'], truncated.deps)).toBe(0)
    expect(truncated.out()).toEndWith('Stopped early; set a narrower Chat home to see every repo.\n')
    const none = harness([], { home: null, repos: [], truncated: false } as unknown as typeof REPOS)
    expect(await main(['projects', 'repos'], none.deps)).toBe(0)
    expect(none.out()).toBe('Chat home isn\'t set. Set it with: shiki chat-home set <folder>\n')
  })

  test('projects show lists one project by name', async () => {
    const h = harness([project({ missing: ['/h/kt/klangtech-army'], roles: ['biz'] })])
    expect(await main(['projects', 'show', 'klangtech'], h.deps)).toBe(0)
    const lines = h.out().split('\n')
    expect(lines.find(line => line.startsWith('repos'))).toContain('api, klangtech-army')
    expect(lines.find(line => line.startsWith('no longer exists'))).toContain('klangtech-army')
    expect(lines.find(line => line.startsWith('bots'))).toContain('moni bot')
    expect(lines.find(line => line.startsWith('roles'))).toContain('Biz')
    expect(h.out()).not.toContain('/h/')
  })

  test('projects add sends repo paths for repo names', async () => {
    const h = harness([])
    expect(await main(['projects', 'add', 'KlangTech', '--repo', 'api', '--repo', 'klangtech-army', '--description', 'Call center'], h.deps)).toBe(0)
    expect(h.sent('POST')).toEqual([{ method: 'POST', path: '/api/projects', body: { name: 'KlangTech', description: 'Call center', repos: ['/h/kt/api', '/h/kt/klangtech-army'] } }])
    expect(h.out()).toBe('Project KlangTech added.\n')
  })

  test('projects add refuses an unknown repo name', async () => {
    const h = harness([])
    expect(await main(['projects', 'add', 'KlangTech', '--repo', 'nope'], h.deps)).toBe(2)
    expect(h.err()).toContain('No repo named "nope" in Chat home. See: shiki projects repos')
    expect(h.sent('POST')).toEqual([])
  })

  test('projects add refuses a repo name two repos share', async () => {
    const h = harness([], { ...REPOS, repos: [{ name: 'a/api', path: '/h/kt/a/api' }, { name: 'b/api', path: '/h/kt/b/api' }] })
    expect(await main(['projects', 'add', 'KlangTech', '--repo', 'api'], h.deps)).toBe(2)
    expect(h.err()).toContain('More than one repo is named "api": a/api, b/api. Give the full name.')
    expect(await main(['projects', 'add', 'KlangTech', '--repo', 'b/api'], h.deps)).toBe(0)
    expect(h.sent('POST')[0]!.body).toMatchObject({ repos: ['/h/kt/b/api'] })
  })

  test('projects edit renames by name', async () => {
    const h = harness([project({ name: 'api' })])
    expect(await main(['projects', 'edit', 'api', '--name', 'KlangTech'], h.deps)).toBe(0)
    expect(h.sent('PUT')).toEqual([{ method: 'PUT', path: '/api/projects/proj-1', body: { name: 'KlangTech' } }])
    expect(h.out()).toBe('Project KlangTech saved.\n')
  })

  test('projects edit names the bots and roles that gain repos', async () => {
    const h = harness([project({ repos: ['/h/kt/api'], roles: ['biz'] })])
    expect(await main(['projects', 'edit', 'KlangTech', '--repo', 'api', '--repo', 'backoffice'], h.deps)).toBe(0)
    expect(h.sent('PUT')[0]!.body).toEqual({ repos: ['/h/kt/api', '/h/kt/backoffice'] })
    expect(h.out()).toContain('Now reading the new repos: moni bot.')
    expect(h.out()).toContain('Roles that can read them too: Biz.')
  })

  test('projects edit keeps a repo that only the project still lists', async () => {
    const h = harness([project({ repos: ['/elsewhere/web'] })])
    expect(await main(['projects', 'edit', 'KlangTech', '--repo', 'web', '--repo', 'api'], h.deps)).toBe(0)
    expect(h.sent('PUT')[0]!.body).toEqual({ repos: ['/elsewhere/web', '/h/kt/api'] })
  })

  test('projects remove needs --yes and names the bots', async () => {
    const h = harness()
    expect(await main(['projects', 'remove', 'KlangTech'], h.deps)).toBe(2)
    expect(h.err()).toContain('This removes project KlangTech. Bots using it lose it: moni bot. Re-run with --yes.')
    expect(h.sent('DELETE')).toEqual([])
  })

  test('projects remove names the roles that lose it', async () => {
    const h = harness([project({ bots: [], roles: ['biz'] })])
    expect(await main(['projects', 'remove', 'KlangTech'], h.deps)).toBe(2)
    expect(h.err()).toContain('This removes project KlangTech. Roles that can read it lose it too: Biz. Re-run with --yes.')
  })

  test('projects remove --yes prints the bots it was taken off', async () => {
    const h = harness()
    expect(await main(['projects', 'remove', 'KlangTech', '--yes'], h.deps)).toBe(0)
    expect(h.sent('DELETE')).toEqual([{ method: 'DELETE', path: '/api/projects/proj-1', body: undefined }])
    expect(h.out()).toBe('Project KlangTech removed.\nTaken off: moni bot.\n')
  })

  test('an unknown project name says where to look', async () => {
    const h = harness()
    expect(await main(['projects', 'show', 'nope'], h.deps)).toBe(2)
    expect(h.err()).toContain('No project named "nope". See: shiki projects')
  })
})

describe('bots and access take project names', () => {
  test('bots add --project takes project names', async () => {
    const h = harness()
    expect(await main(['bots', 'add', 'Grill', '--kind', 'preset', '--project', 'klangtech'], h.deps)).toBe(0)
    expect(h.sent('POST')[0]!.body).toMatchObject({ projects: ['proj-1'] })
  })

  test('bots add refuses an unknown project name', async () => {
    const h = harness()
    expect(await main(['bots', 'add', 'Grill', '--kind', 'preset', '--project', 'nope'], h.deps)).toBe(2)
    expect(h.err()).toContain('No project named "nope". See: shiki projects')
    expect(h.sent('POST')).toEqual([])
  })

  test('access projects takes project names', async () => {
    const h = harness()
    expect(await main(['access', 'projects', 'biz', 'KlangTech'], h.deps)).toBe(0)
    expect(h.sent('PUT')).toEqual([{ method: 'PUT', path: '/api/policy', body: { role: 'biz', readProjects: ['proj-1'] } }])
  })

  test('bots show lists project names', async () => {
    const h = harness()
    expect(await main(['bots', 'show', 'bot-1'], h.deps)).toBe(0)
    const line = h.out().split('\n').find(entry => entry.startsWith('projects'))
    expect(line).toContain('KlangTech')
    expect(h.out()).not.toContain('proj-1')
    expect(h.out()).not.toContain('projectNames')
    expect(h.out()).not.toContain('hasRepos')
  })

  test('access show lists project names for each role', async () => {
    const h = harness()
    expect(await main(['access'], h.deps)).toBe(0)
    expect(h.out()).toContain('Read projects (biz): KlangTech')
    expect(h.out()).toContain('Read projects (po): none')
    expect(h.out()).toContain('Read projects (dev): proj-gone')
  })
})
