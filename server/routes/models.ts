import { Elysia } from 'elysia'

import { gate } from '../gate'
import { listModels, type ModelLists } from '../models'
import { onDiscoveryUpdate } from '../model-discovery'
import { createQuotaCache } from '../quota'

export const modelsCache = createQuotaCache<ModelLists>(() => listModels(), 5 * 60_000)
onDiscoveryUpdate(() => modelsCache.invalidate())

export const modelsRoutes = new Elysia().onBeforeHandle(gate).get('/api/models', () => modelsCache.get())
