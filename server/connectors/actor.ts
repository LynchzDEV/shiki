import type { JobRecord } from '../jobs'
import { configDir } from '../secrets'
import { groupRootOf, threadRootOf } from '../threads'
import { CATALOG, type ConnectorId } from './catalog'
import { OWNER_SLOT, readPeople, type PersonalRecord } from './people-store'
import { readConnectorTokens } from './token-store'

export type Actor = { kind: 'person'; id: string } | { kind: 'open' } | { kind: 'none' }
export type TeamMode = { on: boolean; firstAdmin: string | null }
export type CredentialOwner = { kind: 'server' } | { kind: 'person'; slot: string; owner: boolean }
export type Credential<K extends ConnectorId> =
  | { source: 'personal' | 'shared-fallback' | 'shared'; record: PersonalRecord[K] }
  | { source: 'plugin' }
  | { source: 'none' }

export const SERVER: CredentialOwner = { kind: 'server' }
export const NO_ACTOR: Actor = { kind: 'none' }
export const OPEN_ACTOR: Actor = { kind: 'open' }

const serviceName = (service: string): string => CATALOG.find(entry => entry.id === service)?.name ?? service.replace(/^plugin:/, '')
export const connectFirst = (service: string): string => `Connect ${serviceName(service)} first. Each person connects their own in My connections.`
export const askAgain = (service: string): string => `Ask again so Shikidan knows whose ${serviceName(service)} to use.`

const isOwner = (id: string, mode: TeamMode): boolean => id === OWNER_SLOT || id === mode.firstAdmin
const ownerSlot: CredentialOwner = { kind: 'person', slot: OWNER_SLOT, owner: true }

export function actorSlot(actor: Actor | undefined, mode: TeamMode): CredentialOwner | null {
  if (actor === undefined || actor.kind === 'none') return null
  if (actor.kind === 'open') return mode.on ? null : ownerSlot
  if (isOwner(actor.id, mode)) return ownerSlot
  return mode.on ? { kind: 'person', slot: actor.id, owner: false } : null
}

export function actorAtCreation(person: string | null | undefined, mode: TeamMode): Actor | undefined {
  if (!mode.on) return { kind: 'open' }
  const id = person ?? mode.firstAdmin
  return id === null ? undefined : { kind: 'person', id }
}

export type AdmittedActor = { actor?: Actor; admittedTeamOn: boolean }

export function admittedActor(admittedTeamOn: boolean, person: string | null | undefined, firstAdmin: string | null, queued?: Actor): AdmittedActor {
  const actor = queued ?? actorAtCreation(person, { on: admittedTeamOn, firstAdmin })
  return actor === undefined ? { admittedTeamOn } : { actor, admittedTeamOn }
}

export function queuedTextActor(senders: ReadonlyArray<string | null | undefined>, chatOwner: string | null): Actor | undefined {
  if (senders.length === 0) return undefined
  const signedIn = new Set(senders.filter((sender): sender is string => typeof sender === 'string'))
  const openMode = senders.includes(null)
  if (senders.includes(undefined) || signedIn.size > 1 || (signedIn.size === 1 && openMode)) return NO_ACTOR
  if (signedIn.size === 0) return { kind: 'open' }
  return chatOwner === null ? NO_ACTOR : { kind: 'person', id: chatOwner }
}

export function legacyActor(turn: JobRecord, root: JobRecord, _getJob: (id: string) => JobRecord | undefined, firstAdmin: string | null): Actor | undefined {
  if (root.group !== undefined) {
    const sender = turn.said?.by
    return typeof sender === 'string' ? { kind: 'person', id: sender } : undefined
  }
  const owner = root.owner ?? firstAdmin
  return owner === null ? undefined : { kind: 'person', id: owner }
}

export async function chatCredential<K extends ConnectorId>(who: CredentialOwner, service: K, mode: TeamMode, dir = configDir()): Promise<Credential<K>> {
  if (who.kind === 'server') {
    if (service === 'clickup') return { source: 'plugin' }
    const record = (await readConnectorTokens(dir))[service as Exclude<ConnectorId, 'clickup'>]
    return record === undefined ? { source: 'none' } : { source: 'shared', record: record as PersonalRecord[K] }
  }
  const slot = (await readPeople(dir)).people[who.slot]
  const personal = slot?.[service] as PersonalRecord[K] | undefined
  if (personal !== undefined) return { source: 'personal', record: personal }
  if (!who.owner || mode.on || service === 'clickup' || slot?.fallbackOff?.includes(service)) return { source: 'none' }
  const shared = (await readConnectorTokens(dir))[service as Exclude<ConnectorId, 'clickup'>]
  const ownersOwn = shared !== undefined && (shared.by === null || shared.by === mode.firstAdmin)
  return ownersOwn ? { source: 'shared-fallback', record: shared as PersonalRecord[K] } : { source: 'none' }
}

export function turnActor(turn: JobRecord, getJob: (id: string) => JobRecord | undefined, firstAdmin: string | null): Actor | undefined {
  if (turn.actor !== undefined) return turn.actor
  const root = groupRootOf(turn, getJob) ?? getJob(threadRootOf(turn)) ?? turn
  return legacyActor(turn, root, getJob, firstAdmin)
}

export type Caller = Actor | { kind: 'server' }

export function callerFor(app: string, actor: Actor | undefined, mode: TeamMode): Caller | null {
  if (app.startsWith('mcp:')) return { kind: 'server' }
  return actor === undefined || actorSlot(actor, mode) === null ? null : actor
}
