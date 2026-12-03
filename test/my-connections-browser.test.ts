import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'bun:test'
import { chromium } from 'playwright'

import { readPeople } from '../server/connectors/people-store'
import { readConnectorTokens, writeConnector } from '../server/connectors/token-store'
import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)

test.skipIf(chromiumPath === undefined)('the owner turns off the shared Drive login from My connections, and the row then offers Connect', async () => {
  const home = await mkdtemp(join(tmpdir(), 'skd-my-connections-browser-'))
  const env = { HOME: home, SKD_CONFIG_DIR: join(home, 'config'), SKD_FAKE_ENGINES: '1' }
  const previousEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  let server: Awaited<ReturnType<typeof createApp>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    await writeConnector('drive', { clientId: 'client-1', clientSecret: 'client-secret-0001', refreshToken: 'rt-shared-0001', accessToken: 'at-shared-0001', expiresAt: Date.now() + 3_600_000, as: 'aiko@kumo.co', drives: [], by: null, connectedAt: 1 })
    browser = await chromium.launch({ headless: true, executablePath: chromiumPath })
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })
    await page.goto(`http://127.0.0.1:${server.server?.port}/`)
    await page.locator('#open-account').click()
    await page.getByRole('menuitem', { name: 'My connections' }).click()
    const row = page.locator('#ta-dialog .my-conn-row[data-id="drive"]')
    await row.getByText('Using the shared login', { exact: true }).waitFor()
    expect(await row.getByRole('button').allTextContents()).toEqual(['Connect', 'Disconnect'])

    await row.getByRole('button', { name: 'Disconnect', exact: true }).click()

    await row.getByText('Not connected', { exact: true }).waitFor()
    expect(await row.getByRole('button').allTextContents()).toEqual(['Connect'])
    expect((await readPeople()).people.owner?.fallbackOff).toEqual(['drive'])
    expect((await readConnectorTokens()).drive?.refreshToken).toBe('rt-shared-0001')
  } finally {
    await browser?.close()
    server?.stop(true)
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  }
}, 60000)
