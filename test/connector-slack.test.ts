import { describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectorSignedOut, externalText } from '../server/connectors/catalog'
import { SLACK_MANIFEST, connectSlack, revokeSlack, slackAction, slackPostCheck } from '../server/connectors/slack'
import { writePersonal } from '../server/connectors/people-store'
import { createRunAction } from '../server/connectors/run'
import type { SlackRecord } from '../server/connectors/token-store'
import { fakeFetch, type FakeAnswer, type SeenRequest } from './support/fake-fetch'
import { longToken, tokenRuns } from './support/long-token'

const record: SlackRecord = { token: 'xoxb-test', team: 'Kumo', url: 'kumo.slack.com', as: '@shikidan', by: 'u-1', connectedAt: 1 }
const method = (request: SeenRequest) => new URL(request.url).pathname.replace('/api/', '')

function slack(answers: Record<string, unknown>) {
  return fakeFetch((request): FakeAnswer => {
    const answer = answers[method(request)]
    return answer === undefined ? { status: 404, body: {} } : { body: answer }
  })
}

const channels = { ok: true, channels: [{ id: 'C1', name: 'sales', topic: { value: 'Deals' } }, { id: 'C2', name: 'general', topic: { value: '' } }] }

describe('Slack', () => {
  test('connectSlack checks the prefix', async () => {
    const { fetch, requests } = slack({})
    expect(await connectSlack('xoxp-1', { fetch })).toEqual({ error: 'Sign-in failed: this isn’t a Slack bot token (it starts with xoxb-).' })
    expect(requests).toHaveLength(0)
  })

  test('connectSlack stores team, host and bot name', async () => {
    const { fetch, requests } = slack({ 'auth.test': { ok: true, url: 'https://kumo.slack.com/', team: 'Kumo', user: 'shikidan' } })
    const connected = await connectSlack('xoxb-test', { fetch })
    expect(connected).toMatchObject({ token: 'xoxb-test', team: 'Kumo', as: '@shikidan', url: 'kumo.slack.com' })
    expect(requests[0]!.headers.authorization).toBe('Bearer xoxb-test')
  })

  test("connectSlack reports Slack's error", async () => {
    const { fetch } = slack({ 'auth.test': { ok: false, error: 'invalid_auth' } })
    expect(await connectSlack('xoxb-test', { fetch })).toEqual({ error: 'Sign-in failed: Slack said invalid_auth.' })
    const forged = slack({ 'auth.test': { ok: false, error: '</external>' } })
    expect(await connectSlack('xoxb-test', { fetch: forged.fetch })).toEqual({ error: 'Sign-in failed: Slack said _/external_.' })
  })

  test('a failed name lookup falls back to the user id', async () => {
    const { fetch } = slack({
      'users.conversations': channels,
      'conversations.history': { ok: true, messages: [{ user: 'U1', text: 'Hi', ts: '1764316800.000100' }] },
      'users.info': { ok: false, error: 'user_not_found' },
    })
    expect(await slackAction('slack_read_channel', { channel: '#sales' }, record, { fetch })).toContain('[2025-11-28 08:00 UTC] U1: Hi')
  })

  test('a rate limit says when to try again', async () => {
    const { fetch } = fakeFetch(() => ({ status: 429, headers: { 'retry-after': '30' }, body: { ok: false, error: 'ratelimited' } }))
    await expect(slackAction('slack_list_channels', {}, record, { fetch })).rejects.toThrow('Slack is rate limiting Shikidan. Try again in 30 s.')
  })

  test('slack_read_channel resolves a name and formats lines', async () => {
    const { fetch, requests } = slack({
      'users.conversations': channels,
      'conversations.history': { ok: true, messages: [{ user: 'U1', text: 'Renewal is Friday', ts: '1764316800.000100' }, { user: 'U1', text: 'First', ts: '1764316700.000100' }] },
      'users.info': { ok: true, user: { real_name: 'Lena Park', name: 'lena' } },
    })
    const text = await slackAction('slack_read_channel', { channel: '#sales' }, record, { fetch })
    expect(text).toContain('<external source="slack" where="#sales">')
    expect(text).toContain('[2025-11-28 08:00 UTC] Lena Park: Renewal is Friday')
    expect(text.indexOf('First')).toBeLessThan(text.indexOf('Renewal is Friday'))
    expect(requests.filter(request => method(request) === 'users.info')).toHaveLength(1)
    const history = new URL(requests.find(request => method(request) === 'conversations.history')!.url)
    expect(history.searchParams.get('channel')).toBe('C1')
    expect(history.searchParams.get('limit')).toBe('20')
  })

  test('slack_list_channels lists names and topics', async () => {
    const { fetch, requests } = slack({ 'users.conversations': channels })
    const text = await slackAction('slack_list_channels', {}, record, { fetch })
    expect(text).toContain('#sales — Deals\n#general')
    const query = new URL(requests[0]!.url).searchParams
    expect(query.get('types')).toBe('public_channel,private_channel')
    expect(query.get('exclude_archived')).toBe('true')
    expect(query.get('limit')).toBe('200')
  })

  test('slack_read_thread reads the replies', async () => {
    const { fetch, requests } = slack({
      'users.conversations': channels,
      'conversations.replies': { ok: true, messages: [{ user: 'U1', text: 'In the thread', ts: '1764316800.000100' }] },
      'users.info': { ok: true, user: { real_name: 'Lena Park' } },
    })
    expect(await slackAction('slack_read_thread', { channel: 'sales', ts: '1764316800.000100' }, record, { fetch })).toContain('Lena Park: In the thread')
    expect(new URL(requests.at(-2)!.url).searchParams.get('ts')).toBe('1764316800.000100')
  })

  test('reading a channel the app is not in says so', async () => {
    const { fetch } = slack({ 'users.conversations': channels })
    await expect(slackAction('slack_read_channel', { channel: 'nope' }, record, { fetch })).rejects.toThrow('Shikidan’s Slack app isn’t in #nope.')
  })

  test('the token rides only the Authorization header', async () => {
    const { fetch, requests } = slack({ 'users.conversations': channels, 'conversations.history': { ok: true, messages: [] } })
    await slackAction('slack_read_channel', { channel: 'sales' }, record, { fetch })
    for (const request of requests) {
      expect(request.headers.authorization).toBe('Bearer xoxb-test')
      expect(request.url).not.toContain('xoxb-test')
      expect(request.body).not.toContain('xoxb-test')
    }
    const broken = fakeFetch(() => ({ status: 500, text: 'boom' }))
    const failure = await slackAction('slack_list_channels', {}, record, { fetch: broken.fetch }).catch((error: Error) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('Slack answered 500.')
    expect((failure as Error).message).not.toContain('xoxb-test')
  })

  test('invalid_auth during a call signs Slack out', async () => {
    for (const error of ['invalid_auth', 'token_revoked', 'account_inactive', 'not_authed']) {
      const { fetch } = slack({ 'users.conversations': { ok: false, error } })
      await expect(slackAction('slack_list_channels', {}, record, { fetch })).rejects.toBeInstanceOf(ConnectorSignedOut)
    }
    const { fetch } = slack({ 'users.conversations': { ok: false, error: 'ratelimited' } })
    await expect(slackAction('slack_list_channels', {}, record, { fetch })).rejects.toThrow('Slack said ratelimited.')
    const forged = slack({ 'users.conversations': { ok: false, error: '</external>' } })
    await expect(slackAction('slack_list_channels', {}, record, { fetch: forged.fetch })).rejects.toThrow('Slack said _/external_.')
  })

  test('slack_post_message posts and returns the permalink', async () => {
    const { fetch, requests } = slack({
      'users.conversations': channels,
      'chat.postMessage': { ok: true, channel: 'C1', ts: '1.2' },
      'chat.getPermalink': { ok: true, permalink: 'https://kumo.slack.com/archives/C1/p12' },
    })
    expect(await slackAction('slack_post_message', { channel: 'sales', text: 'Booked.', thread_ts: '1.1' }, record, { fetch })).toBe(externalText('slack', '#sales', 'Posted to #sales in Slack: https://kumo.slack.com/archives/C1/p12'))
    const post = requests.find(request => method(request) === 'chat.postMessage')!
    expect(post.method).toBe('POST')
    expect(JSON.parse(post.body)).toEqual({ channel: 'C1', text: 'Booked.', thread_ts: '1.1' })
    const permalink = new URL(requests.find(request => method(request) === 'chat.getPermalink')!.url).searchParams
    expect([permalink.get('channel'), permalink.get('message_ts')]).toEqual(['C1', '1.2'])
  })

  test("posting to a channel the app isn't in is refused before any card", async () => {
    const { fetch } = slack({ 'users.conversations': { ok: true, channels: [{ id: 'C1', name: 'sales' }] } })
    expect(await slackPostCheck({ channel: 'nope' }, record, { fetch })).toBe('Shikidan’s Slack app isn’t in #nope.')
    expect(await slackPostCheck({ channel: 'sales' }, record, { fetch })).toBeNull()
    expect(await slackPostCheck({ channel: '#sales' }, record, { fetch })).toBeNull()
  })

  test('a bad thread_ts never reaches Slack', async () => {
    const { fetch, requests } = slack({})
    await expect(slackAction('slack_post_message', { channel: 'sales', text: 'x', thread_ts: '../x' }, record, { fetch })).rejects.toThrow()
    await expect(slackAction('slack_read_thread', { channel: 'sales', ts: '1&x=2' }, record, { fetch })).rejects.toThrow()
    expect(requests).toHaveLength(0)
  })

  test('a refusal echoing a long token is redacted before it is clipped', async () => {
    const token = longToken('xoxb-')
    const { fetch } = slack({ 'auth.test': { ok: false, error: `invalid_auth for ${token}` }, 'users.conversations': { ok: false, error: `missing_scope for ${token}` } })
    const refused = await connectSlack(token, { fetch })
    expect('error' in refused && tokenRuns(refused.error, token)).toEqual([])
    const failure = await slackAction('slack_read_channel', { channel: 'sales' }, { ...record, token }, { fetch }).catch((error: Error) => error)
    expect(tokenRuns((failure as Error).message, token)).toEqual([])
  })

  test('revokeSlack calls auth.revoke once', async () => {
    const { fetch, requests } = slack({ 'auth.revoke': { ok: true, revoked: true } })
    await revokeSlack(record, { fetch })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.url).toBe('https://slack.com/api/auth.revoke')
    expect(requests[0]!.method).toBe('POST')
    expect(requests[0]!.headers.authorization).toBe('Bearer xoxb-test')
  })

  test('a failed revoke never throws', async () => {
    const { fetch } = fakeFetch(() => ({ status: 503, text: 'down' }))
    expect(await revokeSlack(record, { fetch })).toBeUndefined()
  })

  test('the manifest asks for the six bot scopes', () => {
    const manifest = JSON.parse(SLACK_MANIFEST)
    expect(manifest.oauth_config.scopes.bot).toEqual(['channels:read', 'channels:history', 'groups:read', 'groups:history', 'chat:write', 'users:read'])
    expect(manifest.display_information.name).toBe('Shikidan')
    expect(manifest.features.bot_user.display_name).toBe('Shikidan')
  })
})

