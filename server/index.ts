import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { staticPlugin } from '@elysiajs/static'
import { Elysia } from 'elysia'

import { maybeAutoReview } from './auto-review'
import { admitPublicHost, googleSignInDomain } from './cloudflare-access'
import { createMailer } from './mail'
import { mailRoutes } from './routes/mail'
import { claudeAccountsRoutes } from './routes/claude-accounts'
import { updateRoutes } from './routes/update'
import { BOOT_GRACE_MS, createSelfUpdate, holdTurnsWith } from './self-update'
import { passwordResetRoutes } from './routes/password-reset'
import { createResetLinks } from './reset-links'
import { localRequestAllowed, peerAddress } from './local-access'
import { quotaCache, quotaRoutes } from './routes/quota'
import { createAvailabilityCheck } from './engine-availability'
import { historyRoutes } from './routes/history'
import { pagesRoutes } from './routes/pages'
import { createPageIndex, type PageIndex } from './page-index'
import { createExternalSessionsCache, ownedPids } from './history'
import { CONFIG_DIR_NAME, configDir, LEGACY_CONFIG_DIR_NAME, listenTarget, migrateConfigDir, readConfig, readSecrets } from './secrets'
import { createJobManager, type OwnerRole } from './jobs'
import { createBotAsks, type BotAsks } from './bot-asks'
import { botAsksRoutes } from './routes/bot-asks'
import { compressJson } from './compress-json'
import { attentionEvents } from './attention-events'
import { createChatFlusher } from './chat-reports'
import { chatQueuePath, createChatQueue } from './chat-queue'
import { createTaskScheduler, createTaskStore, TASK_TICK_MS, tasksPath } from './tasks'
import { tasksRoutes } from './routes/tasks'
import { groupRootOf, threadRootOf } from './threads'
import { logSecrets, readRedactedLog, redactedTailReader } from './log-redaction'
import { createTerminalRegistry } from './terminals'
import { createTerminalLog } from './terminal-log'
import { realEngineResolver, type EngineResolver } from './jobs-engine-iface'
import { createWorkflowStore } from './workflows'
import { createWorkflowBuilder } from './workflow-builder'
import { createLookMaker } from './look-maker'
import { looksRoutes } from './routes/looks'
import { createWorkflowRunner } from './workflow-runner'
import { studioRoutes } from './routes/studio'
import { createRunEvents } from './run-events'
import { botsRoutes } from './routes/bots'
import { migrateFolderProjects, migrationLog } from './projects-migration'
import { withSettingsLock } from './settings-lock'
import { jobsRoutes } from './routes/jobs'
import { chatRoutes } from './routes/chat'
import { projectApprovalCheck, projectsRoutes } from './routes/projects'
import { metaRoutes } from './routes/meta'
import { modelsRoutes } from './routes/models'
import { providersRoutes } from './routes/providers'
import { pluginsRoutes } from './routes/plugins'
import { NO_PLUGIN_TOOLS, defaultRuntimes, toolRuntime } from './plugins/runtimes'
import { getSetting } from './plugins/settings'
import { isWorktreeOf, prepareWorktree } from './job-worktrees'
import { getInstalled, listInstalled, offersTools } from './plugins/store'
import { cardToolbox } from './card-toolbox'
import { createQueueEngine, SourceFailure, type QueueEngine } from './queue-engine'
import { cardImageFiles, writeQueueContext } from './queue-files'
import { pluginSource } from './queue-source'
import { createQueueStore, queuePath } from './queue-store'
import { queueRoutes } from './routes/queue'
import { humanSettingsRoutes } from './routes/human-settings'
import { queueTree } from './queue-tree'
import { prepareRepoWorkspace, registerQueueWorkspaces } from './repo-workspace'
import { terminalsRoutes } from './routes/terminals'
import { pluginSockets } from './routes/plugin-sockets'
import { outcomesRoutes } from './routes/outcomes'
import { attentionRoutes } from './routes/attention'
import { attentionKey, createAttentionStore, type AttentionStore } from './attention'
import { queueNeedsYou, raiseLimitAlert, raiseQueueAlert, raiseSyncAlert, sweepQueueAlerts, watchQueueAlerts } from './queue-attention'
import { cardDoctor, DOCTOR, type CardDoctor } from './card-doctor'
import { ownerReplies } from './queue-pick-ask'
import { QueueRefusal } from './queue-refusal'
import { automateOn, statusMaps } from './queue-status'
import { createStatusSync, type StatusSync } from './queue-status-sync'
import { createNotifier } from './notify'
import { publish, publishDir, publishDomain, removeLeftovers, unpublish } from './publish'
import { createNotifyEvents } from './notify-events'
import { notifyRoutes } from './routes/notify'
import type { QueueItem } from './queue-store'
import { createOutcomeLedger, OUTCOME_RETENTION_MS } from './outcomes'
import { createSessionResolver } from './outcome-session'
import { secretsRoutes } from './routes/secrets'
import { flowApprovalRoutes, rolesRoutes } from './routes/roles'
import { claudeSkillsDir, describeSkillInstall, installSkills } from './skill-install'
import { syncEngineAssets } from './engine-assets'
import { listedPluginFlows, refreshAllContributions } from './plugins/contributions'
import { ShellPage } from './views/shell'
import { mayOpenTerminal, readPolicy } from './tool-policy'
import { jobLine, log, requestLine, shouldLogRequest } from './server-log'
import { ensureUtf8Locale, readEnv } from './env'
import { takeInstanceLock } from './instance-lock'
import type { AuthPluginDeps } from './auth-plugin'
import { currentTeam, pageViewer, useTeam, type Principal } from './gate'
import { authRoutes } from './routes/auth'
import { SignInPage, type SignInBanner } from './views/sign-in'
import { createTeam } from './team'
import { sessionCookie } from './sessions'
import { usersRoutes } from './routes/users'
import { endGroup, endGroupPerson, groupChecker, groupsRoutes } from './routes/groups'
import { settingsApprovalsRoutes } from './routes/settings-approvals'
import { createSettingsApprovals, type SettingsApproval } from './settings-approvals'
import { liveContext } from './live-context'
import { settingsAttention } from './settings-cards'
import { createProjectStore } from './projects'
import { createGroupStore } from './groups'
import { createBotStore } from './bots'
import type { GroupFlushDeps } from './group-flush'
import { firstNameOf, ownerOf, pingsServerOwner, recentsKey, useSourceLinks } from './ownership'
import { revokeTerminal } from './live-connections'
import { CLICKUP_PLUGIN, clickupCaller, createClickupStatusCache } from './connectors/clickup'
import { createMcpPool } from './mcp-pool'
import { createMcpStore } from './mcp-store'
import { connectorsRoutes, shikidanAddress } from './routes/connectors'
import { myConnectorsRoutes } from './routes/my-connectors'
import { createPersonalSignIns } from './connectors/oauth'
import { mcpRoutes } from './routes/mcp'
import { appsRoutes } from './routes/apps'
import { createApprovals } from './app-approvals'
import { createConnected, createPreCheck, createRunAction, type Connected, type PreCheck, type RunAction } from './connectors/run'
import { actorSlot, callerFor, turnActor, type Actor } from './connectors/actor'
import { personalViews } from './connectors/personal-views'
import { migrateConnectors } from './connectors/migrations'
import { OWNER_SLOT } from './connectors/people-store'
import { deadlineFetch } from './connectors/catalog'

