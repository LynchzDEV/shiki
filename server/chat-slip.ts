import type { PromptingMode } from './chat-bridge-core'
import type { Actor } from './connectors/actor'
import { bridgedEngine } from './jobs-engine-iface'
import type { JobRecord } from './jobs'

export type SlipInput = {
  running: Pick<JobRecord, 'purpose' | 'engine' | 'permissionMode'> & { actor?: Actor } | undefined
  sender: string | null
  mode: PromptingMode | undefined
  ai: string | undefined
}

function sameActor(actor: Actor | undefined, sender: string | null): boolean {
  if (actor?.kind === 'open') return sender === null
  return actor?.kind === 'person' && actor.id === sender
}

export function slipsIn({ running, sender, mode, ai }: SlipInput): boolean {
  if (running === undefined || running.purpose !== 'chat' || !bridgedEngine(running.engine)) return false
  if (ai !== undefined || (mode !== undefined && mode !== running.permissionMode)) return false
  return sameActor(running.actor, sender)
}
