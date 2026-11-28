import { afterAll } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { envNames } from '../server/env'

const testHome = mkdtempSync(join(tmpdir(), 'mc-test-home-'))
process.env.HOME = testHome
delete process.env.CLAUDE_CONFIG_DIR
delete process.env.CODEX_HOME
afterAll(() => rmSync(testHome, { recursive: true, force: true }))
process.env.SKD_MODEL_DISCOVERY = 'off'

const testConfigDir = join(testHome, '.config', 'shikidan')
for (const name of [...envNames('URL'), ...envNames('TOKEN'), ...envNames('CONFIG_DIR')]) delete process.env[name]
process.env.SKD_CONFIG_DIR = testConfigDir
