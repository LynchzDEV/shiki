import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { mostGuardedMode } from '../server/chat-bridge-core'
import { createChatQueue } from '../server/chat-queue'

let dir: string
let path: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mc-chat-queue-'))
  path = join(dir, 'nested', 'chat-queue.json')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('createChatQueue', () => {
  test('an empty or missing file is an empty queue', () => {
    const queue = createChatQueue(path)
    expect(queue.list('c1')).toEqual([])
    expect(queue.chats()).toEqual([])
  })

  test('a queued mode survives a new instance and a bypass, settings or unknown mode on disk is dropped, keeping the message', async () => {
    const queue = createChatQueue(path)
    await queue.add('c1', 'first', undefined, 'plan')
    await queue.add('c1', 'second')
    expect(createChatQueue(path).list('c1').map(item => item.mode)).toEqual(['plan', undefined])
    await mkdir(join(dir, 'other'))
    const tampered = join(dir, 'other', 'chat-queue.json')
    await writeFile(tampered, JSON.stringify({ items: ['bypass', 'settings', 'yolo', 'ask'].map((mode, index) => ({ id: `x${index}`, chatId: 'c1', text: mode, queuedAt: 1, mode })) }))
    expect(createChatQueue(tampered).list('c1').map(item => [item.text, item.mode])).toEqual([['bypass', undefined], ['settings', undefined], ['yolo', undefined], ['ask', 'ask']])
  })

  test('a message sent to the running reply is marked live and stays so in a new instance', async () => {
    const queue = createChatQueue(path)
    const sent = await queue.add('c1', 'also this', 'u1', undefined, undefined, true)
    await queue.add('c1', 'later')
    expect(sent.live).toBe(true)
    expect(createChatQueue(path).list('c1').map(item => [item.text, item.live])).toEqual([['also this', true], ['later', undefined]])
  })

  test('the most guarded mode is plan, then ask, then acceptEdits, and settings or bypass count as none', () => {
    expect(mostGuardedMode(['acceptEdits', 'plan', 'ask'])).toBe('plan')
    expect(mostGuardedMode(['acceptEdits', 'ask', undefined])).toBe('ask')
    expect(mostGuardedMode(['bypass', 'acceptEdits', 'settings'])).toBe('acceptEdits')
    expect(mostGuardedMode(['bypass', 'settings', undefined])).toBeUndefined()
    expect(mostGuardedMode([])).toBeUndefined()
  })

  test('added messages are listed per chat in order and survive a new instance on the same file', async () => {
    const queue = createChatQueue(path)
    const first = await queue.add('c1', 'first')
    const second = await queue.add('c1', 'second')
    await queue.add('c2', 'other')
    expect(first.chatId).toBe('c1')
    expect(first.text).toBe('first')
    expect(typeof first.id).toBe('string')
    expect(typeof first.queuedAt).toBe('number')
    expect(first.id).not.toBe(second.id)
    const reloaded = createChatQueue(path)
    expect(reloaded.list('c1').map((item) => item.text)).toEqual(['first', 'second'])
    expect(reloaded.chats().sort()).toEqual(['c1', 'c2'])
    expect(JSON.parse(await readFile(path, 'utf8')).items).toHaveLength(3)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  test('take removes and returns every message of one chat', async () => {
    const queue = createChatQueue(path)
    await queue.add('c1', 'first')
    await queue.add('c2', 'other')
    await queue.add('c1', 'second')
    expect((await queue.take('c1')).map((item) => item.text)).toEqual(['first', 'second'])
    expect(queue.list('c1')).toEqual([])
    expect(await queue.take('c1')).toEqual([])
    expect(createChatQueue(path).chats()).toEqual(['c2'])
  })

  test('restore puts taken messages back ahead of newer ones', async () => {
    const queue = createChatQueue(path)
    await queue.add('c1', 'first')
    const taken = await queue.take('c1')
    await queue.add('c1', 'newer')
    await queue.restore('c1', taken)
    expect(createChatQueue(path).list('c1').map((item) => item.text)).toEqual(['first', 'newer'])
  })

  test('remove deletes one message of that chat only', async () => {
    const queue = createChatQueue(path)
    const item = await queue.add('c1', 'first')
    await queue.add('c1', 'second')
    expect(await queue.remove('c2', item.id)).toBe(false)
    expect(await queue.remove('c1', item.id)).toBe(true)
    expect(await queue.remove('c1', item.id)).toBe(false)
    expect(createChatQueue(path).list('c1').map((entry) => entry.text)).toEqual(['second'])
  })

  test('a corrupt file or malformed items are ignored', async () => {
    await Bun.write(path, '{not json')
    expect(createChatQueue(path).list('c1')).toEqual([])
    await Bun.write(path, JSON.stringify({ items: [{ id: 'a', chatId: 'c1', text: 'ok', queuedAt: 1 }, { id: 2 }, null] }))
    expect(createChatQueue(path).list('c1').map((item) => item.text)).toEqual(['ok'])
  })
})