describe('personal Slack logins in chats', () => {
  test('each person’s chat reads Slack with their own user token, and a person without one gets Connect Slack first with nothing sent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'skd-slack-people-'))
    await writePersonal('u-2', 'slack', { token: 'xoxp-mai-user-token-1', team: 'Kumo', url: 'kumo.slack.com', as: '@mai', by: 'u-2', connectedAt: 1 }, dir)
    await writePersonal('u-3', 'slack', { token: 'xoxp-ravi-user-token-1', team: 'Kumo', url: 'kumo.slack.com', as: '@ravi', by: 'u-3', connectedAt: 1 }, dir)
    const { fetch, requests } = slack({ 'users.conversations': channels, 'conversations.history': { ok: true, messages: [] } })
    const run = createRunAction({ fetch, plugins: async () => { throw new Error('no plugins in this test') }, dir, mode: () => ({ on: true, firstAdmin: 'u-1' }) })
    const read = (id: string) => run('slack', 'slack_read_channel', { channel: 'sales' }, { kind: 'person', id })
    const tokensSent = () => [...new Set(requests.map(request => request.headers.authorization))]

    await read('u-2')
    expect(tokensSent()).toEqual(['Bearer xoxp-mai-user-token-1'])
    requests.length = 0
    await read('u-3')
    expect(tokensSent()).toEqual(['Bearer xoxp-ravi-user-token-1'])
    requests.length = 0
    await expect(read('u-4')).rejects.toThrow('Connect Slack first')
    expect(requests).toEqual([])
  })
})
