import { expect, test } from 'bun:test'

import { adminLink } from '../client/viewer'

const refused = (path: string, terminal = false): boolean => adminLink(new URL(`http://127.0.0.1:7777${path}`), terminal)

test('every address that opens an admin screen is refused for members', () => {
  for (const path of ['/?screen=studio', '/?screen=users', '/?screen=tools-access', '/#tools-access', '/#queue', '/?plugin=auth', '/?job=j-1']) expect(refused(path), path).toBe(true)
})

test('chats, bots and the home page stay open, and terminals follow the terminal switch', () => {
  for (const path of ['/', '/?chat=c-1', '/?screen=bots', '/#bots']) expect(refused(path), path).toBe(false)
  expect(refused('/?terminal=t1')).toBe(true)
  expect(refused('/?terminal=t1', true)).toBe(false)
})