const ROOT = resolve(import.meta.dir, '..')
const CLIENT_DIR = join(ROOT, 'client')
const PUBLIC_DIR = join(ROOT, 'public')

const HTML_HEADERS = { 'content-type': 'text/html; charset=utf-8' }
const JS_HEADERS = { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }

const MODULE_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/

type CachedModule = {
  stamp: string
  inputs: string[]
  code: string
  css: string
}

const transpileCache = new Map<string, CachedModule>()

export async function transpileClientModule(requested: string): Promise<string | null> {
  if (!requested.endsWith('.js')) return null
  const name = requested.slice(0, -3)
  if (!MODULE_NAME_PATTERN.test(name)) return null

  let path = join(CLIENT_DIR, `${name}.ts`)
  let info
  try {
    info = await stat(path)
  } catch {
    path = join(CLIENT_DIR, `${name}.tsx`)
    try { info = await stat(path) } catch { return null }
  }
  if (!info.isFile()) return null

  const clientFiles = [...new Bun.Glob('*.{ts,tsx}').scanSync(CLIENT_DIR)].map(file => join(CLIENT_DIR, file))
  const cached = transpileCache.get(name)
  if (cached !== undefined && cached.stamp === await stampOf([...clientFiles, ...cached.inputs])) return cached.code

  const built = await Bun.build({ entrypoints: [path], target: 'browser', write: false, metafile: true, ...(name === 'studio' ? { minify: true, define: { 'process.env.NODE_ENV': '"production"' } } : {}) })
  if (!built.success || built.outputs.length === 0) return null

  const code = await built.outputs.find(output => output.path.endsWith('.js'))!.text()
  const css = await built.outputs.find(output => output.path.endsWith('.css'))?.text() ?? ''
  const inputs = Object.keys(built.metafile?.inputs ?? {}).map(input => resolve(input))
  transpileCache.set(name, { stamp: await stampOf([...clientFiles, ...inputs]), inputs, code, css })
  return code
}

async function stampOf(files: readonly string[]): Promise<string> {
  const unique = [...new Set(files)].sort()
  return (await Promise.all(unique.map(async (file) => { const value = await stat(file).catch(() => null); return `${file}:${value?.mtimeMs}:${value?.size}` }))).join('|')
}

export async function transpileClientStyles(requested: string): Promise<string | null> {
  if (!requested.endsWith('.css')) return null
  const name = requested.slice(0, -4)
  if (!MODULE_NAME_PATTERN.test(name) || await transpileClientModule(`${name}.js`) === null) return null
  return transpileCache.get(name)?.css || null
}

