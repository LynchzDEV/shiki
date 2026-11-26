import { createConnectionStore } from './agent-connections'
import { PHASE1_ROLE, SHIKIDAN_BOT_ID, botSchema, botUsableBy, createBotStore, type Bot } from './bots'
import { engineSignedIn } from './engine-availability'
import type { EngineName } from './engines'
import { BRIDGE_ENGINES } from './jobs-engine-iface'
import { BUILTIN_NAMES } from './providers'
import { readSecrets } from './secrets'
import { validateWorkspaceCwd } from './workspace'

export type Failure = { status: number; error: string }
export type BotIdentity = Pick<Bot, 'id' | 'ownerId'> & Partial<Pick<Bot, 'kind'>>

export async function engineStatus(): Promise<(engine: string) => { name: string; signedIn: boolean }> {
  const [connections, secrets] = await Promise.all([createConnectionStore().list(), readSecrets()])
  return (engine) => {
    const connection = connections.find(entry => entry.id === engine)
    const name = (BUILTIN_NAMES as Record<string, string>)[engine] ?? connection?.name ?? engine
    return { name, signedIn: engineSignedIn(engine, connection, secrets) }
  }
}

const bad = (error: string): Failure => ({ status: 400, error })

export async function validateBotInput(input: unknown, identity: BotIdentity, store: ReturnType<typeof createBotStore>, realHome: () => Promise<string>): Promise<Bot | Failure> {
  const body = typeof input === 'object' && input !== null ? input : {}
  const parsed = botSchema.safeParse({ ...body, ...identity })
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? 'Invalid bot.')
  let bot = parsed.data
  if (bot.id === SHIKIDAN_BOT_ID) return bad('The Shikidan bot is built in.')
  if (bot.kind === 'personal') {
    const preset = bot.presetId && bot.presetId !== SHIKIDAN_BOT_ID ? await store.get(bot.presetId) : null
    if (!preset || preset.kind !== 'preset') return bad('Pick a preset to make this bot from.')
    if (!botUsableBy({ ...preset, preset: null }, PHASE1_ROLE)) return bad("This preset isn't shared with your role.")
    if (bot.model !== null && preset.allowedModels.length > 0 && !preset.allowedModels.includes(bot.model)) return bad("Pick one of the preset's models.")
    bot = { ...bot, tools: preset.tools, projects: preset.projects, engine: preset.engine, roles: [] }
  }
  const status = (await engineStatus())(bot.engine)
  if (!status.signedIn) return bad(`${status.name} isn't signed in on this server.`)
  if (!BRIDGE_ENGINES.includes(bot.engine as EngineName) && !bot.tools.edit) return bad(`${status.name} bots need Full access.`)
  if (bot.tools.edit && bot.roles.some(role => role !== 'admin')) return bad('Full access bots can only be shared with Admin.')
  const home = await realHome()
  const projects: string[] = []
  for (const project of bot.projects) {
    const check = await validateWorkspaceCwd(project, home, { requireGit: false })
    if (!check.ok) return bad(check.error)
    projects.push(check.path)
  }
  return { ...bot, projects }
}

export const isFailure = (value: Bot | Failure): value is Failure => 'error' in value

