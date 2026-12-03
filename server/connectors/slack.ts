import { fenceAttr } from '../fence'
import { redactProviderText } from '../log-redaction'
import { ConnectorSignedOut, INPUTS, channelName, externalText, throwIfRateLimited } from './catalog'
import { retireSecrets } from './people-store'
import type { SlackRecord } from './token-store'

type Deps = { fetch: typeof fetch }
type SlackBody = { ok?: boolean; error?: string } & Record<string, unknown>
type Channel = { id: string; name: string; topic?: { value?: string } }
type Message = { user?: string; username?: string; text?: string; ts?: string }

const API = 'https://slack.com/api'
const TOKEN_PREFIX = 'xoxb-'
const USER_TOKEN_PREFIX = 'xoxp-'
const SIGNED_OUT = new Set(['invalid_auth', 'token_revoked', 'account_inactive', 'not_authed'])
const BOT_SCOPES = ['channels:read', 'channels:history', 'groups:read', 'groups:history', 'chat:write', 'users:read']
const USER_SCOPES = BOT_SCOPES
const AUTHORIZE_URL = 'https://slack.com/oauth/v2/authorize'

export function slackManifest(redirectUrls: readonly string[]): string {
  return JSON.stringify({
    display_information: { name: 'Shikidan' },
    features: { bot_user: { display_name: 'Shikidan', always_online: false } },
    oauth_config: { redirect_urls: redirectUrls, scopes: { bot: BOT_SCOPES, user: USER_SCOPES } },
    settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  }, null, 2)
}

export const SLACK_MANIFEST = slackManifest([])

export function slackSignInUrl(input: { clientId: string; redirectUri: string; state: string }): string {
  return `${AUTHORIZE_URL}?${new URLSearchParams({ client_id: input.clientId, user_scope: USER_SCOPES.join(','), redirect_uri: input.redirectUri, state: input.state })}`
}

export async function finishSlackSignIn(input: { code: string; clientId: string; clientSecret: string; redirectUri: string }, deps: Deps): Promise<Omit<SlackRecord, 'by'> | { error: string; token?: string }> {
  let refused: { error: string; token?: string } = { error: 'Slack refused the sign-in.' }
  try {
    const response = await deps.fetch(`${API}/oauth.v2.access`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: input.clientId, client_secret: input.clientSecret, code: input.code, redirect_uri: input.redirectUri }).toString(),
    })
    const body = await response.json() as { ok?: boolean; authed_user?: { access_token?: string } }
    const token = body.authed_user?.access_token
    await retireSecrets(typeof token === 'string' ? [token] : [])
    if (typeof token === 'string' && token !== '') refused = { ...refused, token }
    if (!response.ok || body.ok !== true || typeof token !== 'string' || !token.startsWith(USER_TOKEN_PREFIX)) return refused
    const who = await slackBody(token, 'auth.test', deps)
    if (who.ok !== true) return refused
    return { token, team: String(who.team ?? ''), url: new URL(String(who.url)).host, as: `@${String(who.user ?? '')}`, connectedAt: Date.now() }
  } catch {
    return refused
  }
}

async function slackBody(token: string, method: string, deps: Deps, params: Record<string, string> = {}, post?: unknown): Promise<SlackBody> {
  const url = `${API}/${method}${post === undefined && Object.keys(params).length > 0 ? `?${new URLSearchParams(params)}` : ''}`
  const response = await deps.fetch(url, post === undefined
    ? { headers: { authorization: `Bearer ${token}` } }
    : { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(post) })
  throwIfRateLimited('Slack', response)
  if (!response.ok) throw new Error(`Slack answered ${response.status}.`)
  return await response.json() as SlackBody
}

async function slackCall(token: string, method: string, deps: Deps, params: Record<string, string> = {}, post?: unknown): Promise<SlackBody> {
  const body = await slackBody(token, method, deps, params, post)
  if (body.ok === true) return body
  if (SIGNED_OUT.has(String(body.error))) throw new ConnectorSignedOut('Slack is signed out')
  throw new Error(`Slack said ${fenceAttr(redactProviderText(String(body.error), [token]))}.`)
}

export async function connectSlack(token: string, deps: Deps): Promise<Omit<SlackRecord, 'by'> | { error: string }> {
  if (!token.startsWith(TOKEN_PREFIX)) return { error: 'Sign-in failed: this isn’t a Slack bot token (it starts with xoxb-).' }
  try {
    const body = await slackBody(token, 'auth.test', deps)
    if (body.ok !== true) return { error: `Sign-in failed: Slack said ${fenceAttr(redactProviderText(String(body.error), [token]))}.` }
    return { token, team: String(body.team ?? ''), url: new URL(String(body.url)).host, as: `@${String(body.user ?? '')}`, connectedAt: Date.now() }
  } catch (error) {
    return { error: `Sign-in failed: ${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}.` }
  }
}

