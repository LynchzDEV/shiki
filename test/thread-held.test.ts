import { describe, expect, test } from 'bun:test'

import type { ThreadMessage } from '../client/chat-view'
import { haveParam, heldChats, takeThread, type HeldThread, type ThreadTurn } from '../client/thread-held'

const prompt = (jobId: string, text = `ask ${jobId}`): ThreadMessage => ({ role: 'user', kind: 'prompt', jobId, ts: 1, text })
const said = (jobId: string, text = `answer ${jobId}`): ThreadMessage => ({ role: 'assistant', kind: 'text', jobId, text })
const turn = (id: string, settled = true): ThreadTurn => ({ id, rev: `rev${id}`, settled })

describe('thread held between refreshes', () => {
  test('haveParam counts only leading settled turns', () => {
    const held: HeldThread = { root: 'c1', turns: [turn('t1'), turn('t2'), turn('t3', false)], messages: [[prompt('t1')], [prompt('t2')], [prompt('t3')]] }
    expect(haveParam(held, 'c1')).toBe('2.revt2')
  })

  test('haveParam is null for another chat or nothing held', () => {
    const held: HeldThread = { root: 'c1', turns: [turn('t1')], messages: [[prompt('t1')]] }
    expect(haveParam(held, 'c2')).toBeNull()
    expect(haveParam(null, 'c1')).toBeNull()
    expect(haveParam({ ...held, turns: [turn('t1', false)] }, 'c1')).toBeNull()
  })

  test('takeThread without turns holds nothing and passes messages through', () => {
    const messages = [prompt('t1'), said('t1')]
    expect(takeThread(null, 'c1', { messages })).toEqual({ held: null, messages })
    expect(takeThread(null, 'c1', { messages: 'nope' })).toEqual({ held: null, messages: [] })
  })

  test('takeThread keeps a full answer in the order it came', () => {
    const messages = [prompt('t1'), said('t1'), prompt('t2'), said('t2')]
    const taken = takeThread(null, 'c1', { messages, turns: [turn('t1'), turn('t2')], from: 0 })
    expect(taken?.messages).toEqual(messages)
    expect(taken?.held).toEqual({ root: 'c1', turns: [turn('t1'), turn('t2')], messages: [[prompt('t1'), said('t1')], [prompt('t2'), said('t2')]] })
  })

  test('takeThread appends new turns to the held prefix', () => {
    const held: HeldThread = { root: 'c1', turns: [turn('t1'), turn('t2')], messages: [[prompt('t1'), said('t1')], [prompt('t2'), said('t2')]] }
    const taken = takeThread(held, 'c1', { messages: [prompt('t3'), said('t3')], turns: [turn('t1'), turn('t2'), turn('t3')], from: 2 })
    expect(taken?.messages).toEqual([prompt('t1'), said('t1'), prompt('t2'), said('t2'), prompt('t3'), said('t3')])
    expect(taken?.held?.turns).toEqual([turn('t1'), turn('t2'), turn('t3')])
  })

  test('takeThread replaces a running turn', () => {
    const held: HeldThread = { root: 'c1', turns: [turn('t1'), turn('t2', false)], messages: [[prompt('t1'), said('t1')], [prompt('t2')]] }
    const taken = takeThread(held, 'c1', { messages: [prompt('t2'), said('t2', 'now done')], turns: [turn('t1'), turn('t2')], from: 1 })
    expect(taken?.messages).toEqual([prompt('t1'), said('t1'), prompt('t2'), said('t2', 'now done')])
    expect(taken?.held?.messages).toEqual([[prompt('t1'), said('t1')], [prompt('t2'), said('t2', 'now done')]])
  })

  test('takeThread asks for a full load when it holds too little', () => {
    const held: HeldThread = { root: 'c1', turns: [turn('t1')], messages: [[prompt('t1')]] }
    expect(takeThread(held, 'c1', { messages: [], turns: [turn('t1'), turn('t2'), turn('t3')], from: 3 })).toBeNull()
    expect(takeThread(held, 'c2', { messages: [], turns: [turn('t1')], from: 1 })).toBeNull()
    expect(takeThread(null, 'c1', { messages: [], turns: [turn('t1')], from: 1 })).toBeNull()
  })
})

describe('threads held for recent chats', () => {
  const heldFor = (root: string): HeldThread => ({ root, turns: [turn(`${root}-t1`)], messages: [[prompt(`${root}-t1`)]] })

  test('the least recently opened chat is let go past the limit, and keeping a chat again makes it recent', () => {
    const recent = heldChats(2)
    recent.keep(heldFor('a'))
    recent.keep(heldFor('b'))
    recent.keep(heldFor('a'))
    recent.keep(heldFor('c'))
    expect([recent.get('a')?.root, recent.get('b'), recent.get('c')?.root]).toEqual(['a', null, 'c'])
  })

  test('a dropped chat holds nothing', () => {
    const recent = heldChats(2)
    recent.keep(heldFor('a'))
    recent.drop('a')
    expect(recent.get('a')).toBeNull()
  })
})
