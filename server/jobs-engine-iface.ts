export type EngineSpawn = {
  cmd: string
  args: string[]
  env: Record<string, string>
  stdin?: string
  control?: boolean
  accountSelected?: boolean
}

export type EngineResolverParams = {
  engine: string
  prompt: string
  resumeSessionId?: string
  model?: string
  connection?: import('./agent-connections').AgentConnection
  coreRules?: string
  readOnly?: boolean
  mcpServers?: import('./workflows').WorkflowNode['mcpServers']
  purpose?: 'workflow-design' | 'look-design' | 'chat'
  edit?: boolean
  images?: import('./chat-bridge-core').BridgeImage[]
  permissionMode?: import('./chat-bridge-core').ChatPermissionMode
  forkSession?: boolean
  resumeSessionAt?: string
  allowedTools?: string[]
  disallowedTools?: string[]
  step?: boolean
  toolGuard?: import('./tool-guard').ToolGuard | null
  botName?: string
  ask?: import('./ask-bot-tool').BridgeAsk
  apps?: import('./apps-proxy').BridgeApps
  neverAlways?: boolean
  settingSources?: import('./chat-bridge-core').SettingSource[]
  claudeAccount?: string
  activeClaudeAccount?: string
}

export type EngineResolver = (params: EngineResolverParams) => EngineSpawn | Promise<EngineSpawn>


export const fakeEchoResolver: EngineResolver = ({ engine, prompt }) => ({
  cmd: 'echo',
  args: [`[fake:${engine}] ${prompt}`],
  env: {},
})

import { buildEnv, fakeEnginesEnabled, modelArgs, resolveBinary, resolveEngine, stepEnv, type EngineName, ENGINE_NAMES } from './engines'
import { createConnectionStore } from './agent-connections'
import { modelDiscovery } from './model-discovery'
import { chatEnv, ensureChatProfile } from './chat-profile'
import { ensureWorkerProfiles } from './worker-profile'
import type { BridgeLaunch } from './chat-bridge-core'
import { codexToolServerArgs, toolServerEnv } from './apps-proxy'
import { join } from 'node:path'
import { readEnv } from './env'
import { workerPluginSettings } from './worker-plugin-guard'
import { ActiveAccountMissingError, accountTokenEnv, baseEngine, createClaudeAccounts } from './claude-accounts'

export function engineArgs(engine: EngineName, prompt: string, resumeSessionId?: string, model?: string): string[] {
  if (engine === 'codex') {
    return resumeSessionId === undefined
      ? ['exec', '--dangerously-bypass-approvals-and-sandbox', '--json', ...modelArgs('codex', model), prompt]
      : ['exec', '--dangerously-bypass-approvals-and-sandbox', 'resume', '--json', ...modelArgs('codex', model), resumeSessionId, prompt]
  }
  const resume = resumeSessionId === undefined ? [] : ['--resume', resumeSessionId]
  return [...resume, '-p', prompt, '--output-format', 'stream-json', '--verbose', ...modelArgs(engine, model)]
}

export function engineSupportsResume(engine: string): boolean {
  return ENGINE_NAMES.includes(baseEngine(engine) as EngineName)
}

export const BOT_CHAT_COMPACT_TOKENS = 400_000
// Linux refuses one argument over 128 KiB (E2BIG)
const ARGUMENT_BYTES_MAX = 100_000

async function chatTurnEnv(engine: EngineName): Promise<Record<string, string>> {
  if (engine === 'codex') return chatEnv(engine, { claude: '', codex: (await ensureWorkerProfiles()).codex })
  const compact = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(BOT_CHAT_COMPACT_TOKENS) }
  return engine === 'glm' ? { ...chatEnv(engine, { claude: (await ensureChatProfile()).claude, codex: '' }), ...compact } : compact
}

export const BRIDGE_ENGINES: readonly EngineName[] = ['claude', 'glm']

export const bridgedEngine = (engine: string): boolean => BRIDGE_ENGINES.includes(baseEngine(engine) as EngineName)

export function chatUsesBridge(engine: string, purpose?: string): boolean {
  return purpose === 'chat' && BRIDGE_ENGINES.includes(engine as EngineName) && (!fakeEnginesEnabled() || readEnv('FAKE_CHAT_BRIDGE') === '1')
}

const BRIDGE_FIXTURES_DIR = join(import.meta.dir, '..', 'test', 'fixtures', 'chat-bridge')

async function chatBridgeSpawn(
  name: EngineName,
  params: Pick<EngineResolverParams, 'prompt' | 'resumeSessionId' | 'model' | 'coreRules' | 'edit' | 'images' | 'permissionMode' | 'forkSession' | 'resumeSessionAt' | 'allowedTools' | 'toolGuard' | 'botName' | 'ask' | 'apps' | 'neverAlways' | 'settingSources'>,
): Promise<EngineSpawn> {
  const launch: BridgeLaunch = {
    prompt: params.prompt ?? '',
    images: params.images ?? [],
    resumeSessionId: params.resumeSessionId ?? null,
    forkSession: params.forkSession === true,
    resumeSessionAt: params.resumeSessionAt ?? null,
    model: typeof params.model === 'string' && params.model !== '' ? params.model : null,
    permissionMode: params.permissionMode ?? 'settings',
    appendSystemPrompt: params.coreRules ?? '',
    disallowedTools: params.edit === false ? ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] : [],
    allowedTools: params.allowedTools ?? [],
    claudePath: resolveBinary(resolveEngine(name).cmd),
    toolGuard: params.toolGuard ?? null,
    botName: params.botName ?? null,
    ask: params.ask ?? null,
    apps: params.apps ?? null,
    ...(params.neverAlways === true ? { neverAlways: true } : {}),
    ...(params.settingSources === undefined ? {} : { settingSources: params.settingSources }),
  }
  const env = { ...(await buildEnv(name, { worker: false })), ...(await chatTurnEnv(name)) }
  return {
    cmd: process.execPath,
    args: [join(import.meta.dir, 'chat-bridge.ts')],
    env: fakeEnginesEnabled() ? { ...env, SKD_BRIDGE_FAKE: BRIDGE_FIXTURES_DIR } : env,
    stdin: JSON.stringify(launch),
    control: true,
  }
}