async function channels(record: SlackRecord, deps: Deps): Promise<Channel[]> {
  const body = await slackCall(record.token, 'users.conversations', deps, { types: 'public_channel,private_channel', exclude_archived: 'true', limit: '200' })
  return (body.channels as Channel[] | undefined) ?? []
}

async function channelId(record: SlackRecord, channel: string, deps: Deps): Promise<string> {
  const name = channelName(channel)
  const found = (await channels(record, deps)).find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`Shikidan’s Slack app isn’t in #${name}.`)
  return found.id
}

function stamp(ts: string): string {
  return new Date(Number(ts) * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

async function messageLines(record: SlackRecord, messages: Message[], deps: Deps): Promise<string> {
  const names = new Map<string, Promise<string>>()
  const nameOf = (user: string) => {
    if (!names.has(user)) {
      names.set(user, slackCall(record.token, 'users.info', deps, { user }).then(body => {
        const info = body.user as { real_name?: string; name?: string } | undefined
        return info?.real_name || info?.name || user
      }, (error: unknown) => {
        if (error instanceof ConnectorSignedOut) throw error
        return user
      }))
    }
    return names.get(user)!
  }
  const ordered = [...messages].sort((a, b) => Number(a.ts) - Number(b.ts))
  const lines = await Promise.all(ordered.map(async message => {
    const who = message.user === undefined ? message.username ?? 'Someone' : await nameOf(message.user)
    return `[${stamp(message.ts ?? '0')}] ${who}: ${message.text ?? ''}`
  }))
  return lines.join('\n')
}

export async function slackPostCheck(input: { channel: string }, record: SlackRecord, deps: Deps): Promise<string | null> {
  const name = channelName(input.channel)
  return (await channels(record, deps)).some(candidate => candidate.name === name) ? null : `Shikidan’s Slack app isn’t in #${name}.`
}

export async function slackAction(action: string, input: Record<string, unknown>, record: SlackRecord, deps: Deps): Promise<string> {
  switch (action) {
    case 'slack_list_channels': {
      INPUTS.slack_list_channels.parse(input)
      const lines = (await channels(record, deps)).map(channel => channel.topic?.value ? `#${channel.name} — ${channel.topic.value}` : `#${channel.name}`)
      return externalText('slack', 'channels', lines.join('\n'))
    }
    case 'slack_read_channel': {
      const { channel, limit } = INPUTS.slack_read_channel.parse(input)
      const id = await channelId(record, channel, deps)
      const body = await slackCall(record.token, 'conversations.history', deps, { channel: id, limit: String(limit) })
      return externalText('slack', `#${channelName(channel)}`, await messageLines(record, (body.messages as Message[] | undefined) ?? [], deps))
    }
    case 'slack_read_thread': {
      const { channel, ts } = INPUTS.slack_read_thread.parse(input)
      const id = await channelId(record, channel, deps)
      const body = await slackCall(record.token, 'conversations.replies', deps, { channel: id, ts })
      return externalText('slack', `#${channelName(channel)}`, await messageLines(record, (body.messages as Message[] | undefined) ?? [], deps))
    }
    case 'slack_post_message': {
      const { channel, text, thread_ts } = INPUTS.slack_post_message.parse(input)
      const id = await channelId(record, channel, deps)
      const posted = await slackCall(record.token, 'chat.postMessage', deps, {}, { channel: id, text, ...(thread_ts === undefined ? {} : { thread_ts }) })
      const link = await slackCall(record.token, 'chat.getPermalink', deps, { channel: String(posted.channel), message_ts: String(posted.ts) })
      return externalText('slack', `#${channelName(channel)}`, `Posted to #${channelName(channel)} in Slack: ${String(link.permalink)}`)
    }
    default: throw new Error(`Slack has no action ${action}.`)
  }
}

export async function revokeSlack(record: Pick<SlackRecord, 'token'>, deps: Deps): Promise<void> {
  try {
    const response = await deps.fetch(`${API}/auth.revoke`, { method: 'POST', headers: { authorization: `Bearer ${record.token}` } })
    if (!response.ok) console.error(`Slack revoke answered ${response.status}`)
  } catch (error) {
    console.error(`Slack revoke failed: ${error instanceof Error ? error.name : 'unknown error'}`)
  }
}
