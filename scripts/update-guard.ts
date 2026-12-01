import { spawn } from 'node:child_process'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Only node: imports: the service runs a copy of this file kept outside the clone, so an update can't break it.
export const UPDATE_MARKER_FILE = 'update.json'
export const UPDATE_GUARD_FILE = 'update-guard.ts'
export const BOOTS_BEFORE_ROLLBACK = 2
export const LOCK_FILES = ['package.json', 'bun.lock']

export type Run = (args: string[]) => Promise<{ ok: boolean; out: string; err: string }>
export type UpdateMarker = { from: string; to: string; at: number; boots?: number }
export type BootGuardDeps = { markerPath: string; git: Run; install: () => Promise<{ ok: boolean; out: string }> }
export type BootGuardResult = 'no-update' | 'trying' | 'rolled-back' | 'moved-by-hand'

const SHA = /^[0-9a-f]{40}$/

export function gitIn(dir: string): Run {
  return (args) => new Promise((resolve) => {
    const child = spawn('git', args, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', (error) => resolve({ ok: false, out: '', err: error.message }))
    child.on('close', (code) => resolve({ ok: code === 0, out: out.trim(), err: err.trim() }))
  })
}

export async function readMarker(path: string): Promise<UpdateMarker | null> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Partial<UpdateMarker>
    return typeof parsed.from === 'string' && SHA.test(parsed.from) && typeof parsed.to === 'string' && SHA.test(parsed.to) && typeof parsed.at === 'number' ? parsed as UpdateMarker : null
  } catch {
    return null
  }
}

export async function guardBoot(deps: BootGuardDeps): Promise<BootGuardResult> {
  const marker = await readMarker(deps.markerPath)
  if (marker === null) return 'no-update'
  const boots = (marker.boots ?? 0) + 1
  await writeFile(deps.markerPath, JSON.stringify({ ...marker, boots }), { mode: 0o600 })
  if (boots <= BOOTS_BEFORE_ROLLBACK) return 'trying'
  const head = await deps.git(['rev-parse', 'HEAD'])
  const dirty = await deps.git(['status', '--porcelain', '--untracked-files=no'])
  if (!head.ok || head.out !== marker.to || !dirty.ok || dirty.out !== '') {
    await rm(deps.markerPath, { force: true })
    return 'moved-by-hand'
  }
  const reset = await deps.git(['reset', '--hard', '--quiet', marker.from])
  if (!reset.ok) throw new Error(`couldn’t put ${marker.from} back: ${reset.err}`)
  const changed = await deps.git(['diff', '--name-only', marker.from, marker.to, '--', ...LOCK_FILES])
  if (changed.out !== '') {
    const installed = await deps.install()
    if (!installed.ok) console.error(`update-guard: ${marker.from} is back but installing its packages failed: ${installed.out}`)
  }
  return 'rolled-back'
}

if (import.meta.main) {
  const repo = process.argv[2]
  if (repo === undefined) {
    console.error('usage: bun update-guard.ts <shikidan clone>')
    process.exit(2)
  }
  const result = await guardBoot({
    markerPath: join(dirname(process.argv[1]!), UPDATE_MARKER_FILE),
    git: gitIn(repo),
    install: () => new Promise((resolve) => {
      const child = spawn(process.execPath, ['install', '--frozen-lockfile'], { cwd: repo, stdio: 'inherit' })
      child.on('error', (error) => resolve({ ok: false, out: error.message }))
      child.on('close', (code) => resolve({ ok: code === 0, out: `exit ${code}` }))
    }),
  })
  if (result === 'rolled-back') console.error('update-guard: the new version kept failing to start, so the previous version is back')
}
