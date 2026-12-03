import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SHIKIDAN_BOT, type ResolvedBot } from '../server/bots'
import { DEFAULT_POLICY } from '../server/tool-policy'
import { decideTool, toolGuardFor, type ToolGuard } from '../server/tool-guard'

let sandbox: string
let project: string
let secret: string

beforeAll(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'skd-guard-')))
  project = join(sandbox, 'project')
  secret = join(sandbox, 'secret')
  await mkdir(project)
  await mkdir(secret)
  await writeFile(join(project, 'notes.md'), 'hi')
  await writeFile(join(secret, 'keys.txt'), 'shh')
  await symlink(secret, join(project, 'escape'))
  await mkdir(join(secret, 'config', 'plugins'), { recursive: true })
  await writeFile(join(secret, 'config', 'secrets.json'), 'shh')
  await symlink(join(secret, 'config', 'plugins'), join(project, 'cfg'))
})
afterAll(() => rm(sandbox, { recursive: true, force: true }))

const guard = (tools: Partial<ToolGuard['tools']> = {}, overrides: Partial<ToolGuard> = {}): ToolGuard => ({
  botName: 'Grill', tools: { read: 'allowed', edit: 'off', web: 'off', ...tools }, projects: [project], cwd: project, ...overrides,
})
const denied = (reason: string) => ({ decision: 'deny', reason })

