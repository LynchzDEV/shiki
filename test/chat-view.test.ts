import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { askGroups } from '../client/ask-groups'
import { TOOLS_SHOWN_INLINE, liveStep, chatBot, chatModeChoice, chatSignal, costText, drawnStart, foldLine, settledLine, toolFold, turnStatus, filterSlashCommands, botMentions, groupMentions, headStatus, historyAction, historyDay, historyLabel, historyOpen, composerPieces, mentionMarks, mentionToken, parseAgentReport, runningLabel, slashQuery, stepText, teamRows, titleFrom, turnTime, turnsFrom, replyParts } from '../client/chat-view'

// Own process: client/shell.ts and chat.ts bind to the shell markup when they load, so they need their own DOM and module cache.
test('bot header, tool cards, Blocked card and the unavailable notice in an open chat (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/chat-bots.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)

test('ask cards in an open chat (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/chat-asks.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)

test('one draft per chat, kept through switches and failed sends (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/chat-drafts.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)

test('live replies, scrolling, sending and loading in an open chat (own process)', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './test/chat-flow.dom.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const output = `${run.stdout.toString()}${run.stderr.toString()}`
  if (run.exitCode !== 0) console.error(output)
  expect(output).toMatch(/\b0 fail\b/)
  expect(run.exitCode).toBe(0)
}, 120000)

const thread = [
  { role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Fix login' },
  { role: 'assistant', kind: 'tool', jobId: 't1', title: 'Read', detail: 'a.ts', input: '', result: '', resultIsError: false },
  { role: 'assistant', kind: 'text', jobId: 't1', text: 'On it.' },
  { role: 'user', kind: 'prompt', jobId: 't2', ts: 5000, text: '[agent Build it · codex] done' },
  { role: 'assistant', kind: 'text', jobId: 't2', text: 'Landed.' },
]
const jobs = [
  { id: 't1', status: 'done', startedAt: 1000, endedAt: 19000, source: 'user' },
  { id: 't2', status: 'running', startedAt: 5000, endedAt: null, source: 'agent' },
]

describe('turnsFrom', () => {
  test('one turn per prompt with its text, tool count and source', () => {
    const turns = turnsFrom(thread as never, jobs as never)
    expect(turns.map(turn => [turn.id, turn.source, turn.tools, turn.text, turn.running])).toEqual([['t1', 'user', 1, 'On it.', false], ['t2', 'agent', 0, 'Landed.', true]])
  })
  test('a prompt whose job is unknown still renders as a user turn', () => {
    const turns = turnsFrom(thread.slice(0, 1) as never, [])
    expect(turns[0]).toMatchObject({ id: 't1', source: 'user', running: false, started: 1000 })
  })
})

describe('turnsFrom in a group thread', () => {
  const speakers = { g1: 'm', g2: 'b', g3: 's', g4: 'm' }
  const groupThread = [
    { role: 'user', kind: 'prompt', jobId: 'g1', ts: 1000, text: '@Market research hi', by: 'u-5', web: false },
    { role: 'assistant', kind: 'text', jobId: 'g1', text: 'Two of three charge.', strictPreview: true },
    { role: 'assistant', kind: 'text', jobId: 'g2', text: 'Grilled.', strictPreview: true },
    { role: 'system', kind: 'skipped', jobId: 'g3', bots: ['b'] },
    { role: 'user', kind: 'prompt', jobId: 'g3', ts: 4000, text: 'and you?', by: 'u-2', web: false },
    { role: 'assistant', kind: 'text', jobId: 'g3', text: 'Me too.', strictPreview: true },
  ]
  const groupJobs = [
    { id: 'g1', status: 'done', startedAt: 1000, endedAt: 2000 },
    { id: 'g2', status: 'done', startedAt: 2100, endedAt: 3000 },
    { id: 'g3', status: 'done', startedAt: 4000, endedAt: 5000 },
    { id: 'g4', status: 'running', startedAt: 6000, endedAt: null },
  ]
  const turns = turnsFrom(groupThread as never, groupJobs as never, speakers)

  test('a later speaker’s turn opens without a prompt, and a running speaker with no output yet still shows', () => {
    expect(turns.map(turn => [turn.id, turn.speaker, turn.promptless === true, turn.text, turn.running])).toEqual([
      ['g1', 'm', false, 'Two of three charge.', false],
      ['g2', 'b', true, 'Grilled.', false],
      ['g3', 's', false, 'Me too.', false],
      ['g4', 'm', true, '', true],
    ])
    expect(turns[1]!.started).toBe(2100)
  })

  test('the sender, the skipped bots and the strict preview ride on the turn; a later speaker answers the same sender', () => {
    expect(turns.map(turn => [turn.by ?? null, turn.skipped ?? [], turn.strict === true])).toEqual([['u-5', [], true], ['u-5', [], true], ['u-2', ['b'], true], ['u-2', [], false]])
  })

  test('a speaker turn with only a skipped line still opens', () => {
    const only = turnsFrom([{ role: 'system', kind: 'skipped', jobId: 'g2', bots: ['s'] }] as never, [{ id: 'g2', status: 'running', startedAt: 9, endedAt: null }] as never, { g2: 'b' })
    expect(only.map(turn => [turn.id, turn.skipped, turn.promptless === true, turn.running])).toEqual([['g2', ['s'], true, true]])
  })

  test('a one-bot thread drops stray messages from other jobs as before', () => {
    expect(turnsFrom(groupThread.slice(0, 3) as never, groupJobs as never).map(turn => [turn.id, turn.text, turn.speaker])).toEqual([['g1', 'Two of three charge.', undefined]])
  })
})

describe('turn steps and running label', () => {
  test('stepText names the action for known tools and falls back to the tool title', () => {
    expect(stepText('Read', 'client/chat.ts')).toBe('Reading client/chat.ts')
    expect(stepText('Bash', 'bun test')).toBe('Running bun test')
    expect(stepText('Grep', 'scrollTop')).toBe('Searching scrollTop')
    expect(stepText('WebFetch', 'x.com')).toBe('WebFetch x.com')
  })
  test('a card hides only the call it stands for: a read and a refused call of the same tool keep their rows', () => {
    const POST = 'mcp__shiki_apps__slack_post_message'
    const input = (text: string) => JSON.stringify({ channel: 'sales', text }, null, 2)
    const tool = (title: string, args: string, resultIsError = false) => ({ role: 'assistant', kind: 'tool', jobId: 't2', title, detail: 'sales', input: args, result: resultIsError ? 'Too small' : '', resultIsError })
    const card = (approvalId: string, args: string) => ({ role: 'assistant', kind: 'approval', jobId: 't2', approvalId, app: 'slack', title: 'Post to #sales in Slack', target: '#sales', text: 'hi', editable: true, editFields: ['text'], fields: { channel: 'sales', text: 'hi' }, hasHidden: {}, approver: null, tool: POST, input: args, test: false, state: 'pending' })
    const thread = [
      { role: 'user', kind: 'prompt', jobId: 't2', ts: 5000, text: 'Post it' },
      tool('mcp__shiki_apps__slack_read_channel', JSON.stringify({ channel: 'sales' }, null, 2)),
      tool(POST, input(''), true),
      tool(POST, input('hi')),
      card('ap-1', input('hi')),
    ]
    const [turn] = turnsFrom(thread as never, jobs as never)
    expect(turn?.cards.map(entry => [entry.verb, entry.status])).toEqual([['mcp__shiki_apps__slack_read_channel', 'running'], [POST, 'failed']])
    expect(turn?.steps).toEqual(['mcp__shiki_apps__slack_read_channel sales', `${POST} sales`])
    expect(turn?.tools).toBe(2)
    expect(turn?.approvals.map(approval => approval.approvalId)).toEqual(['ap-1'])
  })

  test('two identical calls with one card hide the nearer call; an approval line without its input hides nothing', () => {
    const POST = 'mcp__shiki_apps__slack_post_message'
    const args = JSON.stringify({ channel: 'sales', text: 'hi' }, null, 2)
    const tool = { role: 'assistant', kind: 'tool', jobId: 't2', title: POST, detail: 'sales', input: args, result: '', resultIsError: false }
    const card = (input: string) => ({ role: 'assistant', kind: 'approval', jobId: 't2', approvalId: 'ap-1', app: 'slack', title: 'Post', target: '#sales', text: 'hi', editable: true, editFields: ['text'], fields: {}, hasHidden: {}, approver: null, tool: POST, input, test: false, state: 'pending' })
    const prompt = { role: 'user', kind: 'prompt', jobId: 't2', ts: 5000, text: 'Post it' }
    const nearer = turnsFrom([prompt, { ...tool, result: 'first' }, { ...tool, result: 'second' }, card(args)] as never, jobs as never)[0]
    expect(nearer?.cards.map(entry => entry.output)).toEqual(['first'])
    expect(turnsFrom([prompt, tool, card('')] as never, jobs as never)[0]?.cards).toHaveLength(1)
  })

  test('turnsFrom lists one step per tool message in order', () => {
    const steps = [
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Fix' },
      { role: 'assistant', kind: 'tool', jobId: 't1', title: 'Read', detail: 'a.ts', input: '', result: '', resultIsError: false },
      { role: 'assistant', kind: 'tool', jobId: 't1', title: 'Edit', detail: 'a.ts', input: '', result: '', resultIsError: false },
    ]
    expect(turnsFrom(steps as never, jobs as never)[0]?.steps).toEqual(['Reading a.ts', 'Editing a.ts'])
  })
  test('a running turn is thinking only while its last message is a partial thinking block', () => {
    const open = [
      { role: 'user', kind: 'prompt', jobId: 't2', ts: 5000, text: 'Hi' },
      { role: 'assistant', kind: 'thinking', jobId: 't2', text: '', partial: true },
    ]
    expect(turnsFrom(open as never, jobs as never)[0]?.thinking).toBe(true)
    expect(turnsFrom([...open, { role: 'assistant', kind: 'text', jobId: 't2', text: 'Hey', partial: true }] as never, jobs as never)[0]?.thinking).toBe(false)
    expect(turnsFrom([{ ...open[0], jobId: 't1' }, { ...open[1], jobId: 't1' }] as never, jobs as never)[0]?.thinking).toBe(false)
  })
  test('liveStep names the newest step of a running turn, and nothing while it waits or once it ends', () => {
    const [done, running] = turnsFrom(thread as never, jobs as never)
    const stepping = { ...running!, steps: ['Reading a.ts', 'Running bun test'] }
    expect(liveStep(stepping)).toBe('Running bun test')
    expect(liveStep({ ...stepping, steps: [] })).toBe('')
    expect(liveStep(stepping, 'Super Dev')).toBe('')
    expect(liveStep({ ...done!, steps: ['Reading a.ts'] })).toBe('')
  })
  test('runningLabel reads thinking before any text and writing once text exists', () => {
    const [, running] = turnsFrom(thread as never, jobs as never)
    expect(runningLabel({ ...running!, text: '', started: 1000 }, 5000)).toBe('Thinking · 4s')
    expect(runningLabel({ ...running!, text: 'Hi', started: 1000 }, 5000)).toBe('Writing · 4s')
  })
})

describe('chat header status', () => {
  const ask = (state: string) => ({ role: 'assistant', kind: 'permission', jobId: 't2', requestId: 'r1', toolName: 'WebSearch', title: 'Grill wants to search the web', description: '', command: null, target: null, plan: null, suppressAlways: false, state })
  const turns = (extra: unknown[] = []) => turnsFrom([...thread, ...extra] as never, jobs as never)

  test('a running turn with a pending permission waits for your OK in the soft tone', () => {
    expect(headStatus(turns([ask('pending')]), 9000)).toEqual({ text: 'Waiting for your OK', tone: 'waiting' })
  })

  test('a running turn without a pending permission is answering in the accent tone', () => {
    expect(headStatus(turns(), 9000)).toEqual({ text: 'Answering…', tone: 'live' })
    expect(headStatus(turns([ask('allow_once')]), 9000)).toEqual({ text: 'Answering…', tone: 'live' })
  })

  test('a settled chat shows the last turn\'s line, and an empty chat shows nothing', () => {
    const settled = turnsFrom(thread.slice(0, 3) as never, jobs as never)
    expect(headStatus(settled, 9000)).toEqual({ text: 'Answered · read 1 file', tone: 'settled' })
    expect(headStatus([], 9000)).toEqual({ text: '', tone: 'settled' })
  })
})

describe('asking another bot', () => {
  const askTool = (result: string) => ({ role: 'assistant', kind: 'tool', jobId: 't2', title: 'mcp__shiki__ask_bot', detail: '', input: JSON.stringify({ bot: 'super-dev', question: 'q' }), result, resultIsError: result.startsWith('Not asked: ') })
  const askingTurn = (result: string) => turnsFrom([{ role: 'user', kind: 'prompt', jobId: 't2', ts: 5000, text: 'Hi' }, askTool(result)] as never, jobs as never)[0]!
  const ask = (turn: string, bot: string, status: string) => ({ thread: `th-${bot}`, turn, askedIn: 'u1', bot, question: 'q', status, permissions: [], cwd: '/work' })

  test('the ask_bot call has no tool card of its own', () => {
    const turn = askingTurn('Mostly yes.')
    expect(turn.tools).toBe(0)
    expect(turn.cards).toHaveLength(0)
    expect(turn.steps).toEqual([])
  })

  test('a refused ask keeps its tool card', () => {
    expect(askingTurn("Not asked: Legal check doesn't take questions from other bots.").cards).toHaveLength(1)
  })

  test('the turn reads Waiting for Super Dev while it asks', () => {
    const turn = askingTurn('')
    expect(runningLabel(turn, 9000, 'Super Dev')).toBe('Waiting for Super Dev')
    expect(turnStatus(turn, 9000, 'Super Dev')).toBe('Waiting for Super Dev')
  })

  test('the header reads Asking Super Dev… while it answers', () => {
    const turn = askingTurn('')
    expect(headStatus([turn], 9000, 'Super Dev')).toEqual({ text: 'Asking Super Dev…', tone: 'live' })
    expect(headStatus([turn], 9000, 'Super Dev', true)).toEqual({ text: 'Waiting for your OK', tone: 'waiting' })
  })

  test('an ask made without an asking turn groups only under the newest turn', () => {
    const unplaced = [{ ...ask('a1', 'moni', 'done'), askedIn: null }] as never
    expect(askGroups(unplaced, 'u1')).toEqual([])
    expect(askGroups(unplaced, 'u1', true).map(group => [group.bot, group.messages])).toEqual([['moni', 2]])
  })

  test('askGroups makes one group per asked bot in a turn', () => {
    const groups = askGroups([ask('a1', 'super-dev', 'done'), ask('a2', 'market-research', 'running'), ask('a3', 'super-dev', 'done'), { ...ask('a4', 'super-dev', 'done'), askedIn: 'u9' }] as never, 'u1')
    expect(groups.map(group => [group.bot, group.thread, group.messages, group.running])).toEqual([['super-dev', 'th-super-dev', 4, false], ['market-research', 'th-market-research', 1, true]])
    expect(groups[0]!.turns.map(turn => turn.turn)).toEqual(['a1', 'a3'])
  })

  test('a group is failed or stopped by its newest ask', () => {
    expect(askGroups([ask('a1', 'super-dev', 'failed'), ask('a2', 'super-dev', 'done')] as never, 'u1')[0]).toMatchObject({ failed: false, stopped: false })
    expect(askGroups([ask('a1', 'super-dev', 'done'), ask('a2', 'super-dev', 'stopped')] as never, 'u1')[0]).toMatchObject({ failed: false, stopped: true })
    expect(askGroups([ask('a1', 'super-dev', 'failed')] as never, 'u1')[0]).toMatchObject({ failed: true, messages: 1 })
  })
})

describe('turn tool cards', () => {
  test('a tool with a result is done while an empty one inside the same running turn is running', () => {
    const running = [
      { role: 'user', kind: 'prompt', jobId: 't2', ts: 5000, text: 'Hi' },
      { role: 'assistant', kind: 'tool', jobId: 't2', title: 'Read', detail: 'a.ts', input: '', result: 'x', resultIsError: false },
      { role: 'assistant', kind: 'tool', jobId: 't2', title: 'Bash', detail: 'bun test', input: '', result: '', resultIsError: false },
    ]
    const cards = turnsFrom(running as never, jobs as never)[0]?.cards
    expect(cards?.map(card => [card.verb, card.status])).toEqual([['Read', 'done'], ['Bash', 'running']])
  })
})

describe('blocked tool calls', () => {
  const blockedThread = (title: string, input: Record<string, unknown>, result: string) => [
    { role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Run it' },
    { role: 'assistant', kind: 'tool', jobId: 't1', title, detail: '', input: JSON.stringify(input), result, resultIsError: true },
  ]
  const cardOf = (title: string, input: Record<string, unknown>, result: string) => turnsFrom(blockedThread(title, input, result) as never, jobs as never)[0]!.cards[0]!

  test('a tool result starting with Blocked: renders the Blocked card with the command', () => {
    const card = cardOf('Bash', { command: 'python pricing.py --quarter q3' }, 'Blocked: Biz grill bot can’t run commands or change files. It can only talk.')
    expect(card.blocked).toEqual({ target: 'Bash · python pricing.py --quarter q3', reason: 'Biz grill bot can’t run commands or change files. It can only talk.' })
  })

  test('the hook error wrapper that real Claude Code adds around the reason still renders the Blocked card', () => {
    const card = cardOf('Bash', { command: 'ls' }, 'PreToolUse:Bash hook error: Blocked: Guard check can’t run commands or change files. Its only tool is project files.')
    expect(card.blocked).toEqual({ target: 'Bash · ls', reason: 'Guard check can’t run commands or change files. Its only tool is project files.' })
    expect(cardOf('mcp__slack__post', {}, 'PreToolUse:mcp__slack__post hook error: Blocked: no').blocked?.reason).toBe('no')
  })

  test('the target falls back to the path, pattern or url, then to the tool name alone', () => {
    expect(cardOf('Read', { file_path: '/work/eiz/a.csv' }, 'Blocked: no').blocked?.target).toBe('Read · a.csv')
    expect(cardOf('Glob', { pattern: '**/*.ts' }, 'Blocked: no').blocked?.target).toBe('Glob · **/*.ts')
    expect(cardOf('WebFetch', { url: 'https://x.co' }, 'Blocked: no').blocked?.target).toBe('WebFetch · https://x.co')
    expect(cardOf('mcp__slack__post', {}, 'Blocked: no').blocked?.target).toBe('mcp__slack__post')
  })

  test('the target names only the file or folder the bot tried, never its path', () => {
    expect(cardOf('Read', { file_path: '/home/u/.config/shikidan/secrets.json' }, 'Blocked: no').blocked?.target).toBe('Read · secrets.json')
    expect(cardOf('Glob', { pattern: '**/*.md', path: '/home/u/kt/army/' }, 'Blocked: no').blocked?.target).toBe('Glob · army')
    expect(cardOf('Grep', { pattern: 'token', path: 'kt/api' }, 'Blocked: no').blocked?.target).toBe('Grep · api')
    expect(cardOf('Glob', { pattern: '/home/u/kt/**/*.md' }, 'Blocked: no').blocked?.target).toBe('Glob · *.md')
    expect(cardOf('Glob', { pattern: '~/kt/*.md' }, 'Blocked: no').blocked?.target).toBe('Glob · *.md')
  })

  test('any other result, even an error, is a normal tool card', () => {
    expect(cardOf('Bash', { command: 'ls' }, 'Permission denied').blocked).toBeNull()
    expect(cardOf('Bash', { command: 'ls' }, 'Not Blocked: here').blocked).toBeNull()
  })
})

describe('turn status, as the mockup words it', () => {
  const tool = (title: string, detail: string, result = 'ok') => ({ role: 'assistant', kind: 'tool', jobId: 't1', title, detail, input: '{}', result, resultIsError: result.startsWith('Blocked: ') })
  const cardsOf = (...tools: ReturnType<typeof tool>[]) => turnsFrom([{ role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Go' }, ...tools] as never, jobs as never)[0]!.cards

  test('a settled turn reads Answered, then what it did', () => {
    expect(settledLine([])).toBe('Answered')
    expect(settledLine(cardsOf(tool('Read', 'eiz/reports/churn-q1.csv')))).toBe('Answered · read 1 file')
    expect(settledLine(cardsOf(tool('Read', 'a.ts'), tool('Read', 'b.ts'), tool('Read', 'a.ts')))).toBe('Answered · read 2 files')
    expect(settledLine(cardsOf(tool('WebSearch', 'q3 pricing'), tool('WebFetch', 'https://a.com'), tool('WebSearch', 'churn')))).toBe('Answered · searched 3 pages')
    expect(settledLine(cardsOf(tool('WebFetch', 'https://a.com')))).toBe('Answered · searched 1 page')
    expect(settledLine(cardsOf(tool('Edit', 'a.ts'), tool('Write', 'b.ts')))).toBe('Answered · used 2 tools')
    expect(settledLine(cardsOf(tool('Grep', 'login'), tool('Glob', '*.ts')))).toBe('Answered · used 2 tools')
    expect(settledLine(cardsOf(tool('Bash', 'bun test')))).toBe('Answered · used 1 tool')
    expect(settledLine(cardsOf(tool('Read', 'a.ts'), tool('Bash', 'ls'), tool('WebSearch', 'q')))).toBe('Answered · used 3 tools')
  })

  test('blocked calls are counted apart from the tools that ran', () => {
    expect(settledLine(cardsOf(tool('Bash', 'python pricing.py', 'Blocked: no')))).toBe('Answered · 1 action blocked')
    expect(settledLine(cardsOf(tool('Read', 'a.ts'), tool('Bash', 'ls', 'Blocked: no'), tool('Bash', 'rm', 'Blocked: no')))).toBe('Answered · read 1 file · 2 actions blocked')
    expect(settledLine(cardsOf(tool('WebSearch', 'q'), tool('Bash', 'ls', 'Blocked: no')))).toBe('Answered · searched 1 page · 1 action blocked')
  })

  test('turnStatus keeps the running, failed and stopped lines and settles the rest', () => {
    const [done, running] = turnsFrom(thread as never, jobs as never)
    expect(turnStatus(done!, 20000)).toBe('Answered · read 1 file')
    expect(turnStatus(running!, 17000)).toBe('Writing · 12s')
    expect(turnStatus({ ...done!, failed: true, tools: 0 }, 20000)).toBe('Failed after 18s')
    expect(turnStatus({ ...done!, stopped: true }, 20000)).toBe('Stopped after 18s')
  })
})

describe('folding a finished turn\'s tool cards', () => {
  const tool = (title: string, result = 'ok') => ({ role: 'assistant', kind: 'tool', jobId: 't1', title, detail: title, input: '{}', result, resultIsError: result.startsWith('Blocked: ') })
  const turnOf = (...tools: ReturnType<typeof tool>[]) => turnsFrom([{ role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Go' }, ...tools] as never, jobs as never)[0]!
  const many = Array.from({ length: TOOLS_SHOWN_INLINE + 1 }, (_, index) => tool(index % 2 ? 'Read' : 'Bash'))

  test('up to three tool calls stay inline; more fold into one summary', () => {
    const three = turnOf(...many.slice(0, TOOLS_SHOWN_INLINE))
    expect(toolFold(three)).toEqual({ folded: [], inline: three.cards, blocked: [] })
    const four = turnOf(...many)
    expect(toolFold(four)).toEqual({ folded: four.cards, inline: [], blocked: [] })
    expect(foldLine(four, toolFold(four).folded.length, 20_000)).toBe('Worked 18s · used 4 tools')
  })

  test('blocked calls never fold, never join the tool list and do not count toward the threshold', () => {
    const blocked = tool('Bash', 'Blocked: no')
    const four = turnOf(...many, blocked)
    expect(toolFold(four).folded.map(card => card.blocked)).toEqual([null, null, null, null])
    expect(toolFold(four).inline).toEqual([])
    expect(toolFold(four).blocked.map(card => card.blocked?.reason)).toEqual(['no'])
    const three = turnOf(...many.slice(0, TOOLS_SHOWN_INLINE), blocked)
    expect(toolFold(three)).toEqual({ folded: [], inline: three.cards.slice(0, TOOLS_SHOWN_INLINE), blocked: three.cards.slice(TOOLS_SHOWN_INLINE) })
  })

  test('a running turn keeps its calls in one list and its blocked calls apart', () => {
    const blocked = tool('Bash', 'Blocked: no')
    const running = { ...turnOf(...many, blocked), running: true }
    expect(toolFold(running)).toEqual({ folded: [], inline: running.cards.slice(0, many.length), blocked: running.cards.slice(many.length) })
  })
})

describe('which bot a chat shows', () => {
  const listed = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `${id} name`, description: `${id} helps`, kind: 'preset', presetId: null, look: { kind: 'kitsune', palette: 'peach' }, engine: 'claude', model: null, projects: [], web: false, canAsk: [], instructions: '', power: 'talk', usable: true, unavailable: null, ...extra })
  const feed = { bots: [listed('shikidan', { name: 'Shiki', look: { kind: 'mochi', palette: 'lilac' }, power: 'full', description: '' }), listed('grill', { web: true }), listed('churn', { unavailable: 'This bot is no longer available', usable: false })], recent: [], lastBotId: null, removed: [{ id: 'old', name: 'Old helper', look: { kind: 'kumo', palette: 'mint' } }] }

  test('a listed bot shows as itself', () => {
    expect(chatBot(feed as never, 'grill')).toEqual({ id: 'grill', name: 'grill name', description: 'grill helps', look: { kind: 'kitsune', palette: 'peach' }, power: 'talk', web: true, unavailable: null, notice: null, listed: true })
  })

  test('an old chat with no bot shows the built-in Shiki', () => {
    expect(chatBot(feed as never, null)).toMatchObject({ id: 'shikidan', name: 'Shiki', look: { kind: 'mochi', palette: 'lilac' }, power: 'full', unavailable: null })
  })

  test('an unavailable, deleted or unknown bot is asleep in paper with the reason', () => {
    expect(chatBot(feed as never, 'churn')).toMatchObject({ name: 'churn name', look: { kind: 'kitsune', palette: 'paper' }, power: null, web: false, unavailable: 'This bot is no longer available', listed: true })
    expect(chatBot(feed as never, 'old')).toEqual({ id: 'old', name: 'Old helper', description: 'Removed.', look: { kind: 'kumo', palette: 'paper' }, power: null, web: false, unavailable: 'This bot is no longer available', notice: 'Old helper was removed. You can read this chat but not continue it.', listed: false })
    expect(chatBot(feed as never, 'never-saved')).toMatchObject({ name: 'Removed bot', look: { kind: 'mochi', palette: 'paper' }, unavailable: 'This bot is no longer available', listed: false })
  })

  test('the header and notice say why the bot is gone, with the day when it is known', () => {
    const removedAt = '2026-11-20T09:00:00.000Z'
    const day = new Date(removedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })
    const withRemoved = { ...feed, bots: [...feed.bots, listed('mine', { name: 'Churn analyst', kind: 'personal', presetId: 'p-gone', usable: false, unavailable: 'This bot is no longer available' })], removed: [...feed.removed, { id: 'p-gone', name: 'Churn preset', look: { kind: 'kumo', palette: 'sky' }, removedAt }, { id: 'helper', name: 'Helper', look: { kind: 'kumo', palette: 'mint' }, removedAt }] }
    expect(chatBot(withRemoved as never, 'mine')).toMatchObject({ name: 'Churn analyst', description: `Preset removed on ${day}.`, notice: 'Churn analyst’s preset was removed. You can read this chat but not continue it.' })
    expect(chatBot(withRemoved as never, 'helper')).toMatchObject({ name: 'Helper', description: `Removed on ${day}.`, notice: 'Helper was removed. You can read this chat but not continue it.' })
    expect(chatBot(withRemoved as never, 'old')).toMatchObject({ description: 'Removed.' })
    expect(chatBot({ ...withRemoved, removed: [{ id: 'p-gone', name: 'Churn preset', look: { kind: 'kumo', palette: 'sky' } }] } as never, 'mine')).toMatchObject({ description: 'Preset removed.' })
    expect(chatBot(withRemoved as never, 'churn')).toMatchObject({ description: 'This bot is no longer available', notice: null })
    expect(chatBot(withRemoved as never, 'never-saved')).toMatchObject({ description: 'This bot is no longer available', notice: null })
  })

  test('a chat whose reply was refused stays unavailable even while the list still has its bot', () => {
    expect(chatBot(feed as never, 'grill', true)).toMatchObject({ name: 'grill name', look: { palette: 'paper' }, power: null, unavailable: 'This bot is no longer available', listed: true })
  })

  test('before the bot list loads nothing is decided', () => {
    expect(chatBot(null, 'grill')).toBeNull()
  })
})

describe('turn failure and stop states', () => {
  test('an error result fails the turn with its first line as the reason', () => {
    const turn = turnsFrom([
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Go' },
      { role: 'result', kind: 'result', jobId: 't1', text: 'API Error: overloaded\nmore', isError: true },
    ] as never, [{ id: 't1', status: 'done', startedAt: 1000, endedAt: 9000 }] as never)[0]!
    expect(turn).toMatchObject({ failed: true, stopped: false, error: 'API Error: overloaded', errorDetail: 'API Error: overloaded\nmore' })
    expect(turnStatus(turn, 10_000).startsWith('Failed after')).toBe(true)
  })

  test('a stopped job reads stopped, never failed, even when its status says failed', () => {
    const turn = turnsFrom([
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Go' },
    ] as never, [{ id: 't1', status: 'failed', startedAt: 1000, endedAt: 6000, stoppedAt: 5000 }] as never)[0]!
    expect(turn).toMatchObject({ failed: false, stopped: true })
    expect(turnStatus(turn, 10_000).startsWith('Stopped after')).toBe(true)
  })

  test('a failed job status without an error result keeps the last result text as the reason', () => {
    const turn = turnsFrom([
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Go' },
      { role: 'result', kind: 'result', jobId: 't1', text: 'done', isError: false },
    ] as never, [{ id: 't1', status: 'failed', startedAt: 1000, endedAt: 9000 }] as never)[0]!
    expect(turn).toMatchObject({ failed: true, error: 'done', errorDetail: 'done' })
  })

  test('a failed job status with no result at all gets a fallback reason', () => {
    const turn = turnsFrom([
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1000, text: 'Go' },
    ] as never, [{ id: 't1', status: 'failed', startedAt: 1000, endedAt: 9000 }] as never)[0]!
    expect(turn).toMatchObject({ failed: true, error: 'The reply ended unexpectedly', errorDetail: '' })
  })
})

describe('foldLine', () => {
  test('reads the time worked and the tools folded, in minutes past a minute', () => {
    const [first] = turnsFrom(thread as never, jobs as never)
    expect(foldLine(first!, 1, 20000)).toBe('Worked 18s · used 1 tool')
    expect(foldLine({ ...first!, ended: 1000 + 125_000 }, 3, 200000)).toBe('Worked 2m 5s · used 3 tools')
  })
})

describe('teamRows', () => {
  const agents = [
    { id: 'a', engine: 'codex', model: 'gpt-5.5', label: 'Build it', reason: 'many edits', status: 'done', startedAt: 1, endedAt: 2, chatTurn: 't1', reviewOf: null, reviewedAt: null, currentActivity: null, diffStat: ' 1 file' },
    { id: 'r', engine: 'claude', model: null, label: 'Review', reason: 'other family', status: 'running', startedAt: 3, endedAt: null, chatTurn: 't1', reviewOf: 'a', reviewedAt: null, currentActivity: 'Reading diff', diffStat: null },
    { id: 'f', engine: 'glm', model: null, label: 'Docs', reason: '', status: 'failed', startedAt: 3, endedAt: 4, chatTurn: 't1', reviewOf: null, reviewedAt: null, currentActivity: null, diffStat: null },
    { id: 'x', engine: 'glm', model: null, label: 'Elsewhere', reason: '', status: 'done', startedAt: 3, endedAt: 4, chatTurn: 't9', reviewOf: null, reviewedAt: null, currentActivity: null, diffStat: null },
  ]
  test('rows for the turn only, with review and failure states', () => {
    expect(teamRows(agents as never, 't1').map(row => [row.id, row.state, row.activity])).toEqual([['a', 'reviewing', ''], ['r', 'running', 'Reading diff'], ['f', 'needs-you', '']])
    expect(teamRows([{ ...agents[0], landedAt: 9 }] as never, 't1')[0]?.state).toBe('landed')
    expect(teamRows([{ ...agents[0], reviewedAt: 9 }] as never, 't1')[0]?.state).toBe('done')
    expect(teamRows([agents[0]] as never, 't1')[0]?.state).toBe('done')
  })
  test('a failed attempt followed by a later attempt with the same step reads retried; a stopped job reads stopped', () => {
    const failed = { ...agents[2], chatId: 'c' }
    const retry = { ...agents[2], id: 'f2', status: 'done', startedAt: 9, chatId: 'c' }
    expect(teamRows([failed, retry] as never, 't1').map(row => row.state)).toEqual(['retried', 'done'])
    expect(teamRows([{ ...failed, stoppedAt: 5 }] as never, 't1')[0]?.state).toBe('stopped')
  })
  test('chatSignal reads running, then needs-you, then landed, with counts', () => {
    expect(chatSignal(false, [agents[0], agents[1]] as never)).toEqual({ state: 'running', count: 1 })
    expect(chatSignal(true, [] as never)).toEqual({ state: 'running', count: 0 })
    expect(chatSignal(false, [agents[2], { ...agents[2], id: 'g' }] as never)).toEqual({ state: 'needs-you', count: 2 })
    expect(chatSignal(false, [{ ...agents[0], landedAt: 1 }] as never)).toEqual({ state: 'landed', count: 1 })
    expect(chatSignal(false, [agents[0]] as never)).toEqual({ state: null, count: 0 })
  })
})

describe('titleFrom', () => {
  test('first line, 60 characters', () => {
    expect(titleFrom('Fix the login bug\nplease')).toBe('Fix the login bug')
    expect(titleFrom('x'.repeat(80))).toHaveLength(60)
    expect(titleFrom('   ')).toBe('New chat')
  })

  test("uses an attachment's file name, never its drops path", () => {
    expect(titleFrom("'/var/tmp/cfg/drops/u-2/Q3 report.pdf' summarise it")).toBe('Q3 report.pdf summarise it')
    expect(titleFrom("'/var/tmp/cfg/drops/u-2/0a1b2c3d-Q3 report.pdf' summarise it")).toBe('Q3 report.pdf summarise it')
    expect(titleFrom('/home/a/.config/shikidan/drops/admin/notes.pdf what is this')).toBe('notes.pdf what is this')
    expect(titleFrom("'/x/drops/u-2/it'\\''s ok.pdf' read")).toBe("it's ok.pdf read")
    expect(titleFrom(`'/x/drops/u-2/${'long name '.repeat(8)}.pdf'`)).toBe(`${'long name '.repeat(8)}.pdf`.slice(0, 60))
    expect(titleFrom('look at /home/a/project/src/app.ts')).toBe('look at /home/a/project/src/app.ts')
  })

  test('a huge prompt full of slashes is titled at once', () => {
    const started = performance.now()
    expect(titleFrom(`${'/'.repeat(40_000)}\n${'/'.repeat(40_000)}`)).toBe('/'.repeat(60))
    expect(performance.now() - started).toBeLessThan(100)
  })
})

describe('historyDay', () => {
  test('today, yesterday, then a short date', () => {
    const now = new Date(2026, 8, 24, 15).getTime()
    expect(historyDay(new Date(2026, 8, 24, 1).getTime(), now)).toBe('Today')
    expect(historyDay(new Date(2026, 8, 23, 23).getTime(), now)).toBe('Yesterday')
    expect(historyDay(new Date(2026, 8, 20, 9).getTime(), now)).toBe(new Date(2026, 8, 20).toLocaleDateString([], { month: 'short', day: 'numeric' }))
  })
})

describe('turnTime', () => {
  test('today shows the time; an older turn shows the day and the time', () => {
    const now = new Date(2026, 10, 27, 15).getTime()
    const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    const today = new Date(2026, 10, 27, 0, 5).getTime()
    expect(turnTime(today, now)).toBe(clock(today))
    const older = new Date(2026, 3, 3, 16, 15).getTime()
    expect(turnTime(older, now)).toBe(`${new Date(older).toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock(older)}`)
    const lastNight = new Date(2026, 10, 26, 23, 59).getTime()
    expect(turnTime(lastNight, now)).toContain(', ')
  })
})

describe('historyLabel, historyAction and historyOpen', () => {
  const liveTerminal = { kind: 'terminal' as const, id: 't', title: 'api work', updatedAt: 1, cwd: '/Users/me/app/', engine: 'claude', sessionId: 's1', live: true }
  const endedTerminal = { ...liveTerminal, live: false }
  const session = { kind: 'claude-history' as const, id: 's', title: 'fix specs', updatedAt: 1, cwd: '/Users/me/app', bytes: 3000 }
  test('labels say what each item is and where it ran', () => {
    expect(historyLabel({ kind: 'chat', id: 'c', title: 't', updatedAt: 1, project: '/Users/me/app', running: false, agents: [] })).toBe('Chat · app')
    expect(historyLabel(liveTerminal)).toBe('Terminal · live · app · claude')
    expect(historyLabel(endedTerminal)).toBe('Terminal · ended · app · claude')
    expect(historyLabel(session)).toBe('Claude Code · app · 3 KB')
  })
  test('a chat continues, a live terminal opens, ended terminals and sessions resume with their own engine and title', () => {
    expect(historyAction(liveTerminal)).toBe('Open terminal')
    expect(historyAction(endedTerminal)).toBe('Resume in a terminal')
    expect(historyAction(session)).toBe('Resume in a terminal')
    expect(historyOpen({ kind: 'chat', id: 'c', title: 't', updatedAt: 1, project: null, running: false, agents: [] })).toEqual({ chat: 'c' })
    expect(historyOpen(liveTerminal)).toEqual({ terminal: { id: 't' } })
    expect(historyOpen({ ...endedTerminal, engine: 'glm' })).toEqual({ terminal: { resume: { sessionId: 's1', cwd: '/Users/me/app/', title: 'api work', engine: 'glm' } } })
    expect(historyOpen(session)).toEqual({ terminal: { resume: { sessionId: 's', cwd: '/Users/me/app', title: 'fix specs', engine: 'claude' } } })
  })
  test('an ended terminal with no resumable session has no action', () => {
    expect(historyAction({ ...endedTerminal, sessionId: null })).toBeNull()
    expect(historyOpen({ ...endedTerminal, engine: 'codex' })).toBeNull()
  })
})

describe('parseAgentReport', () => {
  test('splits the agent head line into label, engine and outcome with the rest as body', () => {
    expect(parseAgentReport('[agent say-hi html · glm] done\nall good')).toEqual({ label: 'say-hi html', engine: 'glm', outcome: 'done', body: 'all good' })
  })

  test('a prompt without the agent head is not a report', () => {
    expect(parseAgentReport('hello')).toBeNull()
  })

  test('an In Session nudge reads as the step and workflow waiting on your turn', () => {
    const nudge = '[workflow Plan, verify, execute, review · your turn] Plan is In Session. Read it with GET /api/studio/runs/r1/steps/plan, do it here with the user, then report it: POST /api/studio/runs/r1/steps/plan.'
    expect(parseAgentReport(nudge)).toEqual({ label: 'Plan · Plan, verify, execute, review', engine: 'workflow', outcome: 'your turn', body: 'Plan is In Session. Read it with GET /api/studio/runs/r1/steps/plan, do it here with the user, then report it: POST /api/studio/runs/r1/steps/plan.' })
  })

  test('a finished workflow report keeps its step lines as the body', () => {
    expect(parseAgentReport('[workflow Ship it · blocked]\nPlan · pass · ok\nReason: no owner')).toEqual({ label: 'Ship it', engine: 'workflow', outcome: 'blocked', body: 'Plan · pass · ok\nReason: no owner' })
  })
})

describe('slash command menu helpers', () => {
  const commands = [
    { name: 'review', description: 'Review the current changes', argumentHint: '' },
    { name: 'resume', description: 'Pick up an earlier session', argumentHint: '' },
    { name: 'release-notes', description: 'Draft release notes', argumentHint: '' },
  ]

  test('the menu opens only while the whole box is one slash token', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/re')).toBe('re')
    expect(slashQuery('hello /re')).toBeNull()
    expect(slashQuery('/two words')).toBeNull()
    expect(slashQuery('')).toBeNull()
  })

  test('rows filter by name prefix, case-insensitively', () => {
    expect(filterSlashCommands(commands, 'rev').map(command => command.name)).toEqual(['review'])
    expect(filterSlashCommands(commands, 'RE').map(command => command.name)).toEqual(['review', 'resume', 'release-notes'])
    expect(filterSlashCommands(commands, '/re').map(command => command.name)).toEqual([])
    expect(filterSlashCommands(commands, '')).toHaveLength(3)
  })
})

describe('mention token detection', () => {
  test('opens at the start or after whitespace only', () => {
    expect(mentionToken('@cha', 4)).toBe('cha')
    expect(mentionToken('hi @cha', 7)).toBe('cha')
    expect(mentionToken('mail@example.com', 15)).toBeNull()
    expect(mentionToken('hi@cha', 6)).toBeNull()
    expect(mentionToken('@', 1)).toBe('')
    expect(mentionToken('plain text', 10)).toBeNull()
  })

  test('stays open across spaces while the text still starts a bot name', () => {
    const names = ['Workflow Auditor', 'Shiki']
    expect(mentionToken('ask @Workflow ', 14, names)).toBe('Workflow ')
    expect(mentionToken('ask @workflow au', 16, names)).toBe('workflow au')
    expect(mentionToken('ask @Workflow Auditor ', 22, names)).toBeNull()
    expect(mentionToken('ask @Shiki ', 11, names)).toBeNull()
    expect(mentionToken('ask @Workflow ', 14)).toBeNull()
  })

  test('a name typed with its spaces still matches', () => {
    const bots = [{ id: 'b1', name: 'Workflow Auditor' }, { id: 'b2', name: 'Shiki' }]
    expect(botMentions(bots, 'workflow a').map(entry => entry.insert)).toEqual(['Workflow Auditor'])
    expect(groupMentions(bots, 'Workflow ').map(entry => entry.insert)).toEqual(['Workflow Auditor'])
    const docs = [{ id: 'd1', name: 'Docs' }, { id: 'd2', name: 'Docs Writer' }]
    expect(botMentions(docs, 'docs ').map(entry => entry.insert)).toEqual(['Docs', 'Docs Writer'])
  })

  test('reads names in any script', () => {
    expect(mentionToken('@มณี', 4)).toBe('มณี')
    expect(mentionToken('hi @Café', 8)).toBe('Café')
  })

  test('a group offers everyone, then its bots, by the start of any word in the name', () => {
    const bots = [{ id: 'b1', name: 'moni bot' }, { id: 'b2', name: 'Shiki' }]
    expect(groupMentions(bots, '')).toEqual([{ insert: 'everyone' }, { insert: 'moni bot', bot: bots[0] }, { insert: 'Shiki', bot: bots[1] }])
    expect(groupMentions(bots, 'SH').map(entry => entry.insert)).toEqual(['Shiki'])
    expect(groupMentions(bots, 'ev').map(entry => entry.insert)).toEqual(['everyone'])
    expect(groupMentions(bots, 'bot').map(entry => entry.insert)).toEqual(['moni bot'])
    expect(groupMentions(bots, 'oni')).toEqual([])
  })

  test('a one-bot chat offers only the bots it may ask, with no everyone', () => {
    const bots = [{ id: 'b1', name: 'moni bot' }, { id: 'b2', name: 'Shiki' }]
    expect(botMentions(bots, '')).toEqual([{ insert: 'moni bot', bot: bots[0] }, { insert: 'Shiki', bot: bots[1] }])
    expect(botMentions(bots, 'ev')).toEqual([])
    expect(botMentions(bots, 'B').map(entry => entry.insert)).toEqual(['moni bot'])
    expect(botMentions([], '')).toEqual([])
  })

  test('marks the matched characters for bolding', () => {
    expect(mentionMarks('client/chat.ts', 'cha')).toEqual([7, 8, 9])
    expect(mentionMarks('client/charts.ts', 'cht')).toEqual([0, 8, 11])
    expect(mentionMarks('client/chat.ts', '')).toEqual([])
    expect(mentionMarks('mahamodo/moni-prompt/a.txt', 'moni')).toEqual([9, 10, 11, 12])
  })
})

describe('chat permission mode choice', () => {
  const read = (values: Record<string, string>) => (key: string): string | null => values[key] ?? null

  test('an open chat reads its own choice, not the global one', () => {
    expect(chatModeChoice('abc', read({ 'skd.chat.mode.abc': 'acceptEdits', 'skd.shell.mode': 'plan' }))).toBe('acceptEdits')
    expect(chatModeChoice('abc', read({ 'skd.shell.mode': 'plan' }))).toBe('settings')
  })

  test('an unknown stored value falls back to my settings', () => {
    expect(chatModeChoice('abc', read({ 'skd.chat.mode.abc': 'yolo' }))).toBe('settings')
  })
})

describe('costText', () => {
  test('follows the context percent with a separator', () => {
    expect(costText(42, 7.084)).toBe(' · $7.08 so far')
  })
  test('stands alone without a leading separator when the percent is unknown', () => {
    expect(costText(null, 7.084)).toBe('$7.08 so far')
  })
  test('is empty when there is no cost', () => {
    expect(costText(42, null)).toBe('')
  })
})

describe('drawnStart', () => {
  test('draws the newest 20 turns of a long chat', () => {
    expect(drawnStart(25, null, -1)).toBe(5)
  })
  test('draws a short chat whole', () => {
    expect(drawnStart(10, null, -1)).toBe(0)
  })
  test('does not slide when a new turn arrives', () => {
    expect(drawnStart(26, 5, -1)).toBe(5)
  })
  test('reaches back to a revealed turn', () => {
    expect(drawnStart(50, null, 3)).toBe(3)
  })
  test('keeps the newest 20 when the revealed turn is recent', () => {
    expect(drawnStart(50, null, 45)).toBe(30)
  })
  test('draws the newest 20 again when the chat shrinks', () => {
    expect(drawnStart(12, 30, -1)).toBe(0)
  })
})

describe('an allowed call keeps its tool row', () => {
  const line = (value: unknown) => JSON.stringify(value)
  const log = (decision: 'allow_once' | 'allow_always') => [
    line({ type: 'skd_permission_request', skd: true, requestId: 'r1', toolUseID: 'tu-1', toolName: 'Bash', title: 'Claude wants to run a command', description: '', decisionReason: '', suppressAlways: false, input: { command: 'ls' } }),
    line({ type: 'skd_permission_resolved', skd: true, requestId: 'r1', decision }),
    line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'ls' } }] } }),
    line({ type: 'user', message: { content: [{ tool_use_id: 'tu-1', type: 'tool_result', content: 'a.ts' }] } }),
  ].join('\n')
  const record = { id: 'j1', status: 'done', startedAt: 1000, endedAt: 2000, source: 'user', purpose: 'chat', prompt: 'list', cwd: '/work' }

  for (const decision of ['allow_once', 'allow_always'] as const) {
    test(`${decision} still yields one tool card next to the resolved permission`, async () => {
      const { jobMessages } = await import('../server/threads')
      const [turn] = turnsFrom(jobMessages(record as never, log(decision)) as never, [record] as never)
      expect(turn!.permissions).toMatchObject([{ requestId: 'r1', state: decision }])
      expect(turn!.cards).toHaveLength(1)
      expect(turn!.cards[0]).toMatchObject({ blocked: null })
      expect(turn!.tools).toBe(1)
    })
  }
})

