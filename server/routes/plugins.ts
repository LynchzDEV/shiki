import { join, resolve } from 'node:path'

import { Elysia } from 'elysia'

import { verifyBearerToken, type GuardContext } from '../auth'
import { SIGN_IN_UNAVAILABLE } from '../auth-plugin'
import { currentTeam, gate, principalOf } from '../gate'
import { NO_PLUGIN_CALLS } from './users'
import { CLICKUP_PLUGIN } from '../connectors/clickup'
import { TOKEN_TOO_SHORT, redactProviderText, tooShortToRedact } from '../log-redaction'
import { rememberSecrets } from '../remembered-secrets'
import { configDir } from '../secrets'
import { sentTurnToken } from '../turn-tokens'

const CLICKUP_TOOLS_ONLY = 'Bots reach ClickUp only through the ClickUp tools.'
export const PLUGIN_TOOLS_ONLY = 'Bots reach plugins only through the tools they are given.'
const BOT_TOOLS_IN_TURNS = 'Bot tools run only inside a bot turn.'
const CLICKUP_SETTINGS_PEOPLE_ONLY = "Bots can't change the ClickUp plugin's settings."
import { peerAddress, trustedHostRequest } from '../local-access'
import { validateWorkspaceCwd } from '../workspace'
import { ContextTooLarge, writeContextFile } from '../plugins/context-files'
import { createInstaller, type Installer } from '../plugins/installer'
import { addFromLink } from '../plugins/link'
import { addMarketplace, catalog, listMarketplaces, removeMarketplace } from '../plugins/marketplaces'
import type { RequirementConsent } from '../plugins/requirements'
import { defaultRuntimes, type Runtimes } from '../plugins/runtimes'
import { TOOL_METHOD_PREFIX, type Who } from '../plugins/runtime-trusted'
import { PLUGIN_APP, removeAppEverywhere } from '../app-grant'
import { setSetting, settingsView } from '../plugins/settings'
import { refreshContributions } from '../plugins/contributions'
import { syncEngineAssets } from '../engine-assets'
import { getInstalled, listInstalled, opensToMembers, pluginFolder, type InstalledPlugin } from '../plugins/store'

function failureBody(result: { ok: false; status: number }): Record<string, unknown> {
  const { ok: _ok, status: _status, ...body } = result
  return body
}

function successBody<T extends { ok: true }>(result: T): Record<string, unknown> {
  const { ok: _ok, ...body } = result
  return body
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const optionalText = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)
const isSecretSetting = async (id: string, key: string): Promise<boolean> => (await getInstalled(id))?.settingsFields?.some(field => field.key === key && field.type === 'secret') === true

const CONSENT_ACTIONS: RequirementConsent['action'][] = ['install', 'update', 'enable']

function consentList(value: unknown): RequirementConsent[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.flatMap((entry): RequirementConsent[] => {
    const record = typeof entry === 'object' && entry !== null ? entry as Record<string, unknown> : {}
    const action = CONSENT_ACTIONS.find(candidate => candidate === record.action)
    if (typeof record.id !== 'string' || action === undefined) return []
    return [{ id: record.id, action, ...(typeof record.commit === 'string' ? { commit: record.commit } : {}), ...(typeof record.repo === 'string' ? { repo: record.repo } : {}), ...(typeof record.marketplace === 'string' ? { marketplace: record.marketplace } : {}) }]
  })
}

export async function whoOf(request: Request, team: boolean): Promise<Who> {
  const principal = principalOf(request)
  const cli = principal.via === 'token' || await verifyBearerToken(request.headers.get('authorization'))
  return { userId: team ? principal.userId : null, role: principal.role, team, via: cli ? 'cli' : 'screen' }
}

const memberView = ({ id, name, version, description, runtime, commit, icon, screen, enabled, updatedAt }: InstalledPlugin) =>
  ({ id, name, version, description, runtime, commit, ...(icon === undefined ? {} : { icon }), ...(screen === undefined ? {} : { screen }), enabled, updatedAt })

const PUBLIC_DIR = resolve(import.meta.dir, '..', '..', 'public')

