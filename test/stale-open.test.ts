import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { Elysia } from 'elysia'

import type { BotAsks } from '../server/bot-asks'
import { createBotStore } from '../server/bots'
import type { JobManager, JobRecord } from '../server/jobs'
import type { OutcomeLedger, OutcomePage } from '../server/outcomes'
import { PAGE_NOT_FOUND } from '../server/pages'
import type { QuotaComposite } from '../server/quota'
import { botAsksRoutes } from '../server/routes/bot-asks'
import { personalBotRefusal } from '../server/routes/bots'
import { metaRoutes } from '../server/routes/meta'
import { outcomesRoutes } from '../server/routes/outcomes'
import { pagesRoutes } from '../server/routes/pages'
import { settingsApprovalsRoutes } from '../server/routes/settings-approvals'
import { othersRunning, updateRoutes } from '../server/routes/update'
import type { SelfUpdate } from '../server/self-update'
import type { SettingsApproval, SettingsApprovals } from '../server/settings-approvals'
import { admitNextAsOpen, answer, held, local, NOT_FOUND, saveBot, signIn, startChat, turnOn } from './support/stale-open'
import { closeTeamApps, teamApp } from './support/team-app'

afterEach(closeTeamApps)
setDefaultTimeout(20_000)

describe('a request let in while team mode was off gets open access no longer once it is on', () => {
  test('one let in open with team mode already on answers a job log hidden, as one held on the log file does', async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await signIn(team, 'aiko') })
    expect((await team.call('GET', `/api/jobs/${chat.id}/log`)).status).toBe(401)
    admitNextAsOpen(team.team)
    expect(await answer(await team.call('GET', `/api/jobs/${chat.id}/log`))).toEqual({ status: 404, body: NOT_FOUND })
  })

  test('the update status names no one’s running reply', async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await signIn(team, 'mai') })
    const update = { status: () => ({ phase: 'waiting', ref: null, current: null, target: null, changes: [], reason: null, waitingFor: ['OKAPI-REPLY'], checkedAt: null, lastUpdate: null }) } as unknown as SelfUpdate
    const app = new Elysia().use(updateRoutes({ update, getJob: id => team.team.getJob(id), listJobs: () => [{ ...chat, status: 'running', label: 'OKAPI-REPLY' }], openTerminals: () => 0 }))
    admitNextAsOpen(team.team)
    expect(((await (await local(app, '/api/update')).json()) as { waitingFor: string[] }).waitingFor).toEqual([othersRunning(1)])
  })

  test('a settings change can’t be answered', async () => {
    const team = await teamApp()
    const chat = await startChat(team, { cookie: await signIn(team, 'aiko') })
    const approval = { id: 'sa-1', chatId: chat.id, state: 'pending', decidedBy: null } as unknown as SettingsApproval
    const approvals = { list: async () => [approval], get: async () => approval, decide: async () => { throw new Error('decided') } } as unknown as SettingsApprovals
    const app = new Elysia().use(settingsApprovalsRoutes({ approvals, getJob: id => team.team.getJob(id) }))
    admitNextAsOpen(team.team)
    const response = await app.handle(new Request('http://127.0.0.1:7777/api/settings-approvals/sa-1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }) }))
    expect(response.status).toBe(404)
  })

  test('a terminal opened by a request whose open access ended is opened, and the answer hides it', async () => {
    const team = await teamApp()
    admitNextAsOpen(team.team)
    const opened = await team.call('POST', '/api/terminals', { body: { engine: 'claude', cwd: team.home } })
    const open = ((await (await team.call('GET', '/api/terminals', { bearer: team.bearer })).json()) as { sessions: Array<{ id: string }> }).sessions
    for (const terminal of open) await team.call('DELETE', `/api/terminals/${terminal.id}`, { bearer: team.bearer })
    expect(await answer(opened)).toEqual({ status: 404, body: { error: 'terminal not found' } })
    expect(open.length).toBe(1)
  })

  test('a personal bot can’t be copied by a request whose open access ended', async () => {
    await teamApp()
    await saveBot('okapi-mine', { kind: 'personal', ownerId: 'u-2', roles: ['biz'] })
    const stale = { via: 'open' as const, role: 'admin' as const, userId: 'u-1', user: null, sessionId: null, turn: null, chatId: null }
    expect(await personalBotRefusal(stale, { id: 'okapi-mine', kind: 'personal' }, createBotStore())).toEqual({ status: 409, error: expect.any(String) })
  })
})

