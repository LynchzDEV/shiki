import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Elysia } from 'elysia'

import { currentTeam, useTeam } from '../../server/gate'
import { closeAllUsers } from '../../server/live-connections'
import type { AttentionStore } from '../../server/attention'
import { createApp, type AppsOverrides } from '../../server/index'
import { realEngineResolver, type EngineResolver, type EngineResolverParams } from '../../server/jobs-engine-iface'
import { readApiToken, writeConfig } from '../../server/secrets'
import type { Team } from '../../server/team'
import { AUTH_FILE, writeTeamMode } from '../../server/team-mode'
import { fakeAuthPlugin, type FakeAuth, type FakeSeed } from './fake-auth-plugin'

export const TEAM_SEED: FakeSeed[] = [
  { name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin', password: 'long-password-1' },
  { name: 'Mai Tan', email: 'mai@kumo.co', role: 'biz', password: 'long-password-2' },
  { name: 'Ravi Rao', email: 'ravi@kumo.co', role: 'dev', password: 'long-password-3' },
  { name: 'Kenji Ito', email: 'kenji@kumo.co', role: 'admin', password: 'long-password-4' },
  { name: 'Lena Park', email: 'lena@kumo.co', role: 'po', password: 'long-password-5' },
]

export const GROUP_SEED: FakeSeed[] = [
  { name: 'Aiko Sato', email: 'aiko@kumo.co', role: 'admin', password: 'long-password-1' },
  { name: 'Mai Tan', email: 'mai@kumo.co', role: 'biz', password: 'long-password-2' },
  { name: 'Ravi Rao', email: 'ravi@kumo.co', role: 'dev', password: 'long-password-3' },
  { name: 'Ken Ito', email: 'ken@kumo.co', role: 'biz', password: 'long-password-4' },
  { name: 'Lena Park', email: 'lena@kumo.co', role: 'biz', password: 'long-password-5' },
]

const ENV = { SKD_FAKE_ENGINES: '1', SKD_FAKE_CHAT_BRIDGE: '1', SKD_PORT: '1' }

export type TeamApp = {
  app: Elysia
  fake: FakeAuth
  team: Team
  dir: string
  home: string
  clock: { now: number }
  bearer: string
  resolved: Array<{ params: EngineResolverParams; launch: Record<string, unknown> | null; env: Record<string, string>; args: string[] }>
  signIn(email: string, password: string): Promise<string>
  call(method: string, path: string, init?: { cookie?: string; bearer?: string; body?: unknown; headers?: Record<string, string> }): Promise<Response>
}

const cleanups: Array<() => Promise<void>> = []

function launchOf(stdin: string | undefined): Record<string, unknown> | null {
  try { return stdin === undefined ? null : JSON.parse(stdin) as Record<string, unknown> } catch { return null }
}

export const cookieOf = (response: Response): string => (response.headers.get('set-cookie') ?? '').split(';')[0]!

export async function teamApp(options: { seed?: FakeSeed[]; on?: boolean; authJson?: string; attention?: AttentionStore; pluginId?: string; fetch?: typeof fetch; apps?: AppsOverrides; spawnAs?: (spawn: Awaited<ReturnType<EngineResolver>>) => Awaited<ReturnType<EngineResolver>> } = {}): Promise<TeamApp> {
  const previous = process.env.SKD_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), 'skd-team-app-'))
  const scratch = await realpath(await mkdtemp(join(homedir(), 'skd-team-app-')))
  const home = join(scratch, 'home')
  await mkdir(home)
  Object.assign(process.env, { SKD_CONFIG_DIR: dir, ...ENV })
  cleanups.push(async () => {
    useTeam(null)
    closeAllUsers()
    if (previous === undefined) delete process.env.SKD_CONFIG_DIR
    else process.env.SKD_CONFIG_DIR = previous
    for (const name of Object.keys(ENV)) delete process.env[name]
    await rm(dir, { recursive: true, force: true })
    await rm(scratch, { recursive: true, force: true })
  })
  await writeConfig({ chatHome: home })
  const clock = { now: Date.now() }
  const fake = fakeAuthPlugin(options.seed ?? TEAM_SEED, () => clock.now, options.pluginId)
  if (options.authJson !== undefined) await writeFile(join(dir, AUTH_FILE), options.authJson)
  else if (options.on !== false) await writeTeamMode({ on: true, plugin: options.pluginId ?? 'auth', firstAdmin: 'u-1' }, 'cli', dir)
  const resolved: TeamApp['resolved'] = []
  const resolver: EngineResolver = async (params) => {
    const spawn = await realEngineResolver(params)
    resolved.push({ params, launch: launchOf(spawn.stdin), env: spawn.env, args: spawn.args })
    return options.spawnAs?.(spawn) ?? spawn
  }
  const app = await createApp({ team: { plugin: fake.deps, clock: () => clock.now }, resolver, ...(options.attention === undefined ? {} : { attention: options.attention }), ...(options.fetch === undefined ? {} : { fetch: options.fetch }), ...(options.apps === undefined ? {} : { apps: options.apps }) })
  const team = currentTeam()!
  const bearer = await readApiToken()
  const call: TeamApp['call'] = (method, path, init = {}) => app.handle(new Request(`http://127.0.0.1:7777${path}`, {
    method,
    headers: {
      ...(init.body === undefined || init.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
      ...(init.bearer === undefined ? {} : { authorization: `Bearer ${init.bearer}` }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : init.body instanceof FormData ? init.body : JSON.stringify(init.body),
  }))
  const signIn = async (email: string, password: string): Promise<string> => {
    const response = await call('POST', '/api/auth/login', { body: { email, password } })
    if (response.status !== 200) throw new Error(`sign-in for ${email} answered ${response.status}`)
    return cookieOf(response)
  }
  return { app, fake, team, dir, home, clock, bearer, resolved, signIn, call }
}

export async function closeTeamApps(): Promise<void> {
  for (const cleanup of cleanups.splice(0)) await cleanup()
}
