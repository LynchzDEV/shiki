import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'bun:test'
import { chromium } from 'playwright'

import { createApp } from '../server/index'

const chromiumPath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)

test.skipIf(chromiumPath === undefined)('removing the active terminal restores the open chat’s Agents panel on the collapsed rail', async () => {
  const home = await mkdtemp(join(homedir(), '.skd-agents-browser-'))
  const cwd = join(home, 'work')
  const hold = join(home, 'hold.sh')
  const env = { HOME: home, SKD_CONFIG_DIR: join(home, 'config'), SKD_FAKE_ENGINES: '1' }
  const previousEnv = Object.fromEntries([...Object.keys(env), 'SKD_FAKE_ENGINE_CMD'].map(key => [key, process.env[key]]))
  await mkdir(cwd)
  expect(Bun.spawnSync(['git', 'init', '-q', cwd]).exitCode).toBe(0)
  await writeFile(hold, '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 })
  Object.assign(process.env, env)
  let server: Awaited<ReturnType<typeof createApp>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  let agent: string | undefined
  let terminal: string | undefined
  const call = async (method: string, path: string, body?: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${server?.server?.port}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
    return await response.json()
  }
  try {
    server = (await createApp()).listen({ hostname: '127.0.0.1', port: 0 })
    await call('PUT', '/api/chat/home', { path: cwd })
    const chat = (await call('POST', '/api/jobs', { purpose: 'chat', bot: 'shikidan', engine: 'claude', prompt: 'Hello' })).id
    process.env.SKD_FAKE_ENGINE_CMD = hold
    agent = (await call('POST', '/api/jobs', { chat, engine: 'claude', cwd, prompt: 'Hold', label: 'Linked agent' })).id
    terminal = (await call('POST', '/api/terminals', { engine: 'claude', cwd, title: 'Test terminal' })).id

    browser = await chromium.launch({ headless: true, executablePath: chromiumPath })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    await page.goto(`http://127.0.0.1:${server.server?.port}/?chat=${chat}`)
    const agents = page.locator('#open-agents')
    const row = page.locator(`#live-agents-list .ag-item[data-job="${agent}"]`)
    const empty = page.locator('#agents .activity-empty')
    const hideSidebar = page.getByRole('button', { name: 'Hide sidebar' })
    const showSidebar = page.getByRole('button', { name: 'Show sidebar', exact: true })
    const rail = page.locator('#sidebar-mini .sb-mini').first()
    const terminalRow = page.locator(`.sb-row[data-key="terminal:${terminal}"]`)

    await page.locator(`body[data-chat="${chat}"] #conversation`).waitFor()
    await agents.click()
    await row.waitFor({ timeout: 5000 })
    await agents.click()
    await hideSidebar.click()
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    await agents.click()
    await empty.waitFor()
    await agents.click()
    await rail.click()
    await agents.click()
    await row.waitFor({ timeout: 5000 })
    await agents.click()

    await showSidebar.click()
    await terminalRow.click()
    await page.locator('body[data-live="true"] .term-bar-name', { hasText: 'Test terminal' }).waitFor()
    await agents.click()
    await page.getByText('No active agents linked to this session.', { exact: true }).waitFor()
    await agents.click()
    await terminalRow.hover()
    await page.getByRole('button', { name: 'Remove Test terminal', exact: true }).click()
    await page.getByRole('button', { name: 'Remove: click again to confirm' }).click()
    await hideSidebar.click()
    await page.locator(`body[data-chat="${chat}"][data-live="false"] #conversation`).waitFor()
    terminal = undefined
    await page.locator('#agents-count', { hasText: /^1$/ }).waitFor()
    await agents.click()
    expect(await empty.isVisible()).toBe(false)
    await row.waitFor({ timeout: 5000 })
  } finally {
    await browser?.close()
    if (terminal) await call('DELETE', `/api/terminals/${terminal}`).catch(() => {})
    if (agent) await call('POST', `/api/jobs/${agent}/kill`).catch(() => {})
    server?.stop()
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  }
}, 45_000)
