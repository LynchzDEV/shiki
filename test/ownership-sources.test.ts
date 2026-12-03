import { afterEach, describe, expect, test } from 'bun:test'

import type { Principal } from '../server/gate'
import type { JobRecord } from '../server/jobs'
import { chatFree, chatOwnersOf, jobSource, readsSource, runSource, runStartSource, terminalSource, useSourceLinks, type RunLink, type TerminalLink } from '../server/ownership'

const person = (userId: string, role: Principal['role'] = 'admin'): Principal => ({ via: 'session', role, userId, user: null, sessionId: 's', turn: null, chatId: null })
const OPEN: Principal = { via: 'open', role: 'admin', userId: null, user: null, sessionId: null, turn: null, chatId: null }
const kenji = person('u-4')
const aiko = person('u-1')

const job = (fields: Partial<JobRecord> & { id: string }): JobRecord => ({ threadRoot: fields.id, terminalId: null, reviewOf: null, ...fields }) as JobRecord

function world(jobs: JobRecord[], runs: Record<string, RunLink> = {}, terminals: TerminalLink[] = []) {
  const getJob = (id: string) => jobs.find(entry => entry.id === id)
  useSourceLinks({
    getJob,
    runOf: id => runs[id],
    terminalOf: id => terminals.find(terminal => terminal.id === id),
    terminalOfSession: sessionId => terminals.find(terminal => terminal.sessionId === sessionId),
    liveTerminals: () => terminals,
    jobOfSession: sessionId => jobs.find(entry => entry.sessionId === sessionId),
  })
  const reads = (principal: Principal, record: JobRecord) => readsSource(principal, jobSource(record, getJob), getJob, () => null)
  const readsRun = (principal: Principal, run: RunLink) => readsSource(principal, runSource(run, getJob), getJob, () => null)
  return { getJob, reads, readsRun }
}

afterEach(() => useSourceLinks({ getJob: () => undefined, runOf: () => undefined, terminalOf: () => undefined, terminalOfSession: () => undefined, liveTerminals: () => [], jobOfSession: () => undefined }))

