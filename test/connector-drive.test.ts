import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConnectorSignedOut } from '../server/connectors/catalog'
import { driveAction, driveSignInUrl, finishDriveSignIn, revokeDrive } from '../server/connectors/drive'
import { createPendingSignIns, pkcePair, type PendingSignIn } from '../server/connectors/oauth'
import { connectorViews, writeConnector, type DriveRecord } from '../server/connectors/token-store'
import { fakeFetch, type FakeAnswer, type SeenRequest } from './support/fake-fetch'
import { longToken, tokenRuns } from './support/long-token'

const NOW = 1_800_000_000_000
const record: DriveRecord = {
  clientId: 'cid', clientSecret: 'csecret', refreshToken: 'rt', accessToken: 'at', expiresAt: NOW + 3_600_000, as: 'aiko@kumo.co',
  drives: [{ id: 'd1', name: 'Sales' }, { id: 'd2', name: 'Product' }], by: 'u-1', connectedAt: 1,
}
const pending: PendingSignIn = { verifier: 'v'.repeat(43), clientId: 'cid', clientSecret: 'csecret', by: 'u-1', via: 'session', roles: ['biz'], expiresAt: NOW + 600_000 }
const where = (request: SeenRequest) => { const url = new URL(request.url); return `${request.method} ${url.host}${url.pathname}` }
const query = (request: SeenRequest) => new URL(request.url).searchParams

function google(answers: Record<string, FakeAnswer | ((request: SeenRequest) => FakeAnswer | Promise<FakeAnswer>)>) {
  return fakeFetch(request => {
    const answer = answers[where(request)]
    if (answer === undefined) return { status: 404, body: { error: { message: 'not found' } } }
    return typeof answer === 'function' ? answer(request) : answer
  })
}

const files = (request: SeenRequest): FakeAnswer => ({
  body: { files: query(request).get('driveId') === 'd1'
    ? [{ id: 'f1', name: 'Q3 plan', modifiedTime: '2026-11-20T10:00:00Z', webViewLink: 'https://docs.google.com/f1' }]
    : [{ id: 'f2', name: 'Roadmap', modifiedTime: '2026-11-25T10:00:00Z', webViewLink: 'https://docs.google.com/f2' }] },
})

describe('the loopback sign-in', () => {
  test('pkcePair makes an S256 challenge', () => {
    const { verifier, challenge } = pkcePair()
    expect(verifier).toHaveLength(43)
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'))
  })

  test('driveSignInUrl carries the loopback redirect and PKCE', () => {
    const url = new URL(driveSignInUrl({ clientId: 'cid', port: 7798, state: 'st', challenge: 'ch' }))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'cid', redirect_uri: 'http://127.0.0.1:7798/connect/drive/callback', response_type: 'code',
      scope: 'https://www.googleapis.com/auth/drive.readonly openid email', access_type: 'offline', prompt: 'consent',
      code_challenge: 'ch', code_challenge_method: 'S256', state: 'st',
    })
  })

  test('pending sign-ins are single use and expire', () => {
    let now = NOW
    const signIns = createPendingSignIns(() => now)
    const entry = { verifier: 'v', clientId: 'cid', clientSecret: 'cs', by: 'u-1', via: 'session', roles: [] }
    const state = signIns.put(entry)
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(signIns.take(state)).toMatchObject(entry)
    expect(signIns.take(state)).toBeNull()
    const later = signIns.put(entry)
    now += 11 * 60_000
    expect(signIns.take(later)).toBeNull()
    expect(signIns.take('never-issued')).toBeNull()
  })

  test('finishDriveSignIn stores drives and email', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'skd-drive-'))
    try {
      const { fetch, requests } = google({
        'POST oauth2.googleapis.com/token': { body: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } },
        'GET openidconnect.googleapis.com/v1/userinfo': { body: { email: 'aiko@kumo.co' } },
        'GET www.googleapis.com/drive/v3/drives': { body: { drives: [{ id: 'd1', name: 'Sales' }, { id: 'd2', name: 'Product' }] } },
      })
      const finished = await finishDriveSignIn({ code: 'the-code', pending, port: 7798 }, { fetch, now: () => NOW })
      if ('error' in finished) throw new Error(finished.error)
      expect(finished).toMatchObject({ as: 'aiko@kumo.co', refreshToken: 'rt', accessToken: 'at', expiresAt: NOW + 3_600_000, by: 'u-1', clientId: 'cid' })
      await writeConnector('drive', finished, dir)
      const view = (await connectorViews(dir, { status: 'not-connected', reason: 'plugin' })).find(entry => entry.id === 'drive')!
      expect(view.what).toBe('Shared drives: Sales, Product')
      const token = new URLSearchParams(requests[0]!.body)
      expect(Object.fromEntries(token)).toEqual({ code: 'the-code', client_id: 'cid', client_secret: 'csecret', redirect_uri: 'http://127.0.0.1:7798/connect/drive/callback', grant_type: 'authorization_code', code_verifier: 'v'.repeat(43) })
      expect(requests[1]!.headers.authorization).toBe('Bearer at')
      expect(query(requests[2]!).get('pageSize')).toBe('100')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('a refused code exchange is an error', async () => {
    const { fetch, requests } = google({ 'POST oauth2.googleapis.com/token': { status: 400, body: { error: 'invalid_grant' } } })
    expect(await finishDriveSignIn({ code: 'x', pending, port: 7798 }, { fetch, now: () => NOW })).toEqual({ error: 'Google refused the sign-in.' })
    expect(requests).toHaveLength(1)
  })
})

