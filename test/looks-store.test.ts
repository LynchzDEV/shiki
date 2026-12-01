import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LooksFullError, MY_LOOKS_MAX, createLooksStore } from '../server/looks-store'
import { shapeKind, type Shape } from '../server/look-shape'

let base: string
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), 'skd-looks-')) })
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

const shapeWith = (e: number): Shape => ({ d: 'M10 10L90 10L50 90Z', f: [50, 50], e, es: 1, spec: [40, 30], parts: [] })

describe('looks store', () => {
  test('keeps each person their own list, newest first, and finds a shape by kind', async () => {
    const store = createLooksStore(base)
    const first = await store.add('admin', shapeWith(10), 'a cat')
    await store.add('admin', shapeWith(11), 'a fox')
    await store.add('user-2', shapeWith(12), 'a frog')
    expect((await store.list('admin')).map(entry => entry.prompt)).toEqual(['a fox', 'a cat'])
    expect((await store.list('user-2')).map(entry => entry.prompt)).toEqual(['a frog'])
    expect(await store.shapeOf('admin', first.kind)).toEqual(shapeWith(10))
    expect(await store.shapeOf('user-2', first.kind)).toBeNull()
    expect((await stat(join(base, 'looks', 'mine.json'))).mode & 0o777).toBe(0o600)
  })

  test('adding the same shape twice keeps one entry', async () => {
    const store = createLooksStore(base)
    await store.add('admin', shapeWith(10), 'a cat')
    await store.add('admin', shapeWith(10), 'a cat again')
    expect(await store.list('admin')).toHaveLength(1)
  })

  test(`holds at most ${MY_LOOKS_MAX}, except for one already there`, async () => {
    const store = createLooksStore(base)
    for (let index = 0; index < MY_LOOKS_MAX; index++) await store.add('admin', shapeWith(5 + index * 0.25), `look ${index}`)
    expect(store.add('admin', shapeWith(15.9), 'one more')).rejects.toBeInstanceOf(LooksFullError)
    expect((await store.add('admin', shapeWith(5), 'look 0')).kind).toBe(shapeKind(shapeWith(5)))
  })

  test('remove takes it off that person only', async () => {
    const store = createLooksStore(base)
    const { kind } = await store.add('admin', shapeWith(10), 'a cat')
    await store.add('user-2', shapeWith(10), 'a cat')
    expect(await store.remove('admin', kind)).toBe(true)
    expect(await store.remove('admin', kind)).toBe(false)
    expect(await store.list('admin')).toEqual([])
    expect(await store.list('user-2')).toHaveLength(1)
  })

  test('writes from separate store objects on the same file never lose each other', async () => {
    const { kind } = await createLooksStore(base).add('user-2', shapeWith(10), 'old')
    await Promise.all([
      createLooksStore(base).remove('user-2', kind),
      createLooksStore(base).add('admin', shapeWith(11), 'kept'),
      createLooksStore(base).add('user-3', shapeWith(12), 'also kept'),
    ])
    const store = createLooksStore(base)
    expect((await store.list('admin')).map(entry => entry.prompt)).toEqual(['kept'])
    expect((await store.list('user-3')).map(entry => entry.prompt)).toEqual(['also kept'])
    expect(await store.list('user-2')).toEqual([])
  })

  test('drops entries that no longer check out, and survives a broken file', async () => {
    const store = createLooksStore(base)
    await store.add('admin', shapeWith(10), 'a cat')
    const file = join(base, 'looks', 'mine.json')
    const saved = JSON.parse(await readFile(file, 'utf8'))
    saved.byUser.admin.push({ kind: 'c-0000000000000000', shape: shapeWith(10), prompt: 'forged', createdAt: '2026-12-01T00:00:00Z' })
    saved.byUser.admin.push({ kind: 'c-1111111111111111', shape: { ...shapeWith(10), d: '<script>' }, prompt: 'bad', createdAt: '2026-12-01T00:00:00Z' })
    await writeFile(file, JSON.stringify(saved))
    expect((await store.list('admin')).map(entry => entry.prompt)).toEqual(['a cat'])
    await writeFile(file, '{ broken')
    expect(await store.list('admin')).toEqual([])
  })
})
