# Sidebar reply previews are rebuilt whenever the secret list changes

Date: 2026-12-01. Decided by the owner.

## Problem

A chat's sidebar preview (the `reply` on `/api/history` chat items) was built once when a turn ended, redacted with the secrets known at that moment, and saved on the job record. A secret added later (Settings, a connector token, an MCP server secret) stayed visible in old previews. Earlier attempts that redacted the stored 160-character text missed secrets cut by the length limit and secrets changed by Markdown flattening.

## Decision

- Previews are rebuilt from the full chat log with the current secrets, using the unchanged `replyPreviewFrom`. The stored text is never edited.
- Previews are not stored on job records anymore. `normalizeJobRecord` drops a legacy `replyPreview` when it loads `jobs.jsonl`, so no route that serves job records can carry one. The old text stays in `jobs.jsonl` until the next compaction, but nothing serves it.
- `/api/history` is the only place a preview leaves the server. `createLatestReplies` keeps an in-memory cache: turn id → `{ revision, preview }`. "No reply" results are cached too, and concurrent reads share one rebuild, so sidebar polls read no other logs while the secrets stay the same. Before a cached preview is served, its log is checked with a `stat`.
- The version marker is a counter in `server/remembered-secrets.ts`. It goes up when the remembered secret set gains a value, which includes a changed value. It also goes up when the ordered list `logSecrets()` returns differs from the last one, because redaction runs in that order: swapping two overlapping Settings secrets changes the result without changing the set. That comparison is between the two lists in memory; the marker is a plain number, never a hash or anything derived from secret values. Each history read first calls `logSecrets()`, so a Settings edit is picked up before any cached preview is checked.
- One history response never mixes revisions. After building every chat's preview, the request reads the revision again. If it moved, the request rebuilds at the new revision, up to 3 tries in total; if it still moves, the response carries no previews at all, and the sidebar shows chat titles.
- The cache lives in memory, so after a restart every preview counts as stale and is rebuilt once on the first history read.
- A missing or unreadable log, a deleted log behind a cached preview, or a rebuild that throws (including the log-path lookup) gives that turn no preview; the stored text is never used instead. The sidebar then walks back to the newest earlier settled turn whose log gives a preview (rebuilt with the current secrets, same as main does when the newest turn has no reply), and shows the chat title if none does.
- Chats are rebuilt one at a time, so at most one log is held in memory.

## Cost

Every change to the secret set re-reads each chat's latest log on the next history read. That includes a connector access-token refresh. The same happens once after each restart.

## Known gaps, accepted by the owner (2026-12-01)

Landed after the second Codex review (job 3f63b5c9) with two timing races left open. Both need an event inside the few milliseconds one `/api/history` request takes, and the next sidebar poll (5 s) is correct.

- **Secret saved during the final revision check:** a request whose last secret refresh read Settings just before a new secret was saved can publish its earlier revision and serve one response with the old text (`server/log-redaction.ts`, `server/reply-preview.ts` final check). The same applies to a reorder of overlapping secrets in that window.
- **Log removed or replaced after the `stat`:** a warm cached preview is still served if its log is deleted, or replaced by something `readFile` rejects, between the `stat` and the response.

Closing them needs secret writers to invalidate the revision before they write, and cached entries to check log identity, not just existence.
