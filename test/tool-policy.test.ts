import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { SHIKIDAN_BOT_ID, type ResolvedBot } from '../server/bots'
import { writeConfig } from '../server/secrets'
import {
  ALL_OFF_POLICY, DEFAULT_POLICY, PolicyError, autoStart, botStartFolder, effectiveProjects, effectiveRepos, effectiveTools, mayOpenTerminal, powerTag, readPolicy, setAccess, setReadProjects,
  type Policy,
} from '../server/tool-policy'

let configDir: string
beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-policy-'))
  process.env.SKD_CONFIG_DIR = configDir
})
afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  await rm(configDir, { recursive: true, force: true })
})

const bot = (overrides: Partial<ResolvedBot> = {}) => ({
  tools: { read: true, edit: true, web: true }, projects: ['p-kchat', 'p-other'], projectDetails: [], preset: null, ...overrides,
}) as ResolvedBot
const withRepos = (repoLists: string[][], id = 'reader') => bot({
  id,
  projects: repoLists.map((_, index) => `p${index + 1}`),
  projectDetails: repoLists.map((repos, index) => ({ id: `p${index + 1}`, name: `P${index + 1}`, description: '', repos })),
})
const policy = (biz: Partial<Policy['biz']> = {}): Policy => ({ ...DEFAULT_POLICY, biz: { ...DEFAULT_POLICY.biz, ...biz } })

describe('effective tools', () => {
  test("admin gets the bot's switches as allowed or off", () => {
    const tools = effectiveTools(bot({ tools: { read: true, edit: false, web: true } }), 'admin', DEFAULT_POLICY)
    expect(tools).toEqual({ read: 'allowed', edit: 'off', web: 'allowed' })
  })

  test("a role's off beats a bot's on", () => {
    expect(effectiveTools(bot(), 'biz', policy({ web: 'off' })).web).toBe('off')
  })

  test('a bot switch that is off stays off whatever the role allows', () => {
    expect(effectiveTools(bot({ tools: { read: false, edit: false, web: true } }), 'biz', policy()).read).toBe('off')
  })

  test('a member never gets edit even if the policy object says so', () => {
    const forged = { ...DEFAULT_POLICY, biz: { ...DEFAULT_POLICY.biz, edit: 'allowed' } } as unknown as Policy
    expect(effectiveTools(bot(), 'biz', forged).edit).toBe('off')
    expect(powerTag(effectiveTools(bot(), 'biz', forged))).toBe('read')
  })

  test('ask passes through', () => {
    expect(effectiveTools(bot(), 'biz', policy({ read: 'ask' })).read).toBe('ask')
  })
})

describe('effective projects', () => {
  test("effectiveProjects for admin is the bot's project ids", () => {
    expect(effectiveProjects(bot(), 'admin', DEFAULT_POLICY)).toEqual(['p-kchat', 'p-other'])
  })

  test('effectiveProjects for a member keeps only ids the role may read', () => {
    expect(effectiveProjects(bot(), 'biz', policy({ readProjects: ['p-kchat'] }))).toEqual(['p-kchat'])
  })

  test('effectiveRepos is the folders of the effective projects without repeats, in bot order', () => {
    expect(effectiveRepos(withRepos([['/h/a', '/h/b'], ['/h/b', '/h/c']]), 'admin', DEFAULT_POLICY)).toEqual(['/h/a', '/h/b', '/h/c'])
  })

  test('a member with no read grants gets no repos', () => {
    expect(effectiveRepos(withRepos([['/h/a']]), 'biz', DEFAULT_POLICY)).toEqual([])
  })
})

