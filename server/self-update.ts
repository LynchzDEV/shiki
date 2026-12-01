import { readFile, rm, writeFile } from 'node:fs/promises'

export const UPDATE_MARKER_FILE = 'update.json'
export const UPDATE_POLL_MS = 2000
export const BOOTS_BEFORE_ROLLBACK = 2
const CHANGE_LIMIT = 50
const LOCK_FILES = ['package.json', 'bun.lock']

export type UpdateChange = { sha: string; title: string }
export type UpdatePhase = 'off' | 'current' | 'available' | 'cant-check' | 'blocked' | 'waiting' | 'installing' | 'restarting' | 'restart-needed' | 'failed'
export type FinishedUpdate = { from: string; to: string; at: number; result: 'updated' | 'rolled-back' }
export type UpdateStatus = {
  phase: UpdatePhase
  ref: string | null
  current: string | null
  target: string | null
  changes: UpdateChange[]
  reason: string | null
  waitingFor: string[]
  checkedAt: number | null
  lastUpdate: FinishedUpdate | null
}

type Run = (args: string[]) => Promise<{ ok: boolean; out: string; err: string }>
export type UpdateMarker = { from: string; to: string; at: number; boots?: number }

export type SelfUpdateDeps = {
  repoDir: string
  ref: string | null
  markerPath: string
  supervised: boolean
  runningTurns: () => string[]
  release: () => void
  exit: () => void
  install: () => Promise<{ ok: boolean; out: string }>
  pollMs?: number
  clock?: () => number
  git?: Run
}

export type SelfUpdate = {
  status(): UpdateStatus
  check(): Promise<UpdateStatus>
  apply(): Promise<UpdateStatus>
  cancel(): UpdateStatus
  holding(): boolean
  booted(): Promise<void>
}

export const NOTHING_TO_UPDATE = 'There is nothing new to update to.'
export const ALREADY_UPDATING = 'An update is already under way.'
export const NOT_WAITING = 'There is no update waiting to cancel.'
export const UPDATING = 'Shikidan is updating. Try again in a minute.'

let heldNow: () => boolean = () => false
export function holdTurnsWith(check: () => boolean): void { heldNow = check }
export const updateHeld = (): boolean => heldNow()

export function gitIn(dir: string): Run {
  return async (args) => {
    const proc = Bun.spawn(['git', ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    return { ok: code === 0, out: out.trim(), err: err.trim() }
  }
}

const firstLine = (text: string): string => text.split('\n').find(line => line.trim() !== '')?.trim() ?? 'no answer'

export async function readMarker(path: string): Promise<UpdateMarker | null> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<UpdateMarker>
    return typeof parsed.from === 'string' && typeof parsed.to === 'string' && typeof parsed.at === 'number' ? parsed as UpdateMarker : null
  } catch {
    return null
  }
}