const PAGE_HEADERS = { ...HTML_HEADERS, 'content-security-policy': "frame-ancestors 'self'" }

function page(markup: string): Response {
  return new Response(markup, { headers: PAGE_HEADERS })
}

function signInPage(banner: SignInBanner, canReset: boolean, googleDomain?: string): Response {
  return page(SignInPage({ banner, canReset, ...(googleDomain === undefined ? {} : { googleDomain }) }))
}

function googleSignInPage(googleDomain: string): Response {
  return new Response(SignInPage({ banner: 'none', googleDomain }), { status: 401, headers: { ...PAGE_HEADERS, 'x-skd-auth': 'signin' } })
}

async function appShellPage(principal: Principal, pane: boolean): Promise<Response> {
  const target = listenTarget()
  const viewer = {
    teamMode: currentTeam()?.mode().on === true,
    role: principal.role,
    user: principal.user === null ? null : { id: principal.user.id, name: principal.user.name, email: principal.user.email },
    terminal: mayOpenTerminal(principal.role, await readPolicy()),
    listen: `${target.hostname}:${target.port}`,
  }
  return page(ShellPage({ workspaceDir: homedir(), viewer, pane }))
}

const RETIRED_PAGES: Record<string, string> = {
  '/lanes': '/',
  '/dispatch': '/',
  '/terminals': '/',
  '/review': '/',
  '/settings': '/',
  '/studio': '/?screen=studio',
}

function retiredPageRedirects() {
  const instance = new Elysia()
  for (const [path, location] of Object.entries(RETIRED_PAGES)) {
    instance.get(path, ({ request, server, set }) => {
      if (!localRequestAllowed(request, peerAddress(server, request))) { set.status = 403; return 'local access only' }
      set.status = 302
      set.headers['location'] = location
      return ''
    })
  }
  return instance
}

async function publicDirExists(): Promise<boolean> {
  try {
    return (await stat(PUBLIC_DIR)).isDirectory()
  } catch {
    return false
  }
}

// Health is deliberately public: probes (skd-dispatch skill, double-bind check) read liveness only.
function healthApi() {
  return new Elysia().get('/api/health', () => ({ ok: true }))
}

export type AppsOverrides = { run?: RunAction; preCheck?: PreCheck; connected?: Connected; clock?: () => number }
export type AppOptions = { team?: { plugin?: AuthPluginDeps; clock?: () => number }; resolver?: EngineResolver; attention?: AttentionStore; fetch?: typeof fetch; apps?: AppsOverrides }

