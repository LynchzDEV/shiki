import { fenceAttr } from '../fence'
import { redactProviderText } from '../log-redaction'
import { ConnectorSignedOut, INPUTS, externalText, throwIfRateLimited } from './catalog'
import type { GitHubRecord } from './token-store'

type Deps = { fetch: typeof fetch }
type Issue = { number?: number; state?: string; title?: string; html_url?: string; repository_url?: string; user?: { login?: string }; body?: string | null }
type Comment = { user?: { login?: string }; created_at?: string; body?: string | null }

const API = 'https://api.github.com'
const TOKEN_PREFIX = 'github_pat_'
const REPO_PAGES = 10
const PAGE_SIZE = 100

class GitHubError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function githubFetch(token: string, path: string, deps: Deps, post?: unknown): Promise<unknown> {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'Shikidan' }
  const response = await deps.fetch(`${API}${path}`, post === undefined ? { headers } : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(post) })
  const body = await response.json().catch(() => null) as { message?: unknown } | null
  if (response.ok) return body
  throwIfRateLimited('GitHub', response)
  const said = typeof body?.message === 'string' ? `GitHub said ${fenceAttr(redactProviderText(body.message, [token]))}.` : `GitHub answered ${response.status}.`
  throw new GitHubError(response.status, said)
}

async function call(record: GitHubRecord, path: string, deps: Deps, post?: unknown): Promise<unknown> {
  try {
    return await githubFetch(record.token, path, deps, post)
  } catch (error) {
    if (error instanceof GitHubError && error.status === 401) throw new ConnectorSignedOut('GitHub is signed out')
    throw error
  }
}

const plural = (count: number) => `${count} ${count === 1 ? 'repo' : 'repos'}`

export async function connectGitHub(token: string, deps: Deps): Promise<Omit<GitHubRecord, 'by'> | { error: string }> {
  if (!token.startsWith(TOKEN_PREFIX)) return { error: 'Sign-in failed: this isn’t a fine-grained GitHub token (it starts with github_pat_).' }
  try {
    const user = await githubFetch(token, '/user', deps) as { login?: string }
    const owners = new Set<string>()
    let count = 0
    for (let page = 1; page <= REPO_PAGES; page += 1) {
      const repos = await githubFetch(token, `/user/repos?per_page=${PAGE_SIZE}&page=${page}`, deps) as { owner?: { login?: string } }[]
      count += repos.length
      repos.forEach(repo => owners.add(repo.owner?.login ?? ''))
      if (repos.length < PAGE_SIZE) break
    }
    const what = owners.size === 1 ? `${[...owners][0]} org · ${plural(count)}` : plural(count)
    return { token, as: user.login ?? '', what, connectedAt: Date.now() }
  } catch (error) {
    return { error: `Sign-in failed: ${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}.` }
  }
}

const repoOf = (issue: Issue) => (issue.repository_url ?? '').replace(`${API}/repos/`, '')
const day = (stamp: string | undefined) => (stamp ?? '').slice(0, 10)

export async function githubAction(action: string, input: Record<string, unknown>, record: GitHubRecord, deps: Deps): Promise<string> {
  switch (action) {
    case 'github_search': {
      const { query } = INPUTS.github_search.parse(input)
      const found = await call(record, `/search/issues?${new URLSearchParams({ q: query, per_page: '20' })}`, deps) as { items?: Issue[] }
      const lines = (found.items ?? []).map(issue => `${repoOf(issue)}#${issue.number} [${issue.state}] ${issue.title} — ${issue.html_url}`)
      return externalText('github', 'search', lines.join('\n'))
    }
    case 'github_read': {
      const { repo, number } = INPUTS.github_read.parse(input)
      const issue = await call(record, `/repos/${repo}/issues/${number}`, deps) as Issue
      const comments = await call(record, `/repos/${repo}/issues/${number}/comments?per_page=30`, deps) as Comment[]
      const parts = [
        `${issue.title} [${issue.state}] by ${issue.user?.login ?? 'someone'}\n${issue.html_url}`,
        issue.body ?? '',
        ...comments.map(comment => `${comment.user?.login ?? 'someone'} on ${day(comment.created_at)}:\n${comment.body ?? ''}`),
      ]
      return externalText('github', `${repo}#${number}`, parts.join('\n\n'))
    }
    case 'github_comment': {
      const { repo, number, body } = INPUTS.github_comment.parse(input)
      const comment = await call(record, `/repos/${repo}/issues/${number}/comments`, deps, { body }) as { html_url?: string }
      return externalText('github', `${repo}#${number}`, `Commented on ${repo}#${number}: ${comment.html_url}`)
    }
    case 'github_create_issue': {
      const { repo, title, body } = INPUTS.github_create_issue.parse(input)
      const opened = await call(record, `/repos/${repo}/issues`, deps, { title, body }) as Issue
      return externalText('github', `${repo}#${opened.number}`, `Opened ${repo}#${opened.number}: ${opened.html_url}`)
    }
    default: throw new Error(`GitHub has no action ${action}.`)
  }
}