describe('capability mapping', () => {
  test('Bash is denied without edit with the full copy', async () => {
    expect(await decideTool(guard(), 'Bash', { command: 'ls' })).toEqual(
      denied('Blocked: Grill can’t run commands or change files. Its only tool is project files.'))
  })

  test.each(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'BashOutput', 'KillShell', 'KillBash', 'Skill', 'SlashCommand', 'ListMcpResourcesTool', 'ReadMcpResourceTool'])('%s needs edit', async tool => {
    expect((await decideTool(guard(), tool, {})).decision).toBe('deny')
    expect(await decideTool(guard({ edit: 'allowed' }), tool, {})).toEqual({ decision: 'allow' })
  })

  test('the ask tool is allowed for a Talk only bot', async () => {
    const talkGuard = guard({ read: 'off' })
    expect(await decideTool(talkGuard, 'mcp__shiki__ask_bot', { bot: 'x', question: 'y' })).toEqual({ decision: 'allow' })
    expect((await decideTool(talkGuard, 'mcp__other__tool', {})).decision).toBe('deny')
  })

  test('Task and mcp tools are denied without edit and allowed with it', async () => {
    for (const tool of ['Task', 'Agent', 'mcp__x__y']) {
      expect((await decideTool(guard(), tool, {})).decision).toBe('deny')
      expect(await decideTool(guard({ edit: 'allowed' }), tool, {})).toEqual({ decision: 'allow' })
    }
  })

  test('edit ask asks', async () => {
    expect(await decideTool(guard({ edit: 'ask' }), 'Bash', {})).toEqual({ decision: 'ask' })
  })

  test('WebFetch and WebSearch follow web', async () => {
    expect(await decideTool(guard({ web: 'allowed' }), 'WebFetch', {})).toEqual({ decision: 'allow' })
    expect(await decideTool(guard({ web: 'ask' }), 'WebSearch', {})).toEqual({ decision: 'ask' })
    expect(await decideTool(guard({ web: 'off' }), 'WebFetch', {})).toEqual(
      denied('Blocked: Grill can’t search the web. Its only tool is project files.'))
  })

  test('TodoWrite and ExitPlanMode are always allowed', async () => {
    const talkOnly = guard({ read: 'off' })
    expect(await decideTool(talkOnly, 'TodoWrite', {})).toEqual({ decision: 'allow' })
    expect(await decideTool(talkOnly, 'ExitPlanMode', {})).toEqual({ decision: 'allow' })
  })

  test('ToolSearch is allowed for every guarded bot, and the tool it loads is still guarded', async () => {
    const talkOnly = guard({ read: 'off', web: 'allowed' })
    const readsFiles = guard()
    const webOff = guard({ read: 'allowed', edit: 'allowed', web: 'off' })
    for (const bot of [talkOnly, readsFiles, webOff])
      expect(await decideTool(bot, 'ToolSearch', { query: 'select:WebSearch' })).toEqual({ decision: 'allow' })
    expect(await decideTool(talkOnly, 'WebSearch', { query: 'q' })).toEqual({ decision: 'allow' })
    for (const bot of [readsFiles, webOff])
      expect((await decideTool(bot, 'WebSearch', { query: 'q' })).decision).toBe('deny')
  })

  test('an unknown tool is denied', async () => {
    expect(await decideTool(guard(), 'Frobnicate', {})).toEqual(denied('Blocked: Grill can’t use Frobnicate.'))
  })

  test('read off on a talk-only bot is denied with the talk copy', async () => {
    expect(await decideTool(guard({ read: 'off' }, { botName: 'Chatty' }), 'Read', { file_path: join(project, 'notes.md') })).toEqual(
      denied('Blocked: Chatty can’t open project files. It can only talk.'))
  })

  test('tools sentence lists read and web when edit is denied', async () => {
    expect(await decideTool(guard({ web: 'allowed' }), 'Bash', {})).toEqual(
      denied('Blocked: Grill can’t run commands or change files. Its tools are project files and web search.'))
  })

  test('tools sentence lists read and edit when web is denied', async () => {
    expect(await decideTool(guard({ edit: 'ask' }), 'WebFetch', {})).toEqual(
      denied('Blocked: Grill can’t search the web. Its tools are project files and commands and file changes.'))
  })

  test('built-in object keys are unknown tools', async () => {
    for (const tool of ['toString', 'constructor', 'hasOwnProperty', 'valueOf'])
      expect(await decideTool(guard(), tool, { file_path: join(secret, 'keys.txt') })).toEqual(denied(`Blocked: Grill can’t use ${tool}.`))
  })

  test('planning and task-list tools are always allowed', async () => {
    for (const tool of ['EnterPlanMode', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'])
      expect(await decideTool(guard({ read: 'off' }), tool, {})).toEqual({ decision: 'allow' })
  })
})

describe('path confinement', () => {
  const outside = 'Blocked: Grill can only open files in its projects.'
  const outsideWithList = `${outside} Pass a repo folder from your Projects list as the path.`

  test('the out-of-projects refusal names no folder', async () => {
    const result = await decideTool(guard(), 'Read', { file_path: join(secret, 'keys.txt') })
    expect(result).toEqual(denied(outsideWithList))
    expect(JSON.stringify(result)).not.toContain(sandbox)
  })

  test('with no projects the refusal stays short', async () => {
    expect(await decideTool(guard({}, { projects: [] }), 'Read', { file_path: join(secret, 'keys.txt') })).toEqual(denied(outside))
  })

  test('a guarded bot at the shared parent reads by relative path and is refused a Glob with no path', async () => {
    const atParent = guard({}, { projects: [project], cwd: sandbox })
    expect(await decideTool(atParent, 'Read', { file_path: 'project/notes.md' })).toEqual({ decision: 'allow' })
    expect(await decideTool(atParent, 'Glob', { pattern: '*.md' })).toEqual(denied(outsideWithList))
    expect(await decideTool(atParent, 'Glob', { pattern: '*.md', path: project })).toEqual({ decision: 'allow' })
  })

  test('Read inside a project is allowed', async () => {
    expect(await decideTool(guard(), 'Read', { file_path: join(project, 'notes.md') })).toEqual({ decision: 'allow' })
  })

  test('Read outside every project is denied', async () => {
    expect(await decideTool(guard(), 'Read', { file_path: join(secret, 'keys.txt') })).toEqual(denied(outsideWithList))
  })

  test('a symlink escaping a project is denied', async () => {
    expect(await decideTool(guard(), 'Read', { file_path: join(project, 'escape', 'keys.txt') })).toEqual(denied(outsideWithList))
  })

  test('dotdot escaping is denied', async () => {
    expect(await decideTool(guard(), 'Read', { file_path: `${project}/../secret/keys.txt` })).toEqual(denied(outsideWithList))
  })

  test('Read with read ask asks', async () => {
    expect(await decideTool(guard({ read: 'ask' }), 'Read', { file_path: join(project, 'notes.md') })).toEqual({ decision: 'ask' })
  })

  test('read ask still denies outside the projects', async () => {
    expect(await decideTool(guard({ read: 'ask' }), 'Read', { file_path: join(secret, 'keys.txt') })).toEqual(denied(outsideWithList))
  })

  test('a relative file_path resolves against cwd', async () => {
    expect(await decideTool(guard(), 'Read', { file_path: 'notes.md' })).toEqual({ decision: 'allow' })
    expect(await decideTool(guard(), 'Read', { file_path: '../secret/keys.txt' })).toEqual(denied(outsideWithList))
  })

  test('a bot started at the shared parent of its projects still opens only its projects', async () => {
    const second = join(sandbox, 'second')
    await mkdir(second, { recursive: true })
    const atParent = guard({}, { projects: [project, second], cwd: sandbox })
    const refused = denied(outsideWithList)
    expect(await decideTool(atParent, 'Read', { file_path: 'project/notes.md' })).toEqual({ decision: 'allow' })
    expect(await decideTool(atParent, 'Read', { file_path: 'secret/keys.txt' })).toEqual(refused)
    expect(await decideTool(atParent, 'Read', { file_path: join(secret, 'keys.txt') })).toEqual(refused)
    expect(await decideTool(atParent, 'Grep', { pattern: 'shh' })).toEqual(refused)
    expect(await decideTool(atParent, 'Grep', { pattern: 'hi', path: 'project' })).toEqual({ decision: 'allow' })
  })

  test('a ~/ path expands to the home folder before the check', async () => {
    const home = join(sandbox, 'home')
    await mkdir(join(home, 'mine'), { recursive: true })
    await mkdir(join(home, 'outside'), { recursive: true })
    await writeFile(join(home, 'mine', 'a.md'), 'x')
    await writeFile(join(home, 'outside', 'a.md'), 'x')
    const saved = process.env.HOME
    process.env.HOME = home
    try {
      const g = guard({}, { projects: [join(home, 'mine')] })
      expect(await decideTool(g, 'Read', { file_path: '~/mine/a.md' })).toEqual({ decision: 'allow' })
      expect(await decideTool(g, 'Read', { file_path: '~/outside/a.md' })).toEqual(denied(outsideWithList))
    } finally {
      if (saved === undefined) delete process.env.HOME
      else process.env.HOME = saved
    }
  })

  test('a symlink followed by .. is denied for every path field', async () => {
    await writeFile(join(project, 'secrets.json'), 'decoy')
    const viaLink = `${project}/cfg/..`
    expect(await decideTool(guard(), 'Read', { file_path: `${viaLink}/secrets.json` })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'Read', { file_path: 'cfg/../secrets.json' })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'Read', { file_path: 'cfg/../missing.json' })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'NotebookRead', { notebook_path: 'cfg/../n.ipynb' })).toEqual(denied(outsideWithList))
    for (const tool of ['Grep', 'Glob', 'LS'])
      expect(await decideTool(guard(), tool, { pattern: '*', path: viaLink })).toEqual(denied(outsideWithList))
  })

  test('.. anywhere in a Glob pattern or Grep glob is denied', async () => {
    expect(await decideTool(guard(), 'Glob', { pattern: '{..,x}/config/*', path: project })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'Grep', { pattern: 'x', glob: '{..,x}/*' })).toEqual(denied(outsideWithList))
  })

  test('a missing file inside a project is allowed, a missing parent is denied', async () => {
    expect(await decideTool(guard(), 'Read', { file_path: join(project, 'new.md') })).toEqual({ decision: 'allow' })
    expect(await decideTool(guard(), 'Read', { file_path: join(project, 'nope', 'new.md') })).toEqual(denied(outsideWithList))
  })

  test('a sibling folder sharing the project name prefix is denied', async () => {
    const sibling = `${project}-evil`
    await mkdir(sibling, { recursive: true })
    await writeFile(join(sibling, 'a.txt'), 'x')
    expect(await decideTool(guard(), 'Read', { file_path: join(sibling, 'a.txt') })).toEqual(denied(outsideWithList))
  })

  test('a project that does not exist is skipped', async () => {
    const g = guard({}, { projects: [join(sandbox, 'ghost'), project] })
    expect(await decideTool(g, 'Read', { file_path: join(project, 'notes.md') })).toEqual({ decision: 'allow' })
  })

  test('NotebookRead and LS check their path arguments', async () => {
    expect(await decideTool(guard(), 'NotebookRead', { notebook_path: join(secret, 'n.ipynb') })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'LS', { path: project })).toEqual({ decision: 'allow' })
    expect(await decideTool(guard(), 'LS', { path: secret })).toEqual(denied(outsideWithList))
  })

  test('Glob and Grep default to cwd and check it', async () => {
    expect(await decideTool(guard(), 'Glob', { pattern: '*.md' })).toEqual({ decision: 'allow' })
    expect(await decideTool(guard(), 'Grep', { pattern: 'hi' })).toEqual({ decision: 'allow' })
    expect(await decideTool(guard({}, { cwd: secret }), 'Glob', { pattern: '*.txt' })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard({}, { cwd: secret }), 'Grep', { pattern: 'x' })).toEqual(denied(outsideWithList))
  })

  test('Glob and Grep with an outside path are denied', async () => {
    expect(await decideTool(guard(), 'Glob', { pattern: '*.txt', path: secret })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'Grep', { pattern: 'x', path: secret })).toEqual(denied(outsideWithList))
  })

  test('Glob patterns that are absolute, home-based or climb with .. are denied', async () => {
    for (const pattern of [`${secret}/*`, '~/*', '../secret/*', 'a/../../secret/*'])
      expect(await decideTool(guard(), 'Glob', { pattern, path: project })).toEqual(denied(outsideWithList))
  })

  test('a Glob pattern is denied when any brace alternative is absolute, home-based or climbs', async () => {
    for (const pattern of ['{/etc/*,x}', '{x,~/y}', '{a,{b,/c}}', '{,x}/etc/*', '{.,x}./y', '{,{c,~/d}}/*', '{-..1}etc/*'])
      expect(await decideTool(guard(), 'Glob', { pattern, path: project }), pattern).toEqual(denied(outsideWithList))
  })

  test('brace alternatives that stay in the project are allowed, and too many alternatives are denied', async () => {
    for (const pattern of ['{a,b}/*.md', 'src/{x,{y,z}}/*', '{a}', '{a,b', '{a{b,/c}'])
      expect(await decideTool(guard(), 'Glob', { pattern, path: project }), pattern).toEqual({ decision: 'allow' })
    expect(await decideTool(guard(), 'Glob', { pattern: '{a,b}'.repeat(12), path: project })).toEqual(denied(outsideWithList))
  })

  test('a Glob pattern over 1,000 characters or with more than 64 braces is denied before its braces expand', async () => {
    const nested = '{'.repeat(2500) + '}'.repeat(2500)
    const started = performance.now()
    expect(await decideTool(guard(), 'Glob', { pattern: nested, path: project })).toEqual(denied(outsideWithList))
    expect(performance.now() - started).toBeLessThan(50)
    expect(await decideTool(guard(), 'Glob', { pattern: '{a}'.repeat(65), path: project })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'Glob', { pattern: '{a}'.repeat(64), path: project })).toEqual({ decision: 'allow' })
  })

  test('a Grep glob with .. is denied', async () => {
    expect(await decideTool(guard(), 'Grep', { pattern: 'x', glob: '../secret/*' })).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'Grep', { pattern: 'x', glob: '*.md' })).toEqual({ decision: 'allow' })
  })

  test('a malformed input is denied instead of throwing', async () => {
    expect(await decideTool(guard(), 'Read', null)).toEqual(denied(outsideWithList))
    expect(await decideTool(guard(), 'Read', { file_path: 42 })).toEqual(denied(outsideWithList))
  })
})

