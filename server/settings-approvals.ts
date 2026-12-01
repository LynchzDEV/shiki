import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { appendAuditLine, auditDirOf, auditLines, SETTINGS_AUDIT } from './audit-log'
import { logSecrets } from './log-redaction'
import { applyChange, previewChange, type ActionDeps, type Preview, type SettingsChange, type Step } from './settings-actions'
import { freezeSettings, frozenBy, halfApplied, withSettingsLock } from './settings-lock'

export type SettingsApprovalState = 'pending' | 'applying' | 'approved' | 'skipped' | 'expired' | 'failed'

export type SettingsApproval = Omit<Preview, 'target'> & {
  id: string
  chatId: string
  jobId: string
  askedBy: string
  target: string
  change: SettingsChange
  state: SettingsApprovalState
  createdAt: number
  decidedBy?: string | null
  decidedAt?: number
  error?: string
}

export type OpenInput = { chatId: string; jobId: string; askedBy: string; change: SettingsChange }
export type Refused = { refused: 400 | 404 | 409 | 503; error: string }
export type Opened = SettingsApproval | Refused

export const SETTINGS_APPROVALS_FILE = 'settings-approvals.jsonl'
export const MAX_OPEN_PER_CHAT = 5
export const TOO_MANY_OPEN = `${MAX_OPEN_PER_CHAT} changes are already waiting for an OK in this chat. Ask the owner to approve or skip them first.`
export const CHANGED_SINCE = 'This changed since the card was made, so nothing was changed. Ask again.'
export const ALREADY_DECIDED = 'This change was already answered.'
export const NO_SUCH_APPROVAL = 'There’s no change with that id.'
const TTL_MS = 24 * 60 * 60_000
const APPLY_TRIES = 3

export type SettingsApprovalOptions = {
  base: string
  deps: ActionDeps
  clock?: () => number
  ttlMs?: number
  fault?: Step
  onOpen?: (approval: SettingsApproval) => void
  onLeave?: (approval: SettingsApproval) => void
}

export type SettingsApprovals = ReturnType<typeof createSettingsApprovals>

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

async function readRecords(file: string): Promise<SettingsApproval[]> {
  const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error })
  const latest = new Map<string, SettingsApproval>()
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    try {
      const record = JSON.parse(line) as SettingsApproval
      if (typeof record.id === 'string') latest.set(record.id, record)
    } catch {
      console.error(`skipped an unreadable line in ${file}`)
    }
  }
  return [...latest.values()]
}

async function audited(approvalId: string): Promise<boolean> {
  const lines = await auditLines(join(auditDirOf(), `${SETTINGS_AUDIT}.jsonl`))
  return lines.some(line => line.includes(approvalId) && (JSON.parse(line) as { approvalId?: string }).approvalId === approvalId)
}

