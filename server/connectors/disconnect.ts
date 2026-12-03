import { configDir } from '../secrets'
import { deadlineFetch, type ConnectorId } from './catalog'
import { revokeDrive } from './drive'
import { clearPersonalUnlocked, readPeople, type PeopleFile } from './people-store'
import { fakeConnectors } from './run'
import { revokeSlack } from './slack'
import { changeSharedUnlocked, readConnectorTokens, withCredentialLock, type ConnectorTokens } from './token-store'

type Deps = { fetch: typeof fetch }
type Holder = { slot: string } | { shared: true }

const REVOKE_MS = 10_000
const sharedEpochs = new Map<ConnectorId, number>()
const serviceEpochs = new Map<ConnectorId, number>()

export const sharedDisconnectEpoch = (service: ConnectorId): number => sharedEpochs.get(service) ?? 0
export const serviceDisconnectEpoch = (service: ConnectorId): number => serviceEpochs.get(service) ?? 0
const bumpServiceEpoch = (service: ConnectorId) => serviceEpochs.set(service, serviceDisconnectEpoch(service) + 1)

function holdersOf(token: string, field: 'refreshToken' | 'token', service: 'drive' | 'slack', people: PeopleFile, shared: ConnectorTokens): Holder[] {
  const held = (record: unknown) => typeof record === 'object' && record !== null && (record as Record<string, unknown>)[field] === token
  return [
    ...Object.entries(people.people).filter(([, records]) => held(records[service])).map(([slot]) => ({ slot })),
    ...(held(shared[service]) ? [{ shared: true as const }] : []),
  ]
}

const isSelf = (holder: Holder, self: Holder): boolean => 'slot' in holder ? 'slot' in self && holder.slot === self.slot : 'shared' in self

async function revokeUnheld(service: ConnectorId, record: unknown, self: Holder, deps: Deps, dir: string): Promise<void> {
  if (fakeConnectors() || record === undefined || (service !== 'drive' && service !== 'slack')) return
  const [people, shared] = await Promise.all([readPeople(dir), readConnectorTokens(dir)])
  const field = service === 'drive' ? 'refreshToken' : 'token'
  const token = (record as Record<string, string>)[field]!
  if (holdersOf(token, field, service, people, shared).some(holder => !isSelf(holder, self))) return
  const timed = { fetch: deadlineFetch(deps.fetch, REVOKE_MS) }
  if (service === 'drive') await revokeDrive(record as NonNullable<ConnectorTokens['drive']>, timed)
  else await revokeSlack(record as NonNullable<ConnectorTokens['slack']>, timed).catch(() => undefined)
}

export function revokeDriveIfUnheld(refreshToken: string, record: NonNullable<ConnectorTokens['drive']>, deps: Deps, dir = configDir()): Promise<void> {
  return withCredentialLock(async () => {
    const [people, shared] = await Promise.all([readPeople(dir), readConnectorTokens(dir)])
    if (holdersOf(refreshToken, 'refreshToken', 'drive', people, shared).length > 0) return
    try {
      await revokeDrive(record, { fetch: deadlineFetch(deps.fetch, REVOKE_MS) })
    } finally {
      bumpServiceEpoch('drive')
    }
  })
}

export function revokeSlackIfUnheld(token: string, deps: Deps, dir = configDir()): Promise<void> {
  return withCredentialLock(async () => {
    const [people, shared] = await Promise.all([readPeople(dir), readConnectorTokens(dir)])
    if (holdersOf(token, 'token', 'slack', people, shared).length > 0) return
    try {
      await revokeSlack({ token }, { fetch: deadlineFetch(deps.fetch, REVOKE_MS) })
    } finally {
      bumpServiceEpoch('slack')
    }
  })
}

export function disconnectPersonal(slot: string, service: ConnectorId, deps: Deps, dir = configDir()): Promise<void> {
  return withCredentialLock(async () => {
    const record = (await readPeople(dir)).people[slot]?.[service]
    await revokeUnheld(service, record, { slot }, deps, dir)
    await clearPersonalUnlocked(slot, service, dir)
    bumpServiceEpoch(service)
  })
}

export function disconnectShared(service: Exclude<ConnectorId, 'clickup'>, deps: Deps, dir = configDir()): Promise<void> {
  return withCredentialLock(async () => {
    const record = (await readConnectorTokens(dir))[service]
    await revokeUnheld(service, record, { shared: true }, deps, dir)
    await changeSharedUnlocked(dir, ({ [service]: _cleared, ...rest }) => rest)
    sharedEpochs.set(service, sharedDisconnectEpoch(service) + 1)
    bumpServiceEpoch(service)
  })
}
