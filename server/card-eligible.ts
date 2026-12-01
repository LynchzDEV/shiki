import type { ToolGuard } from './tool-guard'

export type CardFacts = {
  chat: boolean
  ephemeral: boolean
  askThread: boolean
  group: boolean
  deleted: boolean
  ownerAdmin: boolean
  draft: boolean
  fullAccess: boolean
}

export function cardEligible(facts: CardFacts): boolean {
  return facts.chat && !facts.ephemeral && !facts.askThread && !facts.group && !facts.deleted && facts.ownerAdmin && !facts.draft && facts.fullAccess
}

export const unguarded = (guard: ToolGuard | null): boolean => guard === null || guard.webOnly === true