export function createSelfUpdate(deps: SelfUpdateDeps): SelfUpdate {
  const git = deps.git ?? gitIn(deps.repoDir)
  const clock = deps.clock ?? Date.now
  const pollMs = deps.pollMs ?? UPDATE_POLL_MS
  let state: UpdateStatus = { phase: deps.ref === null ? 'off' : 'current', ref: deps.ref, current: null, target: null, changes: [], reason: null, waitingFor: [], checkedAt: null, lastUpdate: null }
  let held = false
  let waiter: ReturnType<typeof setInterval> | null = null

  const set = (next: Partial<UpdateStatus>): UpdateStatus => (state = { ...state, ...next })
  const busy = (): boolean => ['waiting', 'installing', 'restarting', 'restart-needed'].includes(state.phase)

  async function head(): Promise<string | null> {
    const found = await git(['rev-parse', 'HEAD'])
    return found.ok ? found.out : null
  }

  async function blockedBy(target: string): Promise<string | null> {
    const dirty = await git(['status', '--porcelain', '--untracked-files=no'])
    if (!dirty.ok) return `Can't read this copy: ${firstLine(dirty.err)}`
    if (dirty.out !== '') return 'This copy has changes that aren’t committed, so it can’t update itself.'
    const ahead = await git(['rev-list', '--count', `${target}..HEAD`])
    if (ahead.ok && ahead.out !== '0') return `This copy has ${ahead.out} commit(s) that aren’t on ${deps.ref}, so it can’t update itself.`
    return null
  }

  async function check(): Promise<UpdateStatus> {
    if (deps.ref === null || busy()) return state
    const [remote, ...branch] = deps.ref.split('/')
    const fetched = await git(['fetch', '--quiet', remote!, branch.join('/')])
    const checkedAt = clock()
    if (!fetched.ok) return set({ phase: 'cant-check', reason: `Can’t reach ${remote}: ${firstLine(fetched.err)}`, checkedAt, changes: [], target: null })
    const current = await head()
    const target = await git(['rev-parse', deps.ref])
    if (current === null || !target.ok) return set({ phase: 'cant-check', reason: `Can’t find ${deps.ref} in this copy.`, checkedAt, changes: [], target: null })
    const blocked = await blockedBy(target.out)
    if (blocked !== null) return set({ phase: 'blocked', reason: blocked, current, target: target.out, checkedAt, changes: [] })
    const log = await git(['log', `--max-count=${CHANGE_LIMIT}`, '--format=%H%x09%s', `HEAD..${target.out}`])
    const changes = log.out === '' ? [] : log.out.split('\n').map(line => ({ sha: line.slice(0, line.indexOf('\t')), title: line.slice(line.indexOf('\t') + 1) }))
    return set({ phase: changes.length === 0 ? 'current' : 'available', reason: null, current, target: target.out, changes, checkedAt })
  }

  function stopWaiting(): void {
    if (waiter !== null) clearInterval(waiter)
    waiter = null
  }

  function letGo(next: Partial<UpdateStatus>): void {
    stopWaiting()
    held = false
    set({ waitingFor: [], ...next })
    deps.release()
  }

  async function finish(from: string, to: string): Promise<void> {
    set({ phase: 'installing', waitingFor: [] })
    const blocked = await blockedBy(to)
    if (blocked !== null) return letGo({ phase: 'blocked', reason: blocked })
    const merged = await git(['merge', '--ff-only', '--quiet', to])
    if (!merged.ok) return letGo({ phase: 'failed', reason: `The update didn’t apply: ${firstLine(merged.err)}` })
    const changed = await git(['diff', '--name-only', from, to, '--', ...LOCK_FILES])
    if (changed.out !== '') {
      const installed = await deps.install()
      if (!installed.ok) {
        await git(['reset', '--hard', '--quiet', from])
        return letGo({ phase: 'failed', reason: `Installing packages failed, so the update was undone: ${firstLine(installed.out)}` })
      }
    }
    await writeFile(deps.markerPath, JSON.stringify({ from, to, at: clock() }), { mode: 0o600 })
    if (!deps.supervised) {
      set({ phase: 'restart-needed', reason: 'The new version is in place. Restart Shikidan to finish.' })
      return
    }
    set({ phase: 'restarting', reason: null })
    while (deps.runningTurns().length > 0) {
      set({ waitingFor: deps.runningTurns() })
      await Bun.sleep(pollMs)
    }
    deps.exit()
  }

  async function apply(): Promise<UpdateStatus> {
    if (busy()) throw new Error(ALREADY_UPDATING)
    const checked = await check()
    if (checked.phase !== 'available' || checked.current === null || checked.target === null) throw new Error(checked.reason ?? NOTHING_TO_UPDATE)
    const { current: from, target: to } = checked
    held = true
    set({ phase: 'waiting', waitingFor: deps.runningTurns() })
    let finishing = false
    const tick = (): void => {
      if (finishing || state.phase !== 'waiting') return
      const running = deps.runningTurns()
      set({ waitingFor: running })
      if (running.length > 0) return
      finishing = true
      stopWaiting()
      void finish(from, to).catch(error => letGo({ phase: 'failed', reason: error instanceof Error ? error.message : String(error) }))
    }
    waiter = setInterval(tick, pollMs)
    tick()
    return state
  }

  function cancel(): UpdateStatus {
    if (state.phase !== 'waiting') throw new Error(NOT_WAITING)
    letGo({ phase: 'available' })
    return state
  }

  async function booted(): Promise<void> {
    const marker = await readMarker(deps.markerPath)
    if (marker === null) return
    const now = await head()
    set({ lastUpdate: { from: marker.from, to: marker.to, at: marker.at, result: now === marker.to ? 'updated' : 'rolled-back' } })
    await rm(deps.markerPath, { force: true })
  }

  return { status: () => state, check, apply, cancel, holding: () => held, booted }
}

export type BootGuardDeps = { markerPath: string; git: Run; install: () => Promise<{ ok: boolean; out: string }> }
export type BootGuardResult = 'no-update' | 'trying' | 'rolled-back' | 'moved-by-hand'

export async function guardBoot(deps: BootGuardDeps): Promise<BootGuardResult> {
  const marker = await readMarker(deps.markerPath)
  if (marker === null) return 'no-update'
  const boots = (marker.boots ?? 0) + 1
  await writeFile(deps.markerPath, JSON.stringify({ ...marker, boots }), { mode: 0o600 })
  if (boots <= BOOTS_BEFORE_ROLLBACK) return 'trying'
  const head = await deps.git(['rev-parse', 'HEAD'])
  if (!head.ok || head.out !== marker.to) return 'moved-by-hand'
  const reset = await deps.git(['reset', '--hard', '--quiet', marker.from])
  if (!reset.ok) throw new Error(`Couldn’t put ${marker.from} back: ${firstLine(reset.err)}`)
  const changed = await deps.git(['diff', '--name-only', marker.from, marker.to, '--', ...LOCK_FILES])
  if (changed.out !== '') await deps.install()
  return 'rolled-back'
}