describe('setAccess', () => {
  test('edit cannot be set above off for biz, po or dev', async () => {
    await expect(setAccess('dev', 'edit', 'allowed')).rejects.toThrow(PolicyError)
    await expect(setAccess('dev', 'edit', 'allowed')).rejects.toThrow('Edit projects and run commands is admin only.')
  })

  test('terminal exists only for dev', async () => {
    await expect(setAccess('biz', 'terminal', 'allowed')).rejects.toThrow('Terminals are for Dev only.')
    await expect(setAccess('po', 'terminal', 'ask')).rejects.toThrow(PolicyError)
    expect((await setAccess('dev', 'terminal', 'allowed')).dev.terminal).toBe('allowed')
  })

  test('connector rows follow the posting rule, and unknown rows write nothing', async () => {
    await expect(setAccess('po', 'slack-post', 'allowed')).rejects.toThrow('Posting always asks first.')
    await expect(setAccess('po', 'mcp:nope', 'ask')).rejects.toThrow('Unknown role or tool.')
    await expect(setAccess('po', 'slack', 'off')).rejects.toThrow('Unknown role or tool.')
    await expect(access(join(configDir, 'tool-policy.json'))).rejects.toThrow()
    expect((await setAccess('po', 'slack-read', 'allowed')).po.apps).toEqual({ 'slack-read': 'allowed' })
  })

  test('an unknown access level is rejected and nothing is written', async () => {
    await expect(setAccess('biz', 'web', 'maybe' as never)).rejects.toThrow('Unknown access level.')
    await expect(access(join(configDir, 'tool-policy.json'))).rejects.toThrow()
  })

  test('admin policy cannot be changed', async () => {
    await expect(setAccess('admin', 'read', 'off')).rejects.toThrow('Admin always has every tool.')
  })

  test('unknown role or tool is rejected', async () => {
    await expect(setAccess('nobody' as never, 'read', 'off')).rejects.toThrow('Unknown role or tool.')
    await expect(setAccess('biz', 'teleport', 'off')).rejects.toThrow('Unknown role or tool.')
  })

  test('a change persists and leaves other roles alone', async () => {
    await setAccess('biz', 'web', 'ask')
    const stored = await readPolicy()
    expect(stored.biz.web).toBe('ask')
    expect(stored.po.web).toBe('allowed')
  })
})

describe('concurrent policy changes', () => {
  test('three changes to different roles and fields at once all survive', async () => {
    await Promise.all([setAccess('biz', 'web', 'off'), setReadProjects('po', ['p-kchat']), setAccess('dev', 'terminal', 'ask')])
    const stored = await readPolicy()
    expect(stored.biz.web).toBe('off')
    expect(stored.po.readProjects).toEqual(['p-kchat'])
    expect(stored.dev.terminal).toBe('ask')
  })
})

describe('setReadProjects', () => {
  test('stores the list for a member role', async () => {
    const stored = await setReadProjects('po', ['p-kchat'])
    expect(stored.po.readProjects).toEqual(['p-kchat'])
    expect((await readPolicy()).po.readProjects).toEqual(['p-kchat'])
  })

  test('admin has no read projects list', async () => {
    await expect(setReadProjects('admin', [])).rejects.toThrow('Admin always has every tool.')
  })
})

describe('readPolicy', () => {
  test('returns the defaults when nothing is stored', async () => {
    expect(await readPolicy()).toEqual(DEFAULT_POLICY)
  })

  test('merges a partial stored file over the defaults', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), JSON.stringify({ biz: { web: 'off' } }))
    const stored = await readPolicy()
    expect(stored.biz).toEqual({ ...DEFAULT_POLICY.biz, web: 'off' })
    expect(stored.dev.terminal).toBe('off')
  })

  test('a stored file that grants a member edit fails closed to every member tool off', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), JSON.stringify({ biz: { edit: 'allowed' } }))
    expect(await readPolicy()).toEqual(ALL_OFF_POLICY)
  })

  test('a file that is not JSON fails closed and logs one line', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), '{ "biz": ')
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      expect(await readPolicy()).toEqual(ALL_OFF_POLICY)
    } finally {
      console.error = original
    }
    expect(logged).toHaveLength(1)
    expect(String(logged[0]![0])).toContain('tool-policy.json')
  })

  test('the all-off policy turns every member tool and terminal off', () => {
    for (const role of ['biz', 'po', 'dev'] as const) expect(ALL_OFF_POLICY[role]).toMatchObject({ read: 'off', edit: 'off', web: 'off', readProjects: [] })
    expect(ALL_OFF_POLICY.dev.terminal).toBe('off')
  })

  test('one change rewrites a bad file as a valid one, starting from all off', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), 'not json')
    await setAccess('biz', 'web', 'allowed')
    const stored = JSON.parse(await readFile(join(configDir, 'tool-policy.json'), 'utf8')) as Policy
    expect(stored).toEqual({ ...ALL_OFF_POLICY, biz: { ...ALL_OFF_POLICY.biz, web: 'allowed' } })
    expect(await readPolicy()).toEqual(stored)
  })

  test('returns a copy, not the shared defaults', async () => {
    const first = await readPolicy()
    first.biz.web = 'off'
    expect((await readPolicy()).biz.web).toBe('allowed')
  })

  test('a stored file with an unknown access value fails closed', async () => {
    await writeFile(join(configDir, 'tool-policy.json'), JSON.stringify({ biz: { web: 'maybe' } }))
    expect(await readPolicy()).toEqual(ALL_OFF_POLICY)
  })
})

