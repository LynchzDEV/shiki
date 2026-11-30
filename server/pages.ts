import { SHIKIDAN_BOT_ID } from './bots'
import { titleKey, UNTITLED_PAGE, type IndexedPage } from './html-pages'
import type { JobRecord } from './jobs'
import { indexable, previewStrict, threadRootOf } from './threads'

export type PreviewMode = 'auto' | 'click'
export type PageVersion = { id: string; v: number; turn: string; at: number; title: string | null; mode: PreviewMode; strict: boolean }
export type PageRow = { id: string; title: string; chat: { id: string; title: string }; updatedAt: number; versions: PageVersion[] }
export type PageScope = { bot?: string; group?: string }

export const PAGE_NOT_FOUND = 'page not found'
export const PAGE_GONE = 'This page is no longer in its chat.'

const PAGE_NUMBER = /^[1-9]\d*$/

type Found = { root: JobRecord; turn: JobRecord; page: IndexedPage }

export function pageId(turn: string, n: number): string {
  return `${turn}.${n}`
}

export function parsePageId(id: string): { turn: string; n: number } | null {
  const dot = id.lastIndexOf('.')
  const turn = id.slice(0, dot)
  const n = id.slice(dot + 1)
  return dot > 0 && PAGE_NUMBER.test(n) ? { turn, n: Number(n) } : null
}

function groupKey({ root, turn, page }: Found): string {
  return page.title === null ? `page\u0000${pageId(turn.id, page.n)}` : `title\u0000${root.id}\u0000${titleKey(page.title)}`
}

function rowOf(found: Found[]): PageRow {
  const sorted = found.toSorted((left, right) => left.turn.startedAt - right.turn.startedAt || left.page.n - right.page.n)
  const versions = sorted.map(({ root, turn, page }, index): PageVersion => ({
    id: pageId(turn.id, page.n),
    v: index + 1,
    turn: turn.id,
    at: turn.endedAt ?? turn.startedAt,
    title: page.title,
    mode: turn.web === true ? 'auto' : 'click',
    strict: previewStrict(root, turn),
  }))
  const root = sorted[0]!.root
  const newest = versions.at(-1)!
  return { id: versions[0]!.id, title: newest.title ?? (root.label || UNTITLED_PAGE), chat: { id: root.id, title: root.label }, updatedAt: newest.at, versions }
}

export function pageRows(entries: ReadonlyMap<string, readonly IndexedPage[]>, getJob: (id: string) => JobRecord | undefined, reads: (root: JobRecord) => boolean): PageRow[] {
  const groups = new Map<string, Found[]>()
  for (const [turnId, pages] of entries) {
    const turn = getJob(turnId)
    if (turn === undefined || !indexable(turn, getJob)) continue
    const root = getJob(threadRootOf(turn))!
    if (!reads(root)) continue
    for (const page of pages) {
      const found = { root, turn, page }
      const key = groupKey(found)
      const group = groups.get(key)
      if (group === undefined) groups.set(key, [found])
      else group.push(found)
    }
  }
  return [...groups.values()].map(rowOf).sort((left, right) => right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
}

export function inScope(root: JobRecord, scope: PageScope): boolean {
  if (scope.group !== undefined && root.group !== scope.group) return false
  return scope.bot === undefined || (root.group === undefined && (root.bot ?? SHIKIDAN_BOT_ID) === scope.bot)
}

export function chatFirst(rows: readonly PageRow[], chat: string | undefined): PageRow[] {
  return chat === undefined ? [...rows] : rows.toSorted((left, right) => Number(right.chat.id === chat) - Number(left.chat.id === chat))
}

export function searchRows(rows: readonly PageRow[], q: string): PageRow[] {
  const needle = q.toLowerCase()
  return rows.filter((row) => row.title.toLowerCase().includes(needle) || row.chat.title.toLowerCase().includes(needle))
}

export function findPage(rows: readonly PageRow[], id: string, v?: number): { row: PageRow; version: PageVersion } | null {
  for (const row of rows) {
    const named = row.id === id ? row.versions.at(-1) : row.versions.find((version) => version.id === id)
    if (named === undefined) continue
    const version = v === undefined ? named : row.versions[v - 1]
    return version === undefined ? null : { row, version }
  }
  return null
}
