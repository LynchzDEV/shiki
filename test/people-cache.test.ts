import { afterAll, beforeAll, expect, test } from 'bun:test'

type People = typeof import('../client/people')

let asked = 0
let users = [{ id: 'u-1', name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin' }]
let shell: People
let chat: People
const realFetch = globalThis.fetch

afterAll(() => { globalThis.fetch = realFetch })
beforeAll(async () => {
  globalThis.fetch = (async (input: string) => {
    if (String(input) === '/api/users') { asked++; return Response.json({ users, removed: [] }) }
    return Response.json({})
  }) as typeof fetch
  shell = await import('../client/people')
  chat = await import('../client/people.ts?chat-bundle')
})

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 400))

test('the shell and chat bundles share one people list, so one request serves both', async () => {
  expect(shell).not.toBe(chat)
  await shell.people()
  await chat.people()
  expect(asked).toBe(1)
})

test('forgetting people in one bundle makes the other fetch fresh names too', async () => {
  shell.forgetPeople()
  users = [...users, { id: 'u-9', name: 'Nora Lin', email: 'nora@kumo.co', role: 'biz' }]
  expect((await chat.people()).get('u-9')?.name).toBe('Nora Lin')
  expect(asked).toBe(2)
})

test('an unknown owner seen in one bundle refreshes the list the other bundle reads', async () => {
  users = [...users, { id: 'u-10', name: 'Omar Haddad', email: 'omar@kumo.co', role: 'dev' }]
  shell.knowOwners(['u-10'], await shell.people())
  await settle()
  expect((await chat.people()).get('u-10')?.name).toBe('Omar Haddad')
  expect(asked).toBe(3)
})

test('one window focus makes one request, however many bundles loaded the list', async () => {
  dispatchEvent(new Event('focus'))
  dispatchEvent(new Event('focus'))
  await settle()
  await shell.people()
  await chat.people()
  expect(asked).toBe(4)
})