export const realEngineResolver: EngineResolver = async (params) => {
  const token = params.engine === 'claude' ? await selectedAccountToken(params) : null
  const spawn = await resolveSpawn(params)
  return token === null ? spawn : { ...spawn, env: accountTokenEnv(spawn.env, token), accountSelected: true }
}

async function selectedAccountToken({ claudeAccount, activeClaudeAccount }: EngineResolverParams): Promise<string | null> {
  if (claudeAccount !== undefined) return accountToken(claudeAccount)
  if (activeClaudeAccount === undefined) return null
  const token = await createClaudeAccounts().token(activeClaudeAccount)
  if (token === null) throw new ActiveAccountMissingError(activeClaudeAccount)
  return token
}

async function accountToken(name: string): Promise<string> {
  const token = await createClaudeAccounts().token(name)
  if (token === null) throw new Error(`Claude account ${name} was removed. Pick another AI in this bot's settings.`)
  return token
}

const resolveSpawn: EngineResolver = async ({ engine, prompt, resumeSessionId, model, connection, coreRules, mcpServers, readOnly, purpose, edit, images, permissionMode, forkSession, resumeSessionAt, allowedTools, disallowedTools, step, toolGuard, botName, ask, apps, neverAlways, settingSources }) => {
  const guarded = toolGuard !== undefined && toolGuard !== null
  if (guarded && !(ENGINE_NAMES.includes(engine as EngineName) && chatUsesBridge(engine, purpose))) throw new Error(`${engine} cannot enforce bot tools`)
  if (!ENGINE_NAMES.includes(engine as EngineName)) {
    if (disallowedTools?.length) throw new Error(`${engine} cannot enforce a deny list`)
    const selected = await modelDiscovery().effective(connection ?? await createConnectionStore().get(engine))
    if (selected.id !== engine) throw new Error('Connection does not match the selected engine')
    return { cmd: process.execPath, args: [join(import.meta.dir, 'agent-bridge.ts')], env: {}, stdin: JSON.stringify({ connection: selected, prompt, resumeSessionId, model, mcpServers, readOnly, purpose, edit }) }
  }
  if (engine === 'codex' && disallowedTools?.length) throw new Error('codex cannot enforce a deny list')
  if (mcpServers?.length) throw new Error('Attached MCP tools require an ACP connection; configure a native ACP adapter for this agent')
  const name = engine as EngineName
  if (chatUsesBridge(engine, purpose)) {
    return await chatBridgeSpawn(name, { prompt, resumeSessionId, model, coreRules, edit, images, permissionMode, forkSession, resumeSessionAt, allowedTools, toolGuard, botName, ask, apps, neverAlways, settingSources })
  }
  const viaStdin = name === 'codex' && Buffer.byteLength(prompt) > ARGUMENT_BYTES_MAX
  const promptArg = viaStdin ? '-' : prompt
  const args = readOnly ? name === 'codex'
    ? ['exec', '--sandbox', 'read-only', '--ignore-user-config', '-c', 'approval_policy="never"', '--json', ...modelArgs(name, model), promptArg]
    : ['-p', prompt, '--tools', '', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose', ...modelArgs(name, model)]
    : engineArgs(name, promptArg, resumeSessionId, model)
  if (coreRules) args.unshift(...(name === 'codex' ? ['-c', `developer_instructions=${JSON.stringify(coreRules)}`] : ['--append-system-prompt', coreRules]))
  if (purpose === 'chat' && name === 'codex') args.unshift('-c', `model_auto_compact_token_limit=${BOT_CHAT_COMPACT_TOKENS}`)
  const codexApps = purpose === 'chat' && name === 'codex' && apps !== undefined && apps !== null && apps.tools.length > 0 ? apps : null
  if (codexApps !== null) args.unshift(...codexToolServerArgs())
  if (purpose === 'chat' && edit === false && name !== 'codex') args.push('--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit')
  if (disallowedTools?.length) args.push('--disallowedTools', disallowedTools.join(','))
  if (purpose === 'chat' && name !== 'codex') args.push('--include-partial-messages')
  const pluginSettings = purpose !== 'chat' && name !== 'codex' ? workerPluginSettings() : null
  if (pluginSettings) args.push('--settings', pluginSettings)
  const env = purpose === 'chat'
    ? { ...(await buildEnv(name, { worker: false })), ...(await chatTurnEnv(name)) }
    : await buildEnv(name, { worker: !readOnly })
  const withStep = step === true && purpose !== 'chat' ? { ...env, ...stepEnv(name) } : env
  return { cmd: resolveBinary(resolveEngine(name).cmd), args, env: codexApps === null ? withStep : { ...withStep, ...toolServerEnv(codexApps) }, ...(viaStdin ? { stdin: prompt } : {}) }
}