// ponytail: legacy window.__MC_PLUGIN__ and MC_PLUGIN_* env, drop after plugins move to skd-plugin-sdk
export const FRAME_LAYOUT_SCRIPT = `(()=>{const root=document.documentElement;const set=v=>{root.dataset.layout=v==='mobile'?'mobile':'desktop'};set(new URLSearchParams(location.search).get('layout'));addEventListener('message',e=>{if(e.source===parent&&e.data&&typeof e.data.skdLayout==='string')set(e.data.skdLayout)})})()`

function frameHtml(id: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/plugin-frame/${id}/ui.css"></head><body><div id="root"></div><script>${FRAME_LAYOUT_SCRIPT}</script><script>window.__SKD_PLUGIN__=window.__MC_PLUGIN__={id:"${id}",runtime:"isolated"}</script><script src="/plugin-frame/${id}/screen.js"></script></body></html>`
}

function frameCsp(host: string): string {
  const origin = `http://${host}`
  return `default-src 'none'; script-src ${origin} 'unsafe-inline'; style-src ${origin} 'unsafe-inline'; img-src ${origin} data:; connect-src 'none'; frame-ancestors ${origin}`
}

async function isolatedScreenPlugin(id: string): Promise<boolean> {
  const installed = await getInstalled(id)
  return installed !== null && installed.enabled && installed.runtime === 'isolated'
}

// A sandboxed plugin frame has an opaque origin, so its asset requests look cross-site to the gate; the handlers still 404 anything but an enabled isolated plugin's own assets.
const FRAME_ASSET_PATH = /^\/plugin-frame\/[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])\/(?:screen\.js|ui\.css)?$/

async function gateExceptFrameAssets(context: GuardContext): Promise<void | { error: string }> {
  const request = context.request
  if (request.method === 'GET'
    && FRAME_ASSET_PATH.test(new URL(request.url).pathname)
    && trustedHostRequest(request, peerAddress(context.server, request))) return
  return gate(context)
}

