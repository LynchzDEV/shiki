import { afterEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { APPS_KEY_HEADER, APPS_SERVER, APPS_TIMEOUT_MS, APPS_TURN_ENV, codexToolServerArgs, toolServerEntry, toolServerEnv, type BridgeApps } from '../server/apps-proxy'

type Seen = { auth: string | null; key: string | null; body: unknown }

let closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const close of closers.reverse()) await close()
  closers = []
})

function fakeShikidan(): { url: string; seen: Seen[] } {
  const seen: Seen[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      seen.push({ auth: request.headers.get('authorization'), key: request.headers.get(APPS_KEY_HEADER), body: await request.json() })
      return Response.json({ text: 'The desk shows PINEAPPLE.', isError: false, images: [{ data: 'iVBORw0K', mimeType: 'image/png' }] })
    },
  })
  closers.push(() => server.stop(true))
  return { url: `http://127.0.0.1:${server.port}`, seen }
}

const tool = (short: string, decision: 'allow' | 'ask' | 'approve', write = false) =>
  ({ short, title: `Computer · ${short}`, description: `${short} the desk`, inputSchema: { type: 'object', properties: { zoom: { type: 'number' } } }, write, decision })

async function connect(apps: BridgeApps): Promise<Client> {
  const entry = toolServerEntry()
  const transport = new StdioClientTransport({ command: entry.command, args: entry.args, env: { PATH: process.env.PATH ?? '', ...toolServerEnv(apps) } })
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(transport)
  closers.push(() => client.close())
  return client
}

describe('the standalone tool server', () => {
  test('lists the turn’s tools and runs a call through Shikidan with the turn token and key', async () => {
    const shikidan = fakeShikidan()
    const client = await connect({ url: shikidan.url, token: 'turn-token', key: 'apps-key', test: false, tools: [tool('p_computer__look', 'allow'), tool('p_computer__click', 'allow', true)] })
    const listed = await client.listTools()
    expect(listed.tools.map(entry => [entry.name, entry.annotations?.readOnlyHint])).toEqual([['p_computer__look', true], ['p_computer__click', false]])
    const result = await client.callTool({ name: 'p_computer__look', arguments: { zoom: 2 } })
    expect(result.content).toEqual([{ type: 'text', text: 'The desk shows PINEAPPLE.' }, { type: 'image', data: 'iVBORw0K', mimeType: 'image/png' }])
    expect(result.isError).toBe(false)
    expect(shikidan.seen).toEqual([{ auth: 'Bearer turn-token', key: 'apps-key', body: { tool: 'p_computer__look', input: { zoom: 2 } } }])
  })

  test('a tool that would ask is refused without calling Shikidan, since this AI has no card to show', async () => {
    const shikidan = fakeShikidan()
    const client = await connect({ url: shikidan.url, token: 'turn-token', key: 'apps-key', test: false, tools: [tool('p_computer__click', 'ask', true)] })
    const result = await client.callTool({ name: 'p_computer__click', arguments: {} })
    expect(result.isError).toBe(true)
    expect(shikidan.seen).toEqual([])
  })
})

describe('starting the tool server', () => {
  test('Codex gets the server, the 15-minute tool limit and the env name to forward, never the token', () => {
    const apps: BridgeApps = { url: 'http://127.0.0.1:7777', token: 'turn-token', key: 'apps-key', test: false, tools: [tool('p_computer__look', 'allow')] }
    const args = codexToolServerArgs()
    const prefix = `mcp_servers.${APPS_SERVER}.`
    expect(args.filter((_, index) => index % 2 === 0).every(flag => flag === '-c')).toBe(true)
    expect(args.filter((_, index) => index % 2 === 1)).toEqual([
      `${prefix}command=${JSON.stringify(process.execPath)}`,
      `${prefix}args=${JSON.stringify(toolServerEntry().args)}`,
      `${prefix}env_vars=${JSON.stringify([`SKD_${APPS_TURN_ENV}`])}`,
      `${prefix}tool_timeout_sec=${APPS_TIMEOUT_MS / 1000}`,
      `${prefix}startup_timeout_sec=30`,
    ])
    expect(args.join(' ')).not.toContain('turn-token')
    expect(JSON.parse(toolServerEnv(apps)[`SKD_${APPS_TURN_ENV}`]!)).toEqual(apps)
  })
})
