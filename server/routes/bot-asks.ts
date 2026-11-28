import { Elysia } from 'elysia'

import { requireLocal } from '../auth'
import type { BotAsks } from '../bot-asks'
import { hiddenThread, type JobManager } from '../jobs'
import { turnPrincipal } from '../turn-tokens'

const TURN_CANT_ASK = "This turn can't ask other bots."

export function botAsksRoutes(manager: JobManager, asks: BotAsks): Elysia {
  return new Elysia()
    .onBeforeHandle(requireLocal)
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
      }
      const result = await asks.startAsk({ chatId, askTurn, targetId: payload.bot, question: payload.question })
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return { thread: result.thread, turn: result.turn }
    })
    .get('/api/bots/asks', async ({ query, set }) => {
      const chat = typeof query.chat === 'string' ? query.chat : ''
      if (chat === '') { set.status = 400; return { error: 'Send chat with the chat id.' } }
      return { asks: await asks.asksOfChat(chat) }
    })
    .get('/api/bots/asks/:turn', async ({ params, set }) => {
      const status = await asks.askStatus(params.turn)
      if (status === null) { set.status = 404; return { error: 'ask not found' } }
      return status
    })
}
