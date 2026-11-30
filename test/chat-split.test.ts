import { describe, expect, test } from 'bun:test'
import { botCaption, chatDropPlan, chatOfPane, chatPaneId, groupCaption, lostPanes, paneChips, readSplit } from '../client/chat-split'

describe('chat pane ids', () => {
  test('a chat pane is chat:<id>; terminal ids are not chats', () => {
    expect(chatPaneId('c1')).toBe('chat:c1')
    expect(chatOfPane('chat:c1')).toBe('c1')
    expect(chatOfPane('t1')).toBeNull()
  })
})

describe('chatDropPlan', () => {
  test('splits a chat beside or below like a terminal', () => {
    expect(chatDropPlan('chat:b', ['chat:a'], 'right')).toEqual({ id: 'chat:b', direction: 'right' })
    expect(chatDropPlan('chat:b', ['t1'], 'bottom')).toEqual({ id: 'chat:b', direction: 'below' })
  })
  test('a fourth chat is refused, terminals do not count toward the three', () => {
    expect(chatDropPlan('chat:d', ['chat:a', 'chat:b', 'chat:c'], 'right')).toBe('full')
    expect(chatDropPlan('chat:c', ['chat:a', 't1', 'chat:b', 't2'], 'right')).toEqual({ id: 'chat:c', direction: 'right' })
    expect(chatDropPlan('t3', ['chat:a', 'chat:b', 'chat:c'], 'bottom')).toEqual({ id: 't3', direction: 'below' })
  })
  test('a chat already shown or dropped outside a zone is no split, even when full', () => {
    expect(chatDropPlan('chat:a', ['chat:a', 'chat:b', 'chat:c'], 'right')).toBeNull()
    expect(chatDropPlan('chat:d', ['chat:a', 'chat:b', 'chat:c'], null)).toBeNull()
  })
})

describe('captions', () => {
  test('bots by kind, groups by size', () => {
    expect(botCaption('general')).toBe('General')
    expect(botCaption('preset')).toBe('Preset')
    expect(botCaption('personal')).toBe('Personal')
    expect(botCaption(undefined)).toBe('Bot')
    expect(groupCaption(3)).toBe('Group · 3 bots')
    expect(groupCaption(1)).toBe('Group · 1 bot')
  })
})

describe('paneChips', () => {
  const headers = { 'chat:a': { title: 'A', caption: 'General' }, t1: { title: 'Claude', caption: 'claude', logo: '/providers/claude.svg' } }
  test('one chip per pane in order, the active one pressed', () => {
    expect(paneChips(['chat:a', 't1'], headers, 't1')).toEqual([{ id: 'chat:a', header: headers['chat:a'], active: false }, { id: 't1', header: headers.t1, active: true }])
  })
  test('no chips without a split', () => {
    expect(paneChips(['chat:a'], headers, 'chat:a')).toEqual([])
    expect(paneChips([], headers, null)).toEqual([])
  })
})

describe('readSplit', () => {
  const layout = (panels: string[]) => JSON.stringify({ grid: {}, panels: Object.fromEntries(panels.map(id => [id, { id }])) })
  test('reads a saved split with a chat pane', () => {
    expect(readSplit(layout(['chat:a', 't1']))?.panels['chat:a']).toEqual({ id: 'chat:a' })
  })
  test('ignores missing, broken, single-pane and terminal-only layouts', () => {
    expect(readSplit(null)).toBeNull()
    expect(readSplit('{not json')).toBeNull()
    expect(readSplit('null')).toBeNull()
    expect(readSplit(JSON.stringify({ panels: { 'chat:a': {} } }))).toBeNull()
    expect(readSplit(layout(['chat:a']))).toBeNull()
    expect(readSplit(layout(['t1', 't2']))).toBeNull()
  })
})

describe('lostPanes', () => {
  test('drops ended terminals and chats that no longer load', () => {
    expect(lostPanes(['chat:a', 'chat:gone', 't1', 't-ended'], ['t1'], ['a'])).toEqual(['chat:gone', 't-ended'])
  })
  test('keeps every chat when the chat list could not be read', () => {
    expect(lostPanes(['chat:a', 't1'], ['t1'], null)).toEqual([])
  })
})
