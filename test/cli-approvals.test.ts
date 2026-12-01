import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, type MainDeps } from '../cli/shiki'

let configDir: string

beforeEach(async () => { configDir = await mkdtemp(join(tmpdir(), 'skd-cli-approvals-')) })
afterEach(async () => { await rm(configDir, { recursive: true, force: true }) })

type Call = { method: string; path: string; body: unknown }

function harness(reply: (call: Call) => Response | undefined) {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const text = await request.text()
      const call = { method: request.method, path: `${url.pathname}${url.search}`, body: text === '' ? undefined : JSON.parse(text) as unknown }
      calls.push(call)
      return reply(call) ?? Response.json({ ok: true })
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    pollMs: 1,
  }
  return { deps, calls, out: () => out, err: () => err }
}

const CARD = { approvalId: 'sa-1', state: 'pending', card: { title: 'Change Overview', lines: ['AI: Claude sonnet → Codex gpt-6.2-sol'], affected: ['Roles that use it: Admin'] }, poll: '/api/settings-approvals/sa-1' }
const VIEW = { id: 'sa-1', title: 'Change Overview', lines: ['AI: Claude sonnet → Codex gpt-6.2-sol'], affected: ['Roles that use it: Admin'], state: 'pending', chatId: 'chat-1', createdAt: Date.now() - 60_000 }

describe('a command a bot runs that needs an Approve card', () => {
  test('waits for the owner and says who approved', async () => {
    let polls = 0
    const h = harness(call => {
      if (call.method === 'PUT') return Response.json(CARD, { status: 202 })
      if (call.path === '/api/bots/overview') return Response.json({ bot: { id: 'overview', name: 'Overview', kind: 'general', model: 'sonnet' } })
      if (call.path === '/api/settings-approvals/sa-1') return Response.json({ ...VIEW, state: (polls += 1) < 3 ? 'pending' : 'approved', deciderName: 'Aiko' })
      return undefined
    })
    expect(await main(['bots', 'edit', 'overview', '--model', 'opus'], h.deps)).toBe(0)
    expect(h.err()).toContain('Change Overview: waiting for the owner to click Approve in the chat.')
    expect(h.out()).toBe('Approved by Aiko: Change Overview.\n')
  })

  test('a skip or a failure exits 1 and says nothing changed', async () => {
    for (const [state, extra, text] of [['skipped', {}, 'Aiko skipped it: Change Overview. Nothing changed.'], ['failed', { error: 'This changed since the card was made, so nothing was changed. Ask again.' }, 'Not changed: This changed since the card was made, so nothing was changed. Ask again.']] as const) {
      const h = harness(call => {
        if (call.method === 'PUT') return Response.json(CARD, { status: 202 })
        if (call.path === '/api/bots/overview') return Response.json({ bot: { id: 'overview', name: 'Overview', kind: 'general', model: 'sonnet' } })
        if (call.path === '/api/settings-approvals/sa-1') return Response.json({ ...VIEW, state, deciderName: 'Aiko', ...extra })
        return undefined
      })
      expect(await main(['bots', 'edit', 'overview', '--model', 'opus'], h.deps)).toBe(1)
      expect(h.err()).toContain(text)
    }
  })

  test('when the turn ends first, the card stays in the chat', async () => {
    const h = harness(call => {
      if (call.method === 'PUT') return Response.json(CARD, { status: 202 })
      if (call.path === '/api/bots/overview') return Response.json({ bot: { id: 'overview', name: 'Overview', kind: 'general', model: 'sonnet' } })
      if (call.path === '/api/settings-approvals/sa-1') return Response.json({ error: 'This turn token is no longer valid.' }, { status: 401 })
      return undefined
    })
    expect(await main(['bots', 'edit', 'overview', '--model', 'opus'], h.deps)).toBe(1)
    expect(h.err()).toContain('The card stays in the chat')
  })
})

describe('shiki approvals', () => {
  test('lists the changes waiting for an OK', async () => {
    const h = harness(call => call.path === '/api/settings-approvals?state=pending' ? Response.json({ approvals: [VIEW] }) : undefined)
    expect(await main(['approvals'], h.deps)).toBe(0)
    expect(h.out()).toMatch(/^ID\s+CHANGE\s+CHAT\s+ASKED$/m)
    expect(h.out()).toMatch(/^sa-1\s+Change Overview\s+chat-1\s+1m ago$/m)
  })

  test('show prints every line of the card', async () => {
    const h = harness(() => Response.json({ ...VIEW, askedBy: 'shikidan' }))
    expect(await main(['approvals', 'show', 'sa-1'], h.deps)).toBe(0)
    expect(h.out()).toBe('Change Overview (pending)\n  AI: Claude sonnet → Codex gpt-6.2-sol\nWho it affects:\n  Roles that use it: Admin\n')
  })

  test('approve, skip and retry answer the card', async () => {
    const h = harness(call => Response.json({ ...VIEW, state: call.path.endsWith('/retry') ? 'approved' : (call.body as { decision: string }).decision === 'skip' ? 'skipped' : 'approved', deciderName: 'Aiko' }))
    expect(await main(['approvals', 'approve', 'sa-1'], h.deps)).toBe(0)
    expect(await main(['approvals', 'skip', 'sa-1'], h.deps)).toBe(0)
    expect(await main(['approvals', 'retry', 'sa-1'], h.deps)).toBe(0)
    expect(h.calls.map(call => [call.method, call.path, call.body])).toEqual([
      ['POST', '/api/settings-approvals/sa-1', { decision: 'approve' }],
      ['POST', '/api/settings-approvals/sa-1', { decision: 'skip' }],
      ['POST', '/api/settings-approvals/sa-1/retry', undefined],
    ])
    expect(h.out()).toBe('Approved: Change Overview.\nSkipped: Change Overview.\nApproved: Change Overview.\n')
  })
})
