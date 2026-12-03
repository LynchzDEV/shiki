import { Elysia } from 'elysia'

import { gate, principalOf } from '../gate'
import { isServerOwner } from '../ownership'
import { createTokenSampler, type TokenSampler } from '../meta'
import { createQuotaCache, type ExternalSession, fetchQuotaComposite, type QuotaComposite } from '../quota'
import { readSecrets } from '../secrets'
import { createClaudeAccounts } from '../claude-accounts'

export const tokenSampler: TokenSampler = createTokenSampler()

export const quotaCache = createQuotaCache<QuotaComposite>(async () => {
  const composite = await fetchQuotaComposite(await readSecrets())
  if (composite.claude.available) {
    const burn = composite.claude.nonCacheTokens ?? null
    if (burn !== null) tokenSampler.record(burn, Date.now())
  }
  return composite
})

export function quotaRoutes(deps: { externalSessions: () => Promise<ExternalSession[]> }) {
  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/quota', async () => {
      const [composite, account] = await Promise.all([quotaCache.get(), createClaudeAccounts().active()])
      return { ...composite, claude: { ...composite.claude, account } }
    })
    .get('/api/sessions/external', async ({ request, set }) => {
      if (!isServerOwner(principalOf(request))) { set.status = 404; return { error: 'not found' } }
      return { sessions: await deps.externalSessions() }
    })
}