describe('toolGuardFor', () => {
  const bot = (tools: ResolvedBot['tools']): ResolvedBot => ({
    ...SHIKIDAN_BOT, name: 'Grill', tools, projects: ['p1'], projectDetails: [{ id: 'p1', name: 'Grill', description: '', repos: [project] }], roles: ['biz'], preset: null,
  })

  test('toolGuardFor gives the guard the repos of the bot\'s effective projects', () => {
    expect(toolGuardFor(bot({ read: true, edit: false, web: false }), 'admin', DEFAULT_POLICY, sandbox)?.projects).toEqual([project])
    expect(toolGuardFor(bot({ read: true, edit: false, web: false }), 'biz', DEFAULT_POLICY, sandbox)?.projects).toEqual([])
    expect(toolGuardFor(bot({ read: true, edit: false, web: false }), 'biz', { ...DEFAULT_POLICY, biz: { ...DEFAULT_POLICY.biz, readProjects: ['p1'] } }, sandbox)?.projects).toEqual([project])
  })

  test('returns null for an admin on a Full access bot', () => {
    expect(toolGuardFor(bot({ read: true, edit: true, web: true }), 'admin', DEFAULT_POLICY, project)).toBeNull()
  })

  test('an admin on a Full access bot with web off gets a guard that only blocks the web', async () => {
    const result = toolGuardFor(bot({ read: false, edit: true, web: false }), 'admin', DEFAULT_POLICY, project)
    expect(result).toMatchObject({ webOnly: true, tools: { read: 'allowed', edit: 'allowed', web: 'off' } })
    expect(await decideTool(result!, 'WebSearch', {})).toEqual(denied('Blocked: Grill can’t search the web. Its tools are project files and commands and file changes.'))
    expect((await decideTool(result!, 'WebFetch', {})).decision).toBe('deny')
    for (const [tool, input] of [['Bash', { command: 'ls' }], ['Read', { file_path: join(secret, 'keys.txt') }], ['TodoWrite', {}], ['SomethingNew', {}]] as const)
      expect(await decideTool(result!, tool, input)).toEqual({ decision: 'pass' })
  })

  test('the web-only guard passes ToolSearch and still denies the web tool it loads', async () => {
    const result = toolGuardFor(bot({ read: true, edit: true, web: false }), 'admin', DEFAULT_POLICY, project)
    expect(await decideTool(result!, 'ToolSearch', { query: 'select:WebSearch' })).toEqual({ decision: 'pass' })
    expect((await decideTool(result!, 'WebSearch', { query: 'q' })).decision).toBe('deny')
  })

  test('returns a guard for a Reads-files bot', () => {
    expect(toolGuardFor(bot({ read: true, edit: false, web: false }), 'admin', DEFAULT_POLICY, project)).toEqual({
      botName: 'Grill', tools: { read: 'allowed', edit: 'off', web: 'off' }, projects: [project], cwd: project,
    })
  })

  test('guards a non-admin even when the bot has every switch on', () => {
    const result = toolGuardFor(bot({ read: true, edit: true, web: true }), 'biz', DEFAULT_POLICY, project)
    expect(result?.tools.edit).toBe('off')
  })
})

