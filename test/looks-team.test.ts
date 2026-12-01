import { afterEach, describe, expect, test } from 'bun:test'
import { shapeKind, type Shape } from '../server/look-shape'
import { GOOD_SHAPE, resultLog, shapeWith } from './support/looks'
import { closeTeamApps, teamApp, type TeamApp } from './support/team-app'

afterEach(closeTeamApps)

type Init = { cookie?: string; bearer?: string }
type BotEntry = { id: string; look: { kind: string; palette: string; shape?: unknown } }

const signInAs = (team: TeamApp, who: 'mai' | 'lena') => team.signIn(`${who}@kumo.co`, { mai: 'long-password-2', lena: 'long-password-5' }[who])

const botBody = (name: string, extra: Record<string, unknown>) => ({
  name, description: '', presetId: null, look: { kind: 'mochi', palette: 'sky' }, engine: 'claude', model: null, allowedModels: [], instructions: '',
  starters: [], projects: [], roles: [], canAsk: [], limits: { maxRunMinutes: 5, answersPerDay: 0, generalAsks: 3 }, tools: { read: true, edit: false, web: false }, ...extra,
})

async function makeBot(team: TeamApp, init: Init, name: string, extra: Record<string, unknown>): Promise<BotEntry> {
  const response = await team.call('POST', '/api/bots', { ...init, body: botBody(name, extra) })
  expect(response.status).toBe(200)
  return ((await response.json()) as { bot: BotEntry }).bot
}

async function lookTeam() {
  const team = await teamApp({ spawnAs: spawn => isLookJob(team.resolved.at(-1)?.params.prompt) ? { cmd: 'echo', args: [resultLog(GOOD_SHAPE)], env: {} } : spawn })
  const preset = await makeBot(team, { bearer: team.bearer }, 'Helper', { kind: 'preset', roles: ['biz', 'po'] })
  const mai = await signInAs(team, 'mai')
  const lena = await signInAs(team, 'lena')
  const maiBot = await makeBot(team, { cookie: mai }, 'Mai helper', { kind: 'personal', presetId: preset.id })
  const call = async (init: Init, method: string, path: string, body?: unknown) => {
    const response = await team.call(method, path, { ...init, ...(body === undefined ? {} : { body }) })
    return { status: response.status, body: await response.json() as Record<string, unknown> }
  }
  const lookJobs = () => team.resolved.filter(entry => isLookJob(entry.params.prompt)).length
  return { team, preset, mai, lena, maiBot, call, lookJobs }
}

const isLookJob = (prompt: string | undefined): boolean => prompt?.includes('Shikidan character designer') === true
const kindsOf = (body: Record<string, unknown>): string[] => (body.looks as Array<{ kind: string }>).map(entry => entry.kind)

describe('characters in team mode', () => {
  test('a member makes and uses a character for their own bot, and nobody else sees it in their list', async () => {
    const { team, mai, lena, maiBot, call, lookJobs } = await lookTeam()
    const made = await call({ cookie: mai }, 'POST', '/api/looks/make', { description: 'a cat', botId: maiBot.id })
    expect(made.status).toBe(200)
    expect(lookJobs()).toBe(1)
    expect((await call({ cookie: mai }, 'POST', '/api/looks', { shape: made.body.shape, prompt: 'a cat', botId: maiBot.id })).status).toBe(200)
    const kind = shapeKind(GOOD_SHAPE as Shape)
    expect(kindsOf((await call({ cookie: mai }, 'GET', '/api/looks')).body)).toEqual([kind])
    expect(kindsOf((await call({ cookie: lena }, 'GET', '/api/looks')).body)).toEqual([])
    expect(kindsOf((await call({ bearer: team.bearer }, 'GET', '/api/looks')).body)).toEqual([])
    expect((await call({ cookie: lena }, 'DELETE', `/api/looks/${kind}`)).status).toBe(404)
    expect(kindsOf((await call({ cookie: mai }, 'GET', '/api/looks')).body)).toEqual([kind])
  })

  test('a member must name a bot; without one nothing runs and nothing is saved', async () => {
    const { mai, call, lookJobs } = await lookTeam()
    expect(await call({ cookie: mai }, 'POST', '/api/looks/make', { description: 'a cat' })).toEqual({ status: 400, body: { error: 'Choose the bot this character is for.' } })
    expect((await call({ cookie: mai }, 'POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat' })).status).toBe(400)
    expect(lookJobs()).toBe(0)
    expect(kindsOf((await call({ cookie: mai }, 'GET', '/api/looks')).body)).toEqual([])
  })

  test("a member can't make or use a character for a bot they don't own", async () => {
    const { preset, mai, lena, maiBot, call, lookJobs } = await lookTeam()
    expect((await call({ cookie: mai }, 'POST', '/api/looks/make', { description: 'a cat', botId: preset.id })).status).toBe(403)
    expect((await call({ cookie: lena }, 'POST', '/api/looks/make', { description: 'a cat', botId: maiBot.id })).status).toBe(404)
    expect((await call({ cookie: mai }, 'POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat', botId: preset.id })).status).toBe(403)
    expect(lookJobs()).toBe(0)
    expect(kindsOf((await call({ cookie: mai }, 'GET', '/api/looks')).body)).toEqual([])
  })

  test("a member can't put someone else's character on their bot by kind", async () => {
    const { team, mai, maiBot, call } = await lookTeam()
    expect((await call({ bearer: team.bearer }, 'POST', '/api/looks', { shape: shapeWith(12), prompt: 'owner cat' })).status).toBe(200)
    const ownerKind = shapeKind(shapeWith(12) as Shape)
    expect((await call({ cookie: mai }, 'PUT', `/api/bots/${maiBot.id}`, { look: { kind: ownerKind, palette: 'sky' } })).status).toBe(400)
  })

  test('another member who can see a bot sees its custom character', async () => {
    const { team, preset, mai, lena, call } = await lookTeam()
    expect((await call({ bearer: team.bearer }, 'POST', '/api/looks/make', { description: 'a cat' })).status).toBe(200)
    expect((await call({ bearer: team.bearer }, 'POST', '/api/looks', { shape: GOOD_SHAPE, prompt: 'a cat', botId: preset.id })).status).toBe(200)
    for (const cookie of [mai, lena]) {
      const bots = (await call({ cookie }, 'GET', '/api/bots')).body.bots as BotEntry[]
      expect(bots.find(bot => bot.id === preset.id)!.look).toEqual({ kind: shapeKind(GOOD_SHAPE as Shape), palette: 'sky', shape: GOOD_SHAPE })
    }
  })
})
