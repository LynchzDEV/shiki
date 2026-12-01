import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createJobManager, hiddenThread, type JobManager } from '../server/jobs'
import { createLookMaker, LookMakerError, MAKE_FAILED, PLAN_ENGINE_NEEDED } from '../server/look-maker'
import { GOOD_SHAPE, answering as answerWith } from './support/looks'
import { writeConfig } from '../server/secrets'

let config: string, home: string, manager: JobManager
const roles = (engine: string, model: string | null = null) => ({ plan: { engine, model }, execute: { engine: 'claude', model: null }, review: { engine: 'codex', model: null } })
beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'skd-look-maker-config-'))
  home = await mkdtemp(join(homedir(), 'skd-look-maker-home-'))
  process.env.SKD_CONFIG_DIR = config
  await writeConfig({ roles: roles('claude', 'opus') })
  manager = createJobManager()
})
afterEach(async () => {
  for (const job of manager.listJobs()) if (job.status === 'running') await manager.killJob(job.id)
  delete process.env.SKD_CONFIG_DIR
  await rm(config, { recursive: true, force: true }); await rm(home, { recursive: true, force: true })
})

function answering(...answers: unknown[]) {
  const { calls, resolver } = answerWith(...answers)
  return { calls, maker: createLookMaker({ manager, resolver, home, pollMs: 10 }) }
}

describe('look maker', () => {
  test('asks the plan role AI with tools off, once, and returns the checked shape', async () => {
    const { calls, maker } = answering(GOOD_SHAPE)
    expect(await maker.make('a round cat')).toEqual(GOOD_SHAPE as never)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.readOnly).toBe(true)
    expect(calls[0]!.model).toBe('opus')
    expect(calls[0]!.prompt).toContain('<description>a round cat</description>')
    const [job] = manager.listJobs()
    expect(job!.purpose).toBe('look-design')
    expect(hiddenThread(job!)).toBe(true)
    expect(job!.engine).toBe('claude')
    expect(await readdir(join(home, '.cache', 'shikidan', 'look-designer'))).toEqual([])
  })

  test('a bad first answer is retried once with the reason, and a good second one is used', async () => {
    const { calls, maker } = answering({ ...GOOD_SHAPE, d: '<script>alert(1)</script>' }, GOOD_SHAPE)
    expect(await maker.make('a cat')).toEqual(GOOD_SHAPE as never)
    expect(calls).toHaveLength(2)
    expect(calls[1]!.prompt).toContain('was refused')
  })

  test('two bad answers give the plain error', async () => {
    const { calls, maker } = answering('not json at all', { ...GOOD_SHAPE, e: 99 })
    const error = await maker.make('a cat').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(LookMakerError)
    expect((error as Error).message).toBe(MAKE_FAILED)
    expect(calls).toHaveLength(2)
  })

  test('runs on GLM the same way', async () => {
    await writeConfig({ roles: roles('glm', 'glm-4.6') })
    const { calls, maker } = answering(GOOD_SHAPE)
    expect(await maker.planEngine()).toEqual({ engine: 'glm', model: 'glm-4.6' })
    await maker.make('a cat')
    expect(calls[0]!.readOnly).toBe(true)
    expect(manager.listJobs()[0]!.engine).toBe('glm')
  })

  test.each(['codex', 'my-custom-cli'])('a plan role on %s is refused and starts no job', async engine => {
    await writeConfig({ roles: roles(engine) })
    const { calls, maker } = answering(GOOD_SHAPE)
    expect(await maker.planEngine()).toBeNull()
    const error = await maker.make('a cat').catch((caught: unknown) => caught) as LookMakerError
    expect(error.message).toBe(PLAN_ENGINE_NEEDED)
    expect(error.status).toBe(409)
    expect(calls).toHaveLength(0)
    expect(manager.listJobs()).toHaveLength(0)
  })

  test('caps the description at 200 characters', async () => {
    const { calls, maker } = answering(GOOD_SHAPE)
    await maker.make('x'.repeat(500))
    expect(calls[0]!.prompt).toContain(`<description>${'x'.repeat(200)}</description>`)
  })
})

describe('look-design jobs', () => {
  test('are never auto-reviewed, offer no reply and refuse one', async () => {
    const { Elysia } = await import('elysia')
    const { jobsRoutes } = await import('../server/routes/jobs')
    const { shouldAutoReview } = await import('../server/auto-review')
    const { maker } = answering(GOOD_SHAPE)
    await writeConfig({ roles: { plan: { engine: 'claude', model: 'opus' }, execute: { engine: 'claude', model: null }, review: { engine: 'codex', model: null } } })
    await maker.make('a cat')
    const job = manager.listJobs()[0]!
    expect(shouldAutoReview(job, manager.listJobs(), { plan: { engine: 'claude', model: null }, execute: { engine: 'claude', model: null }, review: { engine: 'codex', model: null } })).toBe(false)
    const app = new Elysia().use(jobsRoutes(manager, () => ({ cmd: 'echo', args: ['ok'], env: {} })))
    const reply = await app.handle(new Request(`http://localhost/api/jobs/${job.id}/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'and a hat' }) }))
    expect(reply.status).toBe(409)
    const thread = await (await app.handle(new Request(`http://localhost/api/jobs/${job.id}/thread`))).json() as { canReply?: boolean }
    expect(thread.canReply).toBe(false)
  })
})
