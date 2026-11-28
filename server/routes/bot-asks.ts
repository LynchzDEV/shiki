import { Elysia } from 'elysia'

import { gate, principalOf } from '../gate'
import type { BotAsks } from '../bot-asks'
import { hiddenThread, type JobManager } from '../jobs'
import { canWrite, firstAdminNow, isMember, onlyOwnerCanReply, ownerOf } from '../ownership'
import { turnPrincipal } from '../turn-tokens'

const TURN_CANT_ASK = "This turn can't ask other bots."
const ASK_NOT_FOUND = 'ask not found'

export function botAsksRoutes(manager: JobManager, asks: BotAsks): Elysia {
  const chatOwner = (chatId: string): string | null => {
    const root = manager.getJob(chatId)
    return root === undefined ? null : ownerOf(root, firstAdminNow())
  }
  const mayReadAsksOf = (request: Request, chatId: string | undefined): boolean => {
    const principal = principalOf(request)
    if (!isMember(principal)) return true
    if (chatId === undefined) return false
    return principal.via === 'turn' ? principal.chatId === chatId : manager.getJob(chatId) !== undefined && chatOwner(chatId) === principal.userId
  }
  return new Elysia()
    .onBeforeHandle(gate)
    .post('/api/bots/ask', async ({ body, set, request }) => {
      const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
      if (typeof payload.bot !== 'string' || typeof payload.question !== 'string') { set.status = 400; return { error: 'Send bot and question.' } }
      const principal = await turnPrincipal(request, manager.getJob)
      let chatId: string
      let askTurn: string | null = null
      if (principal !== null) {
        const turn = principal === 'invalid' ? undefined : manager.getJob(principal.turn)
        const chat = principal === 'invalid' ? undefined : manager.getJob(principal.chatId)
        if (principal === 'invalid' || turn?.purpose !== 'chat' || turn.askChat !== undefined || chat === undefined || hiddenThread(chat)) { set.status = 403; return { error: TURN_CANT_ASK } }
        chatId = principal.chatId
        askTurn = principal.turn
      } else {
        if (typeof payload.chat !== 'string' || payload.chat === '') { set.status = 400; return { error: 'Send chat with the chat id.' } }
        chatId = payload.chat
        const owner = chatOwner(chatId)
        if (manager.getJob(chatId) !== undefined && principalOf(request).via !== 'open' && !canWrite(principalOf(request), owner)) { set.status = 403; return { error: await onlyOwnerCanReply(owner) } }
      }
      const result = await asks.startAsk({ chatId, askTurn, targetId: payload.bot, question: payload.question })
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return { thread: result.thread, turn: result.turn }
    })
    .get('/api/bots/asks', async ({ query, set, request }) => {
      const chat = typeof query.chat === 'string' ? query.chat : ''
      if (chat === '') { set.status = 400; return { error: 'Send chat with the chat id.' } }
      if (!mayReadAsksOf(request, chat)) { set.status = 404; return { error: 'chat not found' } }
      return { asks: await asks.asksOfChat(chat) }
    })
    .get('/api/bots/asks/:turn', async ({ params, set, request }) => {
      if (!mayReadAsksOf(request, manager.getJob(params.turn)?.askChat)) { set.status = 404; return { error: ASK_NOT_FOUND } }
      const status = await asks.askStatus(params.turn)
      if (status === null) { set.status = 404; return { error: ASK_NOT_FOUND } }
      return status
    })
}
