import { Elysia } from 'elysia'

import { createBotStore, type Bot } from '../bots'
import { ClaudeAccountError, ClaudeAccountInUseError, accountEngine, createClaudeAccounts, engineAccount } from '../claude-accounts'
import { gate } from '../gate'
import type { JobRecord } from '../jobs'
import { SECRETS_PEOPLE_ONLY, turnPrincipal } from '../turn-tokens'

type BotRef = { id: string; name: string }

const botsOn = (bots: Bot[], name: string): BotRef[] =>
  bots.filter(bot => engineAccount(bot.engine) === name).map(bot => ({ id: bot.id, name: bot.name }))

export function claudeAccountsRoutes(getJob: (id: string) => JobRecord | undefined): Elysia {
  const accounts = () => createClaudeAccounts()
  return new Elysia()
    .onBeforeHandle(gate)
    .onBeforeHandle(async ({ request, set }) => {
      if ((await turnPrincipal(request, getJob)) === null) return
      set.status = 403
      return { error: SECRETS_PEOPLE_ONLY }
    })
    .get('/api/claude-accounts', async () => {
      const [{ accounts: listed, active }, bots] = await Promise.all([accounts().snapshot(), createBotStore().list()])
      return { accounts: listed.map(account => ({ ...account, engine: accountEngine(account.name), bots: botsOn(bots, account.name) })), active }
    })
    .put('/api/claude-accounts/active', async ({ body, set }) => {
      const name = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).name : undefined
      if (name !== null && typeof name !== 'string') {
        set.status = 400
        return { error: 'Send {"name": "<account>"} or {"name": null} for the main login.' }
      }
      try {
        await accounts().use(name)
        return { active: await accounts().active() }
      } catch (error) {
        if (!(error instanceof ClaudeAccountError)) throw error
        set.status = 400
        return { error: error.message }
      }
    })
    .post('/api/claude-accounts', async ({ body, set }) => {
      const fields = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
      try {
        const account = await accounts().add(typeof fields.name === 'string' ? fields.name : '', typeof fields.code === 'string' ? fields.code : '')
        return { account: { ...account, engine: accountEngine(account.name) } }
      } catch (error) {
        if (!(error instanceof ClaudeAccountError)) throw error
        set.status = 400
        return { error: error.message }
      }
    })
    .delete('/api/claude-accounts/:name', async ({ params, set }) => {
      const removed = await accounts().remove(params.name).catch((error: unknown) => {
        if (error instanceof ClaudeAccountInUseError) return error
        throw error
      })
      if (removed instanceof ClaudeAccountInUseError) {
        set.status = 409
        return { error: removed.message }
      }
      if (!removed) {
        set.status = 404
        return { error: `There’s no Claude account called ${params.name}.` }
      }
      return { ok: true, stopped: botsOn(await createBotStore().list(), params.name) }
    }) as unknown as Elysia
}