describe('messages slipped into a running reply', () => {
  test('stay on the turn they went into, in the order the bot read them, without changing its prompt', () => {
    const thread = [
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1, text: 'Write the parser', web: false },
      { role: 'assistant', kind: 'text', jobId: 't1', text: 'Started.' },
      { role: 'user', kind: 'slipped', jobId: 't1', text: 'Also add tests' },
      { role: 'user', kind: 'slipped', jobId: 't1', text: 'And docs' },
      { role: 'assistant', kind: 'text', jobId: 't1', text: 'All done.' },
    ] as const
    const [turn] = turnsFrom(thread as never, [{ id: 't1', status: 'done', startedAt: 1, endedAt: 2 }] as never)
    expect([turn!.prompt, turn!.slipped?.map(slip => slip.text), turn!.text]).toEqual(['Write the parser', ['Also add tests', 'And docs'], 'Started.\n\nAll done.'])
  })

  test('split the reply where the bot read them: earlier parts are settled, the last part carries the turn state', () => {
    const tool = (title: string) => ({ role: 'assistant', kind: 'tool', jobId: 't1', title, detail: title, input: '{}', result: 'ok', resultIsError: false })
    const thread = [
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1, text: 'Call me', web: false },
      tool('Bash'),
      { role: 'assistant', kind: 'text', jobId: 't1', text: 'Placing the call.' },
      { role: 'user', kind: 'slipped', jobId: 't1', text: 'it rang, but silent' },
      tool('Read'),
      { role: 'assistant', kind: 'text', jobId: 't1', text: 'Checking the audio.' },
    ]
    const [turn] = turnsFrom(thread as never, [{ id: 't1', status: 'running', startedAt: 1 }] as never)
    const parts = replyParts(turn!)
    expect(parts.map(part => [part.text, part.steps, part.tools, part.running])).toEqual([
      ['Placing the call.', [stepText('Bash', 'Bash', '{}')], 1, false],
      ['Checking the audio.', [stepText('Read', 'Read', '{}')], 1, true],
    ])
  })

  test('a message read before the bot said anything leaves an empty first part, and a turn without one is one part', () => {
    const thread = [
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1, text: 'Go', web: false },
      { role: 'user', kind: 'slipped', jobId: 't1', text: 'wait' },
      { role: 'assistant', kind: 'text', jobId: 't1', text: 'Waiting.' },
    ]
    const [turn] = turnsFrom(thread as never, [{ id: 't1', status: 'done', startedAt: 1, endedAt: 2 }] as never)
    expect(replyParts(turn!).map(part => part.text)).toEqual(['', 'Waiting.'])
    const [plain] = turnsFrom(thread.filter(message => message.kind !== 'slipped') as never, [{ id: 't1', status: 'done', startedAt: 1, endedAt: 2 }] as never)
    expect(replyParts(plain!)).toEqual([plain!])
  })
})

