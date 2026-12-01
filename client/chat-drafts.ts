import type { AttachmentKind } from './attachments'

export type Draft = { text: string; attachments: { path: string; kind: AttachmentKind }[] }
export type Composer = { read(): Draft; clear(): void; restore(draft: Draft): void }

export const NEW_CHAT_DRAFT = 'new'
export const groupDraftKey = (group: string): string => `group:${group}`
const isBlank = (draft: Draft | undefined): boolean => draft === undefined || (draft.text.trim() === '' && draft.attachments.length === 0)

export type ChatDrafts = ReturnType<typeof chatDrafts>

export function chatDrafts(composer: Composer) {
  const saved = new Map<string, Draft>()
  const unsent = new Map<string, Draft[]>()
  let owner = NEW_CHAT_DRAFT

  const switchTo = (next: string): void => {
    if (next === owner) return
    const current = composer.read()
    if (isBlank(current)) saved.delete(owner)
    else saved.set(owner, current)
    composer.clear()
    owner = next
    const draft = saved.get(next)
    saved.delete(next)
    if (draft !== undefined) composer.restore(draft)
  }

  const adopt = (from: string, to: string): void => {
    if (owner === from) owner = to
    const waiting = unsent.get(from)
    if (waiting === undefined) return
    unsent.delete(from)
    unsent.set(to, [...(unsent.get(to) ?? []), ...waiting])
  }

  const recover = (key: string, failed: Draft): 'restored' | 'unsent' => {
    const open = key === owner
    if (isBlank(open ? composer.read() : saved.get(key))) {
      if (open) composer.restore(failed)
      else saved.set(key, failed)
      return 'restored'
    }
    unsent.set(key, [...(unsent.get(key) ?? []), failed])
    return 'unsent'
  }

  const append = (key: string, extra: Draft): void => {
    const current = key === owner ? composer.read() : saved.get(key) ?? { text: '', attachments: [] }
    const gap = current.text === '' || extra.text === '' || /\s$/.test(current.text) ? '' : ' '
    const merged = { text: `${current.text}${gap}${extra.text}`, attachments: [...current.attachments, ...extra.attachments] }
    if (key !== owner) { saved.set(key, merged); return }
    composer.clear()
    composer.restore(merged)
  }

  const forget = (draft: Draft): void => {
    for (const [key, waiting] of unsent) {
      const left = waiting.filter(entry => entry !== draft)
      if (left.length === 0) unsent.delete(key)
      else unsent.set(key, left)
    }
  }

  return { owner: (): string => owner, switchTo, adopt, recover, append, unsent: (key: string): readonly Draft[] => unsent.get(key) ?? [], forget }
}
