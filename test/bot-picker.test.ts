import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { botLine, pickerGroups, readFeed, readableProjects } from '../client/bot-picker'

// Own process: client/shell.ts, shell-composer.ts and chat.ts bind to the shell markup when they load, so they need their own DOM and module cache.
test('bot picker in the composer (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/bot-picker.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)

test('a cold load of New chat focuses the message box on desktop, not on phone', () => {
  for (const load of ['desktop', 'phone', 'hash', 'chat']) {
    const run = Bun.spawnSync([process.execPath, 'test', './test/cold-load-focus.dom.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, COLD_LOAD: load }, stdout: 'pipe', stderr: 'pipe' })
    const output = `${run.stdout.toString()}${run.stderr.toString()}`
    if (run.exitCode !== 0) console.error(output)
    expect(output, load).toMatch(/\b1 pass\b/)
    expect(run.exitCode, load).toBe(0)
  }
}, 120000)

test('a send before the bot list loads goes out once it arrives', () => {
  for (const held of ['arrives', 'fails']) {
    const run = Bun.spawnSync([process.execPath, 'test', './test/held-send.dom.ts'], { cwd: join(import.meta.dir, '..'), env: { ...process.env, HELD_SEND: held }, stdout: 'pipe', stderr: 'pipe' })
    const output = `${run.stdout.toString()}${run.stderr.toString()}`
    if (run.exitCode !== 0) console.error(output)
    expect(output, held).toMatch(/\b1 pass\b/)
    expect(run.exitCode, held).toBe(0)
  }
}, 120000)

const entry = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({ id, name: id, description: '', kind, presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null, projects: [], canAsk: [], instructions: '', power: 'talk', usable: true, unavailable: null, ...extra })
const provider = (engine: string): string => ({ claude: 'Claude', codex: 'Codex' } as Record<string, string>)[engine] ?? engine

describe('readFeed', () => {
  test('keeps what the picker shows and drops entries without an id, a name or a look', () => {
    const feed = readFeed({ bots: [entry('a', 'preset', { power: 'full', model: 'opus' }), { id: 'b', name: 'B' }, entry('c', 'general', { power: 'weird' })], recent: ['a', 3], lastBotId: 'a', removed: [{ id: 'gone', name: 'Gone', look: { kind: 'kumo', palette: 'mint' } }, { id: 'x' }] })!
    expect(feed.bots.map(bot => [bot.id, bot.power, bot.model])).toEqual([['a', 'full', 'opus'], ['c', 'talk', null]])
    expect(feed.recent).toEqual(['a'])
    expect(feed.lastBotId).toBe('a')
    expect(feed.removed).toEqual([{ id: 'gone', name: 'Gone', look: { kind: 'kumo', palette: 'mint' } }])
  })
  test('readFeed keeps projectNames and hasRepos', () => {
    const [bot] = readFeed({ bots: [entry('a', 'preset', { power: 'read', projects: ['proj-kt', 'proj-moni'], projectNames: ['KlangTech', 'MoNi'], hasRepos: true })] })!.bots
    expect([bot!.projectNames, bot!.hasRepos]).toEqual([['KlangTech', 'MoNi'], true])
    const [bare] = readFeed({ bots: [entry('b', 'preset')] })!.bots
    expect([bare!.projectNames, bare!.hasRepos]).toEqual([[], false])
  })
  test('a payload without a bot list is not a feed', () => {
    expect(readFeed({ error: 'nope' })).toBeNull()
    expect(readFeed(null)).toBeNull()
  })
})

describe('pickerGroups', () => {
  const more = ['g2', 'g3', 'g4', 'g5', 'g6'].map(id => entry(id, 'general'))
  const feed = readFeed({ bots: [entry('shikidan', 'preset'), entry('mine', 'personal'), entry('general', 'general', { description: 'Knows the market' }), entry('locked', 'preset', { usable: false }), ...more], recent: ['general', 'mine', 'shikidan', 'locked'], lastBotId: null, removed: [] })!
  test('Recent holds the first three recent bots, each also stays in its own group, and unusable bots are not listed', () => {
    expect(pickerGroups(feed, '').map(group => [group.label, group.bots.map(bot => bot.id)])).toEqual([
      ['Recent', ['general', 'mine', 'shikidan']],
      ['My bots', ['mine']],
      ['Presets for Admin', ['shikidan']],
      ['General bots', ['general', 'g2', 'g3', 'g4', 'g5', 'g6']],
    ])
  })
  test('the Recent group shows only with the search field, from 8 listed bots', () => {
    const fewer = readFeed({ bots: feed.bots.filter(bot => bot.id !== 'g6'), recent: feed.recent, lastBotId: null, removed: [] })!
    expect(pickerGroups(fewer, '').map(group => group.label)).toEqual(['My bots', 'Presets for Admin', 'General bots'])
  })
  test('an admin never gets other people’s personal bots, only their own and the shared ones', () => {
    const team = readFeed({ bots: [entry('shikidan', 'preset', { mine: false }), entry('mine', 'personal', { mine: true }), entry('theirs', 'personal', { mine: false }), entry('general', 'general', { mine: false }), ...more], recent: ['theirs', 'mine', 'general', 'shikidan'], lastBotId: 'theirs', removed: [] })!
    const listed = pickerGroups(team, '').flatMap(group => group.bots.map(bot => bot.id))
    expect(listed).not.toContain('theirs')
    expect(pickerGroups(team, '').find(group => group.label === 'Recent')!.bots.map(bot => bot.id)).toEqual(['mine', 'general'])
    expect(pickerGroups(team, '').find(group => group.label === 'My bots')!.bots.map(bot => bot.id)).toEqual(['mine'])
    expect(team.bots.find(bot => bot.id === 'theirs')!.name).toBe('theirs')
  })
  test('search matches the name or the description in every group and drops empty groups', () => {
    expect(pickerGroups(feed, ' MARKET ').map(group => [group.label, group.bots.map(bot => bot.id)])).toEqual([['Recent', ['general']], ['General bots', ['general']]])
    expect(pickerGroups(feed, 'nothing like it')).toEqual([])
  })
})

describe('botLine', () => {
  const preset = entry('biz-preset', 'preset', { name: 'Biz preset' })
  test('the AI and model, then the project names', () => {
    const bot = entry('b', 'preset', { engine: 'codex', model: 'gpt-5.6-sol', power: 'full', projects: ['proj-army', 'proj-kchat'], projectNames: ['Army', 'KChat'] })
    expect(botLine(readFeed({ bots: [bot] })!.bots[0]!, readFeed({ bots: [bot] })!, provider)).toBe('Codex gpt-5.6-sol · Army, KChat')
  })
  test('a personal bot with no projects names its preset; a bot with no model shows the AI alone', () => {
    const feed = readFeed({ bots: [preset, entry('mine', 'personal', { model: 'sonnet', presetId: 'biz-preset' }), entry('plain', 'general')] })!
    expect(botLine(feed.bots[1]!, feed, provider)).toBe('Claude sonnet · from Biz preset')
    expect(botLine(feed.bots[2]!, feed, provider)).toBe('Claude')
  })
  test('a bot with web adds “· web”, as row 1B draws it', () => {
    const feed = readFeed({ bots: [entry('m', 'general', { engine: 'codex', model: 'gpt-5.6-sol', tools: { read: false, edit: false, web: true } }), entry('p', 'general', { engine: 'codex', model: null, power: 'read', projects: ['proj-army'], projectNames: ['army'], tools: { read: true, edit: false, web: true } })] })!
    expect(botLine(feed.bots[0]!, feed, provider)).toBe('Codex gpt-5.6-sol · web')
    expect(botLine(feed.bots[1]!, feed, provider)).toBe('Codex · army · web')
  })
  test('the built-in Shiki row drops the AI name; with nothing but web left it shows its description', () => {
    const shikidan = entry('shikidan', 'general', { name: 'Shiki', description: 'Knows all of Shikidan. Makes bots, finds problems, explains anything.', power: 'full', tools: { read: true, edit: true, web: true } })
    const scout = entry('scout', 'preset', { tools: { read: false, edit: false, web: true } })
    const feed = readFeed({ bots: [shikidan, scout, { ...shikidan, id: 'shikidan', projects: ['proj-army'], projectNames: ['army'] }] })!
    expect(botLine(feed.bots[0]!, feed, provider)).toBe('Knows all of Shikidan. Makes bots, finds problems, explains anything.')
    expect(botLine(feed.bots[1]!, feed, provider)).toBe('Claude · web')
    expect(botLine(feed.bots[2]!, feed, provider)).toBe('army · web')
  })
  test('a Talk-only bot lists no projects, even when its preset gives it some', () => {
    const reads = entry('biz-research', 'preset', { name: 'Biz research', power: 'read', projects: ['proj-eiz'], projectNames: ['EizMind'], tools: { read: true, edit: false, web: true } })
    const feed = readFeed({ bots: [reads, entry('grill', 'personal', { model: 'opus', presetId: 'biz-research', projects: ['proj-eiz'], projectNames: ['EizMind'], tools: { read: false, edit: false, web: true } })] })!
    expect(botLine(feed.bots[1]!, feed, provider)).toBe('Claude opus · from Biz research · web')
    expect(readableProjects(feed.bots[1]!)).toEqual([])
    expect(readableProjects(feed.bots[0]!)).toEqual(['EizMind'])
  })
})
