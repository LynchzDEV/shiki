import { copyFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { LOCK_FILES, UPDATE_GUARD_FILE, UPDATE_MARKER_FILE, gitIn, readMarker, type Run, type UpdateMarker } from '../scripts/update-guard'

export { UPDATE_MARKER_FILE, gitIn, readMarker }

export const UPDATE_POLL_MS = 2000
export const BOOT_GRACE_MS = 60_000
const CHANGE_LIMIT = 50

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

export type SelfUpdateDeps = {
  repoDir: string
  ref: string | null
  configDir: string
  guardSource: string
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
  confirmBoot(): Promise<void>
}

export const NOTHING_TO_UPDATE = 'There is nothing new to update to.'
export const ALREADY_UPDATING = 'An update is already under way.'
export const NOT_WAITING = 'There is no update waiting to cancel.'
export const UPDATING = 'Shikidan is updating. Try again in a minute.'
export const REF_SHAPE = 'SKD_UPDATE_REF must name a remote and a branch, for example origin/main.'

let heldNow: () => boolean = () => false
export function holdTurnsWith(check: () => boolean): void { heldNow = check }
export const updateHeld = (): boolean => heldNow()

const firstLine = (text: string): string => text.split('\n').find(line => line.trim() !== '')?.trim() ?? 'no answer'
const sameMarker = (a: UpdateMarker, b: UpdateMarker | null): boolean => b !== null && a.from === b.from && a.to === b.to && a.at === b.at

export function createSelfUpdate(deps: SelfUpdateDeps): SelfUpdate {
  const git = deps.git ?? gitIn(deps.repoDir)
  const clock = deps.clock ?? Date.now
  const pollMs = deps.pollMs ?? UPDATE_POLL_MS
  const markerPath = join(deps.configDir, UPDATE_MARKER_FILE)
  let state: UpdateStatus = { phase: deps.ref === null ? 'off' : 'current', ref: deps.ref, current: null, target: null, changes: [], reason: null, waitingFor: [], checkedAt: null, lastUpdate: null }
  let held = false
  let applying = false
  let waiter: ReturnType<typeof setInterval> | null = null
  let checking: Promise<UpdateStatus> | null = null
  let bootMarker: UpdateMarker | null = null

  const set = (next: Partial<UpdateStatus>): UpdateStatus => (state = { ...state, ...next })
  const underWay = (): boolean => ['waiting', 'installing', 'restarting', 'restart-needed'].includes(state.phase)
  const report = (next: Partial<UpdateStatus>): UpdateStatus => underWay() ? state : set(next)

  async function head(): Promise<string | null> {
    const found = await git(['rev-parse', 'HEAD'])
    return found.ok ? found.out : null
  }

  async function blockedBy(target: string): Promise<string | null> {
    const dirty = await git(['status', '--porcelain', '--untracked-files=no'])
    if (!dirty.ok) return `Can’t read this copy: ${firstLine(dirty.err)}`
    if (dirty.out !== '') return 'This copy has changes that aren’t committed, so it can’t update itself.'
    const ahead = await git(['rev-list', '--count', `${target}..HEAD`])
    if (ahead.ok && ahead.out !== '0') return `This copy has ${ahead.out} commit(s) that aren’t on ${deps.ref}, so it can’t update itself.`
    return null
  }

  async function fetchAndCompare(ref: string): Promise<UpdateStatus> {
    const slash = ref.indexOf('/')
    if (slash <= 0 || slash === ref.length - 1) return report({ phase: 'cant-check', reason: REF_SHAPE, changes: [], target: null })
    const remote = ref.slice(0, slash)
    const fetched = await git(['fetch', '--quiet', remote, ref.slice(slash + 1)])
    const checkedAt = clock()
    if (!fetched.ok) return report({ phase: 'cant-check', reason: `Can’t reach ${remote}: ${firstLine(fetched.err)}`, checkedAt, changes: [], target: null })
    const current = await head()
    const target = await git(['rev-parse', ref])
    if (current === null || !target.ok) return report({ phase: 'cant-check', reason: `Can’t find ${ref} in this copy.`, checkedAt, changes: [], target: null })
    const blocked = await blockedBy(target.out)
    if (blocked !== null) return report({ phase: 'blocked', reason: blocked, current, target: target.out, checkedAt, changes: [] })
    const log = await git(['log', `--max-count=${CHANGE_LIMIT}`, '--format=%H%x09%s', `HEAD..${target.out}`])
    const changes = log.out === '' ? [] : log.out.split('\n').map(line => ({ sha: line.slice(0, line.indexOf('\t')), title: line.slice(line.indexOf('\t') + 1) }))
    return report({ phase: changes.length === 0 ? 'current' : 'available', reason: null, current, target: target.out, changes, checkedAt })
  }

  function check(): Promise<UpdateStatus> {
    if (deps.ref === null || underWay()) return Promise.resolve(state)
    checking ??= fetchAndCompare(deps.ref).finally(() => { checking = null })
    return checking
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

  async function undo(from: string, why: string): Promise<void> {
    await rm(markerPath, { force: true }).catch(() => {})
    const reset = await git(['reset', '--hard', '--quiet', from])
    letGo({ phase: 'failed', reason: reset.ok ? `${why} The update was undone.` : `${why} Putting ${from.slice(0, 8)} back failed too (${firstLine(reset.err)}); fix this copy by hand before restarting.` })
  }

  async function moveAndRestart(from: string, to: string): Promise<void> {
    const changed = await git(['diff', '--name-only', from, to, '--', ...LOCK_FILES])
    if (changed.out !== '') {
      const installed = await deps.install()
      if (!installed.ok) return undo(from, `Installing packages failed: ${firstLine(installed.out)}.`)
    }
    await writeFile(markerPath, JSON.stringify({ from, to, at: clock() }), { mode: 0o600 })
    if (!deps.supervised) return letGo({ phase: 'restart-needed', reason: 'The new version is in place. Restart Shikidan to finish.' })
    set({ phase: 'restarting', reason: null })
    while (deps.runningTurns().length > 0) {
      set({ waitingFor: deps.runningTurns() })
      await Bun.sleep(pollMs)
    }
    deps.exit()
  }

  async function finish(from: string, to: string): Promise<void> {
    set({ phase: 'installing', waitingFor: [] })
    const blocked = await blockedBy(to)
    if (blocked !== null) return letGo({ phase: 'blocked', reason: blocked })
    try {
      await copyFile(deps.guardSource, join(deps.configDir, UPDATE_GUARD_FILE))
    } catch (error) {
      return letGo({ phase: 'failed', reason: `Couldn’t save the rollback guard: ${error instanceof Error ? error.message : String(error)}` })
    }
    const merged = await git(['merge', '--ff-only', '--quiet', to])
    if (!merged.ok) return letGo({ phase: 'failed', reason: `The update didn’t apply: ${firstLine(merged.err)}` })
    try {
      await moveAndRestart(from, to)
    } catch (error) {
      await undo(from, `The update stopped: ${error instanceof Error ? error.message : String(error)}.`)
    }
  }

  function startWaiting(from: string, to: string): void {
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
  }

  async function apply(): Promise<UpdateStatus> {
    if (applying || underWay()) throw new Error(ALREADY_UPDATING)
    applying = true
    try {
      const checked = await check()
      if (checked.phase !== 'available' || checked.current === null || checked.target === null) throw new Error(checked.reason ?? NOTHING_TO_UPDATE)
      startWaiting(checked.current, checked.target)
      return state
    } finally {
      applying = false
    }
  }

  function cancel(): UpdateStatus {
    if (state.phase !== 'waiting') throw new Error(NOT_WAITING)
    letGo({ phase: 'available' })
    return state
  }

  async function booted(): Promise<void> {
    bootMarker = await readMarker(markerPath)
    if (bootMarker === null) return
    const now = await head()
    set({ lastUpdate: { from: bootMarker.from, to: bootMarker.to, at: bootMarker.at, result: now === bootMarker.to ? 'updated' : 'rolled-back' } })
  }

  async function confirmBoot(): Promise<void> {
    if (bootMarker !== null && sameMarker(bootMarker, await readMarker(markerPath))) await rm(markerPath, { force: true })
    bootMarker = null
  }

  return { status: () => state, check, apply, cancel, holding: () => held, booted, confirmBoot }
}
