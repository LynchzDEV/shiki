# Who can run an app tool, and what approvals protect against

Date: 2026-11-29. Phase 4b, after the grant and approvals security review.

## The bridge is the only caller of `/api/apps/call`

- Each bot turn that holds apps gets a per-turn apps key, `HMAC-SHA256(api token, "shikidan-apps:<job id>")`. The server puts it only in the bridge launch, which goes to the bridge process on stdin. It never goes into the agent's environment, the job log or the job record.
- The key is derived, not stored: every turn's env has `SKD_JOB_ID`, so any process that can read `secrets.json` can compute it. It adds no boundary against a free shell. It closes the plain `SKD_TOKEN` path, such as a person-approved `curl` or a model mistake. Today only admin-role turns of Full access bots have a free shell; every other role has `edit` off.
- `POST /api/apps/call` needs the turn token and the apps key (header `x-skd-apps`, compared in constant time). A turn token alone, which an unguarded turn's shell holds as `SKD_TOKEN`, gets 403 `App tools run only through the chat bridge.`
- The bridge asks the person itself before it calls an `ask` tool, through the same permission card as any other tool, with no Always button. The tool guard and `allowedTools` therefore let every granted app tool through, so the person sees one card, not two. Connector writes (`approve`) open a server-owned approval instead.

## MCP writes

Plan decisions C4 and C17 stand:
- MCP tools take `allow` or `ask` from the role row, and admins get `allow`. They never get a pink approval card.
- A tool counts as a read only when its server marks it `readOnlyHint: true`. A tool without the hint counts as a write.

## What approvals protect against

Approvals protect against guarded bots and against members.

With team mode off, a request from 127.0.0.1 with no token counts as the owner. A bot whose shell runs without asking can therefore act as the owner, including approving its own requests. It could already read `secrets.json`, so this is the same accepted limit: the team-bots spec's non-goal "A sandbox for non-admin shells" and the limit its Turn tokens section states. In team mode, such a bot has the owner's power only by reading `secrets.json`.

## AIs outside the bridge (2026-12-15)

- Codex gets app tools through `server/apps-tool-server.ts`, a stdio MCP server Codex starts itself. Its apps key reaches it in `SKD_APPS_TURN`, so on Codex the key is in the agent's environment. Added ACP and OpenCode connections can't run bot chats (`engineSupportsResume`), so they need no tool server.
- That stays inside the accepted limit above. A guarded turn can't run on Codex (`jobs-engine-iface.ts` refuses it), so every turn that holds the key has a free shell, which could derive the key from `secrets.json` anyway.
- No card runs inside Codex, so the grant turns every `ask` tool into `approve` for any AI outside the bridge (`appGrantFor`). Since only admin turns run there today, this guards a future member turn rather than a current one. The server holds the approval, and it writes the card lines into the turn log, since no bridge emits them.

