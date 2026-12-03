import { Elysia } from 'elysia'

import { gate, openNow, principalOf, staleOpen, type Principal } from '../gate'
import type { BotAsks } from '../bot-asks'
import { hiddenThread, type JobManager, type JobRecord } from '../jobs'
import type { GroupStore } from '../groups'
import { GROUP_PEOPLE_ONLY, canWriteChat, firstAdminNow, groupLookup, onlyOwnerCanReply, ownerOf, readsJob } from '../ownership'
import { groupRootOf } from '../threads'
import { turnPrincipal } from '../turn-tokens'
import { actorSlot, admittedActor, turnActor, type AdmittedActor } from '../connectors/actor'
import { modeNow } from '../connectors/run'

const TURN_CANT_ASK = "This turn can't ask other bots."
const WHOSE_LOGINS = 'Ask again so Shikidan knows whose logins to use.'
const ASK_NOT_FOUND = 'ask not found'

export function botAsksRoutes(manager: JobManager, asks: BotAsks, groups?: Pick<GroupStore, 'getAny' | 'listAny'>): Elysia {
  const groupOf = async (root: JobRecord) => root.group === undefined ? null : await groups?.getAny(root.group) ?? null
  const reads = async (principal: Principal, root: JobRecord): Promise<boolean> => {
    const groupOf = groups === undefined ? () => null : await groupLookup(groups)
    return principal.via === 'open' ? openNow(principal) : readsJob(principal, root, manager.getJob, groupOf)
  }
  const headOf = (chatId: string): JobRecord | undefined => {
    const named = manager.getJob(chatId)
    return named === undefined ? undefined : groupRootOf(named, manager.getJob) ?? named
  }
  const mayReadAsksOf = async (request: Request, chatId: string | undefined): Promise<boolean> => {
    const principal = principalOf(request)
    if (principal.via === 'open') return openNow(principal)
    if (chatId === undefined) return false
    if (principal.via === 'turn') return principal.chatId === chatId
    const root = headOf(chatId)
    return root !== undefined && (await reads(principal, root))
  }
  return new Elysia()
    .onBeforeHandle(gate)
    .post('/api/bots/ask', async ({ body, set, request }) => {
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      if (typeof payload.bot !== 'string' || typeof payload.question !== 'string') { set.status = 400; return { error: 'Send bot and question.' } }
      const principal = await turnPrincipal(request, manager.getJob)
      let chatId: string
      let askTurn: string | null = null
      let admitted: Partial<AdmittedActor>
      if (principal !== null) {
        const turn = principal === 'invalid' ? undefined : manager.getJob(principal.turn)
        const chat = principal === 'invalid' ? undefined : manager.getJob(principal.chatId)
        if (principal === 'invalid' || turn?.purpose !== 'chat' || turn.askChat !== undefined || chat === undefined || hiddenThread(chat)) { set.status = 403; return { error: TURN_CANT_ASK } }
        chatId = principal.chatId
        askTurn = principal.turn
        const mode = modeNow()
        const actor = turnActor(turn, manager.getJob, mode.firstAdmin)
        if (actorSlot(actor, mode) === null) { set.status = 403; return { error: WHOSE_LOGINS } }
        admitted = actor === undefined ? {} : { actor }
      } else {
        if (typeof payload.chat !== 'string' || payload.chat === '') { set.status = 400; return { error: 'Send chat with the chat id.' } }
        const root = headOf(payload.chat)
        chatId = root?.id ?? payload.chat
        const principalHere = principalOf(request)
        if (!openNow(principalHere) && (root === undefined || !(await reads(principalHere, root)))) { set.status = 404; return { error: 'job not found' } }
        if (root !== undefined && !canWriteChat(principalOf(request), root, await groupOf(root))) { set.status = 403; return { error: root.group === undefined ? await onlyOwnerCanReply(ownerOf(root, firstAdminNow())) : GROUP_PEOPLE_ONLY } }
        admitted = admittedActor(principalOf(request).via !== 'open', headOf(chatId)?.owner, firstAdminNow())
      }
      const result = await asks.startAsk({ chatId, askTurn, targetId: payload.bot, question: payload.question, ...admitted })
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      if (staleOpen(request)) { set.status = 404; return { error: 'job not found' } }
      return { thread: result.thread, turn: result.turn }
    })
    .get('/api/bots/asks', async ({ query, set, request }) => {
      const chat = typeof query.chat === 'string' ? query.chat : ''
      if (chat === '') { set.status = 400; return { error: 'Send chat with the chat id.' } }
      if (!(await mayReadAsksOf(request, chat))) { set.status = 404; return { error: 'chat not found' } }
      const listed = await asks.asksOfChat(chat)
      if (staleOpen(request)) { set.status = 404; return { error: 'chat not found' } }
      return { asks: listed }
    })
    .get('/api/bots/asks/:turn', async ({ params, set, request }) => {
      if (!(await mayReadAsksOf(request, manager.getJob(params.turn)?.askChat))) { set.status = 404; return { error: ASK_NOT_FOUND } }
      const status = await asks.askStatus(params.turn)
      if (status === null || staleOpen(request)) { set.status = 404; return { error: ASK_NOT_FOUND } }
      return status
    })
}