describe('powerTag', () => {
  test('talk, read and full follow the highest tool above off', () => {
    expect(powerTag({ read: 'off', edit: 'off', web: 'allowed' })).toBe('talk')
    expect(powerTag({ read: 'ask', edit: 'off', web: 'allowed' })).toBe('read')
    expect(powerTag({ read: 'allowed', edit: 'allowed', web: 'off' })).toBe('full')
  })
})

describe('mayOpenTerminal', () => {
  test('only admin, and dev when terminal is allowed', () => {
    const open: Policy = { ...DEFAULT_POLICY, dev: { ...DEFAULT_POLICY.dev, terminal: 'allowed' } }
    expect(mayOpenTerminal('admin', DEFAULT_POLICY)).toBe(true)
    expect(mayOpenTerminal('dev', DEFAULT_POLICY)).toBe(false)
    expect(mayOpenTerminal('dev', { ...DEFAULT_POLICY, dev: { ...DEFAULT_POLICY.dev, terminal: 'ask' } })).toBe(false)
    expect(mayOpenTerminal('dev', open)).toBe(true)
    expect(mayOpenTerminal('biz', open)).toBe(false)
    expect(mayOpenTerminal('po', open)).toBe(false)
  })
})

describe('autoStart', () => {
  const home = '/home/u'
  const at = (...parts: string[]): string => join(home, ...parts)
  const start = (repoLists: string[][], id = 'reader') => autoStart(withRepos(repoLists, id), 'admin', DEFAULT_POLICY, home)

  test('autoStart starts at the shared parent of the effective repos', () => {
    expect(start([[at('work/army')], [at('work/kchat'), at('work/eiz')]])).toBe(at('work'))
  })

  test('a one-repo bot starts in that repo', () => {
    expect(start([[at('work/kchat')]])).toBe(at('work/kchat'))
  })

  test('no projects, or projects whose repos are all gone, start in Chat home', () => {
    expect(start([])).toBeUndefined()
    expect(start([[]])).toBeUndefined()
  })

  test('a project whose repos are gone adds nothing to the shared parent', () => {
    expect(start([[], [at('work/kchat')]])).toBe(at('work/kchat'))
  })

  test('repos that share only the home folder start in Chat home', () => {
    expect(start([[at('work/army')], [at('side/blog')]])).toBeUndefined()
  })

  test('the built-in Shikidan bot always starts in Chat home', () => {
    expect(start([[at('work/army')]], 'shikidan')).toBeUndefined()
  })

  test('a member starts from the repos of the projects the role may read', () => {
    const granted: Policy = { ...DEFAULT_POLICY, biz: { ...DEFAULT_POLICY.biz, readProjects: ['p2'] } }
    expect(autoStart(withRepos([[at('work/army')], [at('work/kchat')]]), 'biz', granted, home)).toBe(at('work/kchat'))
  })
})

describe('botStartFolder', () => {
  const shiki = () => bot({ id: SHIKIDAN_BOT_ID, projects: [] })

  test('botStartFolder falls back to Chat home for Shiki', async () => {
    const chatHomePath = await realpath(await mkdtemp(join(homedir(), 'skd-chat-home-')))
    try {
      await writeConfig({ chatHome: chatHomePath })
      expect(await botStartFolder(shiki(), 'admin', () => [])).toEqual({ ok: true, path: chatHomePath, project: undefined })
    } finally {
      await rm(chatHomePath, { recursive: true, force: true })
    }
  })

  test('botStartFolder refuses without a Chat home', async () => {
    expect(await botStartFolder(shiki(), 'admin', () => [])).toEqual({ ok: false, error: 'Set your projects folder in Chat home first.' })
  })
})
