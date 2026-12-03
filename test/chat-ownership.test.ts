import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, readdir, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { shownDropName } from '../server/drop-name'
import { Elysia } from 'elysia'
import { createBotStore } from '../server/bots'
import { createJobManager, type JobRecord } from '../server/jobs'
import { jobsRoutes } from '../server/routes/jobs'
import { decideTool, type ToolGuard } from '../server/tool-guard'
import { turnToken } from '../server/turn-tokens'
import { initScratchGitRepo } from './support/scratch-git-repo'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

type Init = { cookie?: string; bearer?: string }
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

const aiko = (team: TeamApp) => team.signIn('aiko@kumo.co', 'long-password-1')
const mai = (team: TeamApp) => team.signIn('mai@kumo.co', 'long-password-2')

async function startChat(team: TeamApp, init: Init, body: Record<string, unknown> = {}): Promise<JobRecord> {
  const response = await team.call('POST', '/api/jobs', { ...init, body: { purpose: 'chat', engine: 'claude', cwd: team.home, prompt: 'hi', ...body } })
  expect(response.status).toBe(200)
  return await response.json() as JobRecord
}

async function jobsOf(team: TeamApp, init: Init): Promise<JobRecord[]> {
  return ((await (await team.call('GET', '/api/jobs', init)).json()) as { jobs: JobRecord[] }).jobs
}

async function settled(team: TeamApp, id: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const jobs = team.team.listJobs().filter(job => job.id === id || job.threadRoot === id)
    if (jobs.every(job => job.status !== 'running')) return
    await Bun.sleep(25)
  }
  throw new Error('chat still running')
}

async function makeBot(team: TeamApp, extra: Record<string, unknown> = {}): Promise<string> {
  const body = {
    name: 'Helper', description: '', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [], instructions: '',
    starters: [], projects: [], roles: ['biz'], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, kind: 'general', tools: { read: true, edit: false, web: false }, ...extra,
  }
  const response = await team.call('POST', '/api/bots', { bearer: team.bearer, body })
  expect(response.status).toBe(200)
  return ((await response.json()) as { bot: { id: string } }).bot.id
}

function imageForm(name: string, bytes: Uint8Array, type: string): FormData {
  const form = new FormData()
  form.append('file', new File([bytes], name, { type }))
  return form
}

