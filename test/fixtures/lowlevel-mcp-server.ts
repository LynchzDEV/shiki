import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js'

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] })

const server = new Server({ name: 'lowlevel', version: '1.0.0' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => {
  if (process.env.LOWLEVEL_HANG_LIST === '1') await new Promise(() => {})
  if (process.env.LOWLEVEL_MANY === '1') {
    const huge = { name: 'huge', inputSchema: { type: 'object' as const, description: 'x'.repeat(40_000) } }
    return { tools: [huge, ...Array.from({ length: 250 }, (_, index) => ({ name: `tool_${index}`, inputSchema: { type: 'object' as const } }))] }
  }
  return { tools: ['echo', 'rpcerr', 'hang', 'slow5', 'die', 'cwd', 'leak'].map(name => ({ name, inputSchema: { type: 'object' as const } })) }
})
server.setRequestHandler(CallToolRequestSchema, async request => {
  switch (request.params.name) {
    case 'rpcerr': throw new McpError(ErrorCode.InvalidParams, 'bad params from a model')
    case 'busy': throw new McpError(-32000, 'the server is busy')
    case 'hang': return await new Promise<never>(() => {})
    case 'slow5': await Bun.sleep(5000); return text('slow5 done')
    case 'die': setTimeout(() => process.exit(1), 10); return text('bye')
    case 'cwd': return text(process.cwd())
    case 'leak': throw new McpError(ErrorCode.InternalError, `upstream refused key ${process.env.LOWLEVEL_KEY}`)
    default: return text('echo')
  }
})
await server.connect(new StdioServerTransport())
