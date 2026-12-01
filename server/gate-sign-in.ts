import { auditAuth } from './audit-log'
import { Refused, type PublicUser } from './auth-plugin'
import { accessConfig } from './cloudflare-access'
import { accessEmailOf } from './local-access'
import { readRemovedUsers, type RemovedUser } from './removed-users'
import { loginOf } from './sessions'
import { nameFromEmail, type Team } from './team'

export const NEW_PERSON_ROLE = 'biz'
export const GATE_ACTOR = 'google-sign-in'

export type GateSignIn = { user: PublicUser; token: string; sessionId: string } | 'removed'

export const onGoogleGate = (request: Request): boolean => accessConfig()?.gate === 'Google sign-in' && accessEmailOf(request) !== null

const audit = (event: Parameters<typeof auditAuth>[0]) => auditAuth(event).catch(error => console.error('Auth audit failed', error))

async function byEmail(team: Team, email: string): Promise<PublicUser | null> {
  return (await team.plugin().list()).find(user => user.email.toLowerCase() === email) ?? null
}

async function addNewPerson(team: Team, email: string): Promise<PublicUser> {
  try {
    const user = await team.plugin().add({ name: nameFromEmail(email) || email, email, role: NEW_PERSON_ROLE, password: await team.plugin().generatePassword() })
    await audit({ actor: GATE_ACTOR, action: 'user.add', target: email, result: 'ok', detail: { role: NEW_PERSON_ROLE } })
    return user
  } catch (error) {
    const raced = error instanceof Refused && error.code === 'email-taken' ? await byEmail(team, email) : null
    if (raced !== null) return raced
    throw error
  }
}

async function personFor(team: Team, email: string, removed: Record<string, RemovedUser>): Promise<PublicUser | 'removed'> {
  const existing = await byEmail(team, email)
  if (existing !== null) return removed[existing.id]?.unconfirmed === true ? 'removed' : existing
  if (Object.values(removed).some(entry => entry.email.toLowerCase() === email)) return 'removed'
  return addNewPerson(team, email)
}

export async function gateSignIn(team: Team, request: Request): Promise<GateSignIn | null> {
  if (!onGoogleGate(request)) return null
  const email = accessEmailOf(request)!
  const person = await personFor(team, email, await readRemovedUsers(team.dir))
  if (person === 'removed') {
    await audit({ actor: GATE_ACTOR, action: 'sign-in.refused', target: email, result: 'refused', detail: { why: 'removed' } })
    return 'removed'
  }
  const { token, id } = await team.sessions.create(person.id, person.epoch, loginOf(request))
  await audit({ actor: person.id, action: 'sign-in', target: email, result: 'ok', detail: { via: GATE_ACTOR } })
  return { user: person, token, sessionId: id }
}
