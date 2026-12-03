import { join } from 'node:path'

import { authPlugin, createUserCache, defaultAuthPluginDeps, pluginInstallState, type AuthPlugin, type AuthPluginDeps, type InstallState, type UserCache } from './auth-plugin'
import type { Role } from './bots'
import type { JobRecord, OwnerRole } from './jobs'
import { createLoginLimiter, createVerifySlots, type LoginLimiter } from './login-limit'
import { configDir } from './secrets'
import { createSessionStore, SESSIONS_FILE, type SessionStore } from './sessions'
import { DEFAULT_AUTH_PLUGIN, readTeamMode, setAsideBrokenTeamMode, writeTeamMode, type TeamMode } from './team-mode'

export const OWNER_REMOVED = "This chat's owner was removed."
export const TURN_SIGN_IN_DOWN = "Sign-in is unavailable, so this turn didn't run."

export type Team = {
  dir: string
  clock: () => number
  mode(): TeamMode
  setMode(next: { on: boolean; firstAdmin: string | null }, actor: string): Promise<TeamMode>
  setAsideBroken(): Promise<string | null>
  plugin(): AuthPlugin
  installState(): Promise<InstallState>
  users: UserCache
  sessions: SessionStore
  limiter: LoginLimiter
  slots: ReturnType<typeof createVerifySlots>
  ownerRole: OwnerRole
  userName(id: string): Promise<string | null>
  getJob(id: string): JobRecord | undefined
  listJobs(): JobRecord[]
  groupRoleOf(chatId: string): Promise<GroupRole>
}

export type GroupRole = Role | null | 'gone'
export type TeamOptions = { dir?: string; plugin?: AuthPluginDeps; clock?: () => number; getJob?: (id: string) => JobRecord | undefined; listJobs?: () => JobRecord[]; groupRoleOf?: (chatId: string) => Promise<GroupRole> }

export function nameFromEmail(email: string): string {
  return (email.split('@')[0] ?? '')
    .split(/[._+-]+/)
    .filter(part => part !== '')
    .map(part => part[0]!.toUpperCase() + part.slice(1))
    .join(' ')
}

export async function createTeam(options: TeamOptions = {}): Promise<Team> {
  const dir = options.dir ?? configDir()
  const deps = options.plugin ?? defaultAuthPluginDeps
  const clock = options.clock ?? Date.now
  let mode = await readTeamMode(dir)
  const pluginId = () => mode.plugin ?? DEFAULT_AUTH_PLUGIN
  const plugin = () => authPlugin(pluginId(), deps)
  const users = createUserCache(plugin, clock)

  const ownerRole: OwnerRole = async (owner) => {
    if (!mode.on || owner === undefined || owner === mode.firstAdmin) return 'admin'
    if (mode.broken) return { refused: TURN_SIGN_IN_DOWN }
    try {
      const user = await users.get(owner)
      return user === null ? { refused: OWNER_REMOVED } : user.role
    } catch {
      return { refused: TURN_SIGN_IN_DOWN }
    }
  }

  return {
    dir,
    clock,
    mode: () => mode,
    setMode: async (next, actor) => {
      mode = await writeTeamMode({ on: next.on, plugin: pluginId(), firstAdmin: next.firstAdmin }, actor, dir)
      return mode
    },
    setAsideBroken: () => setAsideBrokenTeamMode(dir, clock()),
    plugin,
    installState: () => pluginInstallState(pluginId(), deps),
    users,
    sessions: await createSessionStore({ file: join(dir, SESSIONS_FILE), clock }),
    limiter: createLoginLimiter(clock),
    slots: createVerifySlots(),
    ownerRole,
    userName: async (id) => (await users.get(id).catch(() => null))?.name ?? null,
    getJob: options.getJob ?? (() => undefined),
    listJobs: options.listJobs ?? (() => []),
    groupRoleOf: options.groupRoleOf ?? (async () => null),
  }
}