describe('the config folder', () => {
  test('a guarded read never opens the connector files, even when a project covers the config folder', async () => {
    const saved = process.env.SKD_CONFIG_DIR
    const config = join(sandbox, 'home', '.config', 'shikidan')
    await mkdir(join(config, 'drops', 'owner'), { recursive: true })
    for (const file of ['connector-people.json', 'connector-tokens.json']) await writeFile(join(config, file), '{}')
    await writeFile(join(config, 'drops', 'owner', 'note.txt'), 'dropped')
    process.env.SKD_CONFIG_DIR = config
    try {
      const wide = guard({}, { projects: [join(sandbox, 'home')], cwd: join(sandbox, 'home'), drops: join(config, 'drops', 'owner') })
      for (const file of ['connector-people.json', 'connector-tokens.json']) expect((await decideTool(wide, 'Read', { file_path: join(config, file) })).decision).toBe('deny')
      expect((await decideTool(wide, 'Grep', { pattern: 'token', path: config })).decision).toBe('deny')
      expect((await decideTool(wide, 'Read', { file_path: join(config, 'drops', 'owner', 'note.txt') })).decision).toBe('allow')
    } finally {
      if (saved === undefined) delete process.env.SKD_CONFIG_DIR
      else process.env.SKD_CONFIG_DIR = saved
    }
  })
})