describe('chats belong to a person', () => {
  test('old chats belong to the first admin', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {})
    expect(chat.owner).toBeUndefined()
    await team.team.setMode({ on: true, firstAdmin: 'u-1' }, 'cli')
    const listed = (await jobsOf(team, { bearer: team.bearer })).find(job => job.id === chat.id)
    expect(listed?.owner).toBe('u-1')
  })

  test("a biz user cannot read the admin's chat", async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await aiko(team) })
    const cookie = await mai(team)
    for (const path of ['thread', 'stream', 'log', 'export.md', 'images/0', 'activity', 'commands', 'queue']) {
      const response = await team.call('GET', `/api/jobs/${chat.id}/${path}`, { cookie })
      expect({ path, status: response.status }).toEqual({ path, status: 404 })
      expect(await response.json()).toEqual({ error: 'job not found' })
    }
  })

  test("a member's job list holds only their own chats", async () => {
    const team = await teamApp()
    const aikoChat = await startChat(team, { cookie: await aiko(team) })
    const cookie = await mai(team)
    const maiChat = await startChat(team, { cookie })
    const ids = (await jobsOf(team, { cookie })).map(job => job.id)
    expect(ids).toContain(maiChat.id)
    expect(ids).not.toContain(aikoChat.id)
    const all = await jobsOf(team, { bearer: team.bearer })
    expect(all.find(job => job.id === maiChat.id)).toBeUndefined()
    expect(all.find(job => job.id === aikoChat.id)?.owner).toBe('u-1')
  })

  test("an admin can't read someone else's chat", async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await mai(team) })
    await settled(team, chat.id)
    for (const init of [{ cookie: await aiko(team) }, { cookie: await team.signIn('kenji@kumo.co', 'long-password-4') }, { bearer: team.bearer }]) {
      for (const path of ['thread', 'stream', 'log', 'export.md', 'activity', 'commands', 'queue']) {
        const response = await team.call('GET', `/api/jobs/${chat.id}/${path}`, init)
        expect({ path, status: response.status, body: await response.json() }).toEqual({ path, status: 404, body: { error: 'job not found' } })
      }
    }
    expect((await team.call('GET', `/api/jobs/${chat.id}/thread`, { cookie: await mai(team) })).status).toBe(200)
  })

  async function turnOnlyAgent(team: TeamApp, owner: Init, chatTurn: string, label: string): Promise<JobRecord> {
    const repo = join(team.home, `repo-${label}`)
    await mkdir(repo)
    await initScratchGitRepo(repo)
    const created = await team.call('POST', '/api/jobs', { ...owner, body: { engine: 'claude', cwd: repo, prompt: 'p', label, chatTurn } })
    expect(created.status).toBe(200)
    return await created.json() as JobRecord
  }

  test("an agent that names only a chat turn stays that chat's: another admin can't list, read or stream it", async () => {
    const team = await teamApp()
    const owner = { cookie: await aiko(team) }
    const chat = await startChat(team, owner)
    await settled(team, chat.id)
    const agent = await turnOnlyAgent(team, owner, chat.id, 'OKAPI-TURN-ONLY')
    await settled(team, agent.id)
    const kenji = { cookie: await team.signIn('kenji@kumo.co', 'long-password-4') }
    const listed = await (await team.call('GET', '/api/jobs', kenji)).text()
    expect(listed).not.toContain(agent.id)
    expect(listed).not.toContain('OKAPI')
    for (const path of ['log', 'stream', 'activity', 'thread']) {
      const response = await team.call('GET', `/api/jobs/${agent.id}/${path}`, kenji)
      expect({ path, status: response.status, body: await response.json() }).toEqual({ path, status: 404, body: { error: 'job not found' } })
    }
    expect((await jobsOf(team, owner)).map(job => job.id)).toContain(agent.id)
    expect((await team.call('GET', `/api/jobs/${agent.id}/log`, owner)).status).toBe(200)
  })

  test("naming a chat turn the creator can't read refuses the job with the same 404 as a missing turn", async () => {
    const team = await teamApp()
    const owner = { cookie: await aiko(team) }
    const chat = await startChat(team, owner)
    await settled(team, chat.id)
    const agent = await turnOnlyAgent(team, owner, chat.id, 'turn-only')
    await settled(team, agent.id)
    const kenji = { cookie: await team.signIn('kenji@kumo.co', 'long-password-4') }
    const before = team.team.listJobs().length
    const answers = await Promise.all([chat.id, agent.id, 'no-such-turn'].map(async chatTurn => {
      const response = await team.call('POST', '/api/jobs', { ...kenji, body: { engine: 'claude', cwd: agent.cwd, prompt: 'p', label: 'x', chatTurn } })
      return [response.status, await response.json()]
    }))
    expect(answers).toEqual([[404, { error: 'job not found' }], [404, { error: 'job not found' }], [404, { error: 'job not found' }]])
    expect(team.team.listJobs()).toHaveLength(before)
  })

  test("an agent whose chat turn no longer exists is readable by nobody in team mode, and an admin can still stop it by id", async () => {
    const team = await teamApp()
    const owner = { cookie: await aiko(team) }
    const chat = await startChat(team, owner)
    await settled(team, chat.id)
    const hold = join(team.home, 'hold.sh')
    await writeFile(hold, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 })
    process.env.SKD_FAKE_ENGINE_CMD = hold
    try {
      const agent = await turnOnlyAgent(team, owner, chat.id, 'TAPIR-GONE-TURN')
      Object.assign(team.team.getJob(agent.id)!, { chatTurn: 'gone-turn' })
      const kenji = { cookie: await team.signIn('kenji@kumo.co', 'long-password-4') }
      for (const init of [owner, kenji, { bearer: team.bearer }]) {
        expect(await (await team.call('GET', '/api/jobs', init)).text()).not.toContain(agent.id)
        expect((await team.call('GET', `/api/jobs/${agent.id}/log`, init)).status).toBe(404)
      }
      expect(team.team.getJob(agent.id)?.status).toBe('running')
      const stopped = await team.call('POST', `/api/jobs/${agent.id}/kill`, kenji)
      expect({ status: stopped.status, body: await stopped.json() }).toEqual({ status: 200, body: { ok: true } })
      await settled(team, agent.id)
      expect(team.team.getJob(agent.id)?.status).not.toBe('running')
    } finally {
      delete process.env.SKD_FAKE_ENGINE_CMD
    }
  })

  test("an admin cannot reply in someone else's chat", async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await mai(team) })
    await settled(team, chat.id)
    for (const init of [{ cookie: await aiko(team) }, { bearer: team.bearer }]) {
      const reply = await team.call('POST', `/api/jobs/${chat.id}/reply`, { ...init, body: { message: 'hello' } })
      expect({ status: reply.status, body: await reply.json() }).toEqual({ status: 404, body: { error: 'job not found' } })
    }
    const rename = await team.call('PATCH', `/api/jobs/${chat.id}`, { bearer: team.bearer, body: { label: 'Mine now' } })
    expect(rename.status).toBe(404)
    const permission = await team.call('POST', `/api/jobs/${chat.id}/permission`, { bearer: team.bearer, body: { id: 'x', allow: true } })
    expect(permission.status).toBe(404)
  })

  test("an admin can stop someone else's turn", async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await mai(team) }, { prompt: 'fixture:slow' })
    const kill = await team.call('POST', `/api/jobs/${chat.id}/kill`, { cookie: await aiko(team) })
    expect(kill.status).toBe(200)
  })

  test('members start only bot chats', async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const agent = await team.call('POST', '/api/jobs', { cookie, body: { purpose: 'agent', engine: 'claude', cwd: team.home, prompt: 'build', label: 'Build' } })
    expect(agent.status).toBe(403)
    expect(await agent.json()).toEqual({ error: 'Admins only.' })
    const linked = await team.call('POST', '/api/jobs', { cookie, body: { purpose: 'chat', engine: 'claude', prompt: 'hi', terminalId: 't-1' } })
    expect(linked.status).toBe(403)
    const bot = await makeBot(team)
    const chat = await startChat(team, { cookie }, { bot, owner: 'u-1' })
    expect(chat.owner).toBe('u-2')
  })

  test('a member chat ignores the body folder, engine and worktree', async () => {
    const team = await teamApp()
    const outside = join(team.home, 'elsewhere')
    await mkdir(outside)
    const chat = await startChat(team, { cookie: await mai(team) }, { engine: 'glm', cwd: outside, worktree: true, edit: true, project: outside })
    expect(chat.cwd).toBe(team.home)
    expect(chat.engine).toBe('claude')
    expect(chat.project ?? null).toBeNull()
    expect(chat.worktree ?? false).toBe(false)
  })

  test('chat files need a chat the member owns', async () => {
    const team = await teamApp()
    const project = join(team.home, 'site')
    await mkdir(join(project, '.git'), { recursive: true })
    await writeFile(join(project, 'index.html'), '<p>hi</p>')
    const made = await team.call('POST', '/api/projects', { bearer: team.bearer, body: { name: 'Site', description: '', repos: [project] } })
    expect(made.status).toBe(200)
    const { project: { id } } = await made.json() as { project: { id: string } }
    expect((await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'biz', readProjects: [id] } })).status).toBe(200)
    const bot = await makeBot(team, { projects: [id] })
    const cookie = await mai(team)
    const home = await team.call('GET', '/api/chat/files', { cookie })
    expect(home.status).toBe(403)
    expect(await home.json()).toEqual({ error: 'Admins only.' })
    const chat = await startChat(team, { cookie }, { bot })
    expect(chat.project).toBe(project)
    const files = await team.call('GET', `/api/chat/files?root=${chat.id}`, { cookie })
    expect(files.status).toBe(200)
    expect(((await files.json()) as { files: Array<string | { path: string }> }).files.map(file => typeof file === 'string' ? file : file.path)).toContain('index.html')
    const aikoChat = await startChat(team, { cookie: await aiko(team) })
    expect((await team.call('GET', `/api/chat/files?root=${aikoChat.id}`, { cookie })).status).toBe(404)
  })

  test("a member's chat with no project lists no files", async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const chat = await startChat(team, { cookie })
    const response = await team.call('GET', `/api/chat/files?root=${chat.id}`, { cookie })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ files: [] })
  })

  test('a member cannot point a chat at another folder', async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const chat = await startChat(team, { cookie })
    await settled(team, chat.id)
    const moved = await team.call('PATCH', `/api/jobs/${chat.id}`, { cookie, body: { project: '/home/x' } })
    expect(moved.status).toBe(403)
    expect(await moved.json()).toEqual({ error: 'Admins only.' })
    const renamed = await team.call('PATCH', `/api/jobs/${chat.id}`, { cookie, body: { label: 'New title' } })
    expect(renamed.status).toBe(200)
  })

  test('a member uploads a chat image to their own folder', async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const saved = await team.call('POST', '/api/chat/drops', { cookie, body: imageForm('photo.png', PNG, 'image/png') })
    expect(saved.status).toBe(200)
    const { path } = await saved.json() as { path: string }
    expect(path.startsWith(`${join(team.dir, 'drops', 'u-2')}/`)).toBe(true)
    const big = await team.call('POST', '/api/chat/drops', { cookie, body: imageForm('huge.png', new Uint8Array([...PNG, ...new Uint8Array(4 * 1024 * 1024)]), 'image/png') })
    expect(big.status).toBe(413)
    const admin = await team.call('POST', '/api/chat/drops', { bearer: team.bearer, body: imageForm('shot.png', PNG, 'image/png') })
    expect(((await admin.json()) as { path: string }).path.startsWith(`${join(team.dir, 'drops', 'admin')}/`)).toBe(true)
  })

  test('a member file with a very long name or no name is saved, not a server error', async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    for (const name of [`${'x'.repeat(300)}.pdf`, '']) {
      const saved = await team.call('POST', '/api/chat/drops', { cookie, body: imageForm(name, new TextEncoder().encode('%PDF-1.7'), 'application/pdf') })
      expect(saved.status).toBe(200)
      expect(((await saved.json()) as { path: string }).path.startsWith(`${join(team.dir, 'drops', 'u-2')}/`)).toBe(true)
    }
  })

  const MB = 1024 * 1024
  const pdfOf = (bytes: number) => imageForm('big.pdf', new Uint8Array(bytes), 'application/pdf')
  async function oldDrop(folder: string, name: string, bytes: number, hoursAgo: number): Promise<void> {
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, name), '')
    await truncate(join(folder, name), bytes)
    const at = new Date(Date.now() - hoursAgo * 3_600_000)
    await utimes(join(folder, name), at, at)
  }

  const shownNames = async (folder: string) => (await readdir(folder)).map(name => shownDropName(join(folder, name))).sort()

  test('a member file over 25 MB is refused, and an admin file that size is not', async () => {
    const team = await teamApp()
    const refused = await team.call('POST', '/api/chat/drops', { cookie: await mai(team), body: pdfOf(25 * MB + 1) })
    expect(refused.status).toBe(413)
    expect(await refused.json()).toEqual({ error: 'That file is over 25 MB.' })
    expect((await team.call('POST', '/api/chat/drops', { bearer: team.bearer, body: pdfOf(25 * MB + 1) })).status).toBe(200)
  })

  test("a member upload that would pass 500 MB deletes that person's oldest drops first, and never an admin's", async () => {
    const team = await teamApp()
    const folder = join(team.dir, 'drops', 'u-2')
    await oldDrop(folder, 'oldest.bin', 300 * MB, 3)
    await oldDrop(folder, 'older.bin', 199 * MB, 2)
    await oldDrop(folder, 'old.bin', MB / 2, 1)
    await oldDrop(join(team.dir, 'drops', 'admin'), 'huge.bin', 600 * MB, 3)
    const saved = await team.call('POST', '/api/chat/drops', { cookie: await mai(team), body: pdfOf(MB) })
    expect(saved.status).toBe(200)
    expect(await shownNames(folder)).toEqual(['big.pdf', 'old.bin', 'older.bin'])
    expect((await team.call('POST', '/api/chat/drops', { bearer: team.bearer, body: pdfOf(MB) })).status).toBe(200)
    expect(await readdir(join(team.dir, 'drops', 'admin'))).toContain('huge.bin')
  })

  test("pruning a member's drops passes over folders inside them", async () => {
    const team = await teamApp()
    const folder = join(team.dir, 'drops', 'u-2')
    await oldDrop(join(folder, 'inner'), 'kept.bin', MB, 5)
    const ago = new Date(Date.now() - 4 * 3_600_000)
    await utimes(join(folder, 'inner'), ago, ago)
    await oldDrop(folder, 'oldest.bin', 300 * MB, 3)
    await oldDrop(folder, 'older.bin', 199 * MB + MB / 2, 2)
    expect((await team.call('POST', '/api/chat/drops', { cookie: await mai(team), body: pdfOf(MB) })).status).toBe(200)
    expect(await shownNames(folder)).toEqual(['big.pdf', 'inner', 'older.bin'])
    expect(await readdir(join(folder, 'inner'))).toEqual(['kept.bin'])
  })

  test("a member's drops folder that is a link is never pruned through", async () => {
    const team = await teamApp()
    const elsewhere = join(team.dir, 'elsewhere')
    await oldDrop(elsewhere, 'someone-elses.bin', 499 * MB + MB / 2, 3)
    await mkdir(join(team.dir, 'drops'), { recursive: true })
    await symlink(elsewhere, join(team.dir, 'drops', 'u-2'))
    await team.call('POST', '/api/chat/drops', { cookie: await mai(team), body: pdfOf(MB) })
    expect(await readdir(elsewhere)).toContain('someone-elses.bin')
  })

  test('two member uploads at once still stay within 500 MB together', async () => {
    const team = await teamApp()
    const folder = join(team.dir, 'drops', 'u-2')
    await oldDrop(folder, 'oldest.bin', 250 * MB, 3)
    await oldDrop(folder, 'older.bin', 249 * MB, 2)
    const cookie = await mai(team)
    const both = await Promise.all([team.call('POST', '/api/chat/drops', { cookie, body: pdfOf(MB) }), team.call('POST', '/api/chat/drops', { cookie, body: pdfOf(MB) })])
    expect(both.map(response => response.status)).toEqual([200, 200])
    expect(await readdir(folder)).not.toContain('oldest.bin')
  })

  test("a Dev's terminal drops go to their own folder and count toward the same 500 MB", async () => {
    const team = await teamApp()
    await team.call('PUT', '/api/policy', { bearer: team.bearer, body: { role: 'dev', tool: 'terminal', access: 'allowed' } })
    const ravi = await team.signIn('ravi@kumo.co', 'long-password-3')
    const folder = join(team.dir, 'drops', 'u-3')
    await oldDrop(folder, 'chat-old.bin', 499 * MB + MB / 2, 2)
    const saved = await team.call('POST', '/api/terminals/drops', { cookie: ravi, body: pdfOf(MB) })
    expect(saved.status).toBe(200)
    const { path } = await saved.json() as { path: string }
    expect(dirname(path)).toBe(folder)
    expect(await readdir(folder)).toEqual([basename(path)])
    expect(shownDropName(path)).toBe('big.pdf')
    expect((await team.call('POST', '/api/terminals/drops', { cookie: ravi, body: pdfOf(26 * MB) })).status).toBe(200)
  })

  test('a chat image whose drop was deleted answers 404, even after a new file with that name is dropped', async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const shot = () => team.call('POST', '/api/chat/drops', { cookie, body: imageForm('shot.png', PNG, 'image/png') })
    const { path } = await (await shot()).json() as { path: string }
    const chat = await startChat(team, { cookie }, { images: [{ path }] })
    await settled(team, chat.id)
    const thread = await (await team.call('GET', `/api/jobs/${chat.id}/thread`, { cookie })).json() as { messages: Array<{ images?: string[] }> }
    expect(thread.messages.find(message => message.images !== undefined)?.images).toEqual(['shot.png'])
    const shown = await team.call('GET', `/api/jobs/${chat.id}/images/0`, { cookie })
    expect(shown.status).toBe(200)
    expect(shown.headers.get('x-content-type-options')).toBe('nosniff')
    await utimes(path, new Date(Date.now() - 7_200_000), new Date(Date.now() - 7_200_000))
    await oldDrop(join(team.dir, 'drops', 'u-2'), 'filler.bin', 500 * MB - 1000, 1)
    expect((await team.call('POST', '/api/chat/drops', { cookie, body: pdfOf(MB) })).status).toBe(200)
    expect((await team.call('GET', `/api/jobs/${chat.id}/images/0`, { cookie })).status).toBe(404)
    expect((await shot()).status).toBe(200)
    expect((await team.call('GET', `/api/jobs/${chat.id}/images/0`, { cookie })).status).toBe(404)
  })

  test('a member attaches a PDF: it lands in their own drops, and only their chats may read it', async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const pdf = new TextEncoder().encode('%PDF-1.7\n%\xe2\xe3\n1 0 obj\n<<>>\nendobj\n')
    const saved = await team.call('POST', '/api/chat/drops', { cookie, body: imageForm('brief.pdf', pdf, 'application/pdf') })
    expect(saved.status).toBe(200)
    const { path } = await saved.json() as { path: string }
    expect(path.startsWith(`${join(team.dir, 'drops', 'u-2')}/`)).toBe(true)
    const foreign = join(team.dir, 'drops', 'u-5')
    await mkdir(foreign, { recursive: true })
    await writeFile(join(foreign, 'other.pdf'), pdf)
    const reader = await makeBot(team, { kind: 'preset', name: 'Reader' })
    await startChat(team, { cookie }, { bot: reader, prompt: `summarise ${path}` })
    const guard = team.resolved.find(entry => entry.params.prompt?.includes(`summarise ${path}`))!.params.toolGuard as ToolGuard
    expect((await decideTool(guard, 'Read', { file_path: path })).decision).toBe('allow')
    expect((await decideTool(guard, 'Read', { file_path: join(foreign, 'other.pdf') })).decision).toBe('deny')
  })

  test('a member sends their uploaded image as a quoted path in a legacy Codex chat', async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const saved = await team.call('POST', '/api/chat/drops', { cookie, body: imageForm('screen shot.png', PNG, 'image/png') })
    expect(saved.status).toBe(200)
    const { path } = await saved.json() as { path: string }

    const rootDone = Promise.withResolvers<JobRecord>()
    const replyDone = Promise.withResolvers<JobRecord>()
    const manager = createJobManager({ onJobSettled: job => {
      const done = job.parentJobId === null ? rootDone : replyDone
      done.resolve(job)
    } })
    const resolver = () => ({ cmd: 'echo', args: ['{"type":"thread.started","thread_id":"codex-session"}'], env: {} })
    const created = await manager.createJob({ purpose: 'chat', engine: 'codex', cwd: team.home, label: 'Legacy chat', prompt: 'hi', owner: 'u-2' }, resolver)
    if (!created.ok) throw new Error(created.error)
    const { id } = created.job
    expect(await rootDone.promise).toMatchObject({ sessionId: 'codex-session' })
    const app = new Elysia().use(jobsRoutes(manager, resolver))
    const reply = await app.handle(new Request(`http://localhost/api/jobs/${id}/reply`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ message: '', images: [{ path }] }),
    }))
    expect(reply.status).toBe(200)
    const turn = await reply.json() as JobRecord
    expect(turn).toMatchObject({ engine: 'codex', owner: 'u-2', prompt: `'${path}'` })
    await replyDone.promise
  })

  test("a member's chat refuses an image path from another person's drops", async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const chat = await startChat(team, { cookie })
    await settled(team, chat.id)
    const foreign = join(team.dir, 'drops', 'u-5')
    await mkdir(foreign, { recursive: true })
    await writeFile(join(foreign, '0a1b2c3d-photo.png'), PNG)
    const refused = await team.call('POST', `/api/jobs/${chat.id}/reply`, { cookie, body: { message: 'look', images: [{ path: join(foreign, '0a1b2c3d-photo.png') }] } })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'Image photo.png cannot be sent: attach it again' })
    const own = ((await (await team.call('POST', '/api/chat/drops', { cookie, body: imageForm('mine.png', PNG, 'image/png') })).json()) as { path: string }).path
    const accepted = await team.call('POST', `/api/jobs/${chat.id}/reply`, { cookie, body: { message: 'look', images: [{ path: own }] } })
    expect(accepted.status).toBe(200)
  })

  test("a member's queued reply refuses an image path from another person's drops", async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const foreign = join(team.dir, 'drops', 'u-5', '0a1b2c3d-photo.png')
    await mkdir(dirname(foreign), { recursive: true })
    await writeFile(foreign, PNG)
    const own = ((await (await team.call('POST', '/api/chat/drops', { cookie, body: imageForm('mine.png', PNG, 'image/png') })).json()) as { path: string }).path
    const running = await startChat(team, { cookie }, { prompt: 'fixture:slow' })
    const queuedReply = (path: string) => team.call('POST', `/api/jobs/${running.id}/reply`, { cookie, body: { message: '', images: [{ path }] } })
    const refused = await queuedReply(foreign)
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'Image photo.png cannot be sent: attach it again' })
    const accepted = await queuedReply(own)
    expect(accepted.status).toBe(202)
    expect(await accepted.json()).toMatchObject({ item: { text: own } })
    await team.call('POST', `/api/jobs/${running.id}/kill`, { bearer: team.bearer })
  })

  test("a member's new chat with a Codex bot refuses an image path from another person's drops", async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const foreign = join(team.dir, 'drops', 'u-5', '0a1b2c3d-photo.png')
    await mkdir(dirname(foreign), { recursive: true })
    await writeFile(foreign, PNG)
    const store = createBotStore()
    const bot = (await store.get(await makeBot(team)))!
    await store.save({ ...bot, engine: 'codex', tools: { read: true, edit: true, web: true } })
    const refused = await team.call('POST', '/api/jobs', { cookie, body: { purpose: 'chat', engine: 'codex', bot: bot.id, cwd: team.home, prompt: 'look', images: [{ path: foreign }] } })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'Image photo.png cannot be sent: attach it again' })
  })

  test('an admin Codex chat refuses an image path outside the drops root', async () => {
    const team = await teamApp()
    const outside = join(team.home, 'outside.png')
    await writeFile(outside, PNG)
    const refused = await team.call('POST', '/api/jobs', { bearer: team.bearer, body: { purpose: 'chat', engine: 'codex', cwd: team.home, prompt: 'look', images: [{ path: outside }] } })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'Image outside.png cannot be sent: attach it again' })
  })

  test("a member's legacy Codex reply refuses an image path from another person's drops", async () => {
    const team = await teamApp()
    const cookie = await mai(team)
    const foreign = join(team.dir, 'drops', 'u-5', '0a1b2c3d-photo.png')
    await mkdir(dirname(foreign), { recursive: true })
    await writeFile(foreign, PNG)
    const rootDone = Promise.withResolvers<JobRecord>()
    const manager = createJobManager({ onJobSettled: job => { if (job.parentJobId === null) rootDone.resolve(job) } })
    const resolver = () => ({ cmd: 'echo', args: ['{"type":"thread.started","thread_id":"codex-session"}'], env: {} })
    const created = await manager.createJob({ purpose: 'chat', engine: 'codex', cwd: team.home, label: 'Legacy chat', prompt: 'hi', owner: 'u-2' }, resolver)
    if (!created.ok) throw new Error(created.error)
    await rootDone.promise
    const app = new Elysia().use(jobsRoutes(manager, resolver))
    const reply = await app.handle(new Request(`http://localhost/api/jobs/${created.job.id}/reply`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ message: '', images: [{ path: foreign }] }),
    }))
    expect(reply.status).toBe(400)
    expect(await reply.json()).toEqual({ error: 'Image photo.png cannot be sent: attach it again' })
  })

  test("asks of a chat are read only by its owner", async () => {
    const team = await teamApp()
    const target = await makeBot(team, { name: 'Asked', roles: ['admin', 'biz'], tools: { read: false, edit: false, web: false } })
    const aikoChat = await startChat(team, { cookie: await aiko(team) }, { prompt: 'fixture:slow' })
    const asked = await team.call('POST', '/api/bots/ask', { bearer: team.bearer, body: { chat: aikoChat.id, bot: target, question: 'hello?' } })
    expect(asked.status).toBe(200)
    const { turn } = await asked.json() as { turn: string }
    const cookie = await mai(team)
    const maiChat = await startChat(team, { cookie }, { prompt: 'fixture:slow' })
    expect((await team.call('GET', `/api/bots/asks?chat=${aikoChat.id}`, { cookie })).status).toBe(404)
    expect((await team.call('GET', `/api/bots/asks/${turn}`, { cookie })).status).toBe(404)
    expect((await team.call('GET', `/api/bots/asks?chat=${maiChat.id}`, { cookie })).status).toBe(200)
    const maiTurn = { bearer: turnToken(maiChat.id, team.bearer) }
    expect((await team.call('GET', `/api/bots/asks?chat=${aikoChat.id}`, maiTurn)).status).toBe(404)
    expect((await team.call('GET', `/api/bots/asks/${turn}`, maiTurn)).status).toBe(404)
    expect((await team.call('GET', `/api/bots/asks?chat=${maiChat.id}`, maiTurn)).status).toBe(200)
    expect((await team.call('GET', `/api/bots/asks/${turn}`, { cookie: await aiko(team) })).status).toBe(200)
    const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
    expect((await team.call('GET', `/api/bots/asks?chat=${aikoChat.id}`, { cookie: kenji })).status).toBe(404)
    expect((await team.call('GET', `/api/bots/asks/${turn}`, { cookie: kenji })).status).toBe(404)
    const intoMai = await team.call('POST', '/api/bots/ask', { bearer: team.bearer, body: { chat: maiChat.id, bot: target, question: 'hi' } })
    const intoNothing = await team.call('POST', '/api/bots/ask', { bearer: team.bearer, body: { chat: 'no-such-chat', bot: target, question: 'hi' } })
    expect({ status: intoMai.status, body: await intoMai.json() }).toEqual({ status: 404, body: { error: 'job not found' } })
    expect({ status: intoNothing.status, body: await intoNothing.json() }).toEqual({ status: 404, body: { error: 'job not found' } })
    for (const id of [aikoChat.id, maiChat.id]) await team.call('POST', `/api/jobs/${id}/kill`, { bearer: team.bearer })
  })

  test('team mode off skips the ownership checks', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {})
    await settled(team, chat.id)
    expect((await team.call('PATCH', `/api/jobs/${chat.id}`, { body: { label: 'Renamed' } })).status).toBe(200)
  })
})

