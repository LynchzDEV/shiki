import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

process.stderr.write(`secret=${process.env.FAKE_MCP_SECRET}\n`)

const server = new McpServer({ name: 'fake', version: '1.0.0' })
server.registerTool('echo', { description: 'Echo the text', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({ content: [{ type: 'text', text }] }))
server.registerTool('fail', { description: 'Always fails' }, async () => ({ content: [{ type: 'text', text: 'it broke' }], isError: true }))
server.registerTool('env', { description: 'Read one variable', inputSchema: { name: z.string() } }, async ({ name }) => ({ content: [{ type: 'text', text: process.env[name] ?? 'none' }] }))
if (process.env.FAKE_MCP_LONG === '1') server.registerTool('long', { description: 'd'.repeat(2000) }, async () => ({ content: [{ type: 'text', text: 'long' }] }))

await server.connect(new StdioServerTransport())
