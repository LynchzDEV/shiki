import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { pageFileName } from '../../server/html-pages'
import { segment } from '../client'
import { arg, countOpt, emit, expandHome, records, stringOpt, type Command, type Context, type OptionSpec } from '../command'
import { cell, keyValue, relativeAge, table } from '../format'

type Json = Record<string, unknown>

const DEFAULT_LIMIT = 50
const NO_PAGES = 'No pages yet.\n'
const STILL_INDEXING = 'Still looking through older chats; ids and version numbers may shift until it finishes. Run again soon for the full list.\n'

const botId = (id: string | undefined): string | undefined => id === 'shiki' ? 'shikidan' : id
const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const recordAt = (value: unknown, key: string): Json => isRecord(value) && isRecord(value[key]) ? value[key] : {}

function versionQuery(ctx: Context): { v?: string } {
  const version = countOpt(ctx, 'page-version')
  return version === undefined ? {} : { v: String(version) }
}

async function shownPage(ctx: Context): Promise<{ body: unknown; page: Json; version: Json; html: string }> {
  const body = await ctx.client.get(`/api/pages/${segment(arg(ctx, 'id'))}`, versionQuery(ctx))
  const html = isRecord(body) && typeof body.html === 'string' ? body.html : ''
  return { body, page: recordAt(body, 'page'), version: recordAt(body, 'version'), html }
}

function previewText(version: Json): string {
  if (version.strict === true) return 'strict: no scripts or network'
  return version.mode === 'auto' ? 'runs at once' : 'needs Run preview'
}

const titleOf = (page: Json, version: Json): string => String(version.title ?? page.title ?? '')

async function listPages(ctx: Context): Promise<void> {
  const limit = countOpt(ctx, 'limit') ?? DEFAULT_LIMIT
  const offset = countOpt(ctx, 'offset')
  const listed = await ctx.client.get('/api/pages', { limit: String(limit), offset: offset === undefined ? undefined : String(offset), q: stringOpt(ctx, 'search'), bot: botId(stringOpt(ctx, 'bot')), group: stringOpt(ctx, 'group') })
  const pages = records(listed, 'pages')
  const total = isRecord(listed) ? Number(listed.total ?? 0) : 0
  const start = offset ?? 0
  emit(ctx, listed, () => pages.length === 0 ? NO_PAGES : table(pages, [
    { header: 'ID', value: page => cell(page.id) },
    { header: 'TITLE', value: page => cell(page.title) },
    { header: 'CHAT', value: page => cell(recordAt(page, 'chat').title) },
    { header: 'VERSIONS', value: page => String(Array.isArray(page.versions) ? page.versions.length : 0) },
    { header: 'UPDATED', value: page => relativeAge(page.updatedAt) },
  ]))
  if (total > start + pages.length) ctx.err(`Showing ${start + 1}-${start + pages.length} of ${total}; use --offset ${start + pages.length} for more.\n`)
  if (isRecord(listed) && listed.indexing === true) ctx.err(STILL_INDEXING)
}

async function showPage(ctx: Context): Promise<void> {
  const { body, page, version, html } = await shownPage(ctx)
  const chat = recordAt(page, 'chat')
  const versions = Array.isArray(page.versions) ? page.versions.length : 0
  emit(ctx, body, () => `${keyValue({
    title: titleOf(page, version),
    id: version.id,
    version: `v${String(version.v)} of ${versions}`,
    chat: `${String(chat.title ?? '')} (${String(chat.id ?? '')})`,
    turn: version.turn,
    preview: previewText(version),
    updated: relativeAge(version.at),
  })}\n${html}`)
}

async function savePage(ctx: Context): Promise<void> {
  const { body, page, version, html } = await shownPage(ctx)
  const name = ctx.args.file ?? pageFileName(titleOf(page, version))
  try {
    await writeFile(resolve(ctx.cwd, expandHome(name)), html, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`${name} already exists; give another file name.`)
    throw error
  }
  emit(ctx, body, () => `Saved ${name}.\n`)
}

const LIST_OPTIONS: Record<string, OptionSpec> = {
  search: { type: 'string', description: 'only pages whose title or chat title contains this text', placeholder: 'TEXT' },
  bot: { type: 'string', description: "only pages from chats with this bot (shiki for Shiki); group chats don't count", placeholder: 'ID' },
  group: { type: 'string', description: "only pages from this group's chats", placeholder: 'ID' },
  limit: { type: 'string', description: `pages per call, 1 to 200 (default: ${DEFAULT_LIMIT})`, placeholder: 'N' },
  offset: { type: 'string', description: 'skip this many pages first', placeholder: 'N' },
}

const VERSION_OPTIONS: Record<string, OptionSpec> = { 'page-version': { type: 'string', description: 'version number to use (default: the newest)', placeholder: 'N' } }

export const pageCommands: Command[] = [
  { path: ['pages'], summary: 'List the html pages bots wrote in chats you can read, newest first', options: LIST_OPTIONS, run: listPages },
  { path: ['pages', 'list'], summary: 'List the html pages bots wrote in chats you can read, newest first', options: LIST_OPTIONS, run: listPages },
  { path: ['pages', 'show'], args: ['id'], summary: 'Show one page: its title, version, chat and preview mode, then its html', options: VERSION_OPTIONS, run: showPage },
  { path: ['pages', 'save'], args: ['id', 'file?'], summary: "Save a page's html to a file; never overwrites (default name: the page title)", options: VERSION_OPTIONS, run: savePage },
]