describe('a search rooted above the config folder', () => {
  const root = () => join(sandbox, 'wide')
  const wide = () => guard({}, { projects: [root()], cwd: root() })
  let saved: string | undefined

  beforeAll(async () => {
    saved = process.env.SKD_CONFIG_DIR
    await mkdir(join(root(), '.config', 'shikidan'), { recursive: true })
    await mkdir(join(root(), 'src'), { recursive: true })
    await writeFile(join(root(), '.config', 'shikidan', 'connector-people.json'), '{}')
    await writeFile(join(root(), 'src', 'app.ts'), 'export {}')
    process.env.SKD_CONFIG_DIR = join(root(), '.config', 'shikidan')
  })
  afterAll(() => {
    if (saved === undefined) delete process.env.SKD_CONFIG_DIR
    else process.env.SKD_CONFIG_DIR = saved
  })

  test('Grep with the project root as its path is refused', async () => {
    expect((await decideTool(wide(), 'Grep', { pattern: 'token', path: root() })).decision).toBe('deny')
  })

  test('Grep with no path from the project root is refused', async () => {
    expect((await decideTool(wide(), 'Grep', { pattern: 'token' })).decision).toBe('deny')
  })

  test('Glob of every file from the project root is refused', async () => {
    expect((await decideTool(wide(), 'Glob', { pattern: '**/*' })).decision).toBe('deny')
  })

  test('Grep in a sibling folder of the same project is allowed', async () => {
    expect((await decideTool(wide(), 'Grep', { pattern: 'token', path: join(root(), 'src') })).decision).toBe('allow')
  })
})