export async function createSettingsApprovals(options: SettingsApprovalOptions) {
  const clock = options.clock ?? Date.now
  const ttlMs = options.ttlMs ?? TTL_MS
  const fault = options.fault ?? (async () => {})
  const file = join(options.base, SETTINGS_APPROVALS_FILE)
  const all = new Map((await readRecords(file)).map(record => [record.id, record]))
  const applyingNow = () => [...all.values()].find(record => record.state === 'applying')?.id ?? null
  freezeSettings(options.base, applyingNow)

  async function persist(record: SettingsApproval): Promise<SettingsApproval> {
    await mkdir(options.base, { recursive: true, mode: 0o700 })
    await appendFile(file, `${JSON.stringify(record)}\n`, { mode: 0o600 })
    all.set(record.id, record)
    return record
  }

  async function leave(record: SettingsApproval, state: SettingsApprovalState, extra: Partial<SettingsApproval> = {}): Promise<SettingsApproval> {
    const left = await persist({ ...record, state, ...extra })
    if (state !== 'applying') options.onLeave?.(left)
    return left
  }

  const sweep = (): Promise<void> => withSettingsLock(async () => {
    const stale = [...all.values()].filter(record => record.state === 'pending' && clock() - record.createdAt >= ttlMs)
    for (const record of stale) await leave(record, 'expired').catch(error => console.error(`expiring ${record.id} failed: ${errorText(error)}`))
  })

  async function auditOnce(record: SettingsApproval, recovered: boolean): Promise<void> {
    if (await audited(record.id)) return
    const entry = {
      actor: record.decidedBy ?? 'owner', action: `approve-${record.change.action}`, why: 'approval', result: 'ok',
      approvalId: record.id, askedBy: record.askedBy, approvedBy: record.decidedBy ?? 'owner', chatId: record.chatId,
      target: record.target, params: record.change, ...(recovered ? { recovered: true } : {}),
    }
    await appendAuditLine(join(auditDirOf(), `${SETTINGS_AUDIT}.jsonl`), entry, await logSecrets(), clock())
  }

  async function finishOnce(record: SettingsApproval, recovered: boolean): Promise<SettingsApproval> {
    await applyChange(record.change, options.deps, fault)
    await fault('steps done')
    await auditOnce(record, recovered)
    await fault('audited')
    return leave(record, 'approved')
  }

  async function finish(record: SettingsApproval, recovered: boolean): Promise<SettingsApproval> {
    let last: unknown
    for (let attempt = 0; attempt < APPLY_TRIES; attempt += 1) {
      try { return await finishOnce(record, recovered) } catch (error) { last = error }
    }
    console.error(`approval ${record.id} is half-applied: ${errorText(last)}`)
    return { ...record, error: `${errorText(last)} ${halfApplied(record.id)}` }
  }

  async function approve(record: SettingsApproval, by: string | null): Promise<SettingsApproval | Refused> {
    const frozen = frozenBy(options.base)
    if (frozen !== null) return { refused: 503, error: halfApplied(frozen) }
    const now = await previewChange(record.change, options.deps)
    const decided = { decidedBy: by, decidedAt: clock() }
    if ('gone' in now) return leave(record, 'failed', { ...decided, error: `${now.gone} Nothing was changed.` })
    if (now.before !== record.before || now.shown !== record.shown) return leave(record, 'failed', { ...decided, error: CHANGED_SINCE })
    return finish(await leave(record, 'applying', decided), false)
  }

  return {
    async open(input: OpenInput): Promise<Opened> {
      await sweep()
      if ([...all.values()].filter(record => record.chatId === input.chatId && record.state === 'pending').length >= MAX_OPEN_PER_CHAT) return { refused: 409, error: TOO_MANY_OPEN }
      const shown = await previewChange(input.change, options.deps)
      if ('gone' in shown) return { refused: 404, error: shown.gone }
      const record = await persist({ ...input, ...shown, id: `sa-${randomBytes(8).toString('hex')}`, state: 'pending', createdAt: clock() })
      options.onOpen?.(record)
      return record
    },
    async get(id: string): Promise<SettingsApproval | null> {
      await sweep()
      return all.get(id) ?? null
    },
    async list(): Promise<SettingsApproval[]> {
      await sweep()
      return [...all.values()].sort((a, b) => a.createdAt - b.createdAt)
    },
    decide(id: string, decision: 'approve' | 'skip', by: string | null): Promise<SettingsApproval | Refused> {
      return withSettingsLock(async () => {
        await sweep()
        const record = all.get(id)
        if (record === undefined) return { refused: 404, error: NO_SUCH_APPROVAL }
        if (record.state !== 'pending') return { refused: 409, error: ALREADY_DECIDED }
        if (decision === 'skip') return leave(record, 'skipped', { decidedBy: by, decidedAt: clock() })
        return approve(record, by)
      }, id)
    },
    retry(id: string): Promise<SettingsApproval | Refused> {
      return withSettingsLock(async () => {
        const record = all.get(id)
        if (record === undefined) return { refused: 404, error: NO_SUCH_APPROVAL }
        if (record.state !== 'applying') return { refused: 409, error: 'Only a half-applied change can be retried.' }
        return finish(record, true)
      }, id)
    },
    async recover(): Promise<void> {
      for (const record of [...all.values()].filter(entry => entry.state === 'applying')) await withSettingsLock(() => finish(record, true), record.id)
    },
    applyingNow,
  }
}