describe('a request whose read was still running when team mode turned on gets nothing from it', () => {
  test('a review count', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {})
    const review = { ...chat, purpose: 'agent', status: 'done', diffStat: '1 file changed', reviewedAt: null } as JobRecord
    const quota = held<QuotaComposite>()
    const app = new Elysia().use(metaRoutes({ listJobs: () => [review] } as unknown as JobManager, { quota: () => quota.next(), sampler: { tokensPerMin: () => 0 } as never, now: () => 0 }))
    const reading = local(app, '/api/meta')
    await quota.asked
    await turnOn(team)
    quota.release({ claude: { available: false, resetsAt: null } } as unknown as QuotaComposite)
    expect(((await (await reading).json()) as { reviewCount: number }).reviewCount).toBe(0)
  })

  test('an outcome page', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {})
    const page = held<OutcomePage | null>()
    const app = new Elysia().use(outcomesRoutes({ read: () => page.next() } as unknown as OutcomeLedger))
    const reading = local(app, `/api/outcomes?chat=${chat.id}`)
    await page.asked
    await turnOn(team)
    page.release({ items: [], totals: { passed: 3, failed: 0 }, last: 0 })
    expect(await answer(await reading)).toEqual({ status: 404, body: { error: 'session not found' } })
  })

  test('a settings change waiting for approval', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {})
    const listed = held<SettingsApproval[]>()
    const approval = { id: 'sa-1', chatId: chat.id, state: 'pending', decidedBy: null } as unknown as SettingsApproval
    const approvals = { list: () => listed.next(), get: async () => approval } as unknown as SettingsApprovals
    const app = new Elysia().use(settingsApprovalsRoutes({ approvals, getJob: id => team.team.getJob(id) }))
    const reading = local(app, '/api/settings-approvals')
    await listed.asked
    await turnOn(team)
    listed.release([approval])
    expect(await answer(await reading)).toEqual({ status: 200, body: { approvals: [] } })
  })

  test("a chat's bot asks", async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {})
    const listed = held<unknown[]>()
    const asks = { asksOfChat: () => listed.next() } as unknown as BotAsks
    const app = new Elysia().use(botAsksRoutes({ getJob: (id: string) => team.team.getJob(id) } as unknown as JobManager, asks))
    const reading = local(app, `/api/bots/asks?chat=${chat.id}`)
    await listed.asked
    await turnOn(team)
    listed.release([{ turn: 'OKAPI-HELD-ASK' }])
    expect(await answer(await reading)).toEqual({ status: 404, body: { error: 'chat not found' } })
  })

  test('a page', async () => {
    const team = await teamApp({ on: false })
    const chat = await startChat(team, {})
    const html = held<string | null>()
    const index = { entries: async () => new Map([[chat.id, [{ n: 1, title: 'Okapi board' }]]]), indexing: () => false, html: () => html.next() }
    const app = new Elysia().use(pagesRoutes({ manager: { getJob: id => team.team.getJob(id) }, groups: { listAny: async () => [] }, index }))
    const [row] = ((await (await local(app, '/api/pages')).json()) as { pages: Array<{ id: string }> }).pages
    const reading = local(app, `/api/pages/${row!.id}`)
    await html.asked
    await turnOn(team)
    html.release('<h1>OKAPI-HELD-PAGE</h1>')
    expect(await answer(await reading)).toEqual({ status: 404, body: { error: PAGE_NOT_FOUND } })
  })
})
