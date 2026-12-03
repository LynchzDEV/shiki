import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { Elysia } from 'elysia'
import { ADMINS_ONLY, gate, principalOf, staleOpen, type Principal } from '../gate'
import { SHIKIDAN_BOT_ID, createBotStore, resolveBot } from '../bots'
import { settingsPermissionMode } from '../chat-bridge-core'
import { sentTurnToken } from '../turn-tokens'
import { chatHome } from '../chat-home'
import { rankFiles, listProjectFiles } from '../chat-files'
import { MEMBER_DROP_BYTES, checkDropSize, findOriginalFile, returnedOriginals, saveDroppedCopy, saveMemberDrop } from '../drops'
import type { JobManager, JobRecord } from '../jobs'
import type { GroupStore } from '../groups'
import { firstAdminNow, groupLookup, isMember, readsJob, recentsKey } from '../ownership'
import { configDir, readConfig, writeConfig } from '../secrets'
import { groupRootOf } from '../threads'
import { autoStart, effectiveRepos, readPolicy } from '../tool-policy'
import { validateWorkspaceCwd } from '../workspace'
import { IMAGE_MAX_BYTES, imageMediaType } from './jobs'

export type ChatDeps = { knownDirectories: () => string[]; home?: string; manager?: Pick<JobManager, 'getJob'>; groups?: Pick<GroupStore, 'listAny'> }

async function realHome(home: string): Promise<string> {
  try {
    return await realpath(home)
  } catch {
    return home
  }
}

const IMAGE_TOO_LARGE = 'Images can be up to 3.75 MB.'
const MEMBER_FILE_TOO_LARGE = 'That file is over 25 MB.'

async function memberSeesProject(root: JobRecord, principal: Principal, home: string): Promise<boolean> {
  const bot = await resolveBot(createBotStore(), root.bot ?? SHIKIDAN_BOT_ID)
  if ('unavailable' in bot || !root.project) return false
  const policy = await readPolicy()
  return autoStart(bot, principal.role, policy, home) === root.project || effectiveRepos(bot, principal.role, policy).includes(root.project)
}

export function chatRoutes(deps: ChatDeps): Elysia {
  const home = () => realHome(deps.home ?? homedir())
  return new Elysia()
    .onBeforeHandle(gate)
    .get('/api/chat/home', async () => chatHome(await readConfig(), deps.knownDirectories(), await home()))
    .put('/api/chat/home', async ({ body, set }) => {
      const path = typeof (body as { path?: unknown } | null)?.path === 'string' ? (body as { path: string }).path.trim() : ''
      const realHomeDir = await home()
      const check = await validateWorkspaceCwd(path, realHomeDir, { requireGit: false })
      if (!check.ok) { set.status = 400; return { error: check.error } }
      if (check.path === realHomeDir) { set.status = 400; return { error: 'Chat home cannot be your home folder' } }
      await writeConfig({ chatHome: check.path })
      return { ok: true, path: check.path }
    })
    .get('/api/chat/command-prompts', async () => ({ mode: (await readConfig()).chatCommandPrompts, settingsMode: settingsPermissionMode() }))
    .put('/api/chat/command-prompts', async ({ body, request, set }) => {
      if (sentTurnToken(request)) { set.status = 403; return { error: 'Only a person can change command prompts.' } }
      const mode = (body as { mode?: unknown } | null)?.mode
      if (mode !== 'settings' && mode !== 'never-ask') { set.status = 400; return { error: 'mode must be settings or never-ask' } }
      await writeConfig({ chatCommandPrompts: mode })
      return { mode, settingsMode: settingsPermissionMode() }
    })
    .get('/api/chat/files', async ({ query, request, set }) => {
      const rootId = typeof query.root === 'string' ? query.root : ''
      const text = typeof query.q === 'string' ? query.q : ''
      const getJob = (id: string) => deps.manager?.getJob(id)
      const named = rootId === '' ? undefined : getJob(rootId)
      const rootJob = named === undefined ? undefined : groupRootOf(named, getJob) ?? named
      const principal = principalOf(request)
      if (principal.via !== 'open' && rootId !== '') {
        const groupOf = deps.groups === undefined ? () => null : await groupLookup(deps.groups)
        if (rootJob?.purpose !== 'chat' || !readsJob(principal, rootJob, getJob, groupOf)) { set.status = 404; return { error: 'job not found' } }
      }
      if (isMember(principal)) {
        if (rootJob === undefined) { set.status = 403; return { error: ADMINS_ONLY } }
        if (!await memberSeesProject(rootJob, principal, await home())) return { files: [] }
      }
      let project: string | null = rootJob?.project ?? null
      if (project === null) {
        const chat = chatHome(await readConfig(), deps.knownDirectories(), await home())
        project = chat.ok ? chat.path : null
      }
      if (project === null) return { files: [] }
      const name = basename(project)
      const files = await listProjectFiles(project)
      if (staleOpen(request)) { set.status = 404; return { error: 'job not found' } }
      const ranked = rankFiles(files, text)
      return { files: ranked, project: name }
    })
    .post('/api/chat/drops', async ({ body, request, set }) => {
      const payload = body as Record<string, unknown> | null
      const file = payload?.file
      if (!(file instanceof File)) { set.status = 400; return { error: 'file is required' } }
      if (!checkDropSize(file.size)) { set.status = 413; return { error: 'file too large' } }
      const member = isMember(principalOf(request))
      if (member && file.size > MEMBER_DROP_BYTES) { set.status = 413; return { error: MEMBER_FILE_TOO_LARGE } }
      const bytes = new Uint8Array(await file.arrayBuffer())
      const image = imageMediaType(bytes) !== null
      if (image && file.size > IMAGE_MAX_BYTES) { set.status = 413; return { error: IMAGE_TOO_LARGE } }
      if (!image && !member) {
        const modified = Number(payload?.lastModified)
        const found = await findOriginalFile({ name: file.name, size: file.size, lastModified: Number.isFinite(modified) ? modified : Date.now() })
        if (found !== null) { returnedOriginals.add(found); return { path: found } }
      }
      const folder = join(configDir(), 'drops', recentsKey(principalOf(request).userId, firstAdminNow()))
      return { path: await (member ? saveMemberDrop : saveDroppedCopy)(file.name, bytes, folder) }
    })
}
