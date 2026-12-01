# Sidebar reply previews are rebuilt whenever the secret list changes

Date: 2026-12-01. Decided by the owner.

## Problem

A chat's sidebar preview (the `reply` on `/api/history` chat items) was built once when a turn ended, redacted with the secrets known at that moment, and saved on the job record. A secret added later (Settings, a connector token, an MCP server secret) stayed visible in old previews. Earlier attempts that redacted the stored 160-character text missed secrets cut by the length limit and secrets changed by Markdown flattening.

## Decision

- Previews are rebuilt from the full chat log with the current secrets, using the unchanged `replyPreviewFrom`. The stored text is never edited.
- Previews are not stored on job records anymore. `normalizeJobRecord` drops a legacy `replyPreview` when it loads `jobs.jsonl`, so no route that serves job records can carry one. The old text stays in `jobs.jsonl` until the next compaction, but nothing serves it.
- `/api/history` is the only place a preview leaves the server. `createLatestReplies` keeps an in-memory cache: turn id → `{ revision, preview }`. "No reply" results are cached too, and concurrent reads share one rebuild, so sidebar polls read no logs while the secrets stay the same.
- The version marker is a counter in `server/remembered-secrets.ts`. It goes up whenever the remembered secret set gains a value, which includes a changed value. It is a plain number, never a hash or anything derived from secret values. Each history read first calls `logSecrets()`, so a Settings edit is picked up before any cached preview is checked.
- The cache lives in memory, so after a restart every preview counts as stale and is rebuilt once on the first history read.
- A missing or unreadable log, or a rebuild that throws, gives that turn no preview; the stored text is never used instead. The sidebar then walks back to the newest earlier settled turn whose log gives a preview (rebuilt with the current secrets, same as main does when the newest turn has no reply), and shows the chat title if none does.
- Chats are rebuilt one at a time, so at most one log is held in memory.

## Cost

Every change to the secret set re-reads each chat's latest log on the next history read. That includes a connector access-token refresh. The same happens once after each restart.
