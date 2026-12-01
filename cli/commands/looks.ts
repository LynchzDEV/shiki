import { segment } from '../client'
import { arg, emit, records, textArg, type Command, type Context } from '../command'
import { cell, relativeAge, table } from '../format'

type Json = Record<string, unknown>

const NONE_YET = 'No characters yet. Make one with: shiki looks make "<description>"\n'

async function listLooks(ctx: Context): Promise<void> {
  const listed = await ctx.client.get('/api/looks')
  const looks = records(listed, 'looks')
  emit(ctx, listed, () => looks.length === 0 ? NONE_YET : table(looks, [
    { header: 'KIND', value: look => cell(look.kind) },
    { header: 'WORDS', value: look => cell(look.prompt) },
    { header: 'MADE', value: look => relativeAge(typeof look.createdAt === 'string' ? Date.parse(look.createdAt) : undefined) },
  ]))
}

async function makeLook(ctx: Context): Promise<void> {
  const description = await textArg(ctx, 'description')
  const made = await ctx.client.post('/api/looks/make', { description }) as Json
  const saved = await ctx.client.post('/api/looks', { shape: made.shape, prompt: description })
  const kind = String(made.kind)
  emit(ctx, saved, () => `Made ${kind} and saved it to My characters.\nPut it on a bot with: shiki bots edit <bot> --character ${kind}\n`)
}

async function removeLook(ctx: Context): Promise<void> {
  const kind = arg(ctx, 'kind')
  const removed = await ctx.client.del(`/api/looks/${segment(kind)}`)
  emit(ctx, removed, () => `Removed ${kind} from My characters. Bots that use it keep it.\n`)
}

export const lookCommands: Command[] = [
  { path: ['looks'], summary: 'List My characters: the characters you made with AI (only you see this list)', run: listLooks },
  { path: ['looks', 'list'], summary: 'List My characters: the characters you made with AI (only you see this list)', run: listLooks },
  { path: ['looks', 'make'], args: ['description'], summary: 'Make a character with the plan role AI from a few words (- reads stdin) and save it to My characters', run: makeLook },
  { path: ['looks', 'remove'], args: ['kind'], summary: 'Take a character off My characters; bots that use it keep it', run: removeLook },
]