export function pluginsRoutes(deps: { installer?: Installer; runtimes?: Runtimes; onChanged?: (id: string) => void } = {}) {
  const installer = deps.installer ?? createInstaller()
  const runtimesPromise = deps.runtimes === undefined ? defaultRuntimes() : Promise.resolve(deps.runtimes)
  return new Elysia()
    .onBeforeHandle(gateExceptFrameAssets)
    .get('/api/plugins', async ({ request }) => {
      const pool = await runtimesPromise
      const plugins = await listInstalled()
      if (principalOf(request).role !== 'admin') return { plugins: plugins.filter(opensToMembers).map(plugin => ({ ...memberView(plugin), state: pool.stateOf(plugin) })) }
      return { plugins: plugins.map(plugin => ({ ...plugin, state: pool.stateOf(plugin) })) }
    })
    .get('/api/plugins/marketplaces', async () => ({ marketplaces: await listMarketplaces() }))
    .post('/api/plugins/marketplaces', async ({ body, set }) => {
      const result = await addMarketplace(text((body as Record<string, unknown> | null)?.url))
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return { marketplaces: await listMarketplaces() }
    })
    .delete('/api/plugins/marketplaces', async ({ body, set }) => {
      const result = await removeMarketplace(text((body as Record<string, unknown> | null)?.url))
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return { marketplaces: await listMarketplaces() }
    })
    .get('/api/plugins/catalog', async () => ({ entries: await catalog() }))
    .post('/api/plugins/preview', async ({ body, set }) => {
      const parsed = (body ?? {}) as Record<string, unknown>
      const result = await installer.preview({ repo: text(parsed.repo), ref: text(parsed.ref), marketplace: optionalText(parsed.marketplace) })
      if (!result.ok) { set.status = result.status; return failureBody(result) }
      return successBody(result)
    })
    .post('/api/plugins/add-link', async ({ body, set }) => {
      const parsed = (body ?? {}) as Record<string, unknown>
      const result = await addFromLink(installer, text(parsed.url).trim(), optionalText(parsed.ref)?.trim())
      if (!result.ok) { set.status = result.status; return { error: result.error, ...(result.step ? { step: result.step } : {}) } }
      if (result.kind === 'marketplace') return { kind: 'marketplace' }
      return { kind: 'plugin', ref: result.ref, ...successBody(result.preview) }
    })
    .post('/api/plugins/install', async ({ body, set }) => {
      const parsed = (body ?? {}) as Record<string, unknown>
      const result = await installer.install({
        repo: text(parsed.repo),
        ref: text(parsed.ref),
        commit: text(parsed.commit),
        trust: parsed.trust === true,
        marketplace: optionalText(parsed.marketplace),
        requirements: consentList(parsed.requirements),
      })
      if (!result.ok) { set.status = result.status; return failureBody(result) }
      return successBody(result)
    })
    .post('/api/plugins/:id/update', async ({ params, body, set }) => {
      const parsed = (body ?? {}) as Record<string, unknown>
      const result = await installer.update(params.id, {
        ref: optionalText(parsed.ref),
        commit: text(parsed.commit),
        accept: parsed.accept === true,
        trust: parsed.trust === true,
        repo: optionalText(parsed.repo),
        requirements: consentList(parsed.requirements),
      })
      if (!result.ok) { set.status = result.status; return failureBody(result) }
      return successBody(result)
    })
    .delete('/api/plugins/:id', async ({ params, body, set }) => {
      const { keepData, force } = (body ?? {}) as Record<string, unknown>
      if (keepData !== undefined && typeof keepData !== 'boolean') {
        set.status = 400
        return { error: 'keepData must be true or false' }
      }
      const result = await installer.uninstall(params.id, { keepData: keepData === undefined ? undefined : keepData, force: force === true })
      if (!result.ok) { set.status = result.status; return failureBody(result) }
      await removeAppEverywhere(`${PLUGIN_APP}${params.id}`)
      return { ok: true, keptData: result.keptData }
    })
    .patch('/api/plugins/:id', async ({ params, body, set }) => {
      const { enabled, force } = (body ?? {}) as Record<string, unknown>
      if (typeof enabled !== 'boolean') { set.status = 400; return { error: 'enabled must be true or false' } }
      const result = await installer.setEnabled(params.id, enabled, { force: force === true })
      if (!result.ok) { set.status = result.status; return failureBody(result) }
      deps.onChanged?.(params.id)
      return successBody(result)
    })
    .get('/api/plugins/:id/settings', async ({ params, set }) => {
      const result = await settingsView(params.id)
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      return result.value
    })
    .put('/api/plugins/:id/settings', async ({ params, body, request, set }) => {
      if (params.id === CLICKUP_PLUGIN && sentTurnToken(request)) { set.status = 403; return { error: CLICKUP_SETTINGS_PEOPLE_ONLY } }
      const parsed = (body ?? {}) as Record<string, unknown>
      if (typeof parsed.key !== 'string' || parsed.key === '') { set.status = 400; return { error: 'key is required' } }
      if (parsed.value !== null && typeof parsed.value !== 'string') { set.status = 400; return { error: 'value must be a string or null' } }
      if (typeof parsed.value === 'string' && parsed.value !== '' && tooShortToRedact(parsed.value) && await isSecretSetting(params.id, parsed.key)) { set.status = 400; return { error: TOKEN_TOO_SHORT } }
      if (typeof parsed.value === 'string') rememberSecrets(configDir(), [parsed.value])
      const result = await setSetting(params.id, parsed.key, parsed.value)
      if (!result.ok) { set.status = result.status; return { error: result.error } }
      deps.onChanged?.(params.id)
      const refreshed = await refreshContributions(params.id, { sync: syncEngineAssets })
      if (!refreshed.ok) { set.status = 409; return { error: `Setting saved, but the plugin's agents and skills could not be updated: ${refreshed.error}` } }
      return result.value
    })
    .post('/api/plugins/:id/context', async ({ params, body, set }) => {
      const installed = await getInstalled(params.id)
      if (installed === null) { set.status = 404; return { error: 'That plugin is not installed' } }
      if (!installed.enabled) { set.status = 409; return { error: 'This plugin is turned off' } }
      if ((installed.permissions.sessions ?? []).length === 0) { set.status = 403; return { error: 'This plugin did not ask to start sessions' } }
      const parsed = (body ?? {}) as Record<string, unknown>
      if (typeof parsed.name !== 'string' || parsed.name === '') { set.status = 400; return { error: 'name is required' } }
      if (typeof parsed.markdown !== 'string') { set.status = 400; return { error: 'markdown is required' } }
      if (typeof parsed.cwd !== 'string' || parsed.cwd === '') { set.status = 400; return { error: 'cwd is required' } }
      const folder = await validateWorkspaceCwd(parsed.cwd, undefined, { requireGit: false })
      if (!folder.ok) { set.status = 400; return { error: folder.error } }
      try {
        return { path: await writeContextFile(params.id, { name: parsed.name, markdown: parsed.markdown }, new Date(), folder.path) }
      } catch (error) {
        if (error instanceof ContextTooLarge) { set.status = 400; return { error: error.message } }
        throw error
      }
    })
    .post('/api/plugins/:id/call', async ({ params, body, request, set }) => {
      if (sentTurnToken(request)) { set.status = 403; return { error: params.id === CLICKUP_PLUGIN ? CLICKUP_TOOLS_ONLY : PLUGIN_TOOLS_ONLY } }
      const mode = currentTeam()?.mode()
      if (mode?.broken === true && principalOf(request).via !== 'token') { set.status = 503; return { error: SIGN_IN_UNAVAILABLE } }
      if (mode !== undefined && params.id === mode.plugin) { set.status = 403; return { error: NO_PLUGIN_CALLS } }
      const installed = await getInstalled(params.id)
      if (installed === null) { set.status = 404; return { error: 'That plugin is not installed' } }
      if (!installed.enabled) { set.status = 409; return { error: 'This plugin is turned off' } }
      const parsed = (body ?? {}) as Record<string, unknown>
      if (typeof parsed.method !== 'string' || parsed.method === '') { set.status = 400; return { error: 'method is required' } }
      if (parsed.method.startsWith(TOOL_METHOD_PREFIX)) { set.status = 403; return { error: BOT_TOOLS_IN_TURNS } }
      const pool = await runtimesPromise
      const runtime = await pool.getRuntime(installed)
      if (!runtime.ok) { set.status = runtime.status; return { error: runtime.error } }
      const outcome = await runtime.runtime.call(parsed.method, parsed.params, await whoOf(request, mode?.on === true))
      if (!outcome.ok) { set.status = outcome.status; return { error: redactProviderText(outcome.error) } }
      return { result: outcome.result }
    })
    .get('/api/plugins/:id/icon', async ({ params, set }) => {
      const installed = await getInstalled(params.id)
      if (installed === null || !installed.enabled || installed.icon === undefined) { set.status = 404; return { error: 'not found' } }
      const type = installed.icon.endsWith('.svg') ? 'image/svg+xml' : installed.icon.endsWith('.png') ? 'image/png' : null
      if (type === null) { set.status = 404; return { error: 'not found' } }
      const file = Bun.file(join(pluginFolder(params.id), installed.icon))
      if (!await file.exists()) { set.status = 404; return { error: 'not found' } }
      return new Response(file, { headers: { 'content-type': type } })
    })
    .get('/plugin-module/:id/screen.js', async ({ params, set }) => {
      const installed = await getInstalled(params.id)
      if (installed === null || !installed.enabled || installed.runtime !== 'trusted') {
        set.status = 404
        return { error: 'not found' }
      }
      const file = Bun.file(join(pluginFolder(params.id), '.mc-build', 'screen.js'))
      if (!await file.exists()) { set.status = 404; return { error: 'not found' } }
      return new Response(file, { headers: { 'content-type': 'text/javascript' } })
    })
    .get('/plugin-frame/:id/', async ({ params, request }) => {
      if (!await isolatedScreenPlugin(params.id)) return new Response('not found', { status: 404 })
      const host = request.headers.get('host') ?? '127.0.0.1:7777'
      return new Response(frameHtml(params.id), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': frameCsp(host) },
      })
    })
    .get('/plugin-frame/:id/screen.js', async ({ params }) => {
      if (!await isolatedScreenPlugin(params.id)) return new Response('not found', { status: 404 })
      const file = Bun.file(join(pluginFolder(params.id), '.mc-build', 'screen.js'))
      if (!await file.exists()) return new Response('not found', { status: 404 })
      return new Response(file, { headers: { 'content-type': 'text/javascript' } })
    })
    .get('/plugin-frame/:id/ui.css', async ({ params }) => {
      if (!await isolatedScreenPlugin(params.id)) return new Response('not found', { status: 404 })
      const file = Bun.file(join(PUBLIC_DIR, 'plugin-ui.css'))
      if (!await file.exists()) return new Response('not found', { status: 404 })
      return new Response(file, { headers: { 'content-type': 'text/css' } })
    })
}