describe('scheduled tasks in a chat', () => {
  const made = (result: string, resultIsError = false) => ({ role: 'assistant', kind: 'tool', jobId: 't1', title: 'mcp__shiki__schedule_task', detail: '', input: '{}', result, resultIsError })

  test('a task the bot made shows as its task, not as a tool row; a refused one stays a tool row', () => {
    const thread = [
      { role: 'user', kind: 'prompt', jobId: 't1', ts: 1, text: 'every monday at 9, page stats', web: false },
      made('Made task 4b1c2d3e-0000-4000-8000-000000000001 "Page stats": Mondays 9:00.'),
      made('No task made: Pick when the task runs.', true),
    ]
    const [turn] = turnsFrom(thread as never, [{ id: 't1', status: 'done', startedAt: 1, endedAt: 2 }] as never)
    expect(turn!.tasks).toEqual(['4b1c2d3e-0000-4000-8000-000000000001'])
    expect(turn!.cards).toHaveLength(1)
    expect(turn!.cards[0]!.status).toBe('failed')
  })

  test('a run of a task carries the task, so the chat can show it as that task\'s run', () => {
    const thread = [{ role: 'user', kind: 'prompt', jobId: 't2', ts: 1, text: 'Report last week.', web: false }]
    const [turn] = turnsFrom(thread as never, [{ id: 't2', status: 'done', startedAt: 1, endedAt: 2, task: { id: 'x', name: 'Page stats', late: true } }] as never)
    expect(turn!.task).toEqual({ id: 'x', name: 'Page stats', late: true })
  })
})

