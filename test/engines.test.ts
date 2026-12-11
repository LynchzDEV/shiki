import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ENGINE_NAMES,
  ENGINES,
  FAKE_ENGINES,
  buildEnv,
  fakeEnginesEnabled,
  resolveEngine,
} from '../server/engines'
import { realEngineResolver } from '../server/jobs-engine-iface'
import { writeSecrets } from '../server/secrets'
import { WORKER_CLAUDE_MD, workerProfileDirs } from '../server/worker-profile'

const TOKEN = 'zai-secret-token-must-never-appear-in-argv'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mc-engines-'))
  process.env.SKD_CONFIG_DIR = dir
  delete process.env.SKD_FAKE_ENGINES
  delete process.env.SKD_FAKE_ENGINE_CMD
  delete process.env.ANTHROPIC_BASE_URL
  delete process.env.ANTHROPIC_AUTH_TOKEN
})

afterEach(async () => {
  delete process.env.SKD_CONFIG_DIR
  delete process.env.SKD_FAKE_ENGINES
  delete process.env.SKD_FAKE_ENGINE_CMD
  await rm(dir, { recursive: true, force: true })
})

describe('parent Claude session markers', () => {
  test('are scrubbed for every engine and session persistence is forced on', async () => {
    process.env.CLAUDECODE = '1'
    process.env.CLAUDE_CODE_CHILD_SESSION = '1'
    process.env.CLAUDE_CODE_SESSION_ID = 'parent-session'
    process.env.CLAUDE_PID = '123'
    process.env.CLAUDE_EFFORT = 'high'
    process.env.CLAUDE_CODE_USE_BEDROCK = '1'
    try {
      for (const engine of ['claude', 'codex'] as const) {
        const env = await buildEnv(engine)
        expect(env).not.toHaveProperty('CLAUDECODE')
        expect(env).not.toHaveProperty('CLAUDE_CODE_CHILD_SESSION')
        expect(env).not.toHaveProperty('CLAUDE_CODE_SESSION_ID')
        expect(env).not.toHaveProperty('CLAUDE_PID')
        expect(env).not.toHaveProperty('CLAUDE_EFFORT')
        expect(env.CLAUDE_CODE_USE_BEDROCK).toBe('1')
        expect(env.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE).toBe('1')
      }
    } finally {
      for (const key of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_CODE_USE_BEDROCK']) {
        delete process.env[key]
      }
    }
  })
})

describe('claude engine', () => {
  test('inherits process.env with no z.ai overlay at all', async () => {
    const env = await buildEnv('claude')
    expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL')
    expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
    expect(env).not.toHaveProperty('ANTHROPIC_DEFAULT_OPUS_MODEL')
    expect(env.PATH?.startsWith(process.env.PATH ?? "")).toBe(true)
  })
})