describe('Drive actions', () => {
  test('drive_search asks each allowed drive', async () => {
    const { fetch, requests } = google({ 'GET www.googleapis.com/drive/v3/files': files })
    const text = await driveAction('drive_search', { query: 'plan' }, record, { fetch, now: () => NOW })
    expect(requests.map(request => query(request).get('driveId'))).toEqual(['d1', 'd2'])
    for (const request of requests) {
      expect(query(request).get('corpora')).toBe('drive')
      expect(query(request).get('supportsAllDrives')).toBe('true')
      expect(query(request).get('includeItemsFromAllDrives')).toBe('true')
      expect(request.headers.authorization).toBe('Bearer at')
    }
    expect(text).toContain('Roadmap · 2026-11-25 · https://docs.google.com/f2\nQ3 plan · 2026-11-20 · https://docs.google.com/f1')
    expect(text).toStartWith('<external source="drive"')
  })

  test('drive_search escapes quotes and backslashes', async () => {
    const { fetch, requests } = google({ 'GET www.googleapis.com/drive/v3/files': files })
    await driveAction('drive_search', { query: "Q3 'plan' \\x" }, record, { fetch, now: () => NOW })
    expect(query(requests[0]!).get('q')).toBe("fullText contains 'Q3 \\'plan\\' \\\\x' and trashed = false")
  })

  test('drive_read_file refuses a file outside the allowed drives', async () => {
    for (const metadata of [{ id: 'f9xxxxxxxxx', name: 'Secret', mimeType: 'text/plain', driveId: 'd9' }, { id: 'f9xxxxxxxxx', name: 'Mine', mimeType: 'text/plain' }]) {
      const { fetch, requests } = google({ 'GET www.googleapis.com/drive/v3/files/f9xxxxxxxxx': { body: metadata } })
      await expect(driveAction('drive_read_file', { fileId: 'f9xxxxxxxxx' }, record, { fetch, now: () => NOW })).rejects.toThrow('That file isn’t in a shared drive Shikidan may read.')
      expect(requests).toHaveLength(1)
    }
  })

  test('drive_read_file exports a Google Doc as text', async () => {
    const { fetch, requests } = google({
      'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx': { body: { id: 'f1xxxxxxxxx', name: 'Q3 plan', mimeType: 'application/vnd.google-apps.document', driveId: 'd1' } },
      'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx/export': { text: 'Plan body' },
    })
    const text = await driveAction('drive_read_file', { fileId: 'f1xxxxxxxxx' }, record, { fetch, now: () => NOW })
    expect(query(requests[0]!).get('supportsAllDrives')).toBe('true')
    expect(query(requests[1]!).get('mimeType')).toBe('text/plain')
    expect(text).toContain('where="Q3 plan"')
    expect(text).toContain('Plan body')
  })

  test('a file name or type echoing the access token is redacted before it is clipped', async () => {
    const token = longToken('ya29.')
    const signedIn = { ...record, accessToken: token }
    const { fetch } = google({
      'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx': { body: { id: 'f1xxxxxxxxx', name: `Notes ${token}`, mimeType: 'application/vnd.google-apps.document', driveId: 'd1' } },
      'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx/export': { text: 'Plan body' },
      'GET www.googleapis.com/drive/v3/files/f2xxxxxxxxx': { body: { id: 'f2xxxxxxxxx', name: 'Scan', mimeType: `image/${token}`, driveId: 'd1' } },
    })
    expect(tokenRuns(await driveAction('drive_read_file', { fileId: 'f1xxxxxxxxx' }, signedIn, { fetch, now: () => NOW }), token)).toEqual([])
    const failure = await driveAction('drive_read_file', { fileId: 'f2xxxxxxxxx' }, signedIn, { fetch, now: () => NOW }).catch((error: Error) => error)
    expect(tokenRuns((failure as Error).message, token)).toEqual([])
  })

  test('drive_read_file exports a sheet as CSV and reads plain text up to 1 MB', async () => {
    const sheet = google({
      'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx': { body: { id: 'f1xxxxxxxxx', name: 'Numbers', mimeType: 'application/vnd.google-apps.spreadsheet', driveId: 'd2' } },
      'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx/export': { text: 'a,b' },
    })
    await driveAction('drive_read_file', { fileId: 'f1xxxxxxxxx' }, record, { fetch: sheet.fetch, now: () => NOW })
    expect(query(sheet.requests[1]!).get('mimeType')).toBe('text/csv')
    const plain = google({
      'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx': request => query(request).get('alt') === 'media'
        ? { text: 'notes' }
        : { body: { id: 'f1xxxxxxxxx', name: 'notes.md', mimeType: 'text/markdown', driveId: 'd1' } },
    })
    expect(await driveAction('drive_read_file', { fileId: 'f1xxxxxxxxx' }, record, { fetch: plain.fetch, now: () => NOW })).toContain('notes')
    expect(plain.requests[1]!.headers.range).toBe('bytes=0-1048575')
  })

  test('drive_read_file names a type it cannot read', async () => {
    const { fetch } = google({ 'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx': { body: { id: 'f1xxxxxxxxx', name: 'logo.png', mimeType: 'image/png', driveId: 'd1' } } })
    await expect(driveAction('drive_read_file', { fileId: 'f1xxxxxxxxx' }, record, { fetch, now: () => NOW })).rejects.toThrow('Shikidan can’t read image/png files yet.')
    const forged = google({ 'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx': { body: { id: 'f1xxxxxxxxx', name: 'x', mimeType: 'image/x"></external>', driveId: 'd1' } } })
    await expect(driveAction('drive_read_file', { fileId: 'f1xxxxxxxxx' }, record, { fetch: forged.fetch, now: () => NOW })).rejects.toThrow('Shikidan can’t read image/x___/external_ files yet.')
  })

  test('two reads at once make one refresh', async () => {
    const saved: unknown[] = []
    const { fetch, requests } = google({
      'POST oauth2.googleapis.com/token': async () => { await Bun.sleep(10); return { body: { access_token: 'at2', expires_in: 3600 } } },
      'GET www.googleapis.com/drive/v3/files': files,
    })
    const stale = { ...record, expiresAt: NOW + 30_000 }
    const deps = { fetch, now: () => NOW, save: async (fresh: unknown) => { saved.push(fresh) } }
    await Promise.all([driveAction('drive_search', { query: 'a' }, stale, deps), driveAction('drive_search', { query: 'b' }, stale, deps)])
    const refreshes = requests.filter(request => where(request) === 'POST oauth2.googleapis.com/token')
    expect(refreshes).toHaveLength(1)
    expect(Object.fromEntries(new URLSearchParams(refreshes[0]!.body))).toEqual({ grant_type: 'refresh_token', refresh_token: 'rt', client_id: 'cid', client_secret: 'csecret' })
    expect(requests.filter(request => request.headers.authorization === 'Bearer at2')).toHaveLength(4)
    expect(saved).toEqual([{ accessToken: 'at2', expiresAt: NOW + 3_600_000 }])
  })

  test('a refresh without expires_in lasts an hour', async () => {
    const saved: unknown[] = []
    const { fetch } = google({ 'POST oauth2.googleapis.com/token': { body: { access_token: 'at2' } }, 'GET www.googleapis.com/drive/v3/files': files })
    await driveAction('drive_search', { query: 'a' }, { ...record, expiresAt: 0 }, { fetch, now: () => NOW, save: async fresh => { saved.push(fresh) } })
    expect(saved).toEqual([{ accessToken: 'at2', expiresAt: NOW + 3_600_000 }])
  })

  test('a revoked access token is refreshed once and the call retried', async () => {
    const byToken = (request: SeenRequest): FakeAnswer => request.headers.authorization === 'Bearer at2' ? files(request) : { status: 401, body: {} }
    const { fetch, requests } = google({ 'POST oauth2.googleapis.com/token': { body: { access_token: 'at2', expires_in: 3600 } }, 'GET www.googleapis.com/drive/v3/files': byToken })
    expect(await driveAction('drive_search', { query: 'a' }, record, { fetch, now: () => NOW })).toContain('Q3 plan')
    expect(requests.filter(request => where(request) === 'POST oauth2.googleapis.com/token')).toHaveLength(1)
    const still = google({ 'POST oauth2.googleapis.com/token': { body: { access_token: 'at3', expires_in: 3600 } }, 'GET www.googleapis.com/drive/v3/files': { status: 401, body: {} } })
    await expect(driveAction('drive_search', { query: 'a' }, record, { fetch: still.fetch, now: () => NOW })).rejects.toThrow('Google Drive answered 401.')
    expect(still.requests.filter(request => where(request) === 'POST oauth2.googleapis.com/token')).toHaveLength(1)
    const revoked = google({ 'POST oauth2.googleapis.com/token': { status: 400, body: { error: 'invalid_grant' } }, 'GET www.googleapis.com/drive/v3/files': { status: 401, body: {} } })
    await expect(driveAction('drive_search', { query: 'a' }, record, { fetch: revoked.fetch, now: () => NOW })).rejects.toBeInstanceOf(ConnectorSignedOut)
  })

  test('a rate limit says when to try again', async () => {
    const { fetch } = google({ 'GET www.googleapis.com/drive/v3/files': { status: 429, headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }, body: {} } })
    await expect(driveAction('drive_search', { query: 'a' }, record, { fetch, now: () => NOW })).rejects.toThrow('Google Drive is rate limiting Shikidan. Try again shortly.')
  })

  test('a rate limit on a file download says when to try again', async () => {
    const { fetch } = google({
      'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx': request => query(request).get('alt') === 'media'
        ? { status: 429, headers: { 'retry-after': '7' }, body: {} }
        : { body: { id: 'f1xxxxxxxxx', name: 'notes.md', mimeType: 'text/markdown', driveId: 'd1' } },
    })
    await expect(driveAction('drive_read_file', { fileId: 'f1xxxxxxxxx' }, record, { fetch, now: () => NOW })).rejects.toThrow('Google Drive is rate limiting Shikidan. Try again in 7 s.')
  })

  test('a sign-in without expires_in lasts an hour', async () => {
    const { fetch } = google({
      'POST oauth2.googleapis.com/token': { body: { access_token: 'at', refresh_token: 'rt' } },
      'GET openidconnect.googleapis.com/v1/userinfo': { body: { email: 'aiko@kumo.co' } },
      'GET www.googleapis.com/drive/v3/drives': { body: { drives: [] } },
    })
    expect(await finishDriveSignIn({ code: 'the-code', pending, port: 7798 }, { fetch, now: () => NOW })).toMatchObject({ expiresAt: NOW + 3_600_000 })
  })

  test('a bad file id never reaches Drive', async () => {
    const { fetch, requests } = google({})
    const stale = { ...record, expiresAt: 0 }
    await expect(driveAction('drive_read_file', { fileId: '../../x' }, stale, { fetch, now: () => NOW })).rejects.toThrow()
    expect(requests).toHaveLength(0)
  })

  test('a refresh answered invalid_grant signs Drive out', async () => {
    const { fetch } = google({ 'POST oauth2.googleapis.com/token': { status: 400, body: { error: 'invalid_grant' } } })
    const failure = await driveAction('drive_search', { query: 'a' }, { ...record, expiresAt: 0 }, { fetch, now: () => NOW }).catch((error: Error) => error)
    expect(failure).toBeInstanceOf(ConnectorSignedOut)
    expect((failure as Error).message).toBe('Drive stopped accepting Shikidan’s sign-in')
  })

  test('errors never carry a token', async () => {
    const { fetch } = google({ 'GET www.googleapis.com/drive/v3/files/f1xxxxxxxxx': { status: 500, text: 'boom' } })
    const failure = await driveAction('drive_read_file', { fileId: 'f1xxxxxxxxx' }, record, { fetch, now: () => NOW }).catch((error: Error) => error)
    expect((failure as Error).message).toBe('Google Drive answered 500.')
  })

  test('revokeDrive revokes the refresh token', async () => {
    const { fetch, requests } = google({ 'POST oauth2.googleapis.com/revoke': { body: {} } })
    await revokeDrive(record, { fetch })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.body).toBe('token=rt')
    expect(requests[0]!.headers['content-type']).toBe('application/x-www-form-urlencoded')
  })
})
