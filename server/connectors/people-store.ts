import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z, ZodError } from 'zod'

import { rememberSecrets } from '../remembered-secrets'
import { configDir } from '../secrets'
import { atomicJson } from '../workflows'
import type { ConnectorId } from './catalog'
import { clickupRecord, driveRecord, githubRecord, readConnectorTokens, slackRecord, withCredentialLock, type ClickUpRecord, type DriveRecord, type GitHubRecord, type SlackRecord } from './token-store'

const PEOPLE_FILE = 'connector-people.json'
const services = z.enum(['slack', 'github', 'drive', 'clickup'])

const personSchema = z.object({
  slack: slackRecord.optional(),
  github: githubRecord.optional(),
  drive: driveRecord.optional(),
  clickup: clickupRecord.optional(),
  fallbackOff: z.array(services).optional(),
  disconnectEpoch: z.partialRecord(services, z.number()).optional(),
})
const peopleSchema = z.object({ version: z.literal(1), people: z.record(z.string(), personSchema), retired: z.array(z.string()), removed: z.array(z.string()).default([]), migratedAt: z.number().nullable() })

export type PersonRecords = z.infer<typeof personSchema>
export type PeopleFile = z.infer<typeof peopleSchema>
export type PersonalRecord = { slack: SlackRecord; github: GitHubRecord; drive: DriveRecord; clickup: ClickUpRecord }

const EMPTY: PeopleFile = { version: 1, people: {}, retired: [], removed: [], migratedAt: null }

export const OWNER_SLOT = 'owner'

export function slotOf(userId: string | null, firstAdmin: string | null): string {
  return userId === null || userId === OWNER_SLOT || userId === firstAdmin ? OWNER_SLOT : userId
}

