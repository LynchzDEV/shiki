import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { APPS_TURN_ENV, appsMcpServer, type BridgeApps } from './apps-proxy'
import { readEnv } from './env'

const NO_CARD = 'This tool needs a person’s OK, and this AI can’t show the card for it, so it didn’t run.'

const turnSchema = z.object({
  url: z.string().url(), token: z.string().min(1), key: z.string().min(1), test: z.boolean(),
  tools: z.array(z.object({ short: z.string(), title: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()), write: z.boolean(), decision: z.enum(['allow', 'ask', 'approve']) })),
})

const apps: BridgeApps = turnSchema.parse(JSON.parse(readEnv(APPS_TURN_ENV) ?? 'null'))
const server = appsMcpServer(apps, { fetch, waitMs: ms => Bun.sleep(ms), emit: () => {}, ask: async () => NO_CARD })
await server.connect(new StdioServerTransport())