describe('composerPieces marks bot names and commands the way the server reads them', () => {
  const auditor = { insert: 'Workflow Auditor', bot: { id: 'a' } }
  const work = { insert: 'Workflow', bot: { id: 'w' } }
  const everyone = { insert: 'everyone' }
  const mentions = [work, auditor, everyone]

  test('picks the longest name and keeps the text around it', () => {
    expect(composerPieces('ask @Workflow Auditor now', mentions, [])).toEqual([
      { text: 'ask ' }, { text: '@Workflow Auditor', mention: auditor }, { text: ' now' },
    ])
  })

  test('matches case-insensitively and ends at punctuation', () => {
    expect(composerPieces('(@workflow auditor, @EVERYONE!', mentions, [])).toEqual([
      { text: '(' }, { text: '@workflow auditor', mention: auditor }, { text: ', ' }, { text: '@EVERYONE', mention: everyone }, { text: '!' },
    ])
  })

  test('leaves names inside words, emails and unknown names plain', () => {
    expect(composerPieces('a@Workflow @Workflowy @nobody', mentions, [])).toEqual([{ text: 'a@Workflow @Workflowy @nobody' }])
  })

  test('marks a known command only at the start', () => {
    expect(composerPieces('/compact keep @Workflow now', mentions, ['compact'])).toEqual([
      { text: '/compact', command: true }, { text: ' keep ' }, { text: '@Workflow', mention: work }, { text: ' now' },
    ])
    expect(composerPieces('/nope x', mentions, ['compact'])).toEqual([{ text: '/nope x' }])
    expect(composerPieces('say /compact', mentions, ['compact'])).toEqual([{ text: 'say /compact' }])
  })

  test('a name that could still grow into a longer one stays plain while typing', () => {
    const shiki = { insert: 'Shiki' }
    const maintainer = { insert: 'Shiki Maintainer' }
    const names = [shiki, maintainer]
    expect(composerPieces('ask @shiki', names, [])).toEqual([{ text: 'ask @shiki' }])
    expect(composerPieces('ask @shiki ', names, [])).toEqual([{ text: 'ask @shiki ' }])
    expect(composerPieces('ask @shiki main', names, [])).toEqual([{ text: 'ask @shiki main' }])
    expect(composerPieces('ask @shiki maintainer', names, [])).toEqual([{ text: 'ask ' }, { text: '@shiki maintainer', mention: maintainer }])
    expect(composerPieces('ask @shiki now', names, [])).toEqual([{ text: 'ask ' }, { text: '@shiki', mention: shiki }, { text: ' now' }])
    expect(composerPieces('@shiki, hi', names, [])).toEqual([{ text: '@shiki', mention: shiki }, { text: ', hi' }])
  })

  test('a sent message is finished, so a name at its end is marked at once', () => {
    const shiki = { insert: 'Shiki' }
    const names = [shiki, { insert: 'Shiki Maintainer' }]
    expect(composerPieces('ask @shiki', names, [], false)).toEqual([{ text: 'ask ' }, { text: '@shiki', mention: shiki }])
  })

  test('plain text is one piece, empty text none', () => {
    expect(composerPieces('hello', mentions, [])).toEqual([{ text: 'hello' }])
    expect(composerPieces('', mentions, [])).toEqual([])
  })
})