describe('where a job came from', () => {
  const aikoChat = job({ id: 'c1', purpose: 'chat', owner: 'u-1', sessionId: 'sess-1' })
  const kenjiChat = job({ id: 'c2', purpose: 'chat', owner: 'u-4' })

  test('a review follows its target, and a review of standalone work stays visible to admins', () => {
    const agent = job({ id: 'a1', chatId: 'c1' })
    const review = job({ id: 'r1', reviewOf: 'a1' })
    const loose = job({ id: 'a2' })
    const looseReview = job({ id: 'r2', reviewOf: 'a2' })
    const lost = job({ id: 'r3', reviewOf: 'gone' })
    const { reads } = world([aikoChat, agent, review, loose, looseReview, lost])
    expect([agent, review, loose, looseReview, lost].map(record => reads(kenji, record))).toEqual([false, false, true, true, false])
    expect([agent, review, lost].map(record => reads(aiko, record))).toEqual([true, true, false])
    expect([lost].map(record => reads(OPEN, record))).toEqual([true])
  })

  test('older runs that recorded a terminal or both a chat and a terminal must pass every one', () => {
    const terminal: TerminalLink = { id: 't1', owner: 'u-1', sessionId: 'sess-1' }
    const ordinary: TerminalLink = { id: 't2', owner: 'u-4', sessionId: null }
    const runs: Record<string, RunLink> = { onlyTerminal: { terminalId: 't1' }, both: { chatId: 'c2', terminalId: 't1' }, gone: { terminalId: 'gone' }, plain: { terminalId: 't2' } }
    const step = job({ id: 's1', workflowRunId: 'onlyTerminal', terminalId: 't1' })
    const { reads, readsRun } = world([aikoChat, kenjiChat, step], runs, [terminal, ordinary])
    expect(Object.values(runs).map(run => readsRun(kenji, run))).toEqual([false, false, false, true])
    expect(Object.values(runs).map(run => readsRun(aiko, run))).toEqual([true, false, false, true])
    expect(Object.values(runs).map(run => readsRun(OPEN, run))).toEqual([true, true, true, true])
    expect([reads(kenji, step), reads(aiko, step)]).toEqual([false, true])
    expect(reads(kenji, job({ id: 's2', workflowRunId: 'no-such-run' }))).toBe(false)
  })

  test('an older run that names two different chats is read by nobody in team mode, even their one owner, and stopping that owner still reaches it', () => {
    const kenjiOther = job({ id: 'c3', purpose: 'chat', owner: 'u-4' })
    const terminals: TerminalLink[] = [{ id: 't3', owner: 'u-4', sessionId: null, sourceChat: 'c3' }, { id: 't4', owner: 'u-4', sessionId: null, sourceChat: 'c2' }]
    const twoChats: RunLink = { chatId: 'c2', terminalId: 't3' }
    const oneChat: RunLink = { chatId: 'c2', terminalId: 't4' }
    const { getJob, readsRun } = world([aikoChat, kenjiChat, kenjiOther], {}, terminals)
    expect([readsRun(kenji, twoChats), readsRun(kenji, oneChat)]).toEqual([false, true])
    expect(readsRun(OPEN, twoChats)).toBe(true)
    expect(chatOwnersOf(runSource(twoChats, getJob), 'u-1')).toEqual(['u-4'])
  })

  test('a job tied to both a chat or review and a terminal must pass both', () => {
    const terminal: TerminalLink = { id: 't1', owner: 'u-1', sessionId: 'sess-1' }
    const agent = job({ id: 'a1', chatId: 'c2', terminalId: 't1' })
    const review = job({ id: 'r1', reviewOf: 'a3', terminalId: 't1' })
    const kenjiAgent = job({ id: 'a3', chatId: 'c2' })
    const { reads } = world([aikoChat, kenjiChat, agent, review, kenjiAgent], {}, [terminal])
    expect([reads(kenji, agent), reads(aiko, agent)]).toEqual([false, false])
    expect([reads(kenji, review), reads(aiko, review)]).toEqual([false, false])
    expect([reads(kenji, kenjiAgent), reads(OPEN, agent)]).toEqual([true, true])
    expect(reads(kenji, job({ id: 'a4', chatId: 'c2', terminalId: 'gone' }))).toBe(false)
  })

  test('work is attributed to the chats it came from, pre-team chats to the owner, and only chat-free runs count as shareable', () => {
    const legacyChat = job({ id: 'c0', purpose: 'chat', sessionId: 'sess-0' })
    const ordinary: TerminalLink = { id: 't2', owner: 'u-4', sessionId: null }
    const fromLegacy: TerminalLink = { id: 't0', owner: 'u-1', sessionId: 'sess-0' }
    const fromKenji: TerminalLink = { id: 't3', owner: 'u-4', sessionId: null, sourceChat: 'c2' }
    const runs: Record<string, RunLink> = { loose: {}, plain: { terminalId: 't2' }, resumed: { terminalId: 't3' }, chat: { chatId: 'c1' }, machine: { sourceChat: 'machine' }, both: { chatId: 'c1', terminalId: 't3' } }
    const { getJob } = world([aikoChat, kenjiChat, legacyChat, job({ id: 'turn-0', threadRoot: 'c0', purpose: 'chat' })], runs, [ordinary, fromLegacy, fromKenji])
    const owners = (source: ReturnType<typeof runSource>) => chatOwnersOf(source, 'u-1').sort()
    expect(owners(jobSource(getJob('turn-0')!, getJob))).toEqual(['u-1'])
    expect(owners(terminalSource(fromLegacy, getJob))).toEqual(['u-1'])
    expect(Object.fromEntries(Object.entries(runs).map(([name, run]) => [name, owners(runSource(run, getJob))]))).toEqual({ loose: [], plain: [], resumed: ['u-4'], chat: ['u-1'], machine: [], both: ['u-1', 'u-4'] })
    expect(Object.fromEntries(Object.entries(runs).map(([name, run]) => [name, chatFree(runSource(run, getJob))]))).toEqual({ loose: true, plain: true, resumed: false, chat: false, machine: false, both: false })
    expect(chatFree(runSource({ terminalId: 'gone' }, getJob))).toBe(false)
  })

  test('a terminal logged before this change is worked out from its session', () => {
    const { getJob } = world([aikoChat])
    expect(terminalSource({ id: 't3', owner: 'u-1', sessionId: 'sess-1' }, getJob)).toEqual({ kind: 'job', job: aikoChat, source: { kind: 'chat', root: aikoChat } })
    expect(terminalSource({ id: 't4', owner: 'u-4', sessionId: 'other' }, getJob).kind).toBe('terminal')
    expect(terminalSource({ id: 't5', owner: 'u-4', sessionId: null, sourceChat: 'machine' }, getJob).kind).toBe('machine')
  })

  test("a saved chat only narrows: a resumed terminal, a run from it and the run's steps still pass the agent's machine-only terminal", () => {
    const machineOnly: TerminalLink = { id: 't0', owner: 'u-1', sessionId: null, sourceChat: 'machine' }
    const agent = job({ id: 'a5', chatId: 'c2', sessionId: 'sess-a5', terminalId: 't0' })
    const resumed: TerminalLink = { id: 't6', owner: 'u-4', sessionId: 'sess-a5', sourceChat: 'c2' }
    const fromResumed: RunLink = { sourceChat: 'c2', terminalId: 't6' }
    const fromMachine: RunLink = { sourceChat: 'c2', terminalId: 't0' }
    const step = job({ id: 's6', workflowRunId: 'from-resumed', sourceChat: 'c2' })
    const { getJob, reads, readsRun } = world([kenjiChat, agent, step], { 'from-resumed': fromResumed }, [machineOnly, resumed])
    expect(reads(kenji, agent)).toBe(false)
    expect({
      terminal: readsSource(kenji, terminalSource(resumed, getJob), getJob, () => null),
      runFromResumed: readsRun(kenji, fromResumed),
      runFromMachine: readsRun(kenji, fromMachine),
      step: reads(kenji, step),
    }).toEqual({ terminal: false, runFromResumed: false, runFromMachine: false, step: false })
  })

  test("a run started from a terminal saves that terminal's chat, and a different chat conflicts", () => {
    world([aikoChat, kenjiChat])
    const fromAiko: TerminalLink = { id: 't1', owner: 'u-1', sessionId: 'sess-1' }
    const ordinary: TerminalLink = { id: 't2', owner: 'u-4', sessionId: null }
    expect(runStartSource(undefined, fromAiko)).toEqual({ sourceChat: 'c1' })
    expect(runStartSource(kenjiChat, fromAiko)).toBe('conflict')
    expect(runStartSource(aikoChat, fromAiko)).toEqual({ sourceChat: 'c1' })
    expect(runStartSource(kenjiChat, ordinary)).toEqual({ sourceChat: 'c2' })
    expect(runStartSource(undefined, ordinary)).toEqual({})
  })
})
