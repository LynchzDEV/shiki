import { describe, expect, test } from 'bun:test'
import { dirname, join } from 'node:path'
import { chatHome, sharedRoot } from '../server/chat-home'

describe('sharedRoot', () => {
  test('deepest folder shared by every path', () => {
    expect(sharedRoot(['/Users/me/work/a', '/Users/me/work/b/c'])).toBe('/Users/me/work')
    expect(sharedRoot(['/Users/me/work/a'])).toBe('/Users/me/work/a')
    expect(sharedRoot(['/Users/me/work', '/Users/me/other'])).toBe('/Users/me')
    expect(sharedRoot([])).toBeNull()
  })
  test('ignores relative and empty entries', () => {
    expect(sharedRoot(['/Users/me/work/a', 'relative', ''])).toBe('/Users/me/work/a')
  })
})

describe('chatHome', () => {
  const home = '/Users/me'
  test('a configured home wins', () => {
    expect(chatHome({ chatHome: '/Users/me/code' }, ['/Users/me/x'], home)).toEqual({ ok: true, path: '/Users/me/code', source: 'config' })
  })
  test('derives the shared folder of known projects', () => {
    expect(chatHome({ chatHome: null }, ['/Users/me/work/a', '/Users/me/work/b'], home)).toEqual({ ok: true, path: '/Users/me/work', source: 'derived' })
  })
  test('never answers ~: folders split across top folders use the shared root of the biggest group', () => {
    const known = ['/Users/me/Work/a/army', '/Users/me/Work/a/kchat', '/Users/me/Work/b', '/Users/me/SideProject/x', '/Users/me/SideProject/y']
    expect(chatHome({ chatHome: null }, known, home)).toEqual({ ok: true, path: '/Users/me/Work', source: 'derived' })
    expect(chatHome({ chatHome: null }, ['/Users/me/Work/a/army', '/Users/me/Work/a/kchat', '/Users/me/SideProject/x'], home)).toEqual({ ok: true, path: '/Users/me/Work/a', source: 'derived' })
  })
  test('a tie between top folders goes to the first by name', () => {
    expect(chatHome({ chatHome: null }, ['/Users/me/zeta/a', '/Users/me/alpha/b'], home)).toEqual({ ok: true, path: '/Users/me/alpha/b', source: 'derived' })
  })
  test('a configured home wins over a split guess', () => {
    expect(chatHome({ chatHome: '/Users/me/code' }, ['/Users/me/Work/a', '/Users/me/SideProject/x'], home)).toEqual({ ok: true, path: '/Users/me/code', source: 'config' })
  })
  test('no known projects is none', () => {
    expect(chatHome({ chatHome: null }, [], home)).toEqual({ ok: false, reason: 'none' })
    expect(chatHome({ chatHome: null }, ['/Users/me', '/tmp/x'], home)).toEqual({ ok: false, reason: 'none' })
  })
  test('known folders that are not absolute paths are ignored, even when they would resolve under home from here', () => {
    const above = dirname(process.cwd())
    expect(chatHome({ chatHome: null }, ['rel/a', 'rel/b'], above)).toEqual({ ok: false, reason: 'none' })
    expect(chatHome({ chatHome: null }, ['rel/a', join(above, 'work', 'a')], above)).toEqual({ ok: true, path: join(above, 'work', 'a'), source: 'derived' })
  })
  test('a configured home outside $HOME is ignored', () => {
    expect(chatHome({ chatHome: '/tmp/elsewhere' }, [], home)).toEqual({ ok: false, reason: 'none' })
  })
})

describe('chatHome in team mode', () => {
  const home = '/Users/me'
  test('is never worked out from job or terminal folders, since those hold other people’s private work', () => {
    expect(chatHome({ chatHome: null }, ['/Users/me/work/a', '/Users/me/work/b'], home, true)).toEqual({ ok: false, reason: 'none' })
  })
  test('a configured home still counts', () => {
    expect(chatHome({ chatHome: '/Users/me/code' }, ['/Users/me/work/a'], home, true)).toEqual({ ok: true, path: '/Users/me/code', source: 'config' })
  })
  test('team mode off still works it out from every known folder', () => {
    expect(chatHome({ chatHome: null }, ['/Users/me/work/a', '/Users/me/work/b'], home, false)).toEqual({ ok: true, path: '/Users/me/work', source: 'derived' })
  })
})
