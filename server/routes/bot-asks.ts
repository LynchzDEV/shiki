import { Elysia } from 'elysia'

import { gate, principalOf } from '../gate'
import type { BotAsks } from '../bot-asks'
import { hiddenThread, type JobManager, type JobRecord } from '../jobs'
import type { GroupStore } from '../groups'
import { GROUP_PEOPLE_ONLY, canReadChat, canWriteChat, firstAdminNow, isMember, onlyOwnerCanReply, ownerOf } from '../ownership'
import { groupRootOf } from '../threads'
import { turnPrincipal } from '../turn-tokens'

const TURN_CANT_ASK = "This turn can't ask other bots."
const ASK_NOT_FOUND = 'ask not found'

export function botAsksRoutes(manager: JobManager, asks: BotAsks, groups?: Pick<GroupStore, 'getAny'>): Elysia {
  const groupOf = async (root: JobRecord) => root.group === undefined ? null : await groups?.getAny(root.group) ?? null
  const headOf = (chatId: string): JobRecord | undefined => {
    const named = manager.getJob(chatId)
    return named === undefined ? undefined : groupRootOf(named, manager.getJob) ?? named
  }
  const mayReadAsksOf = async (request: Request, chatId: string | undefined): Promise<boolean> => {
    const principal = principalOf(request)
    if (!isMember(principal)) return true
    if (chatId === undefined) return false
    if (principal.via === 'turn') return principal.chatId === chatId
    const root = headOf(chatId)
    return root !== undefined && canReadChat(principal, root, await groupOf(root))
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
        const root = headOf(payload.chat)
        chatId = root?.id ?? payload.chat
        if (root !== undefined && !canWriteChat(principalOf(request), root, await groupOf(root))) { set.status = 403; return { error: root.group === undefined ? await onlyOwnerCanReply(ownerOf(root, firstAdminNow())) : GROUP_PEOPLE_ONLY } }
      }
      const result = await asks.startAsk({ chatId, askTurn, targetId: payload.bot, question: payload.question })
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return { thread: result.thread, turn: result.turn }
    })
    .get('/api/bots/asks', async ({ query, set, request }) => {
      const chat = typeof query.chat === 'string' ? query.chat : ''
      if (chat === '') { set.status = 400; return { error: 'Send chat with the chat id.' } }
      if (!(await mayReadAsksOf(request, chat))) { set.status = 404; return { error: 'chat not found' } }
      return { asks: await asks.asksOfChat(chat) }
    })
    .get('/api/bots/asks/:turn', async ({ params, set, request }) => {
      if (!(await mayReadAsksOf(request, manager.getJob(params.turn)?.askChat))) { set.status = 404; return { error: ASK_NOT_FOUND } }
      const status = await asks.askStatus(params.turn)
      if (status === null) { set.status = 404; return { error: ASK_NOT_FOUND } }
      return status
    })
}