describe('only the chat owner starts work in a chat', () => {
  const NOT_FOUND = { error: 'job not found' }

  async function gitRepo(team: TeamApp): Promise<string> {
    const repo = join(team.home, 'agent-repo')
    await mkdir(repo, { recursive: true })
    Bun.spawnSync(['git', 'init', '-q', repo])
    return repo
  }

  const agentBody = (repo: string, chat: string) => ({ engine: 'claude', cwd: repo, prompt: 'look around', label: 'Injected', chat })
  const turnsIn = async (team: TeamApp, chat: string) => team.team.listJobs().filter(job => job.chatId === chat || job.threadRoot === chat).length

  test("an admin cannot start an agent in someone else's chat", async () => {
    const team = await teamApp()
    const repo = await gitRepo(team)
    const maiCookie = await mai(team)
    const maiChat = await startChat(team, { cookie: maiCookie })
    await settled(team, maiChat.id)
    const before = await turnsIn(team, maiChat.id)
    for (const init of [{ cookie: await aiko(team) }, { bearer: team.bearer }]) {
      const refused = await team.call('POST', '/api/jobs', { ...init, body: agentBody(repo, maiChat.id) })
      const missing = await team.call('POST', '/api/jobs', { ...init, body: agentBody(repo, 'no-such-chat') })
      expect({ status: refused.status, body: await refused.json() }).toEqual({ status: 404, body: NOT_FOUND })
      expect({ status: missing.status, body: await missing.json() }).toEqual({ status: 404, body: NOT_FOUND })
      for (const key of ['chatTurn', 'reviewOf']) {
        const named = await team.call('POST', '/api/jobs', { ...init, body: { engine: 'claude', cwd: repo, prompt: 'p', label: 'l', [key]: maiChat.id } })
        const unknown = await team.call('POST', '/api/jobs', { ...init, body: { engine: 'claude', cwd: repo, prompt: 'p', label: 'l', [key]: 'no-such-job' } })
        expect({ key, status: named.status, body: await named.json() }).toEqual({ key, status: 404, body: NOT_FOUND })
        expect({ key, status: unknown.status, body: await unknown.json() }).toEqual({ key, status: 404, body: NOT_FOUND })
      }
    }
    const member = await team.call('POST', '/api/jobs', { cookie: maiCookie, body: agentBody(repo, maiChat.id) })
    expect(member.status).toBe(403)
    expect(await turnsIn(team, maiChat.id)).toBe(before)
    const own = await startChat(team, { bearer: team.bearer })
    await settled(team, own.id)
    expect((await team.call('POST', '/api/jobs', { bearer: team.bearer, body: agentBody(repo, own.id) })).status).toBe(200)
  })

  test("an agent started from an admin's chat belongs to that admin and stops when they are removed", async () => {
    const team = await teamApp()
    const repo = await gitRepo(team)
    const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
    const chat = await startChat(team, { cookie: kenji })
    await settled(team, chat.id)
    const hold = join(team.home, 'hold.sh')
    await writeFile(hold, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 })
    process.env.SKD_FAKE_ENGINE_CMD = hold
    try {
      const started = await team.call('POST', '/api/jobs', { cookie: kenji, body: agentBody(repo, chat.id) })
      expect(started.status).toBe(200)
      const agent = await started.json() as JobRecord
      const listed = (await jobsOf(team, { cookie: kenji })).find(job => job.id === agent.id)
      expect({ owner: listed?.owner, status: listed?.status }).toEqual({ owner: 'u-4', status: 'running' })
      expect((await jobsOf(team, { bearer: team.bearer })).find(job => job.id === agent.id)).toBeUndefined()
      expect((await team.call('GET', `/api/jobs/${agent.id}/log`, { bearer: team.bearer })).status).toBe(404)
      expect((await team.call('DELETE', '/api/users/u-4', { bearer: team.bearer })).status).toBe(200)
      await settled(team, agent.id)
    } finally {
      delete process.env.SKD_FAKE_ENGINE_CMD
    }
  })

  test("one admin can't run turns in another admin's chat by replying to its agent", async () => {
    const team = await teamApp()
    const repo = await gitRepo(team)
    const kenji = await team.signIn('kenji@kumo.co', 'long-password-4')
    const chat = await startChat(team, { cookie: kenji })
    await settled(team, chat.id)
    const agent = await (await team.call('POST', '/api/jobs', { cookie: kenji, body: agentBody(repo, chat.id) })).json() as JobRecord
    await settled(team, agent.id)
    await settled(team, chat.id)
    const before = await turnsIn(team, chat.id)
    for (const init of [{ cookie: await aiko(team) }, { bearer: team.bearer }]) {
      for (const [path, body] of [['reply', { message: 'keep going' }], ['permission', { requestId: 'r-1', decision: 'allow_once' }]] as const) {
        const refused = await team.call('POST', `/api/jobs/${agent.id}/${path}`, { ...init, body })
        expect({ path, status: refused.status, body: await refused.json() }).toEqual({ path, status: 404, body: NOT_FOUND })
      }
    }
    expect(await turnsIn(team, chat.id)).toBe(before)
    expect((await team.call('POST', `/api/jobs/${agent.id}/reply`, { cookie: kenji, body: { message: 'keep going' } })).status).not.toBe(403)
  })

  test("an admin cannot start a Studio flow in someone else's chat", async () => {
    const team = await teamApp()
    const repo = await gitRepo(team)
    const maiChat = await startChat(team, { cookie: await mai(team) })
    await settled(team, maiChat.id)
    const runBody = (chat: string) => ({ cwd: repo, request: 'Check the build', label: 'Injected', chat })
    for (const init of [{ cookie: await aiko(team) }, { bearer: team.bearer }]) {
      const refused = await team.call('POST', '/api/studio/runs', { ...init, body: runBody(maiChat.id) })
      const missing = await team.call('POST', '/api/studio/runs', { ...init, body: runBody('no-such-chat') })
      expect({ status: refused.status, body: await refused.json() }).toEqual({ status: 404, body: NOT_FOUND })
      expect({ status: missing.status, body: await missing.json() }).toEqual({ status: 404, body: NOT_FOUND })
    }
    const own = await startChat(team, { bearer: team.bearer }, { prompt: 'fixture:slow' })
    const started = await team.call('POST', '/api/studio/runs', { bearer: turnToken(own.id, team.bearer), body: runBody(own.id) })
    expect(started.status).toBe(200)
    await team.call('POST', `/api/jobs/${own.id}/kill`, { bearer: team.bearer })
  })
})
