import { createHash } from 'node:crypto'

const SLUG_LIMIT = 60
const ALLOWED_REPO_URL = /^(?:https:\/\/[^\s]+|file:\/\/[^\s]+|git@[^\s:]+:[^\s]+)$/

export function isAllowedRepoUrl(url: string): boolean {
  return ALLOWED_REPO_URL.test(url)
}

export function marketplaceSlug(url: string): string {
  const slug = url.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (slug.length <= SLUG_LIMIT) return slug
  return `${slug.slice(0, SLUG_LIMIT - 13)}-${createHash('sha256').update(url).digest('hex').slice(0, 12)}`
}
