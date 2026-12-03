import { expect } from 'bun:test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Elysia } from 'elysia'

import { createBotStore, type Bot } from '../../server/bots'
import type { JobRecord } from '../../server/jobs'
import type { Team } from '../../server/team'
import { initScratchGitRepo } from './scratch-git-repo'
import type { TeamApp } from './team-app'

export type Init = { cookie?: string; bearer?: string }
export const NOT_FOUND = { error: 'job not found' }

export function admitNextAsOpen(team: Team): void {
  const real = team.mode
  team.mode = () => {
    team.mode = real
    return { ...real(), on: false }
  }
}

export type Held<T> = { asked: Promise<void>; release(value: T): void; next(): Promise<T> }

export function held<T>(): Held<T> {
  let ask = () => {}
  const asked = new Promise<void>(resolve => { ask = resolve })
  let release: (value: T) => void = () => {}
  const released = new Promise<T>(resolve => { release = resolve })
  return { asked, release, next: () => { ask(); return released } }
}

export const signIn = (team: TeamApp, who: 'aiko' | 'mai') => team.signIn(`${who}@kumo.co`, who === 'aiko' ? 'long-password-1' : 'long-password-2')
export const turnOn = async (team: TeamApp) => expect((await team.call('POST', '/api/auth/on', { body: { email: 'aiko@kumo.co', password: 'long-password-1' } })).status).toBe(200)
export const local = (app: Elysia, path: string) => app.handle(new Request(`http://127.0.0.1:7777${path}`))

export async function answer(response: Response): Promise<{ status: number; body: unknown }> {
  return { status: response.status, body: await response.json() }
}

export async function settled(team: TeamApp, id: string): Promise<void> {
  const deadline = Date.now() + 8000
  while (team.team.listJobs().some(job => (job.id === id || job.threadRoot === id || job.chatId === id) && job.status === 'running')) {
    if (Date.now() > deadline) throw new Error(`${id} still running`)
    await Bun.sleep(25)
  }
}

export async function startChat(team: TeamApp, init: Init, fields: Record<string, unknown> = {}): Promise<JobRecord> {
  const response = await team.call('POST', '/api/jobs', { ...init, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi', ...fields } })
  expect(response.status).toBe(200)
  const chat = await response.json() as JobRecord
  await settled(team, chat.id)
  return chat
}

export async function gitRepo(team: TeamApp): Promise<string> {
  const repo = join(team.home, `repo-${crypto.randomUUID().slice(0, 8)}`)
  await mkdir(repo, { recursive: true })
  await initScratchGitRepo(repo)
  return repo
}

export async function saveBot(id: string, fields: Partial<Bot> = {}): Promise<void> {
  await createBotStore().save({
    id, name: id, description: '', kind: 'general', ownerId: 'u-1', presetId: null, look: { kind: 'kumo', palette: 'sky' }, engine: 'claude', model: null,
    allowedModels: [], instructions: '', starters: [], tools: { read: false, edit: false, web: false }, projects: [], roles: ['admin', 'biz'], canAsk: [],
    limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, ...fields,
  })
}

export async function pageId(team: TeamApp, init: Init, chat: string): Promise<string> {
  const deadline = Date.now() + 8000
  for (;;) {
    const rows = ((await (await team.call('GET', '/api/pages', init)).json()) as { pages: Array<{ id: string; chat: { id: string } }> }).pages
    const row = rows.find(candidate => candidate.chat.id === chat)
    if (row !== undefined) return row.id
    if (Date.now() > deadline) throw new Error(`no page for ${chat}`)
    await Bun.sleep(25)
  }
}