export async function createApp(options: AppOptions = {}): Promise<Elysia> {
  const migrated = await withSettingsLock(() => migrateFolderProjects()).catch((error: unknown) => { throw new Error(`projects: migration failed: ${error instanceof Error ? error.message : String(error)}`) })
  for (const line of migrationLog(migrated)) console.error(line)
  const skills = await installSkills()
  for (const problem of await refreshAllContributions()) console.error(`plugin contributions: ${problem}`)
  const assets = await syncEngineAssets()
  if (assets.linked.length > 0 || assets.written.length > 0 || assets.movedAside.length > 0) {
    console.error(`codex assets — linked ${assets.linked.length}, written ${assets.written.length}, moved aside ${assets.movedAside.length}, skipped ${assets.skipped.length}`)
  }
  if (skills.linked.length > 0 || skills.movedAside.length > 0 || skills.removed.length > 0) {
    console.error(`skills: ${describeSkillInstall(skills)} -> ${claudeSkillsDir()}`)
  }
  const workflowStore = createWorkflowStore(undefined, { pluginFlows: listedPluginFlows })
  const runEvents = createRunEvents()
  const attention = options.attention ?? createAttentionStore()
  const attentionOn = attentionEvents(attention)
  const notifier = createNotifier({ config: async () => { const secrets = await readSecrets(); return { url: secrets.notifyWebhookUrl, key: secrets.notifyWebhookKey } } })
  void notifier.resume()
  let queueItems: () => QueueItem[] = () => []
  const notifyOn = createNotifyEvents({ notifier, items: () => queueItems(), run: id => workflowRunner.get(id) })
  const groups = createGroupStore()
  const groupRoleOf = async (chatId: string) => {
    const job = jobManager.getJob(chatId)
    const head = job === undefined ? undefined : groupRootOf(job, jobManager.getJob)
    return head === undefined ? null : (await groups.get(head.group!))?.role ?? 'gone'
  }
  const team = await createTeam({ ...options.team, getJob: id => jobManager.getJob(id), listJobs: () => jobManager.listJobs(), groupRoleOf })
  useTeam(team)
  await migrateConnectors(team.mode().firstAdmin).catch((error: unknown) => console.error(`connectors: migration failed: ${error instanceof Error ? error.message : String(error)}`))
  const ownerRole: OwnerRole = owner => team.ownerRole(owner)
  const resolver = options.resolver ?? realEngineResolver
  let asks: BotAsks | undefined
  const mcpStore = createMcpStore()
  const mcpPool = createMcpPool({ store: mcpStore })
  const shikidanPort = () => listenTarget().port
  const connectorFetch = options.fetch ?? fetch
  const mailer = createMailer(connectorFetch)
  const resetLinks = createResetLinks(team.clock)
  const plugins = () => clickupCaller({ installed: getInstalled, runtimes: defaultRuntimes })
  const clickupStatusCache = createClickupStatusCache()
  const personalSignIns = createPersonalSignIns()
  const closedToBots = (id: string): boolean => team.mode().broken || id === team.mode().plugin
  const toolPlugins = async () => (await listInstalled()).filter(offersTools).filter(plugin => !closedToBots(plugin.id)).map(({ id, name, tools }) => ({ id, name, tools }))
  const appsAvailable = async (actor: Actor | undefined) => {
    const runtime = await plugins()
    const mode = team.mode()
    const who = actorSlot(actor, mode)
    const connectors = await personalViews(who, mode, runtime)
    const personId = who?.kind !== 'person' ? null : who.slot === OWNER_SLOT ? mode.firstAdmin : who.slot
    return { connectors, mcp: await mcpStore.list(), plugins: await toolPlugins(), person: personId === null || !mode.on ? null : await firstNameOf(personId) }
  }
  const runDeps = {
    fetch: deadlineFetch(connectorFetch), plugins, pool: mcpPool, mode: () => team.mode(), roleOf: (userId: string) => team.ownerRole(userId),
    pluginTools: async (id: string) => closedToBots(id) ? { ok: false as const, error: NO_PLUGIN_TOOLS } : toolRuntime(id, await defaultRuntimes()),
  }
  const runApp = options.apps?.run ?? createRunAction(runDeps)
  const approvals = createApprovals({
    run: runApp,
    connected: options.apps?.connected ?? createConnected(runDeps),
    whose: approval => {
      const mode = team.mode()
      const job = jobManager.getJob(approval.jobId)
      return callerFor(approval.app, approval.actor ?? (job === undefined ? undefined : turnActor(job, jobManager.getJob, mode.firstAdmin)), mode)
    },
    ...(options.apps?.clock === undefined ? {} : { clock: options.apps.clock }),
    onLeave: approval => { void attention.resolve(attentionKey.approval(approval.jobId, approval.id)).catch(error => console.error('Attention resolve failed', error)) },
  })
  let pageIndex: PageIndex | null = null
  let approvalsForContext: () => Promise<SettingsApproval[]> = async () => []
  const jobManager = createJobManager({
    groups,
    botStepEngine: (runId, nodeId, engine) => workflowRunner.botStepEngine(runId, nodeId, engine),
    appsAvailable,
    liveContext: async ({ chatId, home, since }) => liveContext({ base: configDir(), home, chatId, since, approvals: await approvalsForContext(), personName: async id => team.mode().on ? await team.userName(id) : null }),
    ownerRole,
    ownerName: async (owner) => {
      const id = owner ?? team.mode().firstAdmin
      return team.mode().on && id !== null ? team.userName(id) : null
    },
    recentsKey: owner => recentsKey(owner ?? null, team.mode().firstAdmin),
    onJobSlow: async (record) => {
      void attentionOn.slow(record).catch(error => console.error('Attention raise failed', error))
      try { if (await pingsServerOwner(record, jobManager.getJob)) notifyOn.slow(record) } catch (error) { console.error('Webhook check failed', error) }
    },
    onPermissionRequest: async (record, request) => {
      void attentionOn.permission(record, request).catch(error => console.error('Attention raise failed', error))
      try { if (await pingsServerOwner(record, jobManager.getJob)) notifyOn.permission(record, request) } catch (error) { console.error('Webhook check failed', error) }
    },
    onUserMessageRead: (record, id) => { void chatQueue.remove(threadRootOf(record), id).then(removed => { if (removed) runEvents.changed() }) },
    onJobStarted: (record) => { log(jobLine('started', record)); runEvents.changed(); void attentionOn.started(record).catch(() => {}) },
    onJobProgress: () => runEvents.changed(),
    onJobStopping: (record) => approvals.stopJob(record.id),
    onJobSettled: (record) => {
      void pageIndex?.add(record).catch(error => console.error('Page index failed', error))
      runEvents.changed()
      approvals.endJob(record.id)
      void attentionOn.settled(record).catch(() => {})
      log(jobLine(record.stoppedAt ? 'stopped' : record.status === 'done' ? 'done' : 'failed', record))
      if (record.purpose === 'look-design') return
      if (record.purpose === 'workflow-design') {
        void workflowBuilder.cleanup(record).catch(error => console.error('Workflow designer cleanup failed', error))
        return
      }
      if (record.workflowRunId) {
        void workflowRunner.onJobSettled(record).catch(error => console.error('Workflow settlement failed', error))
        return
      }
      if (record.purpose === 'chat' && record.askChat === undefined) void asks?.stopAsksOf(record.id).catch(error => console.error('Stopping asks failed', error))
      if (record.chatId) {
        void chatFlusher.onAgentSettled(record).catch(error => console.error('Chat report failed', error))
        return
      }
      if (record.purpose === 'chat') void (record.limit === undefined ? chatFlusher.kick(threadRootOf(record)) : chatFlusher.continueAfterLimit(record)).catch(error => console.error('Chat queue failed', error))
      void maybeAutoReview(record, jobManager, { resolver }).catch(() => {})
    },
  })
  const readJobLog = (id: string) => readRedactedLog(jobManager.logPath(id), { ended: jobManager.getJob(id)?.status !== 'running' })
  const pages = createPageIndex({ manager: jobManager, readLog: readJobLog })
  pageIndex = pages
  void pages.backfill().catch(error => console.error('Page index backfill failed', error))
  const terminalRegistry = createTerminalRegistry({ log: createTerminalLog() })
  const endDevTerminals = async (): Promise<void> => {
    for (const terminal of terminalRegistry.list()) {
      if (await ownerRole(ownerOf(terminal, team.mode().firstAdmin) ?? undefined) !== 'dev') continue
      revokeTerminal(terminal.id)
      terminalRegistry.remove(terminal.id)
    }
  }
  let queueEngine: QueueEngine | undefined
  let doctor: CardDoctor | undefined
  let statusSync: StatusSync | undefined
  const syncStatus = () => { void statusSync?.reconcile().catch(error => console.error('Status sync failed', error)) }
  const workflowRunner = createWorkflowRunner({
    manager: jobManager,
    resolver,
    store: workflowStore,
    terminals: terminalRegistry,
    onRunSettled: run => {
      void chatFlusher.onRunSettled(run).catch(error => console.error('Workflow chat report failed', error))
      notifyOn.runSettled(run)
      void queueEngine?.onRunSettled(run).catch(error => console.error('Queue settle failed', error))
      void doctor?.onRunSettled(run).catch(error => console.error('Doctor settle failed', error))
    },
    onSessionStep: run => { void chatFlusher.onSessionStep(run).catch(error => console.error('In Session chat nudge failed', error)) },
    onChange: () => { runEvents.changed(); syncStatus() },
    availability: createAvailabilityCheck({ secrets: readSecrets, quota: () => quotaCache.get() }),
  })
  useSourceLinks({
    getJob: id => jobManager.getJob(id),
    groups,
    runOf: id => workflowRunner.link(id),
    terminalOf: id => terminalRegistry.get(id) ?? terminalRegistry.endedById(id),
    terminalOfSession: sessionId => terminalRegistry.list().find(terminal => terminal.sessionId === sessionId) ?? terminalRegistry.ended().findLast(terminal => terminal.sessionId === sessionId),
    liveTerminals: () => terminalRegistry.list(),
    jobOfSession: sessionId => jobManager.listJobs().find(job => job.sessionId === sessionId),
  })
  const chatQueue = createChatQueue(chatQueuePath())
  const knownDirectories = () => [...jobManager.listJobs().map(job => job.baseRepo ?? job.cwd), ...terminalRegistry.list().map(session => session.cwd)]
  const groupParts = { groups, bots: createBotStore(), knownDirectories, name: async (userId: string | null) => userId === null ? 'Owner' : await firstNameOf(userId) ?? 'Someone' }
  const chatFlusher = createChatFlusher(jobManager, resolver, {
    group: groupParts,
    queue: chatQueue,
    runs: workflowRunner,
    needsYou: attentionOn.needsYou,
    armAsk: id => asks?.arm(id),
    logReader: async () => {
      const read = await redactedTailReader()
      return id => read(jobManager.logPath(id), jobManager.getJob(id)?.status !== 'running')
    },
  })
  const workflowBuilder = createWorkflowBuilder({ manager: jobManager, resolver, store: workflowStore })
  const lookMaker = createLookMaker({ manager: jobManager, resolver, pollMs: 100 })
  await workflowRunner.recover()
  const queueStore = createQueueStore(queuePath())
  queueItems = () => queueStore.list()
  const queueSource = (pluginId: string) => pluginSource(pluginId, { installed: getInstalled, runtimes: defaultRuntimes })
  registerQueueWorkspaces(path => queueStore.list().some(item => item.repos !== undefined && item.worktree === path))
  queueEngine = createQueueEngine({
    store: queueStore,
    runner: workflowRunner,
    source: queueSource,
    prepareWorktree: (repo, label) => prepareWorktree(repo, label),
    prepareWorkspace: (folder, repos, label) => prepareRepoWorkspace(folder, repos, label),
    isWorktree: (repo, worktree) => isWorktreeOf(repo, worktree),
    writeContext: (pluginId, context, cwd) => writeQueueContext(pluginId, context, cwd),
    pluginFiles: pluginId => join(configDir(), 'plugin-data', pluginId, 'files'),
    backupDir: itemId => join(configDir(), 'queue-files', itemId),
    needsYou: queueNeedsYou(attention, notifyOn.queue),
    diagnose: item => {
      void doctor?.diagnose(item.id, { actor: DOCTOR, why: 'ClickUp reply not understood' }).catch(error => {
        if (!(error instanceof QueueRefusal)) console.error(`Doctor could not look at ${item.id}`, error)
      })
    },
    autoPick: async id => (await getSetting(id, 'autoPick')) === 'true',
    pickIn: async id => (await automateOn(getSetting, id) ? 'clickup' : 'shikidan'),
    publish: async item => publish(item, { dir: publishDir(), domain: publishDomain(), cardImages: item.worktree === null ? [] : await cardImageFiles(item.worktree, item.source) }),
    notify: (item, event) => notifyOn.pickReply(item, event),
    unpublish: async item => { if (item.published !== undefined) await unpublish(item.published.sub, publishDir()) },
    publishKeepDays: async () => (await readConfig()).publishKeepDays,
    pickAskTo: async () => (await readConfig()).pickAskTo,
    pickNonePhrases: async () => (await readConfig()).pickNonePhrases,
    pickKeepPhrases: async () => (await readConfig()).pickKeepPhrases,
    sweepPublished: () => removeLeftovers(publishDir()),
    parallel: async () => (await readConfig()).queueParallel,
  })
  const toolbox = cardToolbox({
    store: queueStore,
    engine: queueEngine,
    runs: { get: id => workflowRunner.get(id) },
    alert: (item, reason) => { void raiseLimitAlert(attention, item, reason).catch(error => console.error('Queue limit alert failed', error)) },
    clearAlert: id => { void attention.resolve(attentionKey.queueLimit(id)).catch(error => console.error('Queue limit alert failed', error)) },
  })
  doctor = cardDoctor({
    store: queueStore,
    toolbox,
    runner: workflowRunner,
    replies: async item => {
      try {
        return await ownerReplies(queueSource(item.source), item)
      } catch (error) {
        throw new SourceFailure(error instanceof Error ? error.message : String(error))
      }
    },
    alert: (item, detail, command) => { void raiseQueueAlert(attention, item, detail, command).catch(error => console.error('Doctor alert failed', error)) },
  })
  watchQueueAlerts(queueStore, attention)
  statusSync = createStatusSync({
    store: queueStore,
    run: id => workflowRunner.get(id),
    map: statusMaps({ flow: id => workflowStore.get(id), setting: getSetting }),
    source: queueSource,
    onSynced: item => { void attention.resolve(attentionKey.queueSync(item.id)).catch(error => console.error('Status sync alert failed', error)) },
    onFailed: (item, status, error) => { void raiseSyncAlert(attention, item, error).catch(alertError => console.error('Status sync alert failed', alertError)); notifyOn.syncFailed(item, status, error) },
  })
  queueStore.subscribe(syncStatus)
  const bootQueue = queueEngine
  void bootQueue.recover().then(
    () => {
      void sweepQueueAlerts(queueStore, attention).catch(error => console.error('Queue alert sweep failed', error))
      syncStatus()
      void bootQueue.retirePublished().catch(error => console.error('Published link sweep failed', error))
      return bootQueue.checkReplies().catch(error => console.error('Queue reply check failed', error))
    },
    error => console.error('Queue recover failed', error),
  )
  let replySweep: ReturnType<typeof setInterval> | undefined
  let replySweepMinutes = 0
  const sweepRepliesEvery = (minutes: number): void => {
    if (minutes === replySweepMinutes) return
    replySweepMinutes = minutes
    clearInterval(replySweep)
    replySweep = setInterval(() => { void queueEngine?.checkReplies().catch(error => console.error('Queue reply check failed', error)) }, minutes * 60_000)
    replySweep.unref()
  }
  sweepRepliesEvery((await readConfig()).replyPollMinutes)
  setInterval(() => { void queueEngine?.retirePublished().catch(error => console.error('Published link sweep failed', error)) }, 60 * 60_000).unref()
  await workflowBuilder.recover()
  await attention.prune(jobId => jobManager.getJob(jobId)?.status === 'running')
  void chatFlusher.recoverAll().catch(error => console.error('Chat catch-up failed', error))
  const taskStore = createTaskStore(tasksPath())
  const taskScheduler = createTaskScheduler({
    store: taskStore,
    start: (task, late) => chatFlusher.startTask(task.chatId, task.prompt, { id: task.id, name: task.name, ...(late ? { late: true as const } : {}) }),
    busy: chatFlusher.busy,
    now: Date.now,
  })
  setInterval(() => { void taskScheduler.tick().catch(error => console.error('Task check failed', error)) }, TASK_TICK_MS).unref()
  const selfUpdate = createSelfUpdate({
    repoDir: ROOT,
    ref: readEnv('UPDATE_REF') ?? null,
    configDir: configDir(),
    guardSource: join(ROOT, 'scripts', 'update-guard.ts'),
    supervised: process.env.INVOCATION_ID !== undefined,
    runningTurns: () => [
      ...jobManager.listJobs().filter(job => job.status === 'running').map(job => job.label),
      ...Array.from({ length: jobManager.starting() }, () => 'a reply that is starting'),
    ],
    release: () => { void chatFlusher.recoverAll().catch(error => console.error('Chat catch-up failed', error)) },
    exit: () => process.exit(0),
    install: async () => {
      const proc = Bun.spawn([process.execPath, 'install', '--frozen-lockfile'], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
      return { ok: code === 0, out: `${err}\n${out}` }
    },
  })
  holdTurnsWith(selfUpdate.holding)
  await selfUpdate.booted()
  setTimeout(() => { void selfUpdate.confirmBoot().catch(error => console.error('Update marker cleanup failed', error)) }, BOOT_GRACE_MS).unref()
  const botAsks = createBotAsks({ dir: configDir(), manager: jobManager, resolver, knownDirectories, ownerRole, groups, readLog: readJobLog })
  const groupFlush: GroupFlushDeps = { ...groupParts, manager: jobManager, resolver, queue: chatQueue, readLog: readJobLog, wait: () => {}, needsYou: attentionOn.needsYou }
  asks = botAsks
  botAsks.rearm()
  const settingsApprovals = await createSettingsApprovals({
    base: configDir(),
    deps: {
      base: configDir(), bots: createBotStore(), projects: createProjectStore(), groups,
      personName: async id => team.mode().on ? await team.userName(id) : null,
      endAsksTo: async id => { await botAsks.endAsksTo(id) },
      endGroup: id => endGroup(id, groupFlush),
      endGroupPerson: (id, person) => endGroupPerson(id, person, groupFlush),
      checkGroup: groupChecker(createBotStore(), () => team),
      checkProject: projectApprovalCheck(),
    },
    onOpen: approval => { void settingsAttention(approval).then(item => attention.raise(item)).catch(error => console.error('Attention raise failed', error)) },
    onLeave: approval => { void attention.resolve(attentionKey.settings(approval.id)).catch(error => console.error('Attention resolve failed', error)) },
  })
  await settingsApprovals.recover()
  approvalsForContext = () => settingsApprovals.list()
  const externalSessionsCache = createExternalSessionsCache(() => ownedPids(jobManager.listJobs(), terminalRegistry.list()))
  const outcomeLedger = createOutcomeLedger({ resolve: createSessionResolver({ terminals: terminalRegistry, jobs: jobManager, runs: workflowRunner }) })
  void outcomeLedger.prune(OUTCOME_RETENTION_MS).catch(error => console.error('Outcome prune failed', error))

  const requestStarts = new WeakMap<Request, number>()
  const verboseLog = readEnv('LOG') === 'verbose'
  const app = new Elysia()
    .onRequest(async ({ request }) => {
      requestStarts.set(request, performance.now())
      return admitPublicHost(request, () => currentTeam()?.mode().on === true)
    })
    .onAfterResponse(({ request, set }) => {
      const status = typeof set.status === 'number' ? set.status : 200
      if (!shouldLogRequest(request.method, status, verboseLog)) return
      log(requestLine(request.method, request.url, status, performance.now() - (requestStarts.get(request) ?? performance.now())))
    })
    .use(compressJson())
    .get('/', async ({ request, server, set }) => {
      const viewer = await pageViewer(request, server)
      if (viewer.kind === 'refused') { set.status = 403; return 'local access only' }
      if (viewer.kind === 'sign-in') return signInPage(viewer.banner, await mailer.ready(), googleSignInDomain(request) ?? undefined)
      const shell = await appShellPage(viewer.principal, new URL(request.url).searchParams.get('pane') === '1')
      if (viewer.sessionToken !== undefined) shell.headers.set('set-cookie', sessionCookie(viewer.sessionToken, request))
      return shell
    })
    .get('/sign-in', ({ request, server, set }) => {
      const domain = googleSignInDomain(request)
      if (domain !== null) return googleSignInPage(domain)
      if (!localRequestAllowed(request, peerAddress(server, request))) { set.status = 403; return 'local access only' }
      set.status = 302
      set.headers['location'] = '/'
      return ''
    })
    .get('/js/:file', async ({ params, set }) => {
      if (params.file.endsWith('.css')) {
        const css = await transpileClientStyles(params.file)
        if (css === null) { set.status = 404; return { error: 'not found' } }
        return new Response(css, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache' } })
      }
      const code = await transpileClientModule(params.file)
      if (code === null) {
        set.status = 404
        return { error: 'not found' }
      }
      return new Response(code, { headers: JS_HEADERS })
    })
    .get('/sw.js', async ({ set }) => {
      const code = await transpileClientModule('sw.js')
      if (code === null) { set.status = 404; return { error: 'not found' } }
      return new Response(code, { headers: JS_HEADERS })
    })
    .use(retiredPageRedirects())
    .use(healthApi())
    .use(authRoutes(team))
    .use(passwordResetRoutes(team, mailer, resetLinks))
    .use(usersRoutes(team, { manager: jobManager, registry: terminalRegistry, asks: botAsks, queue: chatQueue, groups, runs: workflowRunner, mail: { mailer, links: resetLinks } }))
    .use(quotaRoutes({ externalSessions: () => externalSessionsCache.get() }))
    .use(metaRoutes(jobManager))
    .use(jobsRoutes(jobManager, resolver, { settingsApprovals, queue: chatQueue, terminals: terminalRegistry, attention, knownDirectories, asks: botAsks, groups, onQueued: chatId => { void chatFlusher.kick(chatId).catch(error => console.error('Chat queue failed', error)) }, onRoundEnded: chatId => chatFlusher.endRound(chatId) }))
    .use(groupsRoutes({ groups, bots: groupParts.bots, flush: groupFlush, team: () => team, approvals: settingsApprovals }))
    .use(botsRoutes(jobManager, resolver, knownDirectories, botAsks, endDevTerminals, settingsApprovals))
    .use(looksRoutes({ manager: jobManager, maker: lookMaker }))
    .use(settingsApprovalsRoutes({ approvals: settingsApprovals, getJob: jobManager.getJob }))
    .use(botAsksRoutes(jobManager, botAsks, groups))
    .use(tasksRoutes({ manager: jobManager, store: taskStore, scheduler: taskScheduler }))
    .use(chatRoutes({ knownDirectories, manager: jobManager, groups }))
    .use(projectsRoutes({ knownDirectories, getJob: jobManager.getJob, approvals: settingsApprovals }))
    .use(historyRoutes({ manager: jobManager, registry: terminalRegistry, attention, groups, approvals }))
    .use(pagesRoutes({ manager: jobManager, index: pages, groups }))
    .use(terminalsRoutes(terminalRegistry))
    .use(pluginSockets())
    .use(outcomesRoutes(outcomeLedger))
    .use(attentionRoutes(attention, jobManager.getJob, groups))
    .use(studioRoutes(workflowStore, workflowRunner, workflowBuilder, runEvents, () => jobManager.listJobs()))
    .use(secretsRoutes(() => notifier.clear(), jobManager.getJob))
    .use(notifyRoutes(notifier, () => queueStore.list()))
    .use(mailRoutes(mailer, jobManager.getJob))
    .use(claudeAccountsRoutes(jobManager.getJob))
    .use(updateRoutes({ update: selfUpdate, getJob: jobManager.getJob, listJobs: () => jobManager.listJobs(), openTerminals: () => terminalRegistry.list().length }))
    .use(rolesRoutes)
    .use(flowApprovalRoutes)
    .use(modelsRoutes)
    .use(providersRoutes)
    .use(pluginsRoutes({ onChanged: id => { if (id === CLICKUP_PLUGIN) clickupStatusCache.forget() } }))
    .use(humanSettingsRoutes())
    .use(queueRoutes(queueStore, queueEngine, () => queueTree(queueStore.list()), { get: id => workflowRunner.get(id), subscribe: runEvents.subscribe }, settings => sweepRepliesEvery(settings.replyPollMinutes), toolbox, doctor))
    .use(connectorsRoutes({ fetch: connectorFetch, plugins, clickup: clickupStatusCache, port: shikidanPort, getJob: jobManager.getJob, signIns: personalSignIns }))
    .use(myConnectorsRoutes({ fetch: connectorFetch, plugins, port: shikidanPort, address: shikidanAddress, signIns: personalSignIns, mode: () => team.mode() }))
    .use(mcpRoutes({ store: mcpStore, pool: mcpPool, port: shikidanPort, getJob: jobManager.getJob }))
    .use(appsRoutes({ manager: jobManager, approvals, run: runApp, preCheck: options.apps?.preCheck ?? createPreCheck(runDeps), attention, groups, mode: () => team.mode() }))
    .onStop(() => mcpPool.stopAll())

  await defaultRuntimes()

  if (await publicDirExists()) {
    app.use(staticPlugin({ assets: PUBLIC_DIR, prefix: '', headers: { 'cache-control': 'no-cache' } }))
  }

  return app
}

if (import.meta.main) {
  ensureUtf8Locale()
  const target = listenTarget()
  const occupied = await fetch(`http://${target.hostname}:${target.port}/api/health`, { signal: AbortSignal.timeout(800) })
    .then(() => true, () => false)
  if (occupied) {
    console.error(`shiki: ${target.hostname}:${target.port} already answers — another instance is running, refusing to double-bind`)
    process.exit(1)
  }
  if (readEnv('CONFIG_DIR') === undefined && await migrateConfigDir() === 'migrated') console.error(`config: moved ~/.config/${LEGACY_CONFIG_DIR_NAME} to ~/.config/${CONFIG_DIR_NAME}, old path is a symlink`)
  const lock = await takeInstanceLock(configDir())
  if (!lock.ok) {
    console.error(`shiki: another server (pid ${lock.pid}) already uses ${configDir()}, refusing to start a second one`)
    process.exit(1)
  }
  process.on('exit', lock.release)
  await logSecrets()
  const app = await createApp()
  await logSecrets()
  app.listen({ hostname: target.hostname, port: target.port, reusePort: false })
  console.log(`shiki listening on http://${target.hostname}:${target.port}`)
}