describe('glm engine', () => {
  test('throws when zaiAuthToken is not configured', () => {
    expect(buildEnv('glm')).rejects.toThrow(/zaiAuthToken/)
  })

  test('overlays base url, token, and all three default-model vars once configured', async () => {
    await writeSecrets({ zaiAuthToken: TOKEN, zaiBaseUrl: 'https://api.z.ai/api/anthropic' })
    const env = await buildEnv('glm')

    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.z.ai/api/anthropic')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(TOKEN)
    expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('glm-5.3[1m]')
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('glm-5.3[1m]')
    expect(env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('glm-5.3[1m]')
    expect(env.PATH?.startsWith(process.env.PATH ?? "")).toBe(true)
  })

  test('rejects an empty-string token the same as a missing one', async () => {
    await writeSecrets({ zaiAuthToken: '' })
    expect(buildEnv('glm')).rejects.toThrow(/zaiAuthToken/)
  })
})

describe('codex engine', () => {
  test('inherits process.env with no overlay', async () => {
    const env = await buildEnv('codex')
    expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL')
    expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
  })
})

describe('worker profile env', () => {
  test('glm worker gets CLAUDE_CONFIG_DIR, codex worker gets CODEX_HOME', async () => {
    await writeSecrets({ zaiAuthToken: TOKEN })
    const profiles = { claude: join(dir, 'worker-claude'), codex: join(dir, 'worker-codex') }
    const glm = await buildEnv('glm', { worker: true, profiles })
    expect(glm.CLAUDE_CONFIG_DIR).toBe(profiles.claude)
    expect(glm.CODEX_HOME).toBe(process.env.CODEX_HOME)
    const codex = await buildEnv('codex', { worker: true, profiles })
    expect(codex.CODEX_HOME).toBe(profiles.codex)
    expect(codex.CLAUDE_CONFIG_DIR).toBe(process.env.CLAUDE_CONFIG_DIR)
  })

  test('claude workers and non-worker builds keep the user profile', async () => {
    await writeSecrets({ zaiAuthToken: TOKEN })
    const claude = await buildEnv('claude', { worker: true, profiles: workerProfileDirs() })
    expect(claude.CLAUDE_CONFIG_DIR).toBe(process.env.CLAUDE_CONFIG_DIR)
    expect(claude.CODEX_HOME).toBe(process.env.CODEX_HOME)
    const plain = await buildEnv('glm')
    expect(plain.CLAUDE_CONFIG_DIR).toBe(process.env.CLAUDE_CONFIG_DIR)
    expect(plain.CODEX_HOME).toBe(process.env.CODEX_HOME)
  })

  test('a worker build rewrites the profile files so a stale CLAUDE.md never reaches a job', async () => {
    await writeSecrets({ zaiAuthToken: TOKEN })
    const { mkdir, readFile, writeFile } = await import('node:fs/promises')
    const claudeDir = workerProfileDirs().claude
    await mkdir(claudeDir, { recursive: true })
    await writeFile(join(claudeDir, 'CLAUDE.md'), 'stale rules')
    await buildEnv('glm', { worker: true })
    expect(await readFile(join(claudeDir, 'CLAUDE.md'), 'utf8')).toBe(WORKER_CLAUDE_MD)
  })

  test('the job resolver hands glm jobs the isolated worker profile', async () => {
    process.env.SKD_FAKE_ENGINES = '1'
    await writeSecrets({ zaiAuthToken: TOKEN })
    try {
      const spawn = await realEngineResolver({ engine: 'glm', prompt: 'p' })
      expect(spawn.env.CLAUDE_CONFIG_DIR).toBe(workerProfileDirs().claude)
    } finally {
      delete process.env.SKD_FAKE_ENGINES
    }
  })
})

describe('workflow step jobs', () => {
  const stepVars = ['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS', 'BASH_DEFAULT_TIMEOUT_MS', 'BASH_MAX_TIMEOUT_MS'] as const
  const stepVarsOf = (env: Record<string, string>) => Object.fromEntries(stepVars.flatMap(key => key in env ? [[key, env[key]]] : []))

  beforeEach(() => {
    process.env.SKD_FAKE_ENGINES = '1'
    for (const key of stepVars) delete process.env[key]
  })

  test('claude and glm steps cannot start background work and may run a long suite in the foreground', async () => {
    await writeSecrets({ zaiAuthToken: TOKEN })
    for (const engine of ['claude', 'glm']) {
      const spawn = await realEngineResolver({ engine, prompt: 'p', step: true })
      expect(stepVarsOf(spawn.env)).toEqual({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', BASH_DEFAULT_TIMEOUT_MS: '1800000', BASH_MAX_TIMEOUT_MS: '5400000' })
    }
  })

  test('ordinary jobs, chats and codex steps keep the CLI defaults', async () => {
    await writeSecrets({ zaiAuthToken: TOKEN })
    expect(stepVarsOf((await realEngineResolver({ engine: 'glm', prompt: 'p' })).env)).toEqual({})
    expect(stepVarsOf((await realEngineResolver({ engine: 'claude', prompt: 'p', purpose: 'chat' })).env)).toEqual({})
    expect(stepVarsOf((await realEngineResolver({ engine: 'codex', prompt: 'p', step: true })).env)).toEqual({})
  })
})

describe('secrets never reach argv', () => {
  test('cmd for every engine is a static literal that never contains the token', async () => {
    await writeSecrets({ zaiAuthToken: TOKEN })
    for (const name of ENGINE_NAMES) {
      expect(ENGINES[name].cmd).not.toContain(TOKEN)
      expect(FAKE_ENGINES[name].cmd).not.toContain(TOKEN)
    }
    expect(ENGINES.glm.cmd).toBe('claude')
    expect(ENGINES.claude.cmd).toBe('claude')
    expect(ENGINES.codex.cmd).toBe('codex')
  })

  test('the token only ever surfaces inside the env object, never as a spawn argument', async () => {
    await writeSecrets({ zaiAuthToken: TOKEN })
    const cmd = [resolveEngine('glm').cmd, '-p', 'hello']
    expect(cmd.join(' ')).not.toContain(TOKEN)
    const env = await buildEnv('glm')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(TOKEN)
  })
})

describe('SKD_FAKE_ENGINES', () => {
  test('is off by default', () => {
    expect(fakeEnginesEnabled()).toBe(false)
    expect(resolveEngine('claude')).toBe(ENGINES.claude)
  })

  test('swaps every engine cmd for /bin/echo when set to 1', async () => {
    process.env.SKD_FAKE_ENGINES = '1'
    expect(fakeEnginesEnabled()).toBe(true)
    for (const name of ENGINE_NAMES) {
      expect(resolveEngine(name).cmd).toBe('/bin/echo')
    }
  })

  test('other values do not enable fake mode', () => {
    process.env.SKD_FAKE_ENGINES = 'true'
    expect(fakeEnginesEnabled()).toBe(false)
  })

  test('fake glm still requires a configured token and still overlays the same env', async () => {
    process.env.SKD_FAKE_ENGINES = '1'
    await writeSecrets({ zaiAuthToken: TOKEN })
    const env = await buildEnv('glm')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(TOKEN)
    expect(resolveEngine('glm').cmd).toBe('/bin/echo')
  })

  test('SKD_FAKE_ENGINE_CMD overrides the stub cmd, read fresh at resolve time', () => {
    process.env.SKD_FAKE_ENGINES = '1'
    expect(resolveEngine('glm').cmd).toBe('/bin/echo')
    process.env.SKD_FAKE_ENGINE_CMD = '/x/y'
    expect(resolveEngine('glm').cmd).toBe('/x/y')
  })
})

describe('long Codex prompts', () => {
  beforeEach(() => { process.env.SKD_FAKE_ENGINES = '1' })

  test('a prompt too big for one command-line argument goes in on standard input', async () => {
    const prompt = 'ก'.repeat(50_000)
    const fresh = await realEngineResolver({ engine: 'codex', prompt, purpose: 'chat' })
    expect(fresh.args.at(-1)).toBe('-')
    expect(fresh.stdin).toBe(prompt)
    const resumed = await realEngineResolver({ engine: 'codex', prompt, purpose: 'chat', resumeSessionId: 'thread-1' })
    expect(resumed.args.slice(-2)).toEqual(['thread-1', '-'])
    expect(resumed.stdin).toBe(prompt)
  })

  test('a short prompt stays an argument', async () => {
    const spawn = await realEngineResolver({ engine: 'codex', prompt: 'hello', purpose: 'chat' })
    expect(spawn.args.at(-1)).toBe('hello')
    expect(spawn.stdin).toBeUndefined()
  })
})