export async function readPeople(dir = configDir()): Promise<PeopleFile> {
  let raw: string
  try { raw = await readFile(join(dir, PEOPLE_FILE), 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY
    throw error
  }
  let file: PeopleFile
  try { file = peopleSchema.parse(JSON.parse(raw)) } catch (error) {
    throw new Error(`${PEOPLE_FILE} is unreadable: ${error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : String(error)}`)
  }
  rememberSecrets(dir, allSecrets(file))
  return file
}

function recordSecrets(records: PersonRecords | undefined): string[] {
  if (records === undefined) return []
  const { slack, github, drive, clickup } = records
  return [slack?.token, github?.token, clickup?.token, drive?.clientSecret, drive?.refreshToken, drive?.accessToken].filter((value): value is string => typeof value === 'string' && value !== '')
}

const allSecrets = (file: PeopleFile): string[] => [...Object.values(file.people).flatMap(recordSecrets), ...file.retired]

function retiringSuperseded(current: PeopleFile, next: PeopleFile): PeopleFile {
  const kept = new Set(allSecrets(next))
  const superseded = allSecrets(current).filter(value => !kept.has(value))
  return superseded.length === 0 ? next : { ...next, retired: [...new Set([...next.retired, ...superseded])] }
}

let peopleWrites: Promise<unknown> = Promise.resolve()

export function changePeopleUnlocked(dir: string, edit: (file: PeopleFile) => PeopleFile): Promise<void> {
  const run = peopleWrites.then(async () => {
    const current = await readPeople(dir)
    const next = retiringSuperseded(current, edit(current))
    rememberSecrets(dir, [...allSecrets(current), ...allSecrets(next)])
    await mkdir(dir, { recursive: true })
    await atomicJson(join(dir, PEOPLE_FILE), next)
  })
  peopleWrites = run.catch(() => undefined)
  return run
}

const changePeople = (dir: string, edit: (file: PeopleFile) => PeopleFile): Promise<void> => withCredentialLock(() => changePeopleUnlocked(dir, edit))

const withPerson = (file: PeopleFile, slot: string, edit: (records: PersonRecords) => PersonRecords): PeopleFile =>
  ({ ...file, people: { ...file.people, [slot]: edit(file.people[slot] ?? {}) } })

export async function personalRecord<K extends ConnectorId>(slot: string, service: K, dir = configDir()): Promise<PersonalRecord[K] | undefined> {
  return (await readPeople(dir)).people[slot]?.[service] as PersonalRecord[K] | undefined
}

export async function writePersonalUnlocked<K extends ConnectorId>(slot: string, service: K, record: Omit<PersonalRecord[K], 'credentialVersion'>, dir = configDir()): Promise<boolean> {
  rememberSecrets(dir, recordSecrets({ [service]: record }))
  if ((await readPeople(dir)).removed.includes(slot)) return false
  await changePeopleUnlocked(dir, file => withPerson(file, slot, records => ({
    ...records,
    [service]: { ...record, credentialVersion: randomUUID() },
    fallbackOff: (records.fallbackOff ?? []).filter(id => id !== service),
  })))
  return true
}

export function writePersonal<K extends ConnectorId>(slot: string, service: K, record: Omit<PersonalRecord[K], 'credentialVersion'>, dir = configDir()): Promise<boolean> {
  return withCredentialLock(() => writePersonalUnlocked(slot, service, record, dir))
}

export function clearPersonalUnlocked(slot: string, service: ConnectorId, dir = configDir()): Promise<void> {
  return changePeopleUnlocked(dir, file => {
    if (file.removed.includes(slot)) return file
    const retired = recordSecrets({ [service]: file.people[slot]?.[service] })
    const next = withPerson(file, slot, ({ [service]: _cleared, ...records }) => ({
      ...records,
      fallbackOff: [...new Set([...(records.fallbackOff ?? []), service])],
      disconnectEpoch: { ...records.disconnectEpoch, [service]: (records.disconnectEpoch?.[service] ?? 0) + 1 },
    }))
    return { ...next, retired: [...new Set([...file.retired, ...retired])] }
  })
}

export function clearPersonal(slot: string, service: ConnectorId, dir = configDir()): Promise<void> {
  return withCredentialLock(() => clearPersonalUnlocked(slot, service, dir))
}

export function updatePersonal<K extends ConnectorId>(slot: string, service: K, credentialVersion: string | undefined, edit: (record: PersonalRecord[K]) => PersonalRecord[K], dir = configDir()): Promise<boolean> {
  return withCredentialLock(async () => {
    const file = await readPeople(dir)
    const current = file.people[slot]?.[service] as PersonalRecord[K] | undefined
    if (file.removed.includes(slot) || current === undefined || current.credentialVersion !== credentialVersion) return false
    await changePeopleUnlocked(dir, file => withPerson(file, slot, records => ({ ...records, [service]: edit(current) })))
    return true
  })
}

export function retireSecretsUnlocked(values: readonly string[], dir = configDir()): Promise<void> {
  const kept = values.filter(value => value !== '')
  rememberSecrets(dir, kept)
  if (kept.length === 0) return Promise.resolve()
  return changePeopleUnlocked(dir, file => ({ ...file, retired: [...new Set([...file.retired, ...kept])] }))
}

// Not under the credential lock: a disconnect holds it across a revoke, and a retire must land before the next provider call.
export const retireSecrets = retireSecretsUnlocked

export function removePerson(slot: string, dir = configDir()): Promise<void> {
  return changePeople(dir, file => {
    const { [slot]: gone, ...people } = file.people
    return { ...file, people, retired: [...new Set([...file.retired, ...recordSecrets(gone)])], removed: [...new Set([...file.removed, slot])] }
  })
}

export function migrateOwnerSlot(ownerId: string | null, dir = configDir()): Promise<void> {
  return withCredentialLock(async () => {
    if ((await readPeople(dir)).migratedAt !== null) return
    const shared = await readConnectorTokens(dir)
    const owned = <T extends { by: string | null }>(record: T | undefined) => record !== undefined && (record.by === null || record.by === ownerId) ? record : undefined
    const github = owned(shared.github)
    const drive = owned(shared.drive)
    await changePeopleUnlocked(dir, file => {
      const slot = file.people[OWNER_SLOT] ?? {}
      const wanted = (service: 'github' | 'drive') => slot[service] === undefined && !slot.fallbackOff?.includes(service)
      const copied: PersonRecords = {
        ...slot,
        ...(github === undefined || !wanted('github') ? {} : { github: { ...github, credentialVersion: randomUUID() } }),
        ...(drive === undefined || !wanted('drive') ? {} : { drive: { ...drive, credentialVersion: randomUUID() } }),
      }
      return { ...file, people: { ...file.people, [OWNER_SLOT]: copied }, migratedAt: Date.now() }
    })
  })
}

export async function personalSecretValues(dir = configDir()): Promise<string[]> {
  return allSecrets(await readPeople(dir))
}

export function markPersonalFailure(slot: string, service: ConnectorId, message: string, dir = configDir()): Promise<void> {
  return changePeople(dir, file => {
    const record = file.people[slot]?.[service]
    return record === undefined ? file : withPerson(file, slot, records => ({ ...records, [service]: { ...record, failure: { at: Date.now(), message } } }))
  })
}
